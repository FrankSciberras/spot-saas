// =============================================================================
// BILLING — FLEET BILLING STATUS (server only)
// =============================================================================
// Resolves a fleet's live trial/plan/usage status from the database. This is
// the SERVER half of the billing layer — it imports the Supabase server client
// (which depends on next/headers), so it must never be pulled into a client
// bundle. The client-safe catalogue, types and pure helpers live in ./plans.
// =============================================================================

import { cache } from 'react';
import { createClient } from '@/lib/supabase/server';
import {
  type BillingInterval,
  type Plan,
  type PaidPlan,
  type FleetBilling,
  TRIAL_PLAN,
  getPlanDef,
  planRank,
  requiredPlanFor,
} from './plans';
import { getPlans } from './plans-data';

export type CapacityCheck =
  | { ok: true }
  | { ok: false; message: string; current: number; cap: number; requiredPlan: PaidPlan };

/**
 * May this fleet add ONE more driver / vehicle under its current plan?
 *
 * Enforced at create time so a fleet can never slip over its cap by accident
 * (which used to lock the whole dashboard). Trials and unknown plan keys are
 * not capped here — the trial gate and the plan picker handle those.
 */
export async function checkCapacityToAdd(
  organizationId: string,
  kind: 'drivers' | 'vehicles'
): Promise<CapacityCheck> {
  const [plans, billing] = await Promise.all([getPlans(), getFleetBilling(organizationId)]);
  if (billing.onTrial) return { ok: true };

  const planDef = getPlanDef(plans, billing.plan);
  if (!planDef) return { ok: true };

  const cap = kind === 'drivers' ? planDef.maxDrivers : planDef.maxVehicles;
  const current = kind === 'drivers' ? billing.drivers : billing.vehicles;
  if (cap === null || current + 1 <= cap) return { ok: true };

  const requiredPlan = requiredPlanFor(
    plans,
    kind === 'drivers' ? current + 1 : billing.drivers,
    kind === 'vehicles' ? current + 1 : billing.vehicles
  );
  const requiredName = getPlanDef(plans, requiredPlan)?.name ?? requiredPlan;
  const noun = kind === 'drivers' ? 'driver' : 'vehicle';
  return {
    ok: false,
    current,
    cap,
    requiredPlan,
    message: `Your ${planDef.name} plan includes up to ${cap} ${noun}${cap === 1 ? '' : 's'} and you already have ${current}. Upgrade to the ${requiredName} plan to add more.`,
  };
}

function daysBetween(future: Date, now: Date): number {
  const ms = future.getTime() - now.getTime();
  if (ms <= 0) return 0;
  return Math.ceil(ms / (1000 * 60 * 60 * 24));
}

/**
 * Resolve the billing/trial status for a fleet. Cached per-request so the layout
 * gate and the trial banner share a single round-trip.
 */
export const getFleetBilling = cache(async (organizationId: string): Promise<FleetBilling> => {
  const supabase = await createClient();

  const [plans, org, driversCount, vehiclesCount] = await Promise.all([
    getPlans(),
    readOrgBillingRow(supabase, organizationId),
    supabase
      .from('drivers')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', organizationId)
      // Archived drivers keep their history but don't use up a plan seat.
      .is('archived_at', null),
    supabase
      .from('vehicles')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', organizationId),
  ]);

  const plan = (org?.plan as Plan) ?? 'trial';
  const status = (org?.status as string) ?? 'active';
  const trialEndsAt = (org?.trial_ends_at as string | null) ?? null;
  const drivers = driversCount.count ?? 0;
  const vehicles = vehiclesCount.count ?? 0;

  const now = new Date();
  const onTrial = plan === TRIAL_PLAN;
  // A trial ends at trial_ends_at. A trial with NO end date is treated as
  // already expired — a trial must always resolve to "pick a plan", never grant
  // open-ended free access.
  const trialExpired = onTrial && (trialEndsAt === null || now > new Date(trialEndsAt));
  const trialDaysLeft = onTrial && trialEndsAt ? daysBetween(new Date(trialEndsAt), now) : 0;

  const requiredPlan: PaidPlan = requiredPlanFor(plans, drivers, vehicles);
  // Only enforce the over-limit lock when the current plan is a known catalogue
  // plan; an unknown/unpublished key can't be ranked, so don't falsely lock a
  // paying fleet out of its dashboard.
  const planKnown = plans.some((p) => p.id === plan);
  const overLimit = !onTrial && planKnown && planRank(plans, plan) < planRank(plans, requiredPlan);

  const suspended = status === 'suspended' || status === 'cancelled';
  // Signed up while a card was required and hasn't added one yet (no Stripe
  // subscription → still on the trial plan): the dashboard waits for the card.
  const needsCard = onTrial && org?.card_required === true;
  // Card on file, free period running: a Stripe subscription in 'trialing'.
  // The webhook keeps trial_ends_at in step with Stripe's trial end.
  const freeUntil = !onTrial && org?.subscription_status === 'trialing' ? trialEndsAt : null;
  const freeDaysLeft = freeUntil ? daysBetween(new Date(freeUntil), now) : 0;
  // Outgrowing the plan does NOT lock the dashboard any more: that trapped
  // operators on /billing with no way to remove the extra vehicle. Instead the
  // create endpoints refuse additions over the cap (checkCapacityToAdd) and the
  // dashboard shows an upgrade banner while `overLimit` is true. Only an
  // expired trial, a missing card or a platform-admin suspension locks the fleet out.
  const locked = trialExpired || needsCard || suspended;

  return {
    plan,
    status,
    trialEndsAt,
    trialDaysLeft,
    onTrial,
    trialExpired,
    needsCard,
    freeUntil,
    freeDaysLeft,
    cancelling: org?.subscription_cancel_at_period_end === true,
    drivers,
    vehicles,
    requiredPlan,
    overLimit,
    locked,
  };
});

/**
 * How the fleet's subscription bills, as last mirrored from Stripe. (Whether
 * they cancelled is FleetBilling.cancelling.)
 */
export interface BillingTerms {
  interval: BillingInterval;
  /** End of the paid period (the renewal date), ISO, or null. */
  periodEnd: string | null;
  /** A live Stripe subscription exists, so plan changes are made in place and charged at once. */
  hasSubscription: boolean;
}

const LIVE_SUBSCRIPTION = ['active', 'trialing', 'past_due'];

/**
 * Read the fleet's billing terms. Kept apart from getFleetBilling (which gates
 * the dashboard) so a database without the annual-billing migration still
 * works: the newer column is read best-effort and defaults to monthly.
 */
export const getBillingTerms = cache(async (organizationId: string): Promise<BillingTerms> => {
  const supabase = await createClient();
  const base = 'current_period_end, stripe_subscription_id, subscription_status';
  const full = await supabase
    .from('organizations')
    .select(`${base}, billing_interval`)
    .eq('id', organizationId)
    .maybeSingle();
  const row = (
    full.error
      ? (await supabase.from('organizations').select(base).eq('id', organizationId).maybeSingle()).data
      : full.data
  ) as Record<string, unknown> | null;

  return {
    interval: row?.billing_interval === 'year' ? 'year' : 'month',
    periodEnd: (row?.current_period_end as string | null | undefined) ?? null,
    hasSubscription:
      !!row?.stripe_subscription_id && LIVE_SUBSCRIPTION.includes((row?.subscription_status as string | null) ?? ''),
  };
});

interface OrgBillingRow {
  plan: string | null;
  status: string | null;
  trial_ends_at: string | null;
  subscription_status: string | null;
  card_required?: boolean | null;
  subscription_cancel_at_period_end?: boolean | null;
}

/**
 * The org's billing columns. The card-up-front columns come from migration
 * 20261210_card_up_front.sql; until it's applied the read falls back to the
 * older columns (and the fleet behaves as before) rather than failing — a
 * failed read here would lock every fleet out.
 */
async function readOrgBillingRow(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string
): Promise<OrgBillingRow | null> {
  const base = 'plan, status, trial_ends_at, subscription_status';
  const full = await supabase
    .from('organizations')
    .select(`${base}, card_required, subscription_cancel_at_period_end`)
    .eq('id', organizationId)
    .single();
  if (!full.error) return full.data as OrgBillingRow;
  if (full.error.code !== '42703') return null; // not a missing column — same as before
  const { data } = await supabase.from('organizations').select(base).eq('id', organizationId).single();
  return (data as OrgBillingRow | null) ?? null;
}
