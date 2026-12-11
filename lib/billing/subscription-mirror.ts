// =============================================================================
// STRIPE SUBSCRIPTION → ORGANIZATION MIRROR (server only)
// =============================================================================
// Copies the billing facts the app shows (and admin MRR needs) from a Stripe
// subscription onto the fleet's organizations row:
//   billing_interval      'month' | 'year'
//   billing_amount_cents  what each renewal charges at list price (plan, extra
//                         vehicles and Rovora GPS trackers, before promo
//                         discounts); null once ended
// (A pending cancellation is subscription_cancel_at_period_end, written with
// the status by the webhook and lib/billing/subscription.ts.)
//
// Best-effort and kept apart from the plan/status write the webhook does, so
// activating a paid plan never depends on it (e.g. before
// 20261210_annual_billing.sql has run). Never throws.
// =============================================================================

import type Stripe from 'stripe';
import { createAdminClient } from '@/lib/supabase/server';
import { subscriptionInterval } from './vehicle-billing';

/** Every line (plan + add-ons), per billing interval, in cents (list price, before discounts). */
export function subscriptionAmountCents(sub: Stripe.Subscription): number {
  return sub.items.data.reduce((sum, it) => sum + (it.price.unit_amount ?? 0) * (it.quantity ?? 1), 0);
}

/**
 * Set to end instead of renewing: cancelled "at period end" (our button, older
 * portal) or with a cancel date (newer Stripe portal / dashboard). Either way
 * it stops before the next charge. An already-ended subscription isn't.
 */
export function isCancelling(sub: Stripe.Subscription): boolean {
  return sub.status !== 'canceled' && (sub.cancel_at_period_end || sub.cancel_at != null);
}

/** Mirror interval and amount onto the org. Never throws. */
export async function recordSubscriptionBilling(orgId: string, sub: Stripe.Subscription): Promise<void> {
  try {
    const ended = sub.status === 'canceled';
    const { error } = await createAdminClient()
      .from('organizations')
      .update({
        billing_interval: subscriptionInterval(sub),
        billing_amount_cents: ended ? null : subscriptionAmountCents(sub),
      })
      .eq('id', orgId);
    if (error) console.error(`could not mirror subscription ${sub.id} onto org ${orgId}:`, error.message);
  } catch (e) {
    console.error(`could not mirror subscription ${sub.id} onto org ${orgId}:`, e);
  }
}
