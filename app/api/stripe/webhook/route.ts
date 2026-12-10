import { NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { getStripe, isStripeEnabled, appBaseUrl } from '@/lib/billing/stripe';
import { createAdminClient } from '@/lib/supabase/server';
import { sendEmail, renderBrandedEmail, isEmailConfigured } from '@/lib/email';
import {
  isExtraVehicleItem,
  subscriptionInterval,
  subscriptionPeriodEnd,
  syncExtraVehicleBillingSafe,
} from '@/lib/billing/vehicle-billing';
import { isGpsTrackerItem, syncGpsTrackerBillingSafe } from '@/lib/billing/gps-billing';
import { recordSubscriptionBilling } from '@/lib/billing/subscription-mirror';
import { formatEuro, formatLongDate } from '@/lib/email/renewal';
import {
  recordCancelled,
  recordCheckoutAbandoned,
  recordInvoiceFailed,
  recordInvoicePaid,
  recordSubscribed,
  recordSubscriptionUpdate,
} from '@/lib/billing/billing-events';

// Stripe needs the Node runtime (crypto) and the raw, unbuffered request body.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/stripe/webhook
 *
 * The ONLY place a paid plan is granted. Stripe calls this after a successful
 * Checkout and on every subscription change; we verify the signature, then
 * mirror the subscription state onto the organization with the service-role
 * client. Never trust the browser to activate a plan — only this endpoint does.
 *
 * Handled events:
 *   checkout.session.completed     → activate the chosen plan
 *   customer.subscription.updated  → mirror status / plan / period end /
 *                                    interval / pending cancellation / amount
 *                                    (renewals arrive here too)
 *   customer.subscription.deleted  → mark the fleet cancelled (locks dashboard)
 *   invoice.paid                   → history only: a renewal (or a recovered payment)
 *   invoice.payment_failed         → history only: a declined charge
 *   checkout.session.expired       → history only: payment page left unpaid
 *
 * Each one is also written to the billing_events history (lib/billing/
 * billing-events.ts) for Admin Console → Analytics. In the Stripe dashboard the
 * webhook endpoint must be subscribed to all six event types above.
 *
 * Yearly renewal reminders are sent by the daily billing-renewals cron, not
 * from a Stripe event (lib/billing/renewal-reminder).
 */
export async function POST(request: Request) {
  if (!isStripeEnabled()) {
    return NextResponse.json({ error: 'Stripe not configured' }, { status: 503 });
  }

  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    console.error('stripe webhook: STRIPE_WEBHOOK_SECRET not set');
    return NextResponse.json({ error: 'Webhook secret not set' }, { status: 500 });
  }

  const stripe = getStripe();
  const sig = request.headers.get('stripe-signature');
  if (!sig) {
    return NextResponse.json({ error: 'Missing signature' }, { status: 400 });
  }

  const body = await request.text();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, sig, secret);
  } catch (err) {
    console.error('stripe webhook: signature verification failed:', err);
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        await handleCheckoutCompleted(stripe, session);
        break;
      }
      case 'customer.subscription.updated': {
        await handleSubscriptionChange(event.data.object as Stripe.Subscription, false);
        await ledger('plan change / cancellation request', () => recordSubscriptionUpdate(event));
        break;
      }
      case 'customer.subscription.deleted': {
        const sub = event.data.object as Stripe.Subscription;
        await handleSubscriptionChange(sub, true);
        await ledger('cancellation', () => recordCancelled(sub));
        break;
      }
      // History only (Admin Console → Analytics → Revenue): nothing about the
      // fleet's access changes here — subscription.updated mirrors the status.
      case 'invoice.paid': {
        const inv = event.data.object as Stripe.Invoice;
        await ledger('renewal', () => recordInvoicePaid(inv));
        break;
      }
      case 'invoice.payment_failed': {
        const inv = event.data.object as Stripe.Invoice;
        await ledger('failed payment', () => recordInvoiceFailed(inv, stripe));
        break;
      }
      case 'checkout.session.expired': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode === 'subscription') await ledger('abandoned checkout', () => recordCheckoutAbandoned(session));
        break;
      }
      default:
        // Unhandled events are fine — acknowledge so Stripe stops retrying.
        break;
    }
  } catch (err) {
    console.error(`stripe webhook: handler for ${event.type} failed:`, err);
    // 500 so Stripe retries — the event wasn't durably applied.
    return NextResponse.json({ error: 'Handler error' }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}

/**
 * Resolve our internal plan key from a subscription's price — first by exact
 * Price id, then by the Price's parent Product id (plans are usually connected
 * by product so a rotated price — or a yearly one — still maps), then by the
 * `plan` metadata the app stamps on every price it creates.
 */
async function planKeyForPrice(price: Stripe.Price | undefined | null): Promise<string | null> {
  if (!price) return null;
  const admin = createAdminClient();

  if (price.id) {
    const { data } = await admin
      .from('plans')
      .select('key')
      .eq('stripe_price_id', price.id)
      .maybeSingle();
    if (data?.key) return data.key as string;
  }

  const productId = typeof price.product === 'string' ? price.product : price.product?.id;
  if (productId) {
    const { data } = await admin
      .from('plans')
      .select('key')
      .eq('stripe_product_id', productId)
      .maybeSingle();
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
function planKeyForSubscription(sub: Stripe.Subscription): Promise<string | null> {
  const base = sub.items.data.find((it) => !isExtraVehicleItem(it) && !isGpsTrackerItem(it)) ?? sub.items.data[0];
  return planKeyForPrice(base?.price);
}

/** The history ledger must never fail a webhook: Stripe would retry and re-apply the event. */
async function ledger(what: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    console.error(`stripe webhook: billing history (${what}) not recorded:`, err);
  }
}

function periodEndIso(sub: Stripe.Subscription): string | null {
  // Since Stripe API 2025-03-31 the billing period lives on each subscription
  // ITEM, not the subscription itself (which is why the old top-level read
  // always came back null) — subscriptionPeriodEnd handles both shapes.
  const end = subscriptionPeriodEnd(sub);
  return end != null ? new Date(end * 1000).toISOString() : null;
}

async function handleCheckoutCompleted(stripe: Stripe, session: Stripe.Checkout.Session) {
  const orgId =
    session.metadata?.organization_id ?? (session.client_reference_id || undefined);
  if (!orgId) {
    console.error('stripe webhook: checkout.session.completed without organization_id');
    return;
  }

  const subId = typeof session.subscription === 'string'
    ? session.subscription
    : session.subscription?.id;
  const customerId = typeof session.customer === 'string'
    ? session.customer
    : session.customer?.id ?? null;

  // Derive the plan from the price actually paid — that's the authoritative
  // source. Only fall back to the checkout metadata if the price isn't mapped,
  // so a mismatch between metadata and the paid price can never grant a higher
  // tier than was purchased.
  let planKey: string | null = null;
  let subStatus: string | null = null;
  let periodEnd: string | null = null;
  let sub: Stripe.Subscription | null = null;

  if (subId) {
    sub = await stripe.subscriptions.retrieve(subId);
    subStatus = sub.status;
    periodEnd = periodEndIso(sub);
    planKey = await planKeyForSubscription(sub);
  }

  if (!planKey) {
    planKey = session.metadata?.plan ?? null;
  }

  if (!planKey) {
    console.error('stripe webhook: could not resolve plan for checkout session', session.id);
    return;
  }

  const admin = createAdminClient();
  const { error } = await admin
    .from('organizations')
    .update({
      plan: planKey,
      status: 'active',
      plan_activated_at: new Date().toISOString(),
      stripe_subscription_id: subId ?? null,
      ...(customerId ? { stripe_customer_id: customerId } : {}),
      subscription_status: subStatus ?? 'active',
      current_period_end: periodEnd,
    })
    .eq('id', orgId);

  if (error) {
    console.error('stripe webhook: failed to activate plan:', error);
    throw error;
  }

  // Monthly/yearly, a pending cancellation and the amount — best-effort,
  // separate from activation.
  if (sub) await recordSubscriptionBilling(orgId, sub);

  // Cars / GPS trackers added while they were on the payment page.
  await syncExtraVehicleBillingSafe(orgId);
  await syncGpsTrackerBillingSafe(orgId);

  // History: a new paying fleet, and the device the payment page was opened on.
  if (sub) {
    const paid = sub;
    await ledger('new subscription', () => recordSubscribed(paid, { orgId, device: session.metadata?.device ?? null }));
  }

  // Best-effort confirmation email — never let a mail failure fail the webhook
  // (that would make Stripe retry and re-activate).
  await sendPaymentConfirmationEmail(stripe, session, orgId, planKey, sub);
}

/** Send the "your plan is active" email to the paying customer. Never throws. */
async function sendPaymentConfirmationEmail(
  stripe: Stripe,
  session: Stripe.Checkout.Session,
  orgId: string,
  planKey: string,
  sub: Stripe.Subscription | null
) {
  try {
    if (!isEmailConfigured()) return;

    const admin = createAdminClient();
    const [{ data: plan }, { data: org }] = await Promise.all([
      admin.from('plans').select('name, price_unit').eq('key', planKey).maybeSingle(),
      admin.from('organizations').select('name').eq('id', orgId).maybeSingle(),
    ]);

    // The email used at checkout is the most reliable recipient.
    let email = session.customer_details?.email ?? null;
    if (!email && session.customer) {
      const custId = typeof session.customer === 'string' ? session.customer : session.customer.id;
      const cust = await stripe.customers.retrieve(custId);
      if (!('deleted' in cust)) email = cust.email ?? null;
    }
    if (!email) {
      console.warn('stripe webhook: no recipient email for confirmation', session.id);
      return;
    }

    const planName = (plan?.name as string | undefined) ?? planKey;
    const amount =
      session.amount_total != null
        ? formatEuro(session.amount_total / 100, session.currency ?? 'eur')
        : null;
    // The plan's display suffix ('/ mo') only describes monthly billing.
    const yearly = sub
      ? subscriptionInterval(sub) === 'year'
      : session.metadata?.billing_interval === 'year';
    const priceUnit = yearly ? 'per year' : ((plan?.price_unit as string | null | undefined) ?? null);
    const amountLine = amount ? ` (${amount}${priceUnit ? ` ${priceUnit}` : ''})` : '';
    const periodEnd = sub ? subscriptionPeriodEnd(sub) : null;
    const renewalLine =
      yearly && periodEnd
        ? `\n\nYour plan renews automatically on ${formatLongDate(new Date(periodEnd * 1000))}. You can change or cancel it from the billing screen before then.`
        : '';

    const html = renderBrandedEmail({
      heading: 'Payment received',
      greeting: org?.name ? `Hi ${org.name} team,` : undefined,
      body:
        `Your payment was successful and your ${planName} plan is now active${amountLine}.` +
        renewalLine +
        `\n\nYou can manage your subscription, update your card or view invoices any time from the billing screen.`,
      actionUrl: `${appBaseUrl()}/billing`,
      actionLabel: 'Go to billing',
      footnote: 'Thanks for subscribing. A receipt from Stripe may also arrive separately.',
    });

    await sendEmail({ to: email, subject: `Your ${planName} plan is active`, html });
  } catch (err) {
    console.error('stripe webhook: payment confirmation email failed:', err);
  }
}

async function handleSubscriptionChange(sub: Stripe.Subscription, deleted: boolean) {
  const orgId = sub.metadata?.organization_id;
  const admin = createAdminClient();

  const patch: Record<string, unknown> = {
    subscription_status: sub.status,
    current_period_end: periodEndIso(sub),
  };

  if (deleted || sub.status === 'canceled') {
    // Subscription ended — lock the fleet behind the upgrade screen.
    patch.status = 'cancelled';
  } else if (sub.status === 'active' || sub.status === 'trialing') {
    patch.status = 'active';
    const planKey = await planKeyForSubscription(sub);
    if (planKey) patch.plan = planKey;
  }

  // Locate the org by metadata, falling back to the stored subscription id.
  const query = admin.from('organizations').update(patch);
  const { data: updated, error } = orgId
    ? await query.eq('id', orgId).select('id')
    : await query.eq('stripe_subscription_id', sub.id).select('id');

  if (error) {
    console.error('stripe webhook: failed to sync subscription change:', error);
    throw error;
  }

  for (const row of (updated || []) as { id: string }[]) {
    // Monthly/yearly, a pending cancellation and the amount — best-effort.
    await recordSubscriptionBilling(row.id, sub);
    // A plan switch (e.g. in the Stripe portal) changes the per-car price.
    // Idempotent, so the update our own sync triggers settles immediately.
    if (!deleted && sub.status !== 'canceled') {
      await syncExtraVehicleBillingSafe(row.id);
      await syncGpsTrackerBillingSafe(row.id);
    }
  }
}
