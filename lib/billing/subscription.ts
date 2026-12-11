// =============================================================================
// STRIPE SUBSCRIPTION HELPERS (server only)
// =============================================================================
// The pieces of the card-up-front free period that more than one place needs:
//
//   applyCheckoutSession   mirror a completed Checkout onto the fleet (plan,
//                          subscription, free-period end). Used by the webhook
//                          AND by the page Stripe returns to, so a new fleet's
//                          dashboard opens straight away instead of waiting
//                          for the webhook. Idempotent.
//   setCancelAtPeriodEnd   "Cancel before you're charged" / "Keep my plan".
//   getCardOnFile          brand + last 4 of the card that will be charged.
//   moveFreePeriodEnd      admin tools: move a card free period's end date in
//                          Stripe too, so the charge date follows.
//
// The card-up-front columns (card_required, subscription_cancel_at_period_end)
// come from migration 20261210_card_up_front.sql; writes here retry without
// them if it isn't applied yet.
// =============================================================================

import type Stripe from 'stripe';
import { createAdminClient } from '@/lib/supabase/server';
import { getStripe, isStripeEnabled } from './stripe';
import { isExtraVehicleItem, syncExtraVehicleBillingSafe } from './vehicle-billing';
import { isGpsTrackerItem, syncGpsTrackerBillingSafe } from './gps-billing';
import { isCancelling, recordSubscriptionBilling } from './subscription-mirror';

export { isCancelling };

const NEW_COLUMNS = ['card_required', 'subscription_cancel_at_period_end'] as const;

/** A missing column: Postgres 42703, or PostgREST's schema-cache miss PGRST204. */
function isMissingColumn(err: { code?: string } | null): boolean {
  return err?.code === '42703' || err?.code === 'PGRST204';
}

/**
 * Update organizations rows matched by `match` (one column = value), retrying
 * without the card-up-front columns if the migration isn't applied yet.
 * Returns the ids updated.
 */
export async function updateOrgBilling(
  match: { column: 'id' | 'stripe_subscription_id'; value: string },
  patch: Record<string, unknown>
): Promise<{ ids: string[]; error: { message: string } | null }> {
  const admin = createAdminClient();
  const run = (p: Record<string, unknown>) =>
    admin.from('organizations').update(p).eq(match.column, match.value).select('id');
  let res = await run(patch);
  if (res.error && isMissingColumn(res.error) && NEW_COLUMNS.some((c) => c in patch)) {
    const rest = { ...patch };
    for (const c of NEW_COLUMNS) delete rest[c];
    res = await run(rest);
  }
  return {
    ids: ((res.data ?? []) as { id: string }[]).map((r) => r.id),
    error: res.error ? { message: res.error.message } : null,
  };
}

/** Latest billing-period end across the subscription's items (API 2025-03-31+), ISO. */
export function periodEndIso(sub: Stripe.Subscription): string | null {
  const items = sub.items?.data ?? [];
  const itemEnds = items
    .map((it) => (it as unknown as { current_period_end?: number }).current_period_end)
    .filter((n): n is number => typeof n === 'number');
  const legacy = (sub as unknown as { current_period_end?: number }).current_period_end;
  const end = itemEnds.length ? Math.max(...itemEnds) : legacy;
  return typeof end === 'number' ? new Date(end * 1000).toISOString() : null;
}

/** When a subscription's free period (Stripe trial) ends, ISO — null when it has none running. */
export function trialEndIso(sub: Stripe.Subscription): string | null {
  return sub.status === 'trialing' && sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null;
}

/**
 * Resolve our internal plan key from a Stripe price — first by exact price id,
 * then by its product id (plans are usually connected by product, so a rotated
 * price — or a yearly one — still maps), then by the `plan` metadata the app
 * stamps on every price it creates.
 */
export async function planKeyForPrice(price: Stripe.Price | undefined | null): Promise<string | null> {
  if (!price) return null;
  const admin = createAdminClient();
  if (price.id) {
    const { data } = await admin.from('plans').select('key').eq('stripe_price_id', price.id).maybeSingle();
    if (data?.key) return data.key as string;
  }
  const productId = typeof price.product === 'string' ? price.product : price.product?.id;
  if (productId) {
    const { data } = await admin.from('plans').select('key').eq('stripe_product_id', productId).maybeSingle();
    if (data?.key) return data.key as string;
  }
  // e.g. a yearly price created on the product behind a plan's explicit
  // monthly price, when the plan has no product connected. Only a key that
  // exists in the catalogue counts.
  const metaPlan = price.metadata?.plan;
  if (metaPlan && price.metadata?.kind !== 'extra_vehicles') {
    const { data } = await admin.from('plans').select('key').eq('key', metaPlan).maybeSingle();
    if (data?.key) return data.key as string;
  }
  return null;
}

/** The plan behind a subscription — its base item, never an add-on (extra vehicles, GPS trackers). */
export function planKeyForSubscription(sub: Stripe.Subscription): Promise<string | null> {
  const base = sub.items.data.find((it) => !isExtraVehicleItem(it) && !isGpsTrackerItem(it)) ?? sub.items.data[0];
  return planKeyForPrice(base?.price);
}

export interface AppliedCheckout {
  orgId: string;
  planKey: string;
  sub: Stripe.Subscription | null;
}

/**
 * Mirror a COMPLETED subscription Checkout onto its fleet: plan, Stripe ids,
 * status and — when it started a free period — the free period's end.
 * Idempotent; returns null when the session can't be mapped to a fleet/plan.
 * Throws when the database write fails (the webhook turns that into a retry).
 */
export async function applyCheckoutSession(
  stripe: Stripe,
  session: Stripe.Checkout.Session
): Promise<AppliedCheckout | null> {
  const orgId = session.metadata?.organization_id ?? (session.client_reference_id || undefined);
  if (!orgId) {
    console.error('checkout session without organization_id', session.id);
    return null;
  }

  const subId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
  const customerId = typeof session.customer === 'string' ? session.customer : session.customer?.id ?? null;

  // Derive the plan from the price actually on the subscription — that's the
  // authoritative source. Only fall back to the checkout metadata if the price
  // isn't mapped, so a mismatch between metadata and the paid price can never
  // grant a higher tier than was purchased.
  let sub: Stripe.Subscription | null = null;
  let planKey: string | null = null;
  if (subId) {
    sub = await stripe.subscriptions.retrieve(subId);
    planKey = await planKeyForSubscription(sub);
  }
  planKey = planKey ?? session.metadata?.plan ?? null;
  if (!planKey) {
    console.error('could not resolve plan for checkout session', session.id);
    return null;
  }

  const freeEnd = sub ? trialEndIso(sub) : null;
  const { error } = await updateOrgBilling(
    { column: 'id', value: orgId },
    {
      plan: planKey,
      status: 'active',
      plan_activated_at: new Date().toISOString(),
      stripe_subscription_id: subId ?? null,
      ...(customerId ? { stripe_customer_id: customerId } : {}),
      subscription_status: sub?.status ?? 'active',
      current_period_end: sub ? periodEndIso(sub) : null,
      subscription_cancel_at_period_end: sub ? isCancelling(sub) : false,
      // The free period now runs on Stripe's clock — keep ours in step.
      ...(freeEnd ? { trial_ends_at: freeEnd } : {}),
    }
  );
  if (error) {
    console.error('failed to activate plan from checkout:', error);
    throw new Error(error.message);
  }

  // Monthly/yearly and the amount — best-effort, separate from activation, and
  // done here so Billing shows yearly the moment they land back in the app.
  if (sub) await recordSubscriptionBilling(orgId, sub);

  // Cars / GPS trackers added while they were on the payment page.
  await syncExtraVehicleBillingSafe(orgId);
  await syncGpsTrackerBillingSafe(orgId);

  return { orgId, planKey, sub };
}

/**
 * The page Stripe returns to after a free-period checkout: apply the session
 * right away (the webhook does the same moments later) so the dashboard opens
 * instead of asking for the card again. Best-effort — never throws.
 */
export async function confirmCheckoutSession(sessionId: string | undefined | null): Promise<void> {
  if (!sessionId || !/^cs_[A-Za-z0-9_]+$/.test(sessionId) || !isStripeEnabled()) return;
  try {
    const stripe = getStripe();
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session.mode !== 'subscription' || session.status !== 'complete') return;
    await applyCheckoutSession(stripe, session);
  } catch (e) {
    console.error('confirmCheckoutSession failed (the webhook will apply it):', e);
  }
}

async function liveSubscriptionId(orgId: string): Promise<string | null> {
  const { data } = await createAdminClient()
    .from('organizations')
    .select('stripe_subscription_id')
    .eq('id', orgId)
    .maybeSingle();
  return (data?.stripe_subscription_id as string | null | undefined) ?? null;
}

/**
 * Cancel at the end of the current period (during a free period: before the
 * first charge) — or take that back. The fleet keeps using Rovora until then;
 * Stripe ends the subscription and the webhook locks the dashboard.
 */
export async function setCancelAtPeriodEnd(
  orgId: string,
  cancel: boolean
): Promise<{ ok: true; endsAt: string | null } | { error: string }> {
  if (!isStripeEnabled()) return { error: 'Billing is not available right now.' };
  const subId = await liveSubscriptionId(orgId);
  if (!subId) return { error: 'There is no subscription to change.' };
  try {
    const stripe = getStripe();
    let params: Stripe.SubscriptionUpdateParams = { cancel_at_period_end: cancel };
    if (!cancel) {
      // A cancellation made in the newer Stripe portal is a cancel DATE, which
      // has to be cleared on its own (Stripe refuses both fields at once).
      const current = await stripe.subscriptions.retrieve(subId);
      if (current.cancel_at && !current.cancel_at_period_end) params = { cancel_at: '' };
    }
    const sub = await stripe.subscriptions.update(subId, params);
    const freeEnd = trialEndIso(sub);
    await updateOrgBilling(
      { column: 'id', value: orgId },
      {
        subscription_status: sub.status,
        subscription_cancel_at_period_end: isCancelling(sub),
        current_period_end: periodEndIso(sub),
        ...(freeEnd ? { trial_ends_at: freeEnd } : {}),
      }
    );
    return { ok: true, endsAt: freeEnd ?? periodEndIso(sub) };
  } catch (e) {
    console.error(`setCancelAtPeriodEnd(${cancel}) failed for org ${orgId}:`, e);
    return { error: 'Could not update your subscription. Please try again or contact support.' };
  }
}

/** The card the subscription will charge ('Visa', '4242'), or null when unknown. */
export async function getCardOnFile(orgId: string): Promise<{ brand: string; last4: string } | null> {
  if (!isStripeEnabled()) return null;
  const subId = await liveSubscriptionId(orgId);
  if (!subId) return null;
  try {
    const stripe = getStripe();
    const sub = await stripe.subscriptions.retrieve(subId, { expand: ['default_payment_method'] });
    let pm = sub.default_payment_method;
    if (!pm || typeof pm === 'string') {
      // Fall back to the customer's default card.
      const custId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
      const cust = await stripe.customers.retrieve(custId, { expand: ['invoice_settings.default_payment_method'] });
      if ('deleted' in cust && cust.deleted) return null;
      pm = (cust as Stripe.Customer).invoice_settings?.default_payment_method ?? null;
    }
    if (!pm || typeof pm === 'string' || !pm.card) return null;
    const brand = pm.card.brand ? pm.card.brand.charAt(0).toUpperCase() + pm.card.brand.slice(1) : 'Card';
    return { brand: brand === 'Amex' ? 'American Express' : brand, last4: pm.card.last4 };
  } catch (e) {
    console.error(`getCardOnFile failed for org ${orgId}:`, e);
    return null;
  }
}

/**
 * Admin tools that move a fleet's free-period end: for a fleet with a card on
 * file (Stripe subscription in 'trialing'), move Stripe's trial end too so the
 * first charge follows — never set the fleet back to the no-card trial plan.
 *   'moved'      done in Stripe and on the fleet
 *   'no-card'    not a card free period — the caller does its usual update
 *   { error }    it is one, but it couldn't be moved
 */
export async function moveFreePeriodEnd(
  orgId: string,
  endsAt: Date
): Promise<'moved' | 'no-card' | { error: string }> {
  const { data: org } = await createAdminClient()
    .from('organizations')
    .select('stripe_subscription_id, subscription_status, plan')
    .eq('id', orgId)
    .maybeSingle();
  const subId = org?.stripe_subscription_id as string | null | undefined;
  if (!subId || org?.subscription_status !== 'trialing' || org?.plan === 'trial') return 'no-card';
  if (!isStripeEnabled()) return { error: 'Stripe is not configured, so a card free period can’t be moved.' };
  // Stripe ends a trial only at a future moment; ending it "now" would charge
  // the card straight away, which an admin date change must never do by accident.
  if (endsAt.getTime() < Date.now() + 60 * 60_000) {
    return { error: 'This fleet has a card on file: its free period can only be moved to a later time, not into the past.' };
  }
  try {
    const sub = await getStripe().subscriptions.update(subId, {
      trial_end: Math.floor(endsAt.getTime() / 1000),
      proration_behavior: 'none',
    });
    await updateOrgBilling(
      { column: 'id', value: orgId },
      {
        trial_ends_at: trialEndIso(sub) ?? endsAt.toISOString(),
        current_period_end: periodEndIso(sub),
        subscription_status: sub.status,
      }
    );
    return 'moved';
  } catch (e) {
    console.error(`moveFreePeriodEnd failed for org ${orgId}:`, e);
    return { error: 'Stripe refused the new date — the free period was not changed.' };
  }
}
