// =============================================================================
// STRIPE — ROVORA GPS TRACKER CHARGES (server only)
// =============================================================================
// Trackers on Rovora's own GPS server (gps_devices.provider = 'rovora') are
// INCLUDED with the vehicles by default: ROVORA_GPS_PRICE_EUR is unset or 0,
// so nothing here bills anything and any old tracker line is taken off.
//
// Only if ROVORA_GPS_PRICE_EUR is set does each tracker cost that much a month.
// In Stripe that's one more subscription item, on a product with the FIXED id
// `rovora_gps_trackers`, whose quantity is the fleet's tracker count — the same
// pattern as the extra-vehicles add-on (lib/billing/vehicle-billing.ts).
//
// syncGpsTrackerBilling() is idempotent. It runs after a tracker is added or
// removed, after checkout and on every subscription change (webhook). A fleet
// without a live subscription (e.g. still in its free first month) isn't
// charged; the item is added when it subscribes. Changes are prorated.
// Trackers from a fleet's OWN GPS company (Wialon, flespi…) are never charged.
//
// Yearly subscriptions: Stripe bills every line of a subscription on the same
// interval, so a yearly fleet's trackers are on a yearly price — twelve months
// at the monthly price, 20% off like the plans and extra vehicles (brief
// 08 Dec 2026). They follow the extra-vehicle yearly rules:
// a tracker added mid-year is charged straight away for the rest of the year,
// one removed stays billed until renewal, and the billing-renewals cron sets
// the exact count just before the year renews.
// =============================================================================

import type Stripe from 'stripe';
import { createAdminClient } from '@/lib/supabase/server';
import { hostedGpsConfig } from '@/lib/gps/hosted/config';
import type { BillingInterval } from './plans';
import { getStripe, isStripeEnabled } from './stripe';
import { GPS_TRACKER_PRODUCT_ID, isGpsTrackerItem } from './subscription-items';
import { applyYearlyAddOn, subscriptionInterval } from './vehicle-billing';

export { GPS_TRACKER_PRODUCT_ID, isGpsTrackerItem };

const CURRENCY = 'eur';
const BILLED_STATUSES = new Set(['active', 'trialing', 'past_due']);
/** Yearly discount on a tracker price, the same 20% as plans and extra vehicles. */
const ANNUAL_TRACKER_DISCOUNT = 0.2;

/** Monthly price per tracker in EUR, or null when Rovora GPS isn't set up / trackers are included. */
export function gpsTrackerPriceEur(): number | null {
  const cfg = hostedGpsConfig();
  return cfg && cfg.priceEur > 0 ? cfg.priceEur : null;
}

/** Yearly price per tracker in EUR — twelve months, 20% off — or null. */
export function annualGpsTrackerPriceEur(): number | null {
  const monthly = gpsTrackerPriceEur();
  return monthly ? Math.round(monthly * 12 * (1 - ANNUAL_TRACKER_DISCOUNT) * 100) / 100 : null;
}

/** Price per tracker in EUR on `interval` billing, or null. */
export function gpsTrackerPriceFor(interval: BillingInterval): number | null {
  return interval === 'year' ? annualGpsTrackerPriceEur() : gpsTrackerPriceEur();
}

export async function countHostedTrackers(orgId: string): Promise<number> {
  const admin = createAdminClient();
  const { count, error } = await admin
    .from('gps_devices')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', orgId)
    .eq('provider', 'rovora');
  return error ? 0 : (count ?? 0);
}

/**
 * The Stripe Price for one tracker, billed every `interval` (creates the
 * product / a new price when the amount changed). The monthly price stays the
 * product's default.
 */
export async function ensureGpsTrackerPrice(
  stripe: Stripe,
  interval: BillingInterval = 'month'
): Promise<string | null> {
  const eur = gpsTrackerPriceFor(interval);
  if (!eur) return null;
  const cents = Math.round(eur * 100);
  const name = 'Rovora GPS — trackers';

  let product: Stripe.Product;
  try {
    product = await stripe.products.retrieve(GPS_TRACKER_PRODUCT_ID);
    if (product.name !== name || !product.active) {
      product = await stripe.products.update(GPS_TRACKER_PRODUCT_ID, { name, active: true });
    }
  } catch (e) {
    if ((e as { code?: string }).code !== 'resource_missing') throw e;
    product = await stripe.products.create({
      id: GPS_TRACKER_PRODUCT_ID,
      name,
      metadata: { kind: 'gps_trackers' },
    });
  }

  const dp = product.default_price;
  const defaultId = typeof dp === 'string' ? dp : dp?.id ?? null;
  const prices = await stripe.prices.list({ product: GPS_TRACKER_PRODUCT_ID, active: true, limit: 100 });
  const matches = (p: Stripe.Price) =>
    p.currency === CURRENCY &&
    p.unit_amount === cents &&
    p.recurring?.interval === interval &&
    (p.recurring?.interval_count ?? 1) === 1;
  const price =
    prices.data.find((p) => p.id === defaultId && matches(p)) ??
    prices.data.find(matches) ??
    (await stripe.prices.create({
      product: GPS_TRACKER_PRODUCT_ID,
      currency: CURRENCY,
      unit_amount: cents,
      recurring: { interval },
      metadata: { kind: 'gps_trackers', interval },
    }));
  if (interval === 'month' && price.id !== defaultId) {
    await stripe.products.update(GPS_TRACKER_PRODUCT_ID, { default_price: price.id });
  }
  return price.id;
}

/**
 * Make the subscription's tracker item match the fleet's tracker count. `now`
 * is the moment a yearly renewal window is judged from — the real time, except
 * in the Stripe test-clock script (scripts/stripe-test-clock).
 */
export async function syncGpsTrackerBilling(orgId: string, opts: { now?: number } = {}): Promise<void> {
  if (!isStripeEnabled()) return;
  const admin = createAdminClient();
  const { data: org } = await admin
    .from('organizations')
    .select('stripe_subscription_id')
    .eq('id', orgId)
    .maybeSingle();
  const subId = org?.stripe_subscription_id as string | null | undefined;
  if (!subId) return;

  const stripe = getStripe();
  const sub = await stripe.subscriptions.retrieve(subId);
  if (!BILLED_STATUSES.has(sub.status)) return;

  const interval = subscriptionInterval(sub);
  const quantity = await countHostedTrackers(orgId);
  const priceId = quantity > 0 ? await ensureGpsTrackerPrice(stripe, interval) : null;
  const items = sub.items.data.filter(isGpsTrackerItem);

  if (interval === 'year') {
    // The current yearly price, else an older yearly one (a price edited
    // mid-year applies from renewal). Anything else doesn't belong here.
    const keep =
      (priceId ? items.find((it) => it.price.id === priceId) : undefined) ??
      items.find((it) => it.price.recurring?.interval === 'year');
    for (const it of items) {
      if (it !== keep) await stripe.subscriptionItems.del(it.id, { proration_behavior: 'create_prorations' });
    }
    await applyYearlyAddOn(stripe, sub, keep, priceId, quantity, opts.now ?? Date.now());
    return;
  }

  const keep = priceId ? items.find((it) => it.price.id === priceId) : undefined;
  for (const it of items) {
    if (it !== keep) await stripe.subscriptionItems.del(it.id, { proration_behavior: 'create_prorations' });
  }
  if (!priceId) return;
  if (keep) {
    if (keep.quantity !== quantity) {
      await stripe.subscriptionItems.update(keep.id, { quantity, proration_behavior: 'create_prorations' });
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

/** Fire-and-forget wrapper: billing never blocks adding or removing a tracker. */
export async function syncGpsTrackerBillingSafe(orgId: string): Promise<void> {
  try {
    await syncGpsTrackerBilling(orgId);
  } catch (e) {
    console.error(`GPS tracker billing sync failed for org ${orgId}:`, e);
  }
}
