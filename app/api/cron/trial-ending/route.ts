import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { isPlatformAdmin } from '@/lib/auth/platform';
import { getPlans } from '@/lib/billing/plans-data';
import { annualPriceFor, getPlanDef, monthlyPriceFor, requiredPlanFor } from '@/lib/billing/plans';
import { getCardOnFile } from '@/lib/billing/subscription';
import { sendTrialEmail, type TrialEmailInput } from '@/lib/email/trial-ending';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/**
 * GET /api/cron/trial-ending — daily "your free period is ending / has ended".
 *
 * For every ACTIVE fleet still on the trial plan, each ADMIN gets:
 *   trial_ending  once, when the trial ends within the next 3 days
 *   trial_ended   once, within 3 days after it ended
 * and every ACTIVE fleet in a CARD free period (signed up with a card up
 * front: a Stripe subscription still 'trialing', not cancelled) gets:
 *   trial_charge_reminder  once, when the first charge is within 3 days —
 *                          how much, to which card, and how to cancel first
 * The windows are narrow on purpose: fleets whose trial ended long before
 * this existed (or while the cron was down) are never emailed out of the blue.
 *
 * Recorded in lifecycle_emails BEFORE sending (its unique key makes a repeat
 * run a no-op); the row is removed again if the send fails, so tomorrow's run
 * retries.
 *
 *   ?dry=1   list who would be emailed without sending anything
 *
 * Authorization: Bearer CRON_SECRET, or a signed-in platform admin.
 */
async function authorize(request: Request): Promise<boolean> {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const header = request.headers.get('authorization');
    const url = new URL(request.url);
    if (header === `Bearer ${secret}` || url.searchParams.get('secret') === secret) return true;
  }
  return isPlatformAdmin();
}

const DAY = 86_400_000;
const WARN_BEFORE = 3 * DAY;
const ENDED_WITHIN = 3 * DAY;

interface Org { id: string; name: string; trial_ends_at: string }
interface CardOrg extends Org {
  plan: string;
  subscription_cancel_at_period_end?: boolean | null;
  /** 'year' when they picked yearly billing (mirrored from Stripe). */
  billing_interval?: string | null;
}
interface AdminRow {
  user_id: string;
  users: { email: string | null; full_name: string | null } | { email: string | null; full_name: string | null }[] | null;
}

export async function GET(request: Request) {
  if (!(await authorize(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const dryRun = new URL(request.url).searchParams.get('dry') === '1';

  try {
    const admin = createAdminClient();
    const now = Date.now();
    const { data: orgs, error } = await admin
      .from('organizations')
      .select('id, name, trial_ends_at')
      .eq('plan', 'trial')
      .eq('status', 'active')
      .gte('trial_ends_at', new Date(now - ENDED_WITHIN).toISOString())
      .lte('trial_ends_at', new Date(now + WARN_BEFORE).toISOString());
    if (error) throw error;

    const plans = await getPlans();
    let emailed = 0;
    const errors: string[] = [];
    const preview: Record<string, unknown>[] = [];

    /** One email per admin not yet sent this kind: claimed in lifecycle_emails first, released if the send fails. */
    const sendToAdmins = async (
      org: Org,
      kind: string,
      adminRows: AdminRow[],
      already: Set<string>,
      build: (to: string, fullName: string | null) => TrialEmailInput,
    ) => {
      for (const r of adminRows) {
        const user = Array.isArray(r.users) ? r.users[0] : r.users;
        if (!user?.email || already.has(r.user_id)) continue;
        const input = build(user.email, user.full_name);
        if (dryRun) {
          preview.push({ ...input, kind });
          continue;
        }
        const { error: claimErr } = await admin.from('lifecycle_emails').insert({ organization_id: org.id, user_id: r.user_id, kind });
        if (claimErr) {
          // 23505 = another run got there first; anything else, don't risk a duplicate.
          if (claimErr.code !== '23505') errors.push(`${user.email} (${org.name}): not sent — ${claimErr.message}`);
          continue;
        }
        if (await sendTrialEmail(input)) {
          emailed++;
        } else {
          errors.push(`${user.email} (${org.name}): send failed (${kind}), will retry tomorrow`);
          await admin.from('lifecycle_emails').delete().eq('organization_id', org.id).eq('user_id', r.user_id).eq('kind', kind);
        }
      }
    };

    for (const org of (orgs ?? []) as Org[]) {
      const stage = Date.parse(org.trial_ends_at) > now ? 'ending' : 'ended';
      const kind = stage === 'ending' ? 'trial_ending' : 'trial_ended';

      const [admins, sent, v, d] = await Promise.all([
        admin.from('memberships').select('user_id, users:user_id (email, full_name)').eq('organization_id', org.id).eq('role', 'admin'),
        admin.from('lifecycle_emails').select('user_id').eq('organization_id', org.id).eq('kind', kind),
        admin.from('vehicles').select('id', { count: 'exact', head: true }).eq('organization_id', org.id),
        admin.from('drivers').select('id', { count: 'exact', head: true }).eq('organization_id', org.id),
      ]);
      if (admins.error) throw admins.error;
      if (sent.error) throw sent.error; // can't tell who already got it: send nothing
      const already = new Set(((sent.data ?? []) as { user_id: string }[]).map((r) => r.user_id));
      const vehicles = v.count ?? 0;
      const drivers = d.count ?? 0;
      const planDef = plans.length ? getPlanDef(plans, requiredPlanFor(plans, drivers, vehicles)) : undefined;
      const plan = planDef
        ? { name: planDef.name, price: `${planDef.priceLabel}${planDef.priceUnit ? ` ${planDef.priceUnit}` : ''}`, custom: planDef.isCustom }
        : null;

      await sendToAdmins(org, kind, (admins.data ?? []) as unknown as AdminRow[], already, (to, fullName) => ({
        to, fullName, fleetName: org.name, stage, endsAt: org.trial_ends_at, vehicles, drivers, plan,
      }));
    }

    // Card free periods ending soon: the heads-up before the first charge.
    const cardOrgs = await readCardFreePeriodsEnding(admin, now);
    for (const org of cardOrgs) {
      if (org.subscription_cancel_at_period_end) continue; // cancelled: no charge coming
      const kind = 'trial_charge_reminder';
      const [admins, sent, v, d] = await Promise.all([
        admin.from('memberships').select('user_id, users:user_id (email, full_name)').eq('organization_id', org.id).eq('role', 'admin'),
        admin.from('lifecycle_emails').select('user_id').eq('organization_id', org.id).eq('kind', kind),
        admin.from('vehicles').select('id', { count: 'exact', head: true }).eq('organization_id', org.id),
        admin.from('drivers').select('id', { count: 'exact', head: true }).eq('organization_id', org.id),
      ]);
      if (admins.error) throw admins.error;
      if (sent.error) throw sent.error;
      const already = new Set(((sent.data ?? []) as { user_id: string }[]).map((r) => r.user_id));
      const vehicles = v.count ?? 0;
      const drivers = d.count ?? 0;
      const planDef = getPlanDef(plans, org.plan);
      // The first charge is for a month — or a whole year when they chose yearly.
      const yearly = org.billing_interval === 'year' && planDef ? annualPriceFor(planDef, vehicles) : null;
      const monthly = planDef && !planDef.isCustom ? monthlyPriceFor(planDef, vehicles) : null;
      const amount = (n: number) => `€${Number.isInteger(n) ? n : n.toFixed(2)}`;
      const plan = planDef
        ? {
            name: planDef.name,
            price:
              yearly != null
                ? `${amount(yearly)} a year`
                : monthly != null
                  ? `${amount(monthly)} a month`
                  : `${planDef.priceLabel}${planDef.priceUnit ? ` ${planDef.priceUnit}` : ''}`,
            custom: planDef.isCustom,
          }
        : null;
      const cardOnFile = dryRun ? null : await getCardOnFile(org.id);
      const card = cardOnFile ? `${cardOnFile.brand} ending ${cardOnFile.last4}` : null;
      await sendToAdmins(org, kind, (admins.data ?? []) as unknown as AdminRow[], already, (to, fullName) => ({
        to, fullName, fleetName: org.name, stage: 'charging', endsAt: org.trial_ends_at, vehicles, drivers, plan, card,
      }));
    }

    const ok = errors.length === 0;
    if (!ok) console.error('trial-ending cron errors:', errors);
    return NextResponse.json(
      { ok, fleets: (orgs ?? []).length, cardFleets: cardOrgs.length, emailed, dryRun, preview: dryRun ? preview : undefined, errors },
      { status: ok ? 200 : 500 },
    );
  } catch (error) {
    console.error('trial-ending cron failed:', error);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}

/**
 * Fleets whose card free period (Stripe subscription 'trialing') ends within
 * the warning window. Falls back to a read without the cancel flag and the
 * billing interval if migrations 20261210_card_up_front.sql /
 * 20261210_annual_billing.sql aren't applied yet.
 */
async function readCardFreePeriodsEnding(admin: ReturnType<typeof createAdminClient>, now: number): Promise<CardOrg[]> {
  const query = (cols: string) =>
    admin
      .from('organizations')
      .select(cols)
      .eq('subscription_status', 'trialing')
      .eq('status', 'active')
      .neq('plan', 'trial')
      .gt('trial_ends_at', new Date(now).toISOString())
      .lte('trial_ends_at', new Date(now + WARN_BEFORE).toISOString());
  const full = await query('id, name, plan, trial_ends_at, subscription_cancel_at_period_end, billing_interval');
  if (!full.error) return (full.data ?? []) as unknown as CardOrg[];
  if (full.error.code !== '42703') throw full.error;
  const basic = await query('id, name, plan, trial_ends_at');
  if (basic.error) throw basic.error;
  return (basic.data ?? []) as unknown as CardOrg[];
}
