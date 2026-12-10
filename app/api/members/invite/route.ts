import { NextResponse } from 'next/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { getSession } from '@/lib/auth/session';
import { checkCapacityToAdd } from '@/lib/billing/fleet-billing';
import { createAuditLogEntry, getAuditActor } from '@/lib/audit/log';
import { sendEmail, renderBrandedEmail, appName } from '@/lib/email';
import { appUrl } from '@/lib/urls';
import { createPendingInvite, sanitizeDriverDetails } from '@/lib/invites';
import type { UserRole } from '@/lib/types/database';
import { can } from '@/lib/permissions';

/**
 * POST /api/members/invite
 * Admin-only. Invites a person (by email) into the CALLER'S ACTIVE FLEET.
 *
 * Flow:
 *   1. Authorize: caller must be an admin of the active org (session.role is
 *      already resolved per active org by getSession / Phase 4b).
 *   2. Create the auth identity via Supabase invite (sends a "set your password"
 *      email). If the email already belongs to an existing user (e.g. they work
 *      at another fleet), they are NOT added: a pending invite is recorded and
 *      emailed instead, and they join only if they accept (lib/invites,
 *      lib/actions/invites). Response: { pending: true }, no userId.
 *   3. Ensure a public.users profile row exists (memberships FK requires it).
 *   4. Insert a membership into session.organization_id with the requested role.
 *      RLS ("Org admins can insert memberships") would also enforce this, but we
 *      use the service-role client here, so we stamp the org explicitly.
 *
 * Returns { userId } so the caller (DriverForm/StaffForm) can create the linked
 * driver/staff record. Tenant isolation is preserved: a membership can only ever
 * be created in the admin's own active org.
 */
/** True unless the request asks for staff or admin (the invite defaults to driver). */
function isDriverInvite(body: { role?: unknown }): boolean {
  return body?.role !== 'staff' && body?.role !== 'admin';
}

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    // Staff whose fleet lets them add drivers (Admin → Permissions) may invite
    // drivers; inviting staff or admins stays with admins.
    const invitingDriver = isDriverInvite(await request.clone().json().catch(() => ({})));
    if (session.role !== 'admin' && !(invitingDriver && (await can(session, 'drivers', 'create')))) {
      return NextResponse.json({ error: 'Only fleet admins can invite members' }, { status: 403 });
    }

    const body = await request.json();
    const email: string = (body.email || '').trim().toLowerCase();
    const fullName: string | null = body.full_name?.trim() || null;
    // Optional: give an EXISTING driver record a login (a driver imported from
    // Bolt, or added before they had an email) instead of creating a new one.
    const linkDriverId: string | null =
      typeof body.driver_id === 'string' && /^[0-9a-f-]{36}$/i.test(body.driver_id) ? body.driver_id : null;
    const role: UserRole = body.role === 'staff' || body.role === 'admin' ? body.role : 'driver';

    if (!email) {
      return NextResponse.json({ error: 'Email is required' }, { status: 400 });
    }

    // Plan cap for drivers, checked BEFORE the auth user, invite email and
    // membership exist — otherwise the follow-up POST /api/drivers would be
    // refused and leave a half-created member behind.
    // A driver being linked already counts toward the plan, so only a NEW one is checked.
    if (role === 'driver' && !linkDriverId) {
      const capacity = await checkCapacityToAdd(session.organization_id, 'drivers');
      if (!capacity.ok) {
        return NextResponse.json(
          { error: capacity.message, code: 'plan_limit', required_plan: capacity.requiredPlan },
          { status: 402 }
        );
      }
    }

    const admin = createSupabaseClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );

    if (linkDriverId) {
      if (role !== 'driver') {
        return NextResponse.json({ error: 'Only a driver can be linked to a driver record.' }, { status: 400 });
      }
      const { data: target } = await admin
        .from('drivers')
        .select('id, user_id, archived_at')
        .eq('id', linkDriverId)
        .eq('organization_id', session.organization_id)
        .maybeSingle();
      if (!target) return NextResponse.json({ error: 'Driver not found.' }, { status: 404 });
      if (target.user_id) return NextResponse.json({ error: 'This driver already has a login.' }, { status: 409 });
      if (target.archived_at) {
        return NextResponse.json({ error: 'Restore this driver before inviting them.' }, { status: 409 });
      }
    }

    /** Point the existing driver record at this login. Only ever fills an empty slot. */
    const linkDriver = async (uid: string): Promise<boolean> => {
      if (!linkDriverId) return false;
      const { data: linked, error: linkError } = await admin
        .from('drivers')
        .update({ user_id: uid })
        .eq('id', linkDriverId)
        .eq('organization_id', session.organization_id)
        .is('user_id', null)
        .select('id');
      if (linkError) console.error('invite: linking the driver record failed:', linkError);
      return !!linked?.length;
    };

    // Tag the type explicitly so the callback sends invitees to set a password,
    // rather than relying on Supabase echoing `type` back in the URL fragment.
    const redirectTo = `${appUrl()}/auth/callback?type=invite`;

    // --- 1. Create or find the auth user --------------------------------------
    // Supabase's own mailer (inviteUserByEmail) fails on this project with
    // "Error sending invite email" — same broken SMTP path as password recovery
    // (see lib/actions/auth-email.ts). generateLink creates the user and returns
    // the invite link WITHOUT sending anything; we deliver it via Resend below.
    let userId: string | null = null;
    let inviteLink: string | null = null;
    let existingAccount = false;

    const { data: invited, error: inviteError } = await admin.auth.admin.generateLink({
      type: 'invite',
      email,
      options: {
        data: { full_name: fullName },
        // `redirectTo` already carries ?type=invite — appending it again produced
        // "…callback?type=invite?type=invite", which the callback read as an
        // unknown type and sent invitees to "/" without ever setting a password.
        redirectTo,
      },
    });

    if (invited?.user) {
      userId = invited.user.id;
      inviteLink = invited.properties?.action_link ?? null;
    } else if (inviteError) {
      // Already registered (they may work at another fleet) → find their account;
      // step 1a invites them rather than adding them.
      const alreadyExists = /already|registered|exists/i.test(inviteError.message);
      if (!alreadyExists) {
        console.error('invite generateLink failed:', inviteError);
        return NextResponse.json({ error: 'Failed to send invitation' }, { status: 500 });
      }
      existingAccount = true;
      const { data: existingProfile } = await admin
        .from('users')
        .select('id')
        .eq('email', email)
        .maybeSingle();
      userId = existingProfile?.id ?? null;
      if (!userId) {
        // Auth user exists but has no profile row yet (e.g. an earlier invite
        // died halfway). Resolve them via the auth admin API instead.
        const { data: authList } = await admin.auth.admin.listUsers({ perPage: 1000 });
        userId = authList?.users?.find((u: { email?: string }) => u.email === email)?.id ?? null;
      }
    }

    if (!userId) {
      return NextResponse.json({ error: 'Could not resolve the invited user' }, { status: 500 });
    }

    // --- 1a. Existing account: never add them without their say-so -----------
    // A brand-new person consents by accepting the invite email below. Someone
    // who already has an account (usually a driver at another fleet) used to be
    // dropped straight into this fleet with no email and no way to refuse.
    if (existingAccount) {
      const { data: existingMembership } = await admin
        .from('memberships')
        .select('role')
        .eq('organization_id', session.organization_id)
        .eq('user_id', userId)
        .maybeSingle();

      if (existingMembership) {
        // Already in this fleet. Their role is left alone — re-adding the owner
        // as a "driver" used to overwrite their membership and demote them.
        if (role !== 'driver') {
          return NextResponse.json({ error: 'This person is already a member of your fleet.' }, { status: 409 });
        }
        const { data: existingDriver } = await admin
          .from('drivers')
          .select('id')
          .eq('organization_id', session.organization_id)
          .eq('user_id', userId)
          .maybeSingle();
        if (existingDriver) {
          return NextResponse.json({ error: 'This person is already in your drivers list.' }, { status: 409 });
        }
        // A member without a driver profile (e.g. an owner who also drives):
        // link the existing record if one was given, else hand back their id so
        // the caller creates the driver record.
        if (linkDriverId) {
          if (!(await linkDriver(userId))) {
            return NextResponse.json({ error: 'Could not link this driver. Please try again.' }, { status: 500 });
          }
          return NextResponse.json({ data: { userId, linked: true } }, { status: 200 });
        }
        return NextResponse.json({ data: { userId } }, { status: 200 });
      }

      // The invite row references public.users — make sure their profile exists
      // (it may not if they signed up but never finished onboarding).
      await admin
        .from('users')
        .upsert({ id: userId, email, full_name: fullName, role }, { onConflict: 'id', ignoreDuplicates: true });

      const result = await createPendingInvite(admin, {
        organizationId: session.organization_id,
        organizationName: session.organization_name || appName(),
        userId,
        email,
        fullName,
        role,
        driverDetails:
          role === 'driver'
            ? { ...sanitizeDriverDetails(body.driver_details), ...(linkDriverId ? { link_driver_id: linkDriverId } : {}) }
            : {},
        invitedBy: session.id,
      });
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: result.status });
      }

      const actor = await getAuditActor(session.id);
      await createAuditLogEntry({
        actor,
        organizationId: session.organization_id,
        action: 'create',
        entityType: 'membership',
        entityId: userId,
        summary: `Invited ${email} as ${role} (existing account — awaiting their acceptance)`,
        details: { email, role, full_name: fullName, pending: true },
      });

      // `pending` tells the form not to create the driver record: that happens
      // when (if) they accept.
      return NextResponse.json({ data: { userId: null, pending: true } }, { status: 202 });
    }

    // --- 1b. Deliver the invite email through Resend (new users only) ---------
    if (inviteLink) {
      const orgName = session.organization_name || appName();
      const roleLabel = role === 'driver' ? 'a driver' : `a ${role}`;
      const html = renderBrandedEmail({
        heading: `You're invited to ${orgName}`,
        greeting: fullName ? `Hi ${fullName},` : undefined,
        preheader: `${orgName} has invited you to join their fleet on ${appName()}.`,
        body:
          `${orgName} has invited you to join their fleet on ${appName()} as ${roleLabel}. ` +
          `Click the button below to accept the invitation and set your password.`,
        actionUrl: inviteLink,
        actionLabel: 'Accept invitation',
      });
      const sent = await sendEmail({
        to: email,
        subject: `You're invited to join ${orgName} on ${appName()}`,
        html,
      });
      if (!sent) {
        // Roll back the just-created auth user so a retry starts clean.
        await admin.auth.admin.deleteUser(userId);
        return NextResponse.json({ error: 'Failed to send invitation' }, { status: 500 });
      }
    }

    // --- 2. Ensure a profile row exists (memberships FK target) ---------------
    const { error: profileError } = await admin
      .from('users')
      .upsert(
        { id: userId, email, full_name: fullName, role },
        { onConflict: 'id', ignoreDuplicates: true }
      );
    if (profileError) {
      console.error('profile upsert failed:', profileError);
      return NextResponse.json({ error: 'Failed to create user profile' }, { status: 500 });
    }

    // --- 3. Create the membership in the active fleet -------------------------
    const { error: membershipError } = await admin
      .from('memberships')
      .upsert(
        { organization_id: session.organization_id, user_id: userId, role },
        { onConflict: 'organization_id,user_id', ignoreDuplicates: false }
      );
    if (membershipError) {
      console.error('membership insert failed:', membershipError);
      return NextResponse.json({ error: 'Failed to add member to fleet' }, { status: 500 });
    }

    // --- 3a. Give the existing driver record this login ----------------------
    const linked = await linkDriver(userId);
    if (linkDriverId && !linked) {
      return NextResponse.json({ error: 'The invite was sent, but linking it to this driver failed. Please try again.' }, { status: 500 });
    }

    // --- 4. Audit -------------------------------------------------------------
    const actor = await getAuditActor(session.id);
    await createAuditLogEntry({
      actor,
      organizationId: session.organization_id,
      action: 'create',
      entityType: 'membership',
      entityId: userId,
      summary: `Invited ${email} as ${role}`,
      details: { email, role, full_name: fullName },
    });

    return NextResponse.json({ data: { userId, ...(linked ? { linked: true } : {}) } }, { status: 201 });
  } catch (err) {
    console.error('POST /api/members/invite error:', err);
    return NextResponse.json({ error: 'Failed to invite member' }, { status: 500 });
  }
}
