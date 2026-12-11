import { NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { getStripe, isStripeEnabled, appBaseUrl } from '@/lib/billing/stripe';
import { createAdminClient } from '@/lib/supabase/server';
import { sendEmail, renderBrandedEmail, isEmailConfigured } from '@/lib/email';
import {
  subscriptionInterval,
  subscriptionPeriodEnd,
  syncExtraVehicleBillingSafe,
} from '@/lib/billing/vehicle-billing';
import { syncGpsTrackerBillingSafe } from '@/lib/billing/gps-billing';
import { recordSubscriptionBilling } from '@/lib/billing/subscription-mirror';
import {
  applyCheckoutSession,
  periodEndIso,
  planKeyForSubscription,
  isCancelling,
  trialEndIso,
  updateOrgBilling,
} from '@/lib/billing/subscription';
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

/** The history ledger must never fail a webhook: Stripe would retry and re-apply the event. */
async function ledger(what: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    console.error(`stripe webhook: billing history (${what}) not recorded:`, err);
  }
}

async function handleCheckoutCompleted(stripe: Stripe, session: Stripe.Checkout.Session) {
  // Plan, Stripe ids and the free-period end onto the fleet — shared with the
  // page Stripe returns to (lib/billing/subscription.ts), so whichever runs
  // first opens the dashboard and the other is a no-op.
  const applied = await applyCheckoutSession(stripe, session);
  if (!applied) return;
  const { orgId, planKey, sub } = applied;

  // History: a new subscription, and the device the payment page was opened on.
  if (sub) {
    const started = sub;
    await ledger('new subscription', () => recordSubscribed(started, { orgId, device: session.metadata?.device ?? null }));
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
    const freeEnd = sub ? trialEndIso(sub) : null;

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

    // Card saved, free period started: nothing was charged, so no "payment
    // received" — say when the first charge is and how to avoid it.
    if (sub && freeEnd) {
      const endDay = new Date(freeEnd).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'Europe/Malta',
      });
      const total = periodTotal(sub);
      const thenLine = total ? `${total} for ${planName}` : `your ${planName} plan`;
      const html = renderBrandedEmail({
        heading: 'Your free period has started',
        greeting: org?.name ? `Hi ${org.name} team,` : undefined,
        body:
          `Your card is saved and nothing has been charged. Rovora is free until ${endDay}.\n\n` +
          `If you keep going, we'll charge ${thenLine} from ${endDay}. We'll email you a few days before.\n\n` +
          `Changed your mind? Cancel any time before ${endDay} from Billing and plan in your dashboard and you won't pay anything.`,
        actionUrl: `${appBaseUrl()}/fleet/billing`,
        actionLabel: 'Open billing',
        footnote: 'You can switch plans or update your card from the same screen.',
      });
      await sendEmail({ to: email, subject: `You're on Rovora free until ${endDay}`, html });
      return;
    }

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

/**
 * What the subscription will bill each period once paid ('€55 a month',
 * '€336 a year'), from its items; null if unknown. Every item bills on the
 * same interval (Stripe requires it), so one total covers them all.
 */
function periodTotal(sub: Stripe.Subscription): string | null {
  let cents = 0;
  let currency = 'eur';
  let interval: 'month' | 'year' | null = null;
  for (const it of sub.items?.data ?? []) {
    if (it.price?.unit_amount == null) return null;
    const r = it.price.recurring;
    if (!r || (r.interval !== 'month' && r.interval !== 'year') || (r.interval_count ?? 1) !== 1) return null;
    if (interval && r.interval !== interval) return null;
    interval = r.interval === 'year' ? 'year' : 'month';
    cents += it.price.unit_amount * (it.quantity ?? 1);
    currency = it.price.currency ?? currency;
  }
  if (cents <= 0 || !interval) return null;
  const amount = new Intl.NumberFormat('en-IE', { style: 'currency', currency: currency.toUpperCase() }).format(cents / 100);
  return `${amount} a ${interval}`;
}

async function handleSubscriptionChange(sub: Stripe.Subscription, deleted: boolean) {
  const orgId = sub.metadata?.organization_id;

  const freeEnd = trialEndIso(sub);
  const patch: Record<string, unknown> = {
    subscription_status: sub.status,
    current_period_end: periodEndIso(sub),
    subscription_cancel_at_period_end: !deleted && isCancelling(sub),
    // Free period moved (admin tool, Stripe dashboard): keep ours in step.
    ...(freeEnd ? { trial_ends_at: freeEnd } : {}),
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
  const { ids: updated, error } = await updateOrgBilling(
    orgId ? { column: 'id', value: orgId } : { column: 'stripe_subscription_id', value: sub.id },
    patch
  );

  if (error) {
    console.error('stripe webhook: failed to sync subscription change:', error);
    throw new Error(error.message);
  }

  for (const id of updated) {
    // Monthly/yearly and the amount — best-effort.
    await recordSubscriptionBilling(id, sub);
    // A plan switch (e.g. in the Stripe portal) changes the per-car price.
    // Idempotent, so the update our own sync triggers settles immediately.
    if (!deleted && sub.status !== 'canceled') {
      await syncExtraVehicleBillingSafe(id);
      await syncGpsTrackerBillingSafe(id);
    }
  }
}
