// =============================================================================
// STRIPE CHECKOUT HELPERS (server only)
// =============================================================================
// Shared by the in-app billing screen (activatePlanAction) and onboarding
// (completeOnboardingAction): turn a chosen paid plan into a Stripe Checkout
// Session URL the browser is redirected to. The plan only becomes active once
// Stripe fires checkout.session.completed → app/api/stripe/webhook.
//
// Uses the service-role admin client so it can read/write the org's billing
// columns regardless of RLS. Server-only — never import from a client bundle.
//
// Plans can be bought monthly or yearly. Yearly prices live on the same Stripe
// products as the monthly ones (the monthly price stays the product default),
// so the webhook maps either back to the plan by product.
// =============================================================================

import type Stripe from 'stripe';
import { createAdminClient } from '@/lib/supabase/server';
import { offersAnnual, planRank, type BillingInterval, type PlanDef } from './plans';
import { getPlans } from './plans-data';
import { getStripe, appBaseUrl } from './stripe';
import { recordSubscriptionBilling } from './subscription-mirror';
import {
  countFleetVehicles,
  ensureExtraVehiclePrice,
  extraVehicleCount,
  isExtraVehicleItem,
  subscriptionInterval,
  syncExtraVehicleBilling,
} from './vehicle-billing';
import { countHostedTrackers, ensureGpsTrackerPrice, isGpsTrackerItem } from './gps-billing';
import { recordBillingEvent, requestDevice } from './billing-events';

interface CheckoutOk {
  url: string;
}
interface CheckoutErr {
  error: string;
}

const CURRENCY = 'eur';

/** Shown to the customer when Stripe refuses a request; the real reason is logged. */
const CHECKOUT_FAILED = 'Could not start checkout. Please try again or contact support.';

/** Our own product for a plan, created when the connected one isn't reachable. */
const PLAN_PRODUCT_PREFIX = 'rovora_plan_';

/**
 * Stripe's "No such customer / product / price". Almost always an id saved
 * under a different Stripe key — e.g. test-mode ids after switching to the
 * live secret key — rather than something the customer did.
 */
function isMissing(e: unknown): boolean {
  return (e as { code?: string } | null)?.code === 'resource_missing';
}

/** Stripe error → one log line (type · code · message). */
function describe(e: unknown): string {
  const err = e as { type?: string; code?: string; message?: string } | null;
  return [err?.type, err?.code, err?.message].filter(Boolean).join(' · ') || String(e);
}

/** Is this Stripe price the `cents` amount the plan advertises, billed every `interval`? */
function matchesPlan(p: Stripe.Price, cents: number, interval: BillingInterval = 'month'): boolean {
  return (
    p.active &&
    p.currency === CURRENCY &&
    p.unit_amount === cents &&
    p.recurring?.interval === interval &&
    (p.recurring?.interval_count ?? 1) === 1
  );
}

/** A Stripe-shaped "not found", so a missing connection takes the same fallback path. */
function missingError(message: string): Error {
  return Object.assign(new Error(message), { code: 'resource_missing' });
}

/**
 * Keep the connected Stripe product in step with the plan as edited in /admin:
 * the price the site shows is the price checkout charges, and the product name
 * on the Stripe checkout page matches the plan name. A changed price gets a new
 * Stripe Price (prices are immutable) which becomes the product's default;
 * existing subscribers stay on whatever price they signed up at.
 */
async function syncProductPrice(
  stripe: Stripe,
  productId: string,
  plan: PlanDef
): Promise<string | null> {
  const cents = Math.round(plan.priceAmount * 100);
  const product = await stripe.products.retrieve(productId, { expand: ['default_price'] });
  const dp = product.default_price;
  const current = dp && typeof dp !== 'string' ? dp : null;

  if (product.name !== plan.name) {
    await stripe.products.update(productId, { name: plan.name });
  }
  if (cents <= 0) return current?.id ?? (typeof dp === 'string' ? dp : null);
  if (current && matchesPlan(current, cents)) return current.id;

  const existing = await stripe.prices.list({ product: productId, active: true, limit: 100 });
  const price =
    existing.data.find((p) => matchesPlan(p, cents)) ??
    (await stripe.prices.create({
      product: productId,
      currency: CURRENCY,
      unit_amount: cents,
      recurring: { interval: 'month' },
      metadata: { plan: plan.id },
    }));
  await stripe.products.update(productId, { default_price: price.id });
  return price.id;
}

/**
 * Our own Stripe product for a plan (fixed id, like the extra-vehicles add-on),
 * created if needed and saved on the plan — the webhook maps payments back to
 * plans by this product id. Used when the connected product doesn't exist for
 * the current key (e.g. a test-mode product after switching to live).
 */
async function ensurePlanProduct(stripe: Stripe, plan: PlanDef, clearPrice: boolean): Promise<string> {
  const id = `${PLAN_PRODUCT_PREFIX}${plan.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  try {
    await stripe.products.retrieve(id);
  } catch (e) {
    if (!isMissing(e)) throw e;
    await stripe.products.create({ id, name: plan.name, metadata: { plan: plan.id } });
  }
  const { error } = await createAdminClient()
    .from('plans')
    .update({ stripe_product_id: id, ...(clearPrice ? { stripe_price_id: null } : {}) })
    .eq('key', plan.id);
  if (error) console.error(`could not save Stripe product ${id} on plan ${plan.id}:`, error.message);
  console.warn(`plan ${plan.id}: connected Stripe product isn't reachable with this key — now using ${id}`);
  return id;
}

/**
 * Resolve the recurring Stripe Price id to charge for a plan:
 *   1. an explicit `stripePriceId` (price_…) — the manual override, if it
 *      exists for this Stripe key.
 *   2. otherwise the connected `stripeProductId` (prod_…) — synced to the
 *      plan's price first, then its default price is used.
 *      (For convenience a `prod_…` value pasted into the price field also works.)
 *   3. if that product doesn't exist for this key, our own `rovora_plan_<key>`
 *      product, created and connected on the spot.
 * Returns the price id, or a { error } the caller can surface.
 * Yearly billing resolves separately — see resolveAnnualPriceId.
 */
async function resolvePriceId(
  stripe: Stripe,
  plan: PlanDef,
  interval: BillingInterval = 'month'
): Promise<string | CheckoutErr> {
  if (interval === 'year') return resolveAnnualPriceId(stripe, plan);
  const price = plan.stripePriceId?.trim();
  let staleExplicitPrice = false;
  if (price && price.startsWith('price_')) {
    try {
      const p = await stripe.prices.retrieve(price);
      if (p.active) return price;
    } catch (e) {
      if (!isMissing(e)) {
        console.error(`Stripe price check failed for plan ${plan.id}:`, describe(e));
        return { error: CHECKOUT_FAILED };
      }
    }
    // Gone or archived for this key — fall back to the product below.
    staleExplicitPrice = true;
  }

  const productId =
    plan.stripeProductId?.trim() || (price?.startsWith('prod_') ? price : null);

  if (productId || staleExplicitPrice) {
    let resolved: string | null = null;
    try {
      try {
        if (!productId) throw missingError('no product connected');
        resolved = await syncProductPrice(stripe, productId, plan);
      } catch (e) {
        if (!isMissing(e)) throw e;
        resolved = await syncProductPrice(stripe, await ensurePlanProduct(stripe, plan, staleExplicitPrice), plan);
      }
    } catch (e) {
      // Never charge an amount the customer wasn't shown.
      console.error(`Stripe price sync failed for plan ${plan.id}:`, describe(e));
      return { error: CHECKOUT_FAILED };
    }
    if (!resolved) {
      return { error: `${plan.name} has no default price set in Stripe.` };
    }
    return resolved;
  }

  return { error: `${plan.name} isn't connected to Stripe yet. Please contact support.` };
}

/**
 * The yearly Stripe Price on `productId` for the plan's `annualPriceAmount`,
 * created when the yearly amount changed (prices are immutable; existing
 * yearly subscribers keep the price they signed up at). The product's default
 * price stays the monthly one. Throws resource_missing if the product doesn't
 * exist for this Stripe key.
 */
async function syncAnnualPrice(stripe: Stripe, productId: string, plan: PlanDef): Promise<string> {
  const cents = Math.round((plan.annualPriceAmount ?? 0) * 100);
  const product = await stripe.products.retrieve(productId);
  if (product.name !== plan.name) {
    await stripe.products.update(productId, { name: plan.name });
  }
  const existing = await stripe.prices.list({ product: productId, active: true, limit: 100 });
  const price =
    existing.data.find((p) => matchesPlan(p, cents, 'year')) ??
    (await stripe.prices.create({
      product: productId,
      currency: CURRENCY,
      unit_amount: cents,
      recurring: { interval: 'year' },
      metadata: { plan: plan.id, interval: 'year' },
    }));
  return price.id;
}

/**
 * Resolve the yearly Stripe Price id to charge for a plan. It goes on the same
 * product as the monthly price:
 *   1. the connected `stripeProductId` (or a `prod_…` pasted in the price field),
 *   2. else the product behind an explicit monthly `stripePriceId`,
 *   3. else, if that product doesn't exist for this key, our own
 *      `rovora_plan_<key>` product, created and connected on the spot.
 * The explicit monthly price override is never charged on yearly billing.
 */
async function resolveAnnualPriceId(stripe: Stripe, plan: PlanDef): Promise<string | CheckoutErr> {
  if (!offersAnnual(plan)) {
    return { error: `${plan.name} isn't available with yearly billing. Please choose monthly or contact support.` };
  }
  const price = plan.stripePriceId?.trim() || null;
  let productId = plan.stripeProductId?.trim() || (price?.startsWith('prod_') ? price : null);
  if (!productId && !price) {
    return { error: `${plan.name} isn't connected to Stripe yet. Please contact support.` };
  }

  try {
    if (!productId && price?.startsWith('price_')) {
      try {
        const p = await stripe.prices.retrieve(price);
        productId = typeof p.product === 'string' ? p.product : p.product.id;
      } catch (e) {
        if (!isMissing(e)) throw e;
      }
    }
    try {
      if (!productId) throw missingError('no product connected');
      return await syncAnnualPrice(stripe, productId, plan);
    } catch (e) {
      if (!isMissing(e)) throw e;
      return await syncAnnualPrice(stripe, await ensurePlanProduct(stripe, plan, false), plan);
    }
  } catch (e) {
    // Never charge an amount the customer wasn't shown.
    console.error(`Stripe yearly price sync failed for plan ${plan.id}:`, describe(e));
    return { error: CHECKOUT_FAILED };
  }
}

/**
 * Ensure the org has a Stripe customer, creating + persisting one if missing —
 * or if the saved one doesn't exist for the current Stripe key (a customer
 * saved in test mode is unknown to the live key, and checkout would fail).
 * Returns the customer id.
 */
async function ensureCustomer(
  orgId: string,
  orgName: string | null,
  email: string | null
): Promise<string> {
  const admin = createAdminClient();
  const { data: org } = await admin
    .from('organizations')
    .select('stripe_customer_id, name')
    .eq('id', orgId)
    .single();

  const stripe = getStripe();
  const saved = org?.stripe_customer_id as string | null | undefined;
  if (saved) {
    try {
      const existing = await stripe.customers.retrieve(saved);
      if (!('deleted' in existing && existing.deleted)) return existing.id;
    } catch (e) {
      if (!isMissing(e)) throw e;
    }
    console.warn(`org ${orgId}: Stripe customer ${saved} not found with this key — creating a new one`);
  }

  const customer = await stripe.customers.create({
    name: org?.name ?? orgName ?? undefined,
    email: email ?? undefined,
    metadata: { organization_id: orgId },
  });

  await admin
    .from('organizations')
    .update({ stripe_customer_id: customer.id })
    .eq('id', orgId);

  return customer.id;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * The free days a fleet still has, as Stripe trial settings for its first
 * subscription — or null when it has none left (or isn't on the free period).
 * Stripe Checkout only takes an exact `trial_end` at least 48 hours ahead;
 * closer than that it's a whole number of days (`trial_period_days`, min 1),
 * which can run a few hours past our own end date. The webhook then copies
 * Stripe's real end back onto the fleet.
 */
async function remainingFreePeriod(
  orgId: string
): Promise<{ trial: { trial_end: number } | { trial_period_days: number }; endsLabel: string } | null> {
  const { data: org } = await createAdminClient()
    .from('organizations')
    .select('plan, trial_ends_at')
    .eq('id', orgId)
    .maybeSingle();
  if (org?.plan !== 'trial' || !org.trial_ends_at) return null;
  const end = Date.parse(org.trial_ends_at as string);
  const left = end - Date.now();
  if (!Number.isFinite(left) || left <= 0) return null;

  // A little over 48h so the request can't land just under Stripe's minimum.
  if (left > 48 * HOUR + 10 * 60_000) {
    // Free until the END of the last day (Malta time): cancelling any time on
    // that day is still free, and Stripe's page counts the full number of
    // days ("30 days free", not 29 because checkout opened a minute later).
    const until = endOfMaltaDay(end);
    return { trial: { trial_end: Math.floor(until / 1000) }, endsLabel: fmtDay(until) };
  }
  const days = Math.max(1, Math.round(left / DAY));
  return { trial: { trial_period_days: days }, endsLabel: fmtDay(Date.now() + days * DAY) };
}

/** 23:59:59 Malta time on the Malta calendar day of `ms`, as epoch ms. */
function endOfMaltaDay(ms: number): number {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Malta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
  const [y, m, d] = day.split('-').map(Number);
  const utc = Date.UTC(y, m - 1, d, 23, 59, 59);
  // Malta is UTC+1 (winter) or UTC+2 (summer): 23:59:59 UTC reads as 00:59 or 01:59 there.
  const hourThere = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Malta', hour: '2-digit', hourCycle: 'h23' }).format(utc)
  );
  return utc - ((hourThere - 23 + 24) % 24) * HOUR;
}

/** '12 January 2027', in Malta time (the business's own day). */
function fmtDay(ms: number): string {
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Malta' });
}

/**
 * The line above Stripe's pay button: what happens today and when the card is
 * charged. `freeUntil` is the free period's end label when free days are left.
 * Null for a plain monthly checkout (Stripe's own wording says it all).
 */
export function checkoutNote(interval: BillingInterval, freeUntil: string | null): string | null {
  if (freeUntil) {
    return interval === 'year'
      ? `You won't be charged today. Your free period ends on ${freeUntil}, then you pay for a full year and your plan renews automatically each year. Cancel any time before then from Billing in Rovora and you pay nothing.`
      : `You won't be charged today. Your free period ends on ${freeUntil} — cancel any time before then from Billing in Rovora and you pay nothing.`;
  }
  if (interval === 'year') {
    return (
      'You pay for a full year today, and your plan renews automatically each year. ' +
      'You can cancel any time before the renewal date from your billing settings.'
    );
  }
  return null;
}

/**
 * Create a subscription Checkout Session for `plan` on behalf of `orgId`,
 * billed every `interval` (monthly unless the fleet chose yearly).
 * The caller is responsible for authorising the org/admin first.
 */
export async function createPlanCheckoutSession(opts: {
  orgId: string;
  orgName?: string | null;
  email?: string | null;
  plan: PlanDef;
  interval?: BillingInterval;
  /**
   * Where Stripe returns to when the checkout STARTS A FREE PERIOD (the fleet
   * still has free days left), relative to the app, e.g.
   * '/thank-you/welcome'. `session_id` is appended. Default: /billing.
   */
  freeSuccessPath?: string;
}): Promise<CheckoutOk | CheckoutErr> {
  const {
    orgId,
    orgName = null,
    email = null,
    plan,
    interval = 'month',
    freeSuccessPath = '/billing?checkout=started',
  } = opts;
  // Desktop / Mobile / Tablet — kept on the Stripe session so a payment page
  // left unpaid can be broken down by device (Analytics → Friction).
  const device = await requestDevice();

  // Any Stripe refusal (bad key, missing object, network) comes back as a
  // message on the billing page — an exception here used to take the whole
  // page down to the error screen.
  let result: CheckoutOk | CheckoutErr;
  try {
    result = await startCheckout(orgId, orgName, email, plan, interval, device, freeSuccessPath);
  } catch (e) {
    console.error(`checkout failed for org ${orgId}, plan ${plan.id} (${interval}):`, describe(e));
    result = { error: CHECKOUT_FAILED };
  }
  if ('error' in result) {
    await recordBillingEvent({
      key: `fail:${crypto.randomUUID()}`,
      kind: 'checkout_failed',
      at: new Date(),
      organizationId: orgId,
      planTo: plan.id,
      reason: result.error,
      device,
    });
  }
  return result;
}

async function startCheckout(
  orgId: string,
  orgName: string | null,
  email: string | null,
  plan: PlanDef,
  interval: BillingInterval,
  device: string | null,
  freeSuccessPath: string
): Promise<CheckoutOk | CheckoutErr> {
  const stripe = getStripe();

  // Resolve the recurring Price to charge: monthly → an explicit price wins,
  // otherwise the connected product's default price; yearly → the product's
  // yearly price.
  const priceId = await resolvePriceId(stripe, plan, interval);
  if (typeof priceId !== 'string') return priceId; // { error }

  const base = appBaseUrl();

  // Already subscribed → change the plan on that subscription instead of
  // opening a second one (the card on file is billed, prorated).
  const changed = await changeExistingSubscription(stripe, orgId, plan, priceId, interval);
  if (changed) return changed;

  const customerId = await ensureCustomer(orgId, orgName, email);

  // Vehicles beyond what the plan includes are a second line, charged per car
  // on the same interval as the plan (Stripe bills every item together).
  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [{ price: priceId, quantity: 1 }];
  const extra = extraVehicleCount(plan, await countFleetVehicles(orgId));
  if (extra > 0) {
    const extraPrice = await ensureExtraVehiclePrice(stripe, plan, interval).catch((e) => {
      console.error(`extra-vehicle price sync failed for plan ${plan.id}:`, e);
      return undefined;
    });
    if (extraPrice === undefined) {
      return { error: CHECKOUT_FAILED };
    }
    if (extraPrice) lineItems.push({ price: extraPrice, quantity: extra });
  }
  // Trackers on Rovora's own GPS server are a third line, per tracker, on the
  // same interval as the plan.
  const trackers = await countHostedTrackers(orgId);
  if (trackers > 0) {
    const gpsPrice = await ensureGpsTrackerPrice(stripe, interval).catch((e) => {
      console.error('GPS tracker price sync failed:', e);
      return undefined;
    });
    if (gpsPrice === undefined) {
      return { error: CHECKOUT_FAILED };
    }
    if (gpsPrice) lineItems.push({ price: gpsPrice, quantity: trackers });
  }

  // Free days still to run (a fleet on its free period choosing a plan, or a
  // new sign-up adding the card it needs): they become a Stripe trial, so the
  // card is saved today and first charged when the free period ends.
  const free = await remainingFreePeriod(orgId);
  const note = checkoutNote(interval, free?.endsLabel ?? null);

  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    line_items: lineItems,
    // Both the session and the resulting subscription carry the org + plan so
    // the webhook can map the payment back to the right fleet/tier.
    client_reference_id: orgId,
    metadata: { organization_id: orgId, plan: plan.id, billing_interval: interval, ...(device ? { device } : {}) },
    subscription_data: {
      metadata: { organization_id: orgId, plan: plan.id, billing_interval: interval },
      // Free days left: a yearly plan starts its year (and its first charge)
      // when they end, just like a monthly one.
      ...(free
        ? {
            ...free.trial,
            // If the card is later removed, end the subscription rather than
            // let it run on unpaid.
            trial_settings: { end_behavior: { missing_payment_method: 'cancel' } },
          }
        : {}),
    },
    // A free period still takes the card — that's the point of asking up front.
    ...(free ? { payment_method_collection: 'always' as const } : {}),
    ...(note ? { custom_text: { submit: { message: note } } } : {}),
    // Yearly is already discounted — promo codes are for monthly only so the
    // two don't stack.
    allow_promotion_codes: interval === 'month',
    billing_address_collection: 'auto',
    // Paid now: public stop first so Google Tag Manager can count the purchase.
    // Free period started: back into the app, confirming the session on arrival
    // so the dashboard opens without waiting for the webhook.
    success_url: free
      ? `${base}${freeSuccessPath}${freeSuccessPath.includes('?') ? '&' : '?'}session_id={CHECKOUT_SESSION_ID}`
      : `${base}/thank-you/subscribed?plan=${encodeURIComponent(plan.id)}`,
    cancel_url: `${base}/billing?checkout=cancelled`,
  });

  if (!session.url) {
    return { error: 'Could not start checkout. Please try again.' };
  }
  return { url: session.url };
}

const PLAN_CHANGE_FAILED = 'Could not change your plan. Please try again or contact support.';
const YEARLY_TO_MONTHLY =
  'You’re on yearly billing, so switching to monthly happens at your renewal date. Contact us and we’ll set it up.';
const YEARLY_DOWNGRADE =
  'You’re on yearly billing, so moving to a smaller plan happens at your renewal date. Contact us and we’ll set it up.';
const PAYMENT_DECLINED =
  'The payment didn’t go through, so your plan hasn’t changed. Check your card under “Manage billing” and try again.';

/**
 * Move a fleet that already has a live subscription onto `plan` in place.
 * Returns null when there's no live subscription (→ normal Checkout).
 *
 *  - monthly → monthly: swap the base item's price, then re-sync the
 *    extra-vehicles item; the difference lands on the next monthly invoice.
 *  - monthly → yearly, or a bigger plan while yearly: swap the base AND the
 *    extra-vehicles items in ONE update (every item must bill on the same
 *    interval) and charge the difference now, crediting unused time. A yearly
 *    upgrade keeps the renewal date; monthly → yearly starts the year today.
 *    If the card is declined nothing changes.
 *  - yearly → monthly, or a smaller plan while yearly: refused for now — those
 *    take effect at renewal and are set up by hand in Stripe.
 *  - during a card free period (Stripe trial) nothing has been charged, so any
 *    change is allowed, charges nothing and keeps the free period's end.
 */
async function changeExistingSubscription(
  stripe: Stripe,
  orgId: string,
  plan: PlanDef,
  priceId: string,
  interval: BillingInterval
): Promise<CheckoutOk | CheckoutErr | null> {
  const admin = createAdminClient();
  const { data: org } = await admin
    .from('organizations')
    .select('stripe_subscription_id, plan')
    .eq('id', orgId)
    .maybeSingle();
  const subId = org?.stripe_subscription_id as string | null | undefined;
  if (!subId) return null;

  const sub = await stripe.subscriptions.retrieve(subId).catch(() => null);
  if (!sub || !['active', 'trialing', 'past_due'].includes(sub.status)) return null;
  const baseItem = sub.items.data.find((it) => !isExtraVehicleItem(it) && !isGpsTrackerItem(it));
  if (!baseItem) return null;

  const currentInterval = subscriptionInterval(sub);
  const activated = { plan: plan.id, status: 'active', plan_activated_at: new Date().toISOString() };
  // Card on file and the free period still running: nothing has been charged
  // yet, so any plan or billing-period change is free and keeps the free days.
  const freeUntil = sub.status === 'trialing' && sub.trial_end ? sub.trial_end : null;

  // Monthly → monthly: unchanged from before yearly billing existed.
  if (currentInterval === 'month' && interval === 'month') {
    try {
      if (baseItem.price.id !== priceId) {
        await stripe.subscriptions.update(subId, {
          items: [{ id: baseItem.id, price: priceId }],
          proration_behavior: 'create_prorations',
          metadata: { organization_id: orgId, plan: plan.id, billing_interval: interval },
        });
      }
      await syncExtraVehicleBilling(orgId, { planKey: plan.id });
      await admin.from('organizations').update(activated).eq('id', orgId);
      // Interval and amount are mirrored by the webhook these changes trigger.
    } catch (e) {
      console.error(`plan change failed for org ${orgId}:`, e);
      return { error: PLAN_CHANGE_FAILED };
    }
    return { url: `${appBaseUrl()}/billing?checkout=success` };
  }

  if (!freeUntil && currentInterval === 'year' && interval === 'month') return { error: YEARLY_TO_MONTHLY };
  // Already on this yearly price: nothing to change (and no mid-year vehicle credit).
  if (currentInterval === 'year' && interval === 'year' && baseItem.price.id === priceId) {
    return { url: `${appBaseUrl()}/billing?checkout=success` };
  }
  if (!freeUntil && currentInterval === 'year') {
    const plans = await getPlans();
    if (planRank(plans, plan.id) < planRank(plans, (org?.plan as string | undefined) ?? plan.id)) {
      return { error: YEARLY_DOWNGRADE };
    }
  }

  try {
    // Extra vehicles for the NEW plan, on the new interval.
    const quantity = extraVehicleCount(plan, await countFleetVehicles(orgId));
    const extraPrice = quantity > 0 ? await ensureExtraVehiclePrice(stripe, plan, interval) : null;
    const extras = sub.items.data.filter(isExtraVehicleItem);
    const keep = extraPrice ? extras.find((it) => it.price.id === extraPrice) : undefined;

    const items: Stripe.SubscriptionUpdateParams.Item[] = [{ id: baseItem.id, price: priceId }];
    for (const it of extras) {
      if (it !== keep) items.push({ id: it.id, deleted: true });
    }
    if (extraPrice) {
      items.push(keep ? { id: keep.id, quantity } : { price: extraPrice, quantity });
    }

    // Rovora GPS trackers move to the new interval with the plan (Stripe bills
    // every line on one interval). A yearly upgrade never lowers their count:
    // trackers removed mid-year are paid up to renewal.
    const gpsItems = sub.items.data.filter(isGpsTrackerItem);
    const gpsPaid =
      !freeUntil && currentInterval === interval
        ? Math.max(0, ...gpsItems.filter((it) => it.price.recurring?.interval === interval).map((it) => it.quantity ?? 0))
        : 0;
    const gpsWant = Math.max(await countHostedTrackers(orgId), gpsPaid);
    const gpsPrice = gpsWant > 0 ? await ensureGpsTrackerPrice(stripe, interval) : null;
    const gpsKeep = gpsPrice ? gpsItems.find((it) => it.price.id === gpsPrice) : undefined;
    for (const it of gpsItems) {
      if (it !== gpsKeep) items.push({ id: it.id, deleted: true });
    }
    if (gpsPrice) {
      items.push(gpsKeep ? { id: gpsKeep.id, quantity: gpsWant } : { price: gpsPrice, quantity: gpsWant });
    }

    const updated = await stripe.subscriptions.update(subId, {
      items,
      ...(freeUntil
        ? // Free period: keep its end, so the first charge (for the new plan
          // and billing period) still comes when the free days run out.
          { proration_behavior: 'none' as const, trial_end: freeUntil }
        : // Charge the prorated difference now rather than on an invoice up to
          // a year away; if the payment fails the update is rejected as a whole.
          { proration_behavior: 'always_invoice' as const, payment_behavior: 'error_if_incomplete' as const }),
      metadata: { organization_id: orgId, plan: plan.id, billing_interval: interval },
    });
    await admin.from('organizations').update(activated).eq('id', orgId);
    // Right away, so the billing page shows yearly as soon as they land on it.
    await recordSubscriptionBilling(orgId, updated);
  } catch (e) {
    console.error(`plan change (${currentInterval} → ${interval}) failed for org ${orgId}:`, describe(e));
    const err = e as { type?: string; statusCode?: number } | null;
    if (err?.type === 'StripeCardError' || err?.statusCode === 402) return { error: PAYMENT_DECLINED };
    return { error: PLAN_CHANGE_FAILED };
  }
  return { url: `${appBaseUrl()}/billing?checkout=success` };
}

/**
 * Create a Stripe Billing Portal session so an admin can change plan, update
 * their card or cancel. Returns the portal URL.
 */
export async function createBillingPortalSession(
  orgId: string
): Promise<CheckoutOk | CheckoutErr> {
  const admin = createAdminClient();
  const { data: org } = await admin
    .from('organizations')
    .select('stripe_customer_id')
    .eq('id', orgId)
    .single();

  if (!org?.stripe_customer_id) {
    return { error: 'No billing account yet — choose a plan first.' };
  }

  try {
    const session = await getStripe().billingPortal.sessions.create({
      customer: org.stripe_customer_id as string,
      return_url: `${appBaseUrl()}/billing`,
    });
    return { url: session.url };
  } catch (e) {
    console.error(`billing portal failed for org ${orgId}:`, describe(e));
    return {
      error: isMissing(e)
        ? 'Your billing account needs setting up again — choose a plan to continue.'
        : 'Could not open billing. Please try again or contact support.',
    };
  }
}
