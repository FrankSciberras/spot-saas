'use client';

import { useState, useTransition } from 'react';
import { activatePlanAction, openBillingPortalAction } from '@/lib/actions/billing';
import { planRank, monthlyPriceFor, type Plan, type PaidPlan, type PlanDef } from '@/lib/billing/plans';
import { createClient } from '@/lib/supabase/client';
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
  /**
   * The fleet still has free days ('12 January'): picking a plan saves the
   * card and first charges it then. null = charged on checkout.
   */
  freeUntilLabel?: string | null;
  /** Highlight the 'Most popular' plan (new sign-ups adding their card) rather than the smallest that fits. */
  recommendPopular?: boolean;
}

const euro = (n: number) => `€${Number.isInteger(n) ? n : n.toFixed(2)}`;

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
  const [error, setError] = useState('');
  const [pendingPlan, setPendingPlan] = useState<PaidPlan | null>(null);
  const [portalPending, setPortalPending] = useState(false);
  const [isPending, startTransition] = useTransition();

  const choose = (plan: PaidPlan) => {
    setError('');
    setPendingPlan(plan);
    startTransition(async () => {
      try {
        const result = await activatePlanAction(plan);
        if (result && 'url' in result && result.url) {
          // Stripe Checkout — hand off to the hosted payment page.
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
          Nothing is charged today. Your card is first charged on <strong>{freeUntilLabel}</strong> — cancel any time
          before then from Billing and you pay nothing.
        </div>
      )}

      <div className={styles.grid}>
        {plans.map((plan) => {
          const isRequired = plan.id === recommended;
          const tooSmall = planRank(plans, plan.id) < planRank(plans, requiredPlan);
          const isCurrent = plan.id === currentPlan;
          return (
            <div key={plan.id} className={`${styles.card} ${isRequired ? styles.required : ''}`}>
              {isRequired && <span className={styles.recommend}>Recommended</span>}
              <div className={styles.planName}>{plan.name}</div>
              <div className={styles.price}>
                {plan.priceLabel}
                {plan.priceUnit && <span> {plan.priceUnit}</span>}
              </div>
              {!plan.isCustom && plan.includedVehicles != null && (
                <p className={styles.vehicleNote}>
                  {plan.includedVehicles} vehicles included
                  {plan.perVehiclePrice ? ` · ${euro(plan.perVehiclePrice)} per extra vehicle` : ''}
                </p>
              )}
              {!plan.isCustom && !tooSmall && vehicles > 0 && (
                <p className={styles.yourPrice}>
                  For your {vehicles} vehicle{vehicles === 1 ? '' : 's'}:{' '}
                  <strong>{euro(monthlyPriceFor(plan, vehicles))} / mo</strong>
                  {extra(plan) > 0 && (
                    <span>
                      {' '}({euro(plan.priceAmount)} + {extra(plan)} × {euro(plan.perVehiclePrice ?? 0)})
                    </span>
                  )}
                </p>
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
                ) : (
                  <>
                    <button
                      type="button"
                      className={`${styles.btn} ${isRequired ? styles.btnPrimary : ''}`}
                      disabled={isPending || tooSmall || isCurrent}
                      onClick={() => choose(plan.id)}
                    >
                      {isCurrent
                        ? 'Current plan'
                        : isPending && pendingPlan === plan.id
                          ? freeUntilLabel ? 'Opening…' : 'Activating…'
                          : freeUntilLabel
                            ? `Start free on ${plan.name}`
                            : `Choose ${plan.name}`}
                    </button>
                    {tooSmall && <p className={styles.tooSmall}>Too small for your fleet</p>}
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
