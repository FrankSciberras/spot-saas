import Link from 'next/link';
import { requireRole } from '@/lib/auth/session';
import FleetShell from '@/components/fleet/FleetShell';
import { getBillingTerms, getFleetBilling } from '@/lib/billing/fleet-billing';
import { getPlans } from '@/lib/billing/plans-data';
import {
  annualPerVehiclePrice,
  annualPriceFor,
  euro,
  getPlanDef,
  monthlyPriceFor,
  offersAnnual,
  perMonthOf,
  type PlanDef,
} from '@/lib/billing/plans';
import { listFleetInvoices, hasBillingAccount } from '@/lib/billing/invoices';
import { countHostedTrackers, gpsTrackerPriceFor } from '@/lib/billing/gps-billing';
import { getCardOnFile } from '@/lib/billing/subscription';
import ManageBillingButton from './ManageBillingButton';
import CancelPlanButton from './CancelPlanButton';
import styles from './fleetBilling.module.css';

export const dynamic = 'force-dynamic';

const Check = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20 6 9 17l-5-5" />
  </svg>
);

const Arrow = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' });
}

/**
 * A usage meter row: used vs cap (null cap = unlimited). `included` marks how
 * many are covered by the plan price; the rest are billed per unit, every `unit`.
 */
function Meter({
  label,
  used,
  cap,
  included,
  perUnit,
  unit = '/ mo',
}: {
  label: string;
  used: number;
  cap: number | null;
  included?: number | null;
  perUnit?: number | null;
  unit?: string;
}) {
  const unlimited = cap === null;
  const showIncluded = included != null && !unlimited && cap > 0 && included < cap;
  const extra = included != null ? Math.max(0, used - included) : 0;
  const pct = unlimited ? Math.min(100, used > 0 ? 12 : 4) : Math.min(100, cap === 0 ? 100 : (used / cap) * 100);
  const fillClass =
    !unlimited && pct >= 100 ? `${styles.fill} ${styles.fillFull}` : !unlimited && pct >= 80 ? `${styles.fill} ${styles.fillWarn}` : styles.fill;
  return (
    <div className={styles.meter}>
      <div className={styles.meterTop}>
        <span className={styles.meterLabel}>{label}</span>
        <span className={styles.meterValue}>
          {used} <span>/ {unlimited ? '∞' : cap}</span>
        </span>
      </div>
      <div className={styles.track}>
        <div className={fillClass} style={{ width: `${pct}%` }} />
        {showIncluded && (
          <div className={styles.includedMark} style={{ left: `${(included / cap) * 100}%` }} />
        )}
      </div>
      {included != null && (
        <div className={styles.meterNote}>
          {included} included in your plan
          {extra > 0
            ? ` · ${extra} extra${perUnit ? ` × ${euro(perUnit)} ${unit}` : ''}`
            : perUnit
              ? ` · extra ones ${euro(perUnit)} ${unit} each`
              : ''}
        </div>
      )}
    </div>
  );
}

export default async function FleetBillingPage() {
  const user = await requireRole(['admin', 'staff']);
  const isAdmin = user.role === 'admin';
  const [plans, billing, invoices, terms, gpsTrackers] = await Promise.all([
    getPlans(),
    getFleetBilling(user.organization_id),
    listFleetInvoices(user.organization_id),
    getBillingTerms(user.organization_id),
    countHostedTrackers(user.organization_id),
  ]);
  const hasStripeCustomer = invoices.length > 0 || (await hasBillingAccount(user.organization_id));
  // Card free period (card on file, nothing charged yet) — and which card the
  // first charge goes to, so it's never a surprise.
  const freePeriod = !!billing.freeUntil;
  const card = freePeriod && isAdmin ? await getCardOnFile(user.organization_id) : null;

  const currentDef = getPlanDef(plans, billing.plan); // undefined while on trial
  const recommendedDef = getPlanDef(plans, billing.requiredPlan);

  // Status pill.
  const paused = billing.status === 'suspended' || billing.status === 'cancelled';
  const pill = paused
    ? { cls: styles.pillPaused, label: 'Paused' }
    : billing.cancelling
      ? { cls: styles.pillPaused, label: 'Cancelled' }
    : freePeriod
      ? { cls: styles.pillTrial, label: 'Free period' }
    : billing.onTrial
      ? { cls: styles.pillTrial, label: billing.trialExpired ? 'Free period ended' : 'Free' }
      : { cls: styles.pillActive, label: 'Active' };

  // Hero copy.
  const planTitle = billing.onTrial ? 'Free period' : currentDef?.name ?? billing.plan;
  const selfServe = !billing.onTrial && !!currentDef && !currentDef.isCustom;
  // Yearly when Stripe says so and the plan has yearly prices to show.
  const yearly = selfServe && terms.interval === 'year' && offersAnnual(currentDef!);
  const unit = yearly ? '/ yr' : '/ mo';
  // Total = plan price + vehicles beyond what it includes, per month or per year.
  // On yearly that's what the next renewal charges for today's vehicle count.
  const perVehicle = (d?: PlanDef) =>
    d && !d.isCustom && d.includedVehicles != null && d.perVehiclePrice
      ? yearly
        ? annualPerVehiclePrice(d)
        : d.perVehiclePrice
      : null;
  const extraVehicles = (d?: PlanDef) =>
    perVehicle(d) != null ? Math.max(0, billing.vehicles - (d!.includedVehicles ?? 0)) : 0;
  const basePrice = (d: PlanDef) => (yearly ? (d.annualPriceAmount as number) : d.priceAmount);
  // Rovora GPS trackers are included with the vehicles unless a per-tracker
  // price is set (ROVORA_GPS_PRICE_EUR); then they're billed on top of the
  // plan, on the same interval (a year of trackers on yearly billing).
  const gpsPrice = selfServe ? gpsTrackerPriceFor(yearly ? 'year' : 'month') : null;
  const gpsTotal = gpsPrice && gpsTrackers > 0 ? gpsPrice * gpsTrackers : 0;
  const gpsNote = gpsTotal
    ? ` + ${gpsTrackers} Rovora GPS tracker${gpsTrackers === 1 ? '' : 's'} × ${euro(gpsPrice!)}`
    : '';
  const total = selfServe
    ? (yearly
        ? (annualPriceFor(currentDef!, billing.vehicles) as number)
        : monthlyPriceFor(currentDef!, billing.vehicles)) + gpsTotal
    : 0;
  // What the plan costs once paid, e.g. '€55 / mo' or '€336 / yr'.
  const priceNow = selfServe ? `${euro(total)} ${unit}` : null;
  const priceLabel = billing.onTrial || freePeriod
    ? 'Free'
    : selfServe
      ? euro(total)
      : currentDef?.priceLabel ?? '—';
  const priceUnit = billing.onTrial
    ? 'for now'
    : freePeriod
      ? `until ${fmtDate(billing.freeUntil)}`
      : selfServe ? unit : currentDef?.priceUnit ?? '';
  const trialYearly = recommendedDef ? annualPriceFor(recommendedDef, billing.vehicles) : null;
  const breakdown = selfServe
    ? extraVehicles(currentDef) > 0
      ? `${euro(basePrice(currentDef!))} plan (${currentDef!.includedVehicles} vehicles included) + ${extraVehicles(currentDef)} extra vehicle${extraVehicles(currentDef) === 1 ? '' : 's'} × ${euro(perVehicle(currentDef)!)}${gpsNote}`
      : currentDef!.includedVehicles != null
        ? `Includes ${currentDef!.includedVehicles} vehicles${perVehicle(currentDef) ? ` · ${euro(perVehicle(currentDef)!)} ${unit} per extra vehicle` : ''}${gpsNote}`
        : gpsNote ? `${euro(basePrice(currentDef!))} plan${gpsNote}` : null
    : billing.onTrial && recommendedDef && !recommendedDef.isCustom
      ? `On ${recommendedDef.name} your ${billing.vehicles} vehicle${billing.vehicles === 1 ? '' : 's'} would be ${euro(monthlyPriceFor(recommendedDef, billing.vehicles))} / mo${trialYearly != null ? `, or ${euro(trialYearly)} a year if you pay yearly` : ''}`
      : null;

  const periodEnd = terms.periodEnd ? fmtDate(terms.periodEnd) : null;
  const cardText = card ? ` on your ${card.brand} ending ${card.last4}` : '';
  const subline = freePeriod
    ? billing.cancelling
      ? `Cancelled — you won’t be charged. Rovora stays open until ${fmtDate(billing.freeUntil)}.`
      : `Then ${priceNow ?? 'your plan price'}${cardText} from ${fmtDate(billing.freeUntil)}. Cancel any time before then and you pay nothing.`
    : billing.cancelling && !paused
      ? `Cancelled — no more charges. Rovora stays open until ${periodEnd ?? 'the end of this billing period'}.`
    : billing.onTrial
    ? billing.trialExpired
      ? 'Your free period has ended — choose a plan to keep managing your fleet.'
      : `${billing.trialDaysLeft} free day${billing.trialDaysLeft === 1 ? '' : 's'} left · ends ${fmtDate(billing.trialEndsAt)}`
    : paused
      ? `This fleet has been ${billing.status}. Choose a plan to reactivate it.`
      : yearly
        ? `Billed yearly${periodEnd ? ` · renews on ${periodEnd}` : ''} · works out to ${euro(perMonthOf(total))} / mo`
        : terms.hasSubscription && periodEnd
          ? `Billed monthly · next payment on ${periodEnd}`
          : 'Billed monthly · active subscription';

  // Which features to show: current plan, or the recommended one during trial.
  const featureDef = currentDef ?? recommendedDef;
  const featuresHeading = billing.onTrial
    ? `What you’ll get on ${recommendedDef?.name ?? 'a paid plan'}`
    : 'Included in your plan';

  // Limits to chart against (current plan, or recommended during trial).
  const limitDef = currentDef ?? recommendedDef;
  const ctaLabel = billing.onTrial ? 'Choose a plan' : 'Change plan';

  return (
    <FleetShell user={user} title="Billing & plan">
      <div className={styles.container}>
        {/* Current plan */}
        <div className={styles.hero}>
          <div className={styles.heroLeft}>
            <div className={styles.eyebrow}>Current plan</div>
            <div className={styles.planName}>
              {planTitle}
              <span className={`${styles.pill} ${pill.cls}`}>
                <span className={styles.pillDot} />
                {pill.label}
              </span>
            </div>
            <div className={styles.price}>
              <strong>{priceLabel}</strong> {priceUnit}
            </div>
            {breakdown && <div className={styles.priceBreakdown}>{breakdown}</div>}
            <div className={styles.subline}>{subline}</div>
          </div>
          <div className={styles.heroRight}>
            {isAdmin ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-end' }}>
                <Link href="/billing" className={styles.btnPrimary}>
                  {ctaLabel} <Arrow />
                </Link>
                {hasStripeCustomer && <ManageBillingButton className={styles.btnGhost} />}
                {(freePeriod || billing.cancelling) && !paused && (
                  <CancelPlanButton
                    cancelling={billing.cancelling}
                    freePeriod={freePeriod}
                    endsLabel={freePeriod ? fmtDate(billing.freeUntil) : periodEnd ?? 'the end of this billing period'}
                    className={styles.btnGhost}
                    primaryClassName={styles.btnPrimary}
                  />
                )}
              </div>
            ) : (
              <div className={styles.staffNote}>Only a fleet admin can change the plan.</div>
            )}
          </div>
        </div>

        {/* Invoices — straight from Stripe, newest first */}
        <div className={styles.card} style={{ marginBottom: 16 }}>
          <div className={styles.cardHead}>Invoices</div>
          {invoices.length === 0 ? (
            <div className={styles.cardBody} style={{ fontSize: 13, color: 'var(--text-3)' }}>
              {freePeriod
                ? billing.cancelling
                  ? 'No invoices — you cancelled during your free period, so nothing is charged.'
                  : `No invoices yet — the first one is on ${fmtDate(billing.freeUntil)}.`
                : billing.onTrial
                  ? 'No invoices yet — nothing is charged during your free period.'
                  : 'No invoices yet.'}
            </div>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.invoiceTable}>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Invoice</th>
                    <th>Description</th>
                    <th className={styles.num}>Amount</th>
                    <th>Status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map((inv) => (
                    <tr key={inv.id}>
                      <td>{fmtDate(inv.date)}</td>
                      <td className="mono">{inv.number ?? '—'}</td>
                      <td>{inv.description}</td>
                      <td className={`${styles.num} mono`}>
                        {inv.amount.toLocaleString('en-MT', { style: 'currency', currency: inv.currency })}
                      </td>
                      <td>
                        <span className={`${styles.invStatus} ${inv.status === 'paid' ? styles.invPaid : inv.status === 'open' ? styles.invOpen : ''}`}>
                          {inv.status === 'paid' ? 'Paid' : inv.status === 'open' ? 'Due' : inv.status}
                        </span>
                      </td>
                      <td className={styles.invLinks}>
                        {inv.pdfUrl && <a href={inv.pdfUrl} target="_blank" rel="noopener noreferrer">PDF</a>}
                        {inv.hostedUrl && <a href={inv.hostedUrl} target="_blank" rel="noopener noreferrer">{inv.status === 'open' ? 'Pay' : 'View'}</a>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className={styles.grid}>
          {/* Usage */}
          <div className={styles.card}>
            <div className={styles.cardHead}>Usage</div>
            <div className={styles.cardBody}>
              <Meter label="Drivers" used={billing.drivers} cap={limitDef?.maxDrivers ?? null} />
              <Meter
                label="Vehicles"
                used={billing.vehicles}
                cap={limitDef?.maxVehicles ?? null}
                included={limitDef && !limitDef.isCustom ? limitDef.includedVehicles : null}
                perUnit={perVehicle(limitDef)}
                unit={unit}
              />
              {yearly && !freePeriod && (
                <div style={{ marginTop: 14, fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-3)' }}>
                  On yearly billing, a vehicle{gpsTrackers > 0 ? ' or GPS tracker' : ''} you add is charged straight away for the rest of your year.
                  {gpsTrackers > 0 ? 'Ones' : 'Vehicles'} you remove come off at your renewal{periodEnd ? ` on ${periodEnd}` : ''}.
                </div>
              )}
              {billing.overLimit && recommendedDef && (
                <div style={{ marginTop: 16, fontSize: 12.5, color: 'var(--warn)' }}>
                  You’ve outgrown this plan — the {recommendedDef.name} plan or higher is needed for your fleet size.
                </div>
              )}
            </div>
          </div>

          {/* Features */}
          <div className={styles.card}>
            <div className={styles.cardHead}>{featuresHeading}</div>
            <div className={styles.cardBody}>
              {featureDef?.features?.length ? (
                <ul className={styles.features}>
                  {featureDef.features.map((f) => (
                    <li key={f}>
                      <span className={styles.tick}><Check /></span>
                      {f}
                    </li>
                  ))}
                </ul>
              ) : (
                <div style={{ fontSize: 13, color: 'var(--text-3)' }}>
                  Full access to every feature, free.
                </div>
              )}
            </div>
          </div>
        </div>

        <div className={styles.note}>
          <span>
            Questions about billing or need a custom plan?{' '}
            <a href="mailto:hello@rovora.eu?subject=Billing%20question">Talk to us</a>.
          </span>
        </div>
      </div>
    </FleetShell>
  );
}
