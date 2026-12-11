// =============================================================================
// STRIPE — EXTRA-VEHICLE CHARGES (server only)
// =============================================================================
// Each plan covers `includedVehicles`; every vehicle beyond that costs
// `perVehiclePrice` a month. In Stripe that's a second subscription item on its
// own product per plan ("Pro — extra vehicles") whose quantity is the number of
// extra vehicles. The product gets a fixed id (rovora_extra_vehicles_<plan>) so
// it can be found again without storing anything in the DB.
//
// syncExtraVehicleBilling() reconciles that item with the fleet's vehicle count
// and current plan. It's idempotent and called after a vehicle is added or
// removed, after checkout, and on every subscription change from the webhook.
// Changes are prorated onto the next invoice.
//
// Yearly subscriptions use a yearly price on the same add-on product (every
// item on a subscription must bill on the same interval), so the interval is
// read from the subscription's base item. They also follow different rules
// (brief 08 Dec 2026: "Prorate annual additions for the remaining term. Apply
// vehicle reductions at renewal."):
//   - mid-year, an added vehicle is charged straight away for the rest of the
//     year; a removed one stays billed, so the item's quantity is "what the
//     fleet has paid for this year" and re-adding a car costs nothing;
//   - in the RENEWAL WINDOW (the last 36 hours of the year) the quantity is set
//     to exactly what the fleet runs, at today's price, with no proration — so
//     the renewal invoice bills next year correctly. The billing-renewals cron
//     job runs the sync for every yearly fleet inside that window.
// Rovora GPS trackers (./gps-billing) follow the same yearly rules through
// applyYearlyAddOn().
// =============================================================================

import type Stripe from 'stripe';
import { createAdminClient } from '@/lib/supabase/server';
import { annualPerVehiclePrice, getPlanDef, type BillingInterval, type PlanDef } from './plans';
import { getPlans } from './plans-data';
import { getStripe, isStripeEnabled } from './stripe';
import {
  EXTRA_VEHICLE_PRODUCT_PREFIX as EXTRA_PRODUCT_PREFIX,
  isExtraVehicleItem,
  itemProductId,
  planItem,
} from './subscription-items';

export { isExtraVehicleItem };

const CURRENCY = 'eur';
/** Subscription states where the fleet is still being billed. */
const BILLED_STATUSES = new Set(['active', 'trialing', 'past_due']);

/** How often a subscription bills, read from the plan's own line (never an add-on). */
export function subscriptionInterval(sub: Stripe.Subscription): BillingInterval {
  const base = planItem(sub) ?? sub.items.data[0];
  return base?.price.recurring?.interval === 'year' ? 'year' : 'month';
}

/**
 * When the current paid period ends (unix seconds), or null. Since Stripe API
 * 2025-03-31 the period lives on each subscription ITEM; older payloads keep
 * it on the subscription. Takes the latest item end.
 */
export function subscriptionPeriodEnd(sub: Stripe.Subscription): number | null {
  const itemEnds = (sub.items?.data ?? [])
    .map((it) => (it as unknown as { current_period_end?: number }).current_period_end)
    .filter((n): n is number => typeof n === 'number');
  const legacy = (sub as unknown as { current_period_end?: number }).current_period_end;
  const end = itemEnds.length ? Math.max(...itemEnds) : legacy;
  return typeof end === 'number' ? end : null;
}

/**
 * How close to renewal a yearly subscription must be before removed vehicles
 * come off the bill. Wider than the daily cron interval so every yearly fleet
 * gets at least one run inside it, even when the GitHub scheduler lags.
 */
export const RENEWAL_WINDOW_MS = 36 * 60 * 60 * 1000;

/** Is this subscription's period ending within the renewal window (or already past)? */
export function inRenewalWindow(sub: Stripe.Subscription, now = Date.now()): boolean {
  const end = subscriptionPeriodEnd(sub);
  return end != null && end * 1000 - now <= RENEWAL_WINDOW_MS;
}

/** Vehicles the fleet pays extra for on this plan. */
export function extraVehicleCount(plan: PlanDef, vehicles: number): number {
  if (plan.isCustom || plan.includedVehicles == null) return 0;
  if (!plan.perVehiclePrice || plan.perVehiclePrice <= 0) return 0;
  return Math.max(0, vehicles - plan.includedVehicles);
}

/**
 * The Stripe Price for one extra vehicle on `plan`, billed every `interval`,
 * creating the add-on product / a new price when the plan's per-vehicle price
 * changed. The monthly price stays the product's default. null when the plan
 * has no per-vehicle charge.
 */
export async function ensureExtraVehiclePrice(
  stripe: Stripe,
  plan: PlanDef,
  interval: BillingInterval = 'month'
): Promise<string | null> {
  if (plan.isCustom || plan.includedVehicles == null) return null;
  if (!plan.perVehiclePrice || plan.perVehiclePrice <= 0) return null;
  const amount = interval === 'year' ? annualPerVehiclePrice(plan) : plan.perVehiclePrice;
  if (!amount || amount <= 0) return null;
  const cents = Math.round(amount * 100);
  const productId = `${EXTRA_PRODUCT_PREFIX}${plan.id}`;
  const name = `${plan.name} — extra vehicles`;

  let product: Stripe.Product;
  try {
    product = await stripe.products.retrieve(productId);
    if (product.name !== name || !product.active) {
      product = await stripe.products.update(productId, { name, active: true });
    }
  } catch (e) {
    if ((e as { code?: string }).code !== 'resource_missing') throw e;
    product = await stripe.products.create({
      id: productId,
      name,
      metadata: { plan: plan.id, kind: 'extra_vehicles' },
    });
  }

  const dp = product.default_price;
  const defaultId = typeof dp === 'string' ? dp : dp?.id ?? null;
  const prices = await stripe.prices.list({ product: productId, active: true, limit: 100 });
  const matches = (p: Stripe.Price) =>
    p.currency === CURRENCY &&
    p.unit_amount === cents &&
    p.recurring?.interval === interval &&
    (p.recurring?.interval_count ?? 1) === 1;
  const price =
    prices.data.find((p) => p.id === defaultId && matches(p)) ??
    prices.data.find(matches) ??
    (await stripe.prices.create({
      product: productId,
      currency: CURRENCY,
      unit_amount: cents,
      recurring: { interval },
      metadata: { plan: plan.id, kind: 'extra_vehicles', interval },
    }));
  if (interval === 'month' && price.id !== defaultId) {
    await stripe.products.update(productId, { default_price: price.id });
  }
  return price.id;
}

/** How many vehicles the fleet has (every status counts, same as the plan cap). */
export async function countFleetVehicles(orgId: string): Promise<number> {
  const admin = createAdminClient();
  const { count } = await admin
    .from('vehicles')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', orgId);
  return count ?? 0;
}

/**
 * Make the subscription's extra-vehicles item match the fleet right now.
 * `planKey` overrides the org's stored plan (used mid plan-change). `now` is
 * the moment the renewal window is judged from — the real time, except in the
 * Stripe test-clock script (scripts/stripe-test-clock), where Stripe's clock
 * has been moved forward.
 * No-op without Stripe, a live subscription, or a known plan. Throws on Stripe
 * errors — callers that must not fail (vehicle add/remove) wrap it.
 */
export async function syncExtraVehicleBilling(
  orgId: string,
  opts: { planKey?: string; now?: number } = {}
): Promise<void> {
  if (!isStripeEnabled()) return;
  const admin = createAdminClient();
  const { data: org } = await admin
    .from('organizations')
    .select('plan, stripe_subscription_id')
    .eq('id', orgId)
    .maybeSingle();
  const subId = org?.stripe_subscription_id as string | null | undefined;
  if (!subId) return;

  const plan = getPlanDef(await getPlans(), opts.planKey ?? (org?.plan as string));
  if (!plan) return;

  const stripe = getStripe();
  const sub = await stripe.subscriptions.retrieve(subId);
  if (!BILLED_STATUSES.has(sub.status)) return;

  await reconcileExtraVehicleItem(stripe, sub, plan, await countFleetVehicles(orgId), opts.now);
}

/** The Stripe half of the sync: fix the add-on item on `sub` for `vehicles` cars on `plan`. */
export async function reconcileExtraVehicleItem(
  stripe: Stripe,
  sub: Stripe.Subscription,
  plan: PlanDef,
  vehicles: number,
  now = Date.now()
): Promise<void> {
  if (subscriptionInterval(sub) === 'year') {
    await reconcileYearlyExtraVehicleItem(stripe, sub, plan, vehicles, now);
    return;
  }
  const subId = sub.id;
  const quantity = extraVehicleCount(plan, vehicles);
  const priceId = quantity > 0 ? await ensureExtraVehiclePrice(stripe, plan, 'month') : null;
  const extras = sub.items.data.filter(isExtraVehicleItem);
  const keep = priceId ? extras.find((it) => it.price.id === priceId) : undefined;

  // Drop add-on items for another plan / an old price, or when none are owed.
  for (const it of extras) {
    if (it !== keep) {
      await stripe.subscriptionItems.del(it.id, { proration_behavior: 'create_prorations' });
    }
  }
  if (!priceId) return;
  if (keep) {
    if (keep.quantity !== quantity) {
      await stripe.subscriptionItems.update(keep.id, {
        quantity,
        proration_behavior: 'create_prorations',
      });
    }
  } else {
    await stripe.subscriptionItems.create({
      subscription: subId,
      price: priceId,
      quantity,
      proration_behavior: 'create_prorations',
    });
  }
}

/**
 * Yearly rules (see the header):
 *   mid-year        → more vehicles: raise the quantity and invoice the rest of
 *                     the year now. Fewer: leave it; they're paid up to renewal.
 *   renewal window  → set the quantity to exactly what's owed, at the current
 *                     price, with no proration; the renewal bills next year.
 */
async function reconcileYearlyExtraVehicleItem(
  stripe: Stripe,
  sub: Stripe.Subscription,
  plan: PlanDef,
  vehicles: number,
  now: number
): Promise<void> {
  const want = extraVehicleCount(plan, vehicles);
  const priceId = want > 0 ? await ensureExtraVehiclePrice(stripe, plan, 'year') : null;
  const extras = sub.items.data.filter(isExtraVehicleItem);

  // This plan's item: the current yearly price, else an older yearly price on
  // the same add-on product (a price edited mid-year applies from renewal).
  const ownProduct = `${EXTRA_PRODUCT_PREFIX}${plan.id}`;
  const keep =
    (priceId ? extras.find((it) => it.price.id === priceId) : undefined) ??
    extras.find((it) => itemProductId(it) === ownProduct && it.price.recurring?.interval === 'year');

  // Items for another plan or interval (e.g. a plan changed by hand in Stripe)
  // don't belong here; their unused time is credited.
  for (const it of extras) {
    if (it !== keep) {
      await stripe.subscriptionItems.del(it.id, { proration_behavior: 'create_prorations' });
    }
  }

  await applyYearlyAddOn(stripe, sub, keep, priceId, want, now);
}

/**
 * The yearly rules for ONE add-on line (extra vehicles, Rovora GPS trackers),
 * once any line of that add-on that doesn't belong has been removed:
 *   mid-year        → only ever grow, invoicing the rest of the year now; fewer
 *                     than paid for → leave it, they're paid up to renewal;
 *   renewal window  → exactly `want` at `priceId`, with no proration, so the
 *                     renewal bills next year for what the fleet runs;
 *   free period     → the same: nothing has been paid yet, so the first
 *                     yearly charge simply counts what the fleet runs then.
 * `keep` is the add-on's current line, if any; `priceId` its current yearly
 * price, or null when nothing is owed.
 */
export async function applyYearlyAddOn(
  stripe: Stripe,
  sub: Stripe.Subscription,
  keep: Stripe.SubscriptionItem | undefined,
  priceId: string | null,
  want: number,
  now: number
): Promise<void> {
  if (sub.status === 'trialing' || inRenewalWindow(sub, now)) {
    // Nothing is credited or charged for the hours (or free days) left.
    if (!keep) {
      if (priceId && want > 0) {
        await stripe.subscriptionItems.create({
          subscription: sub.id,
          price: priceId,
          quantity: want,
          proration_behavior: 'none',
        });
      }
    } else if (!priceId || want <= 0) {
      await stripe.subscriptionItems.del(keep.id, { proration_behavior: 'none' });
    } else if (keep.price.id !== priceId || keep.quantity !== want) {
      await stripe.subscriptionItems.update(keep.id, {
        price: priceId,
        quantity: want,
        proration_behavior: 'none',
      });
    }
    return;
  }

  if (!priceId || want <= 0) return;
  if (!keep) {
    await stripe.subscriptionItems.create({
      subscription: sub.id,
      price: priceId,
      quantity: want,
      proration_behavior: 'always_invoice',
    });
  } else if (want > (keep.quantity ?? 0)) {
    await stripe.subscriptionItems.update(keep.id, {
      quantity: want,
      proration_behavior: 'always_invoice',
    });
  }
}

/** Fire-and-forget wrapper for vehicle add/remove: billing never blocks fleet work. */
export async function syncExtraVehicleBillingSafe(orgId: string): Promise<void> {
  try {
    await syncExtraVehicleBilling(orgId);
  } catch (e) {
    console.error(`extra-vehicle billing sync failed for org ${orgId}:`, e);
  }
}
