// =============================================================================
// YEARLY RENEWAL REMINDERS — emailed 14 days before a yearly plan renews
// =============================================================================
// Run by the daily /api/cron/billing-renewals job. It doesn't depend on a
// Stripe event, so nothing has to be switched on in Stripe. Each fleet gets one
// reminder per renewal: organizations.renewal_reminder_sent_for records the
// period end the last one was sent for. Monthly plans get no reminder.
//
// The amount quoted is what the renewal will charge if nothing changes: the
// plan at the price they're on now, plus the vehicles and Rovora GPS trackers
// they run today at this year's rates (removed ones come off at renewal — see
// ./vehicle-billing and ./gps-billing).
// =============================================================================

import type Stripe from 'stripe';
import { createAdminClient } from '@/lib/supabase/server';
import { isEmailConfigured } from '@/lib/email';
import { sendRenewalReminderEmail } from '@/lib/email/renewal';
import { getPlans } from './plans-data';
import { annualPerVehiclePrice, getPlanDef } from './plans';
import {
  countFleetVehicles,
  extraVehicleCount,
  subscriptionInterval,
  subscriptionPeriodEnd,
} from './vehicle-billing';
import { annualGpsTrackerPriceEur, countHostedTrackers } from './gps-billing';
import { planItem } from './subscription-items';
import { isCancelling } from './subscription-mirror';

/** How long before a yearly renewal the reminder goes out. */
export const REMINDER_LEAD_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const REMINDER_LEAD_MS = REMINDER_LEAD_DAYS * DAY_MS;
// Not 'trialing': the first charge after a card free period isn't a renewal —
// the trial-ending cron sends its own reminder ~3 days before it.
const LIVE_STATUSES = ['active', 'past_due'];

/**
 *  - sent         the email went out
 *  - not_due      not renewing yearly within the lead time right now (cancelling,
 *                 not yearly, dates moved) — looked at again tomorrow
 *  - cannot_send  no fleet, plan, price or email address — not retried for this renewal
 *  - failed       an error, or the email provider refused — retried tomorrow
 */
export type ReminderOutcome = 'sent' | 'not_due' | 'cannot_send' | 'failed';

/** Will this subscription renew yearly within the lead time (Stripe's view)? */
export function renewalReminderDue(sub: Stripe.Subscription, now: number): boolean {
  if (subscriptionInterval(sub) !== 'year') return false;
  if (isCancelling(sub) || !LIVE_STATUSES.includes(sub.status)) return false;
  const end = subscriptionPeriodEnd(sub);
  if (!end) return false;
  const msLeft = end * 1000 - now;
  // A day of slack, in case our stored date and Stripe's differ slightly.
  return msLeft > 0 && msLeft <= REMINDER_LEAD_MS + DAY_MS;
}

/** Was the reminder for the renewal ending `periodEnd` already sent? */
export function alreadyReminded(periodEnd: string, sentFor: string | null): boolean {
  return sentFor != null && new Date(sentFor).getTime() === new Date(periodEnd).getTime();
}

/** Work out what the renewal will charge and email the billing contact. Never throws. */
export async function sendYearlyRenewalReminder(
  stripe: Stripe,
  sub: Stripe.Subscription,
  orgId: string,
  now = Date.now()
): Promise<ReminderOutcome> {
  try {
    if (!renewalReminderDue(sub, now)) return 'not_due';
    if (!isEmailConfigured()) return 'failed';

    const { data: org } = await createAdminClient()
      .from('organizations')
      .select('id, name, plan')
      .eq('id', orgId)
      .maybeSingle();
    if (!org) {
      console.warn('renewal reminder: no fleet', orgId);
      return 'cannot_send';
    }

    const plan = getPlanDef(await getPlans(), org.plan as string);
    const periodEnd = subscriptionPeriodEnd(sub);
    const base = planItem(sub);
    if (!plan || !periodEnd || base?.price.unit_amount == null) {
      console.warn('renewal reminder: missing plan, renewal date or price for', sub.id);
      return 'cannot_send';
    }

    const custId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
    const cust = await stripe.customers.retrieve(custId);
    const email = 'deleted' in cust && cust.deleted ? null : cust.email;
    if (!email) {
      console.warn('renewal reminder: no email on customer', custId);
      return 'cannot_send';
    }

    // The plan renews at the price they're on; extra vehicles and Rovora GPS
    // trackers are set to the count they run on the renewal date, at this
    // year's rates.
    const vehicles = await countFleetVehicles(orgId);
    const extraVehicles = extraVehicleCount(plan, vehicles);
    const perExtraVehicle = annualPerVehiclePrice(plan);
    const perGpsTracker = annualGpsTrackerPriceEur();
    const gpsTrackers = perGpsTracker ? await countHostedTrackers(orgId) : 0;
    const baseCents = base.price.unit_amount;
    const totalCents =
      baseCents +
      extraVehicles * Math.round((perExtraVehicle ?? 0) * 100) +
      gpsTrackers * Math.round((perGpsTracker ?? 0) * 100);

    const sent = await sendRenewalReminderEmail({
      to: email,
      fleetName: (org.name as string | null) ?? null,
      planName: plan.name,
      renewsOn: new Date(periodEnd * 1000),
      vehicles,
      basePrice: baseCents / 100,
      extraVehicles,
      perExtraVehicle,
      gpsTrackers,
      perGpsTracker,
      total: totalCents / 100,
    });
    return sent ? 'sent' : 'failed';
  } catch (err) {
    console.error(`renewal reminder failed for org ${orgId}:`, err);
    return 'failed';
  }
}

export interface ReminderRun {
  /** Yearly fleets renewing within the lead time that haven't had this renewal's reminder. */
  due: number;
  sent: number;
  notDue: number;
  cannotSend: number;
  failed: number;
}

/**
 * Send every reminder that's due. Stripe is asked for each candidate (the
 * stored dates only pick them out), and a renewal is marked done once it's
 * sent or can't be sent, so a late or repeated run never sends twice.
 * Throws only if the candidates can't be read (e.g. migration not run yet).
 */
export async function sendDueRenewalReminders(stripe: Stripe, now = Date.now()): Promise<ReminderRun> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('organizations')
    .select('id, stripe_subscription_id, current_period_end, renewal_reminder_sent_for')
    .eq('billing_interval', 'year')
    .not('stripe_subscription_id', 'is', null)
    .gt('current_period_end', new Date(now).toISOString())
    .lte('current_period_end', new Date(now + REMINDER_LEAD_MS).toISOString());
  if (error) throw error;

  const rows = (
    (data as {
      id: string;
      stripe_subscription_id: string;
      current_period_end: string;
      renewal_reminder_sent_for: string | null;
    }[] | null) ?? []
  ).filter((r) => !alreadyReminded(r.current_period_end, r.renewal_reminder_sent_for));

  const run: ReminderRun = { due: rows.length, sent: 0, notDue: 0, cannotSend: 0, failed: 0 };
  for (const row of rows) {
    const sub = await stripe.subscriptions.retrieve(row.stripe_subscription_id).catch((e) => {
      console.error(`renewal reminder: could not load subscription for org ${row.id}:`, e);
      return null;
    });
    const outcome: ReminderOutcome = sub ? await sendYearlyRenewalReminder(stripe, sub, row.id, now) : 'failed';

    if (outcome === 'sent') run.sent++;
    else if (outcome === 'not_due') run.notDue++;
    else if (outcome === 'cannot_send') run.cannotSend++;
    else run.failed++;

    if (outcome === 'sent' || outcome === 'cannot_send') {
      const { error: markError } = await admin
        .from('organizations')
        .update({ renewal_reminder_sent_for: row.current_period_end })
        .eq('id', row.id);
      if (markError) console.error(`renewal reminder: could not mark org ${row.id} as reminded:`, markError.message);
    }
  }
  return run;
}
