// =============================================================================
// YEARLY RENEWAL REMINDER — sent before a yearly plan renews
// =============================================================================
// Sent 14 days before each yearly renewal by the daily billing-renewals cron
// (lib/billing/renewal-reminder). Monthly plans get no reminder. Best-effort:
// failures are logged, never thrown.
//
// The amount quoted is what the renewal will charge if nothing changes: the
// plan at the price they're on, plus the vehicles they run today at this
// year's rate (removed vehicles come off at renewal — see
// lib/billing/vehicle-billing).
// =============================================================================

import { appName, renderBrandedEmail, sendEmail } from '@/lib/email';
import { appUrl } from '@/lib/urls';

/** e.g. €480.00 */
export function formatEuro(amount: number, currency = 'eur'): string {
  return new Intl.NumberFormat('en-IE', { style: 'currency', currency: currency.toUpperCase() }).format(amount);
}

/** e.g. 12 December 2027 (Malta time, so a renewal just after midnight UTC isn't a day early). */
export function formatLongDate(date: Date): string {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Malta' });
}

export interface RenewalReminderInput {
  to: string;
  fleetName: string | null;
  planName: string;
  renewsOn: Date;
  /** Vehicles the fleet runs today. */
  vehicles: number;
  /** Yearly plan price they renew at (EUR). */
  basePrice: number;
  /** Vehicles beyond what the plan includes. */
  extraVehicles: number;
  /** Yearly price per extra vehicle (EUR); null when the plan has none. */
  perExtraVehicle: number | null;
  /** Trackers on Rovora's own GPS server — only when a per-tracker price is set (included by default). */
  gpsTrackers?: number;
  /** Yearly price per Rovora GPS tracker (EUR); null when not charged. */
  perGpsTracker?: number | null;
  /** basePrice + extraVehicles × perExtraVehicle + gpsTrackers × perGpsTracker (EUR). */
  total: number;
}

export function buildRenewalReminderEmail(input: RenewalReminderInput): { subject: string; html: string; text: string } {
  const name = appName();
  const date = formatLongDate(input.renewsOn);
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

  const trackers = input.gpsTrackers && input.perGpsTracker ? input.gpsTrackers : 0;
  const addOns: string[] = [];
  if (input.extraVehicles > 0 && input.perExtraVehicle) {
    addOns.push(`${plural(input.extraVehicles, 'extra vehicle')} at ${formatEuro(input.perExtraVehicle)} each`);
  }
  if (trackers > 0) {
    addOns.push(`${plural(trackers, 'Rovora GPS tracker')} at ${formatEuro(input.perGpsTracker as number)} each`);
  }
  const breakdown = addOns.length
    ? `the ${input.planName} plan at ${formatEuro(input.basePrice)}, plus ${addOns.join(' and ')}`
    : `the ${input.planName} plan`;

  const heading = `Your ${input.planName} plan renews on ${date}`;
  const body =
    `Your yearly ${input.planName} plan renews automatically on ${date}.\n\n` +
    `Based on the ${plural(input.vehicles, 'vehicle')} you run today, the renewal comes to ${formatEuro(input.total)}: ${breakdown}. ` +
    `If your vehicle${trackers > 0 ? ' or tracker' : ''} count changes before then, the renewal follows the new count.\n\n` +
    `You don't need to do anything to carry on. To change your plan or cancel, go to billing before ${date}.`;
  const billingUrl = `${appUrl()}/fleet/billing`;
  const greeting = input.fleetName ? `Hi ${input.fleetName} team,` : 'Hi there,';
  const footnote = `You're getting this because ${input.fleetName ?? 'your fleet'} pays for ${name} yearly. Questions? Just reply to this email.`;

  const html = renderBrandedEmail({
    heading,
    greeting,
    preheader: `${formatEuro(input.total)} on ${date} for another year of ${name}.`,
    body,
    actionUrl: billingUrl,
    actionLabel: 'Go to billing',
    footnote,
  });

  const text = [heading, '', greeting, '', body.replace(/\n\n/g, '\n'), '', `Billing: ${billingUrl}`, '', footnote].join('\n');

  return { subject: heading, html, text };
}

/** Send the reminder. Never throws; returns whether the email provider accepted it. */
export async function sendRenewalReminderEmail(input: RenewalReminderInput): Promise<boolean> {
  try {
    const { subject, html, text } = buildRenewalReminderEmail(input);
    return await sendEmail({
      to: input.to,
      subject,
      html,
      text,
      replyTo: process.env.CONTACT_INBOX || 'hello@rovora.eu',
    });
  } catch (err) {
    console.error('sendRenewalReminderEmail failed:', err);
    return false;
  }
}
