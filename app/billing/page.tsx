import Link from 'next/link';
import { requireRole } from '@/lib/auth/session';
import { createClient } from '@/lib/supabase/server';
import { getBillingTerms, getFleetBilling } from '@/lib/billing/fleet-billing';
import { getPlans } from '@/lib/billing/plans-data';
import { getPlanDef } from '@/lib/billing/plans';
import { isStripeEnabled } from '@/lib/billing/stripe';
import { rovoraFontVars } from '@/lib/rovoraFonts';
import PlanPicker from './PlanPicker';
import styles from './billing.module.css';

export const dynamic = 'force-dynamic';

/**
 * Upgrade / trial-status screen. Lives OUTSIDE /fleet so a locked fleet can
 * reach it without tripping the fleet layout gate. Shown when:
 *   - the fleet's trial has expired, or it outgrew its plan (locked), or
 *   - an operator wants to upgrade early during the trial.
 */
export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<{ checkout?: string }>;
}) {
  const user = await requireRole(['admin', 'staff']);
  const supabase = await createClient();
  const [plans, billing, terms, { data: org }, { checkout }] = await Promise.all([
    getPlans(),
    getFleetBilling(user.organization_id),
    getBillingTerms(user.organization_id),
    supabase
      .from('organizations')
      .select('stripe_customer_id')
      .eq('id', user.organization_id)
      .single(),
    searchParams,
  ]);
  const isAdmin = user.role === 'admin';
  const canManageBilling = isStripeEnabled() && !!org?.stripe_customer_id;
  // Show plan NAMES ("Pro"), never internal keys ("growth").
  const nameOf = (key: string) => getPlanDef(plans, key)?.name ?? key;
  const planName = nameOf(billing.plan);
  const yearly = !billing.onTrial && terms.interval === 'year';

  let heading: string;
  let sub: string;

  if (billing.trialExpired) {
    heading = 'Your free period has ended';
    sub = `The free period for ${user.organization_name} is over. Choose a plan to keep managing your fleet.`;
  } else if (billing.overLimit) {
    heading = `You've outgrown the ${planName} plan`;
    sub = `${user.organization_name} now has ${billing.drivers} drivers and ${billing.vehicles} vehicles. Adding more is paused until you move up to the ${nameOf(billing.requiredPlan)} plan (or remove the extras).`;
  } else if (billing.status === 'suspended' || billing.status === 'cancelled') {
    heading = 'Your fleet is paused';
    sub = `${user.organization_name} has been ${billing.status}. Choose a plan to reactivate it.`;
  } else if (billing.onTrial) {
    heading = `You're using Rovora free`;
    sub = `${billing.trialDaysLeft} free day${billing.trialDaysLeft === 1 ? '' : 's'} left. No card needed until you choose to upgrade.`;
  } else {
    const on = (iso: string) =>
      new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Malta' });
    heading = `You're on the ${planName} plan`;
    sub =
      terms.cancelAtPeriodEnd && terms.periodEnd
        ? `${user.organization_name}'s plan is cancelled and stays active until ${on(terms.periodEnd)}.`
        : yearly && terms.periodEnd
          ? `Paid yearly · renews on ${on(terms.periodEnd)}.`
          : `Manage ${user.organization_name}'s subscription.`;
  }

  return (
    <div className={`${styles.page} ${rovoraFontVars}`}>
      <div className={styles.inner}>
        <div className={styles.head}>
          <div className={styles.brand}>
            <img src="/logo-full.png" alt="Rovora" className={styles.brandLogo} />
          </div>
          <h1>{heading}</h1>
          <p>{sub}</p>
        </div>

        {checkout === 'success' && (
          <div className={`${styles.notice} ${styles.noticeOk}`}>
            Payment received — your plan is being activated. This can take a few seconds to reflect.
          </div>
        )}
        {checkout === 'cancelled' && (
          <div className={`${styles.notice} ${styles.noticeWarn}`}>
            Checkout cancelled — you haven&apos;t been charged. Pick a plan whenever you&apos;re ready.
          </div>
        )}

        <div className={styles.statusBar}>
          <span className={styles.chip}>
            Plan: <strong>{billing.onTrial ? 'Free' : planName}</strong>
            {yearly && ' · paid yearly'}
          </span>
          <span className={styles.chip}>
            Drivers: <strong>{billing.drivers}</strong>
          </span>
          <span className={styles.chip}>
            Vehicles: <strong>{billing.vehicles}</strong>
          </span>
          {billing.onTrial && !billing.trialExpired && (
            <span className={`${styles.chip} ${styles.chipWarn}`}>
              Free period ends in <strong>{billing.trialDaysLeft} days</strong>
            </span>
          )}
        </div>

        <PlanPicker
          plans={plans}
          currentPlan={billing.plan}
          requiredPlan={billing.requiredPlan}
          isAdmin={isAdmin}
          canManageBilling={canManageBilling}
          vehicles={billing.vehicles}
          currentInterval={billing.onTrial ? 'month' : terms.interval}
          hasSubscription={terms.hasSubscription}
        />

        {!billing.locked && (
          <p className={styles.foot}>
            <Link href="/fleet">← Back to your dashboard</Link>
          </p>
        )}
      </div>
    </div>
  );
}
