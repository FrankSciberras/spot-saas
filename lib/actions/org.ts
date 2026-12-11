'use server';

// =============================================================================
// ORGANIZATION SERVER ACTIONS (active-org switch + self-serve onboarding)
// =============================================================================
// These run on the server where cookies are writable. Tenant isolation is still
// enforced by RLS — these actions only decide WHICH of the caller's own orgs is
// active, or bootstrap a brand-new fleet for a user who belongs to none.
// =============================================================================

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import {
  loadMemberships,
  setActiveOrgCookie,
} from '@/lib/auth/org-context';
import { FLEET_MODULES } from '@/lib/modules/catalog';
import { findOpenShift } from '@/lib/auth/open-shift';
import type { Plan } from '@/lib/billing/plans';
import { getPlans } from '@/lib/billing/plans-data';
import { getCurrentTrialDays, getTrialOffer } from '@/lib/billing/trial-offer-data';
import {
  getPlanDef,
  hasStripeTarget,
  offersAnnual,
  parseBillingInterval,
  type BillingInterval,
} from '@/lib/billing/plans';
import { isStripeEnabled } from '@/lib/billing/stripe';
import { createPlanCheckoutSession } from '@/lib/billing/checkout';
import { updateOrgBilling } from '@/lib/billing/subscription';
import { sendWelcomeEmail } from '@/lib/email/welcome';
import { recordConversion } from '@/lib/analytics/server';
import { HEARD_ABOUT_OPTIONS, RIDE_PLATFORM_OPTIONS } from '@/lib/analytics/constants';

/**
 * Switch the active organization. Validates the caller is actually a member of
 * the target org (defence in depth — RLS would block cross-org reads anyway),
 * persists the choice to the active_org cookie, then refreshes.
 */
export async function setActiveOrgAction(organizationId: string): Promise<{ error?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const memberships = await loadMemberships(supabase, user.id);
  const target = memberships.find((m) => m.organization_id === organizationId);
  if (!target) {
    // Not a member — ignore silently rather than leak which orgs exist.
    return {};
  }

  // Switching to another fleet AS A DRIVER mid-shift would hand the phone that
  // fleet's driver row, sending this shift's location to the wrong fleet.
  // Switching to a fleet they manage leaves tracking alone, so that's fine.
  if (target.role === 'driver') {
    const open = await findOpenShift(user.id);
    if (open && open.organizationId !== organizationId) {
      const fleet = memberships.find((m) => m.organization_id === open.organizationId)?.organization_name;
      return { error: `You’re on a shift with ${fleet || 'another fleet'}. End that shift before switching fleets.` };
    }
  }

  await setActiveOrgCookie(organizationId);
  revalidatePath('/', 'layout');
  return {};
}

/**
 * Self-serve onboarding: create a new fleet, make the caller its admin, and
 * optionally activate a paid plan in the same step. (The set-up screen always
 * starts the free trial with every tool on; `plan` and `disabledModules` remain
 * for callers that choose them up front.) Backed by the
 * create_organization_with_owner() SECURITY DEFINER RPC (the new fleet starts on
 * the free trial currently on offer); when `plan` is a paid tier we immediately move it onto that
 * tier via set_organization_plan() (a stub for Stripe — see lib/actions/billing).
 * Sets the new org active and redirects into the fleet dashboard.
 */
export async function completeOnboardingAction(
  name: string,
  plan: Plan = 'trial',
  disabledModules: string[] = [],
  /** Optional "How did you hear about Rovora?" answer (HEARD_ABOUT_OPTIONS id). */
  heardAbout: string | null = null,
  /** Optional "Which apps do your drivers work on?" answers (RIDE_PLATFORM_OPTIONS ids). */
  ridePlatforms: string[] = [],
  /** Monthly or yearly billing for a paid `plan`. */
  billingInterval: BillingInterval = 'month'
): Promise<{ error: string } | { url: string } | void> {
  const trimmed = name?.trim();
  if (!trimmed) return { error: 'Fleet name is required' };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const { data: orgId, error } = await supabase.rpc('create_organization_with_owner', {
    p_name: trimmed,
    p_slug: null,
  });

  if (error || !orgId) {
    console.error('completeOnboardingAction (create) failed:', error);
    return { error: 'Could not create your fleet. Please try again.' };
  }

  await setActiveOrgCookie(orgId as string);

  // New fleets open on the light dashboard. Saved as this person's own theme
  // choice (Settings → Preferences) rather than by changing the catalog
  // default, so existing users who never picked a theme keep the dark one
  // they're used to. ignoreDuplicates: someone who already chose a theme (in
  // another fleet) keeps it.
  const { error: themeErr } = await createAdminClient()
    .from('user_preferences')
    .upsert(
      { user_id: user.id, key: 'appearance.theme', value: 'light', updated_at: new Date().toISOString() },
      { onConflict: 'user_id,key', ignoreDuplicates: true },
    );
  if (themeErr) {
    console.error('completeOnboardingAction (light theme) failed:', themeErr);
  }

  // The RPC always starts a standard 30-day trial. Set it to whatever trial is
  // on offer right now (the admin-set length, or a running campaign's).
  const trialDays = await getCurrentTrialDays();
  const { error: trialErr } = await createAdminClient()
    .from('organizations')
    .update({ trial_ends_at: new Date(Date.now() + trialDays * 86_400_000).toISOString() })
    .eq('id', orgId as string)
    .eq('plan', 'trial');
  if (trialErr) {
    console.error('completeOnboardingAction (trial length) failed:', trialErr);
  }

  // Card up front (Admin → Trials, on by default): the fleet waits for a card
  // before its dashboard opens. The free days then run as a Stripe trial —
  // nothing charged until they end, nothing at all if cancelled before.
  // Without Stripe configured (local dev) the old no-card sign-up applies.
  const cardUpFront = (await getTrialOffer()).cardRequired && isStripeEnabled();
  if (cardUpFront) {
    const { error: cardErr } = await updateOrgBilling({ column: 'id', value: orgId as string }, { card_required: true });
    if (cardErr) console.error('completeOnboardingAction (card required) failed:', cardErr);
  }

  // Which ride-hailing apps they work with. Kept on the fleet so the app can
  // lead with the right import (a Bolt fleet goes straight to the Bolt page).
  const platforms = RIDE_PLATFORM_OPTIONS.map((o) => o.id).filter((id) =>
    Array.isArray(ridePlatforms) ? ridePlatforms.includes(id) : false
  );
  if (platforms.length > 0) {
    const { error: platformErr } = await createAdminClient()
      .from('organizations')
      .update({ ride_platforms: platforms })
      .eq('id', orgId as string);
    if (platformErr) {
      console.error('completeOnboardingAction (ride platforms) failed:', platformErr);
    }
  }

  // Website analytics: the signup, credited to the visit that brought them in,
  // plus what they told us themselves.
  const heard = HEARD_ABOUT_OPTIONS.some((o) => o.id === heardAbout) ? heardAbout : null;
  await recordConversion(
    'Signup',
    { org_id: orgId as string, plan, heard, platforms: platforms.join(',') || null },
    '/onboarding'
  );

  // Persist the fleet's initial module choices from onboarding ("Choose your
  // tools"). We only store OFF overrides — anything left on inherits the catalog
  // default, so a brand-new fleet with no changes gets no rows at all.
  const offKeys = disabledModules.filter((key) =>
    FLEET_MODULES.some((m) => m.key === key && m.status === 'available')
  );
  if (offKeys.length > 0) {
    const admin = createAdminClient();
    const { error: modErr } = await admin.from('org_modules').upsert(
      offKeys.map((key) => ({
        organization_id: orgId as string,
        module_key: key,
        is_enabled: false,
      })),
      { onConflict: 'organization_id,module_key' }
    );
    if (modErr) {
      console.error('completeOnboardingAction (modules) failed:', modErr);
    }
  }

  // Welcome email — best-effort, never blocks onboarding. Sent before the
  // paid-plan branch because that path can end in a redirect to Stripe.
  if (user.email) {
    const admin = createAdminClient();
    const { data: profile } = await admin
      .from('profiles')
      .select('full_name')
      .eq('id', user.id)
      .maybeSingle();
    await sendWelcomeEmail({
      to: user.email,
      fullName: profile?.full_name ?? (user.user_metadata?.full_name as string | undefined) ?? null,
      fleetName: trimmed,
      onTrial: plan === 'trial' || cardUpFront,
      trialDays,
      cardUpFront,
    });
  }

  // Public stop first so Google Tag Manager can count the signup; it forwards
  // to /fleet — or, for a Bolt fleet, to the Bolt page to bring the fleet in.
  const welcomePath = platforms.includes('bolt') ? '/thank-you/welcome?next=bolt' : '/thank-you/welcome';

  // Plan chosen during onboarding (with a card up front, that's the plan the
  // free period runs on and the card is charged for once it ends).
  if (plan !== 'trial') {
    const plans = await getPlans();
    const planDef = getPlanDef(plans, plan);
    // Untrusted argument; a plan without a yearly price falls back to monthly.
    const requested = parseBillingInterval(billingInterval);
    const interval: BillingInterval = requested === 'year' && planDef && offersAnnual(planDef) ? 'year' : 'month';

    // Stripe configured + the plan has a price → send to Checkout. The fleet
    // stays on its trial until payment is confirmed by the webhook, so if the
    // user abandons checkout they still land in the app on the trial.
    if (planDef && isStripeEnabled() && hasStripeTarget(planDef)) {
      const result = await createPlanCheckoutSession({
        orgId: orgId as string,
        orgName: trimmed,
        email: user.email ?? null,
        plan: planDef,
        interval,
        // A card-up-front sign-up comes back through the same welcome stop.
        freeSuccessPath: welcomePath,
      });
      if ('url' in result) {
        revalidatePath('/', 'layout');
        return { url: result.url };
      }
      // Checkout couldn't start — fall through and let them into the trial.
      // With a card up front that would be a locked fleet whose only way in
      // (the same checkout) is broken: let this one in without a card.
      console.error('completeOnboardingAction (checkout) failed:', result.error);
      if (cardUpFront) {
        await updateOrgBilling({ column: 'id', value: orgId as string }, { card_required: false });
      }
    } else if (isStripeEnabled()) {
      // Stripe is live but this plan has no price/product connected yet. Never
      // activate a paid tier for free — the fleet simply stays on its trial and
      // can pick a connected plan from /billing later.
      console.error('completeOnboardingAction: plan has no Stripe price, staying on trial:', plan);
    } else {
      // No Stripe at all (local/dev) — keep the old stub so dev still activates the tier.
      const { error: planError } = await supabase.rpc('set_organization_plan', {
        p_org: orgId as string,
        p_plan: plan,
      });
      if (planError) {
        console.error('completeOnboardingAction (plan) failed:', planError);
      }
    }
  }

  revalidatePath('/', 'layout');
  // A card-up-front fleet that didn't reach checkout lands on /billing (via
  // the fleet gate) to pick a plan and add its card there.
  redirect(welcomePath);
}
