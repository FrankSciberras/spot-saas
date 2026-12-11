'use client';

import { useState, useTransition } from 'react';
import { activatePlanAction, openBillingPortalAction } from '@/lib/actions/billing';
import {
  annualPerVehiclePrice,
  annualPriceFor,
  annualSavingFor,
  euro,
  minAnnualDiscountPercent,
  monthlyPriceFor,
  offersAnnual,
  perMonthOf,
  planRank,
  type BillingInterval,
  type Plan,
  type PaidPlan,
  type PlanDef,
} from '@/lib/billing/plans';
import { createClient } from '@/lib/supabase/client';
import IntervalToggle from '@/components/billing/IntervalToggle';
import styles from './billing.module.css';

const Check = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20 6L9 17l-5-5" />
  </svg>
);

interface Props {
  plans: PlanDef[];
  currentPlan: Plan;
  requiredPlan: PaidPlan;
  isAdmin: boolean;
  /** Show the "Manage billing" portal button (org already has a Stripe customer). */
  canManageBilling?: boolean;
  /** The fleet's vehicle count — drives the "for your N vehicles" total. */
  vehicles?: number;
  /** How the fleet's subscription bills today (monthly when it has none). */
  currentInterval?: BillingInterval;
  /** A live Stripe subscription exists: a change is made in place and charged at once. */
  hasSubscription?: boolean;
  /**
   * That subscription is still in its card free period: nothing has been
   * charged, so any change (yearly ↔ monthly, smaller plan) is free.
   */
  freePeriodRunning?: boolean;
  /**
   * The fleet still has free days ('12 January'): picking a plan saves the
   * card and first charges it then. null = charged on checkout.
   */
  freeUntilLabel?: string | null;
  /** Highlight the 'Most popular' plan (new sign-ups adding their card) rather than the smallest that fits. */
  recommendPopular?: boolean;
}

const UNEXPECTED = 'Something went wrong. Please try again, or contact support if it keeps happening.';
/** redirect() inside a server action surfaces as this error — let Next handle it. */
const isRedirect = (e: unknown) => String((e as { digest?: string } | null)?.digest ?? '').startsWith('NEXT_REDIRECT');

export default function PlanPicker({
  plans,
  currentPlan,
  requiredPlan,
  isAdmin,
  canManageBilling = false,
  vehicles = 0,
  currentInterval = 'month',
  hasSubscription = false,
  freePeriodRunning = false,
  freeUntilLabel = null,
  recommendPopular = false,
}: Props) {
  const popular = recommendPopular ? plans.find((p) => p.isPopular && !p.isCustom) : undefined;
  const recommended =
    popular && planRank(plans, popular.id) >= planRank(plans, requiredPlan) ? popular.id : requiredPlan;
  const extra = (plan: PlanDef) =>
    plan.includedVehicles != null && plan.perVehiclePrice
      ? Math.max(0, vehicles - plan.includedVehicles)
      : 0;
  const savePercent = minAnnualDiscountPercent(plans);
  const [period, setPeriod] = useState<BillingInterval>(currentInterval);
  const yearly = period === 'year' && savePercent != null;
  // Yearly subscribers can only move up, and only stay yearly, from here —
  // except during their free period, when nothing has been charged yet.
  const onYearly = hasSubscription && currentInterval === 'year' && !freePeriodRunning;

  const [error, setError] = useState('');
  const [pendingPlan, setPendingPlan] = useState<PaidPlan | null>(null);
  // A paying fleet switching to yearly is charged on the spot — confirm first.
  const [confirming, setConfirming] = useState<PaidPlan | null>(null);
  const [portalPending, setPortalPending] = useState(false);
  const [isPending, startTransition] = useTransition();

  const changePeriod = (next: BillingInterval) => {
    setPeriod(next);
    setConfirming(null);
    setError('');
  };

  const choose = (plan: PaidPlan) => {
    setError('');
    setConfirming(null);
    setPendingPlan(plan);
    startTransition(async () => {
      try {
        const result = await activatePlanAction(plan, yearly ? 'year' : 'month');
        if (result && 'url' in result && result.url) {
          // Stripe Checkout, or back to /billing after an in-place change.
          window.location.assign(result.url);
          return;
        }
        if (result && 'error' in result && result.error) {
          setError(result.error);
          setPendingPlan(null);
        }
        // Stub path: the action revalidates + redirects to /fleet itself.
      } catch (e) {
        if (isRedirect(e)) throw e;
        console.error('activatePlanAction failed:', e);
        setError(UNEXPECTED);
        setPendingPlan(null);
      }
    });
  };

  const manageBilling = () => {
    setError('');
    setPortalPending(true);
    startTransition(async () => {
      try {
        const result = await openBillingPortalAction();
        if ('url' in result && result.url) {
          window.location.assign(result.url);
          return;
        }
        if ('error' in result) setError(result.error);
      } catch (e) {
        if (isRedirect(e)) throw e;
        console.error('openBillingPortalAction failed:', e);
        setError(UNEXPECTED);
      }
      setPortalPending(false);
    });
  };

  const handleSignOut = async () => {
    const supabase = createClient();
    await supabase.auth.signOut();
    window.location.assign('/login');
  };

  return (
    <>
      {error && <div className={styles.error}>{error}</div>}

      {!isAdmin && (
        <div className={styles.staffNote}>
          Only a fleet admin can choose a plan. Please ask your fleet&apos;s admin to upgrade.
        </div>
      )}

      {freeUntilLabel && isAdmin && (
        <div className={styles.staffNote}>
          Nothing is charged today. Your card is first charged on <strong>{freeUntilLabel}</strong>
          {yearly ? ' for a full year' : ''} — cancel any time before then from Billing and you pay nothing.
        </div>
      )}

      {savePercent != null && (
        <IntervalToggle value={yearly ? 'year' : 'month'} onChange={changePeriod} savePercent={savePercent} disabled={isPending} />
      )}

      <div className={styles.grid}>
        {plans.map((plan) => {
          const isRequired = plan.id === recommended;
          const tooSmall = planRank(plans, plan.id) < planRank(plans, requiredPlan);
          const isCurrent = plan.id === currentPlan && (yearly ? 'year' : 'month') === currentInterval;
          const annual = yearly ? annualPriceFor(plan, vehicles) : null;
          const saving = annual != null ? annualSavingFor(plan, vehicles) : null;
          // Changes a yearly subscription can't make here (they wait for renewal).
          const blocked = isCurrent || plan.isCustom
            ? null
            : onYearly && !yearly
              ? 'Switching to monthly happens at your renewal. Contact us to set it up.'
              : onYearly && planRank(plans, plan.id) < planRank(plans, currentPlan)
                ? 'Moving to a smaller plan happens at your renewal. Contact us to set it up.'
                : yearly && !offersAnnual(plan)
                  ? 'Not available with annual billing'
                  : null;
          // Charged straight away (no Stripe Checkout page in between).
          const chargesNow = hasSubscription && yearly && !freePeriodRunning;
          return (
            <div key={plan.id} className={`${styles.card} ${isRequired ? styles.required : ''}`}>
              {isRequired && <span className={styles.recommend}>Recommended</span>}
              <div className={styles.planName}>{plan.name}</div>
              <div className={styles.price}>
                {yearly && offersAnnual(plan) ? (
                  <>
                    {euro(plan.annualPriceAmount as number)}
                    <span> / yr</span>
                  </>
                ) : (
                  <>
                    {plan.priceLabel}
                    {plan.priceUnit && <span> {plan.priceUnit}</span>}
                  </>
                )}
              </div>
              {!plan.isCustom && plan.includedVehicles != null && (
                <p className={styles.vehicleNote}>
                  {plan.includedVehicles} vehicles included
                  {plan.perVehiclePrice
                    ? yearly && offersAnnual(plan)
                      ? ` · ${euro(annualPerVehiclePrice(plan) ?? 0)} per extra vehicle a year`
                      : ` · ${euro(plan.perVehiclePrice)} per extra vehicle`
                    : ''}
                </p>
              )}
              {!plan.isCustom && !tooSmall && vehicles > 0 && (
                annual != null ? (
                  <p className={styles.yourPrice}>
                    For your {vehicles} vehicle{vehicles === 1 ? '' : 's'}:{' '}
                    <strong>{euro(annual)} / yr</strong>
                    {extra(plan) > 0 && (
                      <span>
                        {' '}({euro(plan.annualPriceAmount as number)} + {extra(plan)} × {euro(annualPerVehiclePrice(plan) ?? 0)})
                      </span>
                    )}
                    <span className={styles.yourPriceSub}>
                      {euro(perMonthOf(annual))} / mo{saving != null && saving > 0 ? ` · you save ${euro(saving)} a year` : ''}
                    </span>
                  </p>
                ) : (
                  <p className={styles.yourPrice}>
                    For your {vehicles} vehicle{vehicles === 1 ? '' : 's'}:{' '}
                    <strong>{euro(monthlyPriceFor(plan, vehicles))} / mo</strong>
                    {extra(plan) > 0 && (
                      <span>
                        {' '}({euro(plan.priceAmount)} + {extra(plan)} × {euro(plan.perVehiclePrice ?? 0)})
                      </span>
                    )}
                  </p>
                )
              )}
              <ul className={styles.features}>
                {plan.features.map((f) => (
                  <li key={f}>
                    <Check />
                    {f}
                  </li>
                ))}
              </ul>
              {isAdmin && (
                plan.isCustom ? (
                  <a
                    className={styles.btn}
                    href={plan.ctaHref ?? 'mailto:hello@rovora.eu'}
                  >
                    {plan.ctaLabel ?? 'Contact us'}
                  </a>
                ) : confirming === plan.id && annual != null ? (
                  <div className={styles.confirm}>
                    <p>
                      {onYearly
                        ? `Your card is charged the difference for the rest of your year today. Your renewal date doesn’t change.`
                        : `Your card is charged ${euro(annual)} today for a year of ${plan.name}, less credit for the unused part of your current month. It renews every year from today.`}
                    </p>
                    <div className={styles.confirmActions}>
                      <button
                        type="button"
                        className={`${styles.btn} ${styles.btnPrimary}`}
                        disabled={isPending}
                        onClick={() => choose(plan.id)}
                      >
                        Confirm and pay
                      </button>
                      <button type="button" className={styles.btn} disabled={isPending} onClick={() => setConfirming(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className={`${styles.btn} ${isRequired ? styles.btnPrimary : ''}`}
                      disabled={isPending || tooSmall || isCurrent || !!blocked}
                      onClick={() => (chargesNow && annual != null ? setConfirming(plan.id) : choose(plan.id))}
                    >
                      {isCurrent
                        ? 'Current plan'
                        : isPending && pendingPlan === plan.id
                          ? freeUntilLabel ? 'Opening…' : 'Activating…'
                          : freeUntilLabel
                            ? `Start free on ${plan.name}`
                            : `Choose ${plan.name}${yearly && plan.id === currentPlan ? ' yearly' : ''}`}
                    </button>
                    {tooSmall ? (
                      <p className={styles.tooSmall}>Too small for your fleet</p>
                    ) : blocked ? (
                      <p className={styles.tooSmall}>{blocked}</p>
                    ) : null}
                  </>
                )
              )}
            </div>
          );
        })}
      </div>

      {isAdmin && canManageBilling && (
        <div className={styles.manageRow}>
          <button
            type="button"
            className={styles.btn}
            disabled={isPending || portalPending}
            onClick={manageBilling}
          >
            {portalPending ? 'Opening…' : 'Manage billing · update card or cancel'}
          </button>
        </div>
      )}

      <p className={styles.foot}>
        Need help choosing? <a href="/contact">Talk to us</a> · or{' '}
        <button type="button" className={styles.signout} onClick={handleSignOut}>
          sign out
        </button>
      </p>
    </>
  );
}
