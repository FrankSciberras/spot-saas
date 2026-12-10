import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { isPlatformAdmin } from '@/lib/auth/platform';
import { getStripe, isStripeEnabled } from '@/lib/billing/stripe';
import { RENEWAL_WINDOW_MS, syncExtraVehicleBilling } from '@/lib/billing/vehicle-billing';
import { syncGpsTrackerBilling } from '@/lib/billing/gps-billing';
import { sendDueRenewalReminders, type ReminderRun } from '@/lib/billing/renewal-reminder';

export const dynamic = 'force-dynamic';

/** Rows whose period ended this long ago are still checked, in case a webhook lagged. */
const LOOKBACK_MS = 48 * 60 * 60 * 1000;

/**
 * GET /api/cron/billing-renewals
 * Before a yearly plan renews, bring its extra-vehicles line down to what the
 * fleet actually runs, so the renewal bills next year correctly. Mid-year,
 * removed vehicles stay billed (they were paid for the year — see
 * lib/billing/vehicle-billing); this job is what applies those reductions
 * "at renewal", per the 08 Dec 2026 pricing brief.
 *
 * It runs the normal extra-vehicle and Rovora GPS tracker syncs for every
 * yearly fleet whose period ends within the renewal window; inside that window
 * each sync sets the exact count with no proration. Idempotent — safe to run
 * late or twice.
 *
 * It also emails each yearly fleet a reminder 14 days before it renews
 * (lib/billing/renewal-reminder), once per renewal.
 *
 * Authorization (either is accepted):
 *   1. A scheduler presents the shared secret:
 *        Authorization: Bearer <CRON_SECRET>   (or  ?secret=<CRON_SECRET>)
 *   2. A signed-in platform admin (so it can be triggered manually).
 * If CRON_SECRET is unset, only a platform admin can run it (never left open).
 */
async function authorize(request: Request): Promise<boolean> {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const header = request.headers.get('authorization');
    const url = new URL(request.url);
    if (header === `Bearer ${secret}` || url.searchParams.get('secret') === secret) return true;
  }
  return isPlatformAdmin();
}

export async function GET(request: Request) {
  if (!(await authorize(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!isStripeEnabled()) {
    return NextResponse.json({ ok: true, checked: 0, skipped: 'Stripe not configured' });
  }

  try {
    const now = Date.now();
    const { data, error } = await createAdminClient()
      .from('organizations')
      .select('id')
      .eq('billing_interval', 'year')
      .not('stripe_subscription_id', 'is', null)
      .gte('current_period_end', new Date(now - LOOKBACK_MS).toISOString())
      .lte('current_period_end', new Date(now + RENEWAL_WINDOW_MS).toISOString());
    if (error) throw error;

    const orgs = (data as { id: string }[] | null) ?? [];
    const errors: { organizationId: string; error: string }[] = [];
    const syncs = [
      ['extra vehicles', (id: string) => syncExtraVehicleBilling(id)],
      ['GPS trackers', (id: string) => syncGpsTrackerBilling(id)],
    ] as const;
    for (const org of orgs) {
      // Each line separately, so a problem with one never leaves the other unsynced.
      for (const [what, sync] of syncs) {
        try {
          await sync(org.id);
        } catch (e) {
          console.error(`billing-renewals: ${what} sync failed for org ${org.id}:`, e);
          errors.push({ organizationId: org.id, error: `${what}: ${e instanceof Error ? e.message : String(e)}` });
        }
      }
    }

    // Reminders run separately so a problem there never stops the renewal sync.
    let reminders: ReminderRun | { error: string };
    try {
      reminders = await sendDueRenewalReminders(getStripe(), now);
    } catch (e) {
      console.error('billing-renewals: renewal reminders failed:', e);
      reminders = { error: e instanceof Error ? e.message : String(e) };
    }

    return NextResponse.json({
      ok: errors.length === 0 && !('error' in reminders) && reminders.failed === 0,
      checked: orgs.length,
      errors,
      reminders,
    });
  } catch (error) {
    console.error('Error in GET /api/cron/billing-renewals:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
