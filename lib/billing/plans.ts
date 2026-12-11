// =============================================================================
// BILLING — PLANS, LIMITS & FLEET BILLING STATUS (client-safe)
// =============================================================================
// A fleet starts on a no-card `trial` with full access (30 days unless the
// admin has set a different length or campaign — see ./trial-offer). When the trial
// ends it must move onto a paid plan; the required tier is driven by usage —
// BOTH drivers and vehicles are checked and the higher count wins.
//
// The plan CATALOGUE is now DB-backed and edited by the platform admin (see the
// `plans` table + lib/actions/plans.ts). This module stays CLIENT-SAFE: it holds
// only types, pure catalogue helpers (which take the loaded PlanDef[] as an
// argument) and a hardcoded FALLBACK_PLANS used if the DB read ever fails. The
// server-only DB loader lives in ./plans-data; the status resolver in
// ./fleet-billing.
//
// `trial` is a built-in STATE, not a sellable package, so it never appears in
// the catalogue — only as the `Plan` value 'trial'.
// =============================================================================

/** Any plan key. 'trial' is the built-in free state; everything else is a
 *  package `key` from the `plans` table (e.g. 'starter', 'growth', custom). */
export type Plan = string;
/** A paid package key — any catalogue key (i.e. not 'trial'). */
export type PaidPlan = string;

export const TRIAL_PLAN = 'trial';

/** How often a subscription bills. Matches Stripe's recurring.interval. */
export type BillingInterval = 'month' | 'year';

/** Narrow untrusted input (form / server-action argument) to a BillingInterval. */
export function parseBillingInterval(value: unknown): BillingInterval {
  return value === 'year' ? 'year' : 'month';
}

export interface PlanDef {
  /** Catalogue key — matches organizations.plan. */
  id: PaidPlan;
  name: string;
  blurb: string | null;
  /** Display price, e.g. '€49', 'Custom'. */
  priceLabel: string;
  /** Display suffix, e.g. '/ mo', '/ vehicle / mo'. null = no suffix. */
  priceUnit: string | null;
  /** Monthly amount per account used for MRR/ARR maths (0 for custom). */
  priceAmount: number;
  /** e.g. 'Up to 10 vehicles · billed monthly'. */
  billingNote: string | null;
  /** Short cap summary, e.g. 'Up to 10 drivers & vehicles'. */
  capLabel: string | null;
  /** Max drivers / vehicles. null = unlimited. */
  maxDrivers: number | null;
  maxVehicles: number | null;
  /** Vehicles covered by the base price. null = unlimited included. */
  includedVehicles: number | null;
  /** Price per vehicle beyond `includedVehicles`. null = no per-vehicle add-on. */
  perVehiclePrice: number | null;
  /** Yearly charge for the base plan. null = no yearly option. */
  annualPriceAmount: number | null;
  /** Yearly charge per extra vehicle. null = 12 × perVehiclePrice (no discount). */
  annualPerVehiclePrice: number | null;
  features: string[];
  /** Accent colour token or hex. */
  color: string | null;
  /** Marketing CTA button text. */
  ctaLabel: string | null;
  /** Marketing CTA target. null = self-serve trial signup. */
  ctaHref: string | null;
  /** Custom-priced (no self-serve activation). */
  isCustom: boolean;
  /** 'Most popular' marketing badge. */
  isPopular: boolean;
  /** Catalogue order — also the limit ranking. */
  sortOrder: number;
  /** Stripe recurring Price id; null when the plan isn't wired to Stripe yet. */
  stripePriceId: string | null;
  /** Stripe Product id; checkout resolves its default price when no explicit price is set. */
  stripeProductId: string | null;
  /** Does this tier include the public REST API? */
  apiEnabled: boolean;
  /** Requests per minute per API key. null = unlimited. */
  apiRateLimitPerMin: number | null;
  /** Requests per day per API key. null = unlimited. */
  apiRateLimitPerDay: number | null;
  /** How many live API keys a fleet on this tier may hold. */
  apiMaxKeys: number;
}

/**
 * DEFAULT trial length only. The live length (and any campaign) is admin-set
 * in /admin → Trials — read it via lib/billing/trial-offer(-data), not this.
 */
export const TRIAL_DAYS = 30;

// Resilience fallback — mirrors the seed in 20260603_dynamic_plans.sql. Used
// only when the DB catalogue can't be loaded so the app still renders + gates.
export const FALLBACK_PLANS: PlanDef[] = [
  {
    id: 'starter',
    name: 'Starter',
    blurb: 'For solo owners & very small fleets getting off spreadsheets.',
    priceLabel: '€9',
    priceUnit: '/ mo',
    priceAmount: 9,
    billingNote: '3 vehicles included · €4 per extra car',
    capLabel: 'Up to 6 vehicles',
    maxDrivers: 6,
    maxVehicles: 6,
    includedVehicles: 3,
    perVehiclePrice: 4,
    annualPriceAmount: 84,
    annualPerVehiclePrice: 38.4,
    features: ['Vehicles, drivers & shifts', 'Weekly rosters', 'Live GPS map (basic)', 'Service & damage logging', 'Free driver app', 'Email support'],
    color: 'var(--text-2)',
    ctaLabel: 'Get started free',
    ctaHref: null,
    isCustom: false,
    isPopular: false,
    sortOrder: 1,
    stripePriceId: null,
    stripeProductId: null,
    apiEnabled: false,
    apiRateLimitPerMin: null,
    apiRateLimitPerDay: null,
    apiMaxKeys: 0,
  },
  {
    id: 'growth',
    name: 'Pro',
    blurb: 'For working fleets that pay drivers weekly. Our most popular plan.',
    priceLabel: '€35',
    priceUnit: '/ mo',
    priceAmount: 35,
    billingNote: '10 vehicles included · €3 per extra car',
    capLabel: 'Up to 40 vehicles',
    maxDrivers: 40,
    maxVehicles: 40,
    includedVehicles: 10,
    perVehiclePrice: 3,
    annualPriceAmount: 336,
    annualPerVehiclePrice: 28.8,
    features: ['Everything in Starter', 'Full GPS: zones, speed & route playback', 'Speeding & lost-signal alerts', 'Driver settlements & weekly pay', 'Financials & bookkeeping', 'Full document-expiry alerts', 'Priority support'],
    color: 'var(--accent)',
    ctaLabel: 'Get started free',
    ctaHref: null,
    isCustom: false,
    isPopular: true,
    sortOrder: 2,
    stripePriceId: null,
    stripeProductId: null,
    apiEnabled: false,
    apiRateLimitPerMin: null,
    apiRateLimitPerDay: null,
    apiMaxKeys: 0,
  },
  {
    id: 'scale',
    name: 'Fleet',
    blurb: 'For larger operators who want everything, with guided onboarding.',
    priceLabel: '€99',
    priceUnit: '/ mo',
    priceAmount: 99,
    billingNote: '30 vehicles included · €2 per extra car',
    capLabel: 'Up to 75 vehicles',
    maxDrivers: 75,
    maxVehicles: 75,
    includedVehicles: 30,
    perVehiclePrice: 2,
    annualPriceAmount: 948,
    annualPerVehiclePrice: 19.2,
    features: ['Everything in Pro', 'Up to 75 vehicles', 'Guided onboarding', 'We import your data for you', 'First in line for Uber & Bolt integrations'],
    color: '#a78bfa',
    ctaLabel: 'Get started free',
    ctaHref: null,
    isCustom: false,
    isPopular: false,
    sortOrder: 3,
    stripePriceId: null,
    stripeProductId: null,
    apiEnabled: true,
    apiRateLimitPerMin: 120,
    apiRateLimitPerDay: 50000,
    apiMaxKeys: 5,
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    blurb: 'For larger operators who want custom terms and hands-on support.',
    priceLabel: "Let's talk",
    priceUnit: null,
    priceAmount: 0,
    billingNote: 'Custom pricing for 75+ vehicles',
    capLabel: '75+ vehicles',
    maxDrivers: null,
    maxVehicles: null,
    includedVehicles: null,
    perVehiclePrice: null,
    annualPriceAmount: null,
    annualPerVehiclePrice: null,
    features: ['Everything in Fleet', 'Unlimited vehicles', 'Custom volume pricing', 'Dedicated account manager', 'White-glove onboarding & data import', 'Priority integration access'],
    color: '#a78bfa',
    ctaLabel: 'Talk to us',
    ctaHref: '/contact',
    isCustom: true,
    isPopular: false,
    sortOrder: 4,
    stripePriceId: null,
    stripeProductId: null,
    apiEnabled: true,
    apiRateLimitPerMin: 600,
    apiRateLimitPerDay: 500000,
    apiMaxKeys: 25,
  },
];

// ── Pure catalogue helpers (operate on the loaded PlanDef[]) ────────────────

/** Catalogue sorted by ascending capacity (sortOrder). Trial ranks below all. */
function sortedByRank(plans: PlanDef[]): PlanDef[] {
  return [...plans].sort((a, b) => a.sortOrder - b.sortOrder);
}

/**
 * Ordered ranking so we can compare "is the current plan big enough?".
 * Trial is 0; each package's rank is its 1-based position by sortOrder.
 */
export function planRank(plans: PlanDef[], plan: Plan): number {
  if (plan === TRIAL_PLAN) return 0;
  const ordered = sortedByRank(plans);
  const idx = ordered.findIndex((p) => p.id === plan);
  return idx === -1 ? 0 : idx + 1;
}

export function getPlanDef(plans: PlanDef[], plan: Plan): PlanDef | undefined {
  return plans.find((p) => p.id === plan);
}

/** Does a plan's hard cap allow this many vehicles? (null cap = unlimited). */
export function planAllowsVehicles(plan: PlanDef, vehicles: number): boolean {
  return plan.maxVehicles === null || vehicles <= plan.maxVehicles;
}

/**
 * Monthly price for a plan at a given vehicle count:
 *   base + max(0, vehicles − includedVehicles) × perVehiclePrice
 * Custom-priced plans (priceAmount 0 + isCustom) and plans without a
 * per-vehicle add-on just return their base priceAmount.
 */
export function monthlyPriceFor(plan: PlanDef, vehicles: number): number {
  if (plan.isCustom) return plan.priceAmount;
  const included = plan.includedVehicles;
  const perVehicle = plan.perVehiclePrice;
  if (included == null || perVehicle == null) return plan.priceAmount;
  const extra = Math.max(0, vehicles - included);
  return plan.priceAmount + extra * perVehicle;
}

/** Round to whole cents (28.8 × 5 is 144.00000000000003 in floating point). */
function cents(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Display a euro amount: whole euros without decimals, otherwise two (€9, €28.80, €1027.20). */
export function euro(n: number): string {
  return `€${Number.isInteger(n) ? n : n.toFixed(2)}`;
}

/** What a yearly charge works out to per month, to the cent (€480 → €40). */
export function perMonthOf(annual: number): number {
  return cents(annual / 12);
}

/** Can this plan be bought yearly? Custom plans and plans without a yearly price can't. */
export function offersAnnual(plan: PlanDef): boolean {
  return !plan.isCustom && plan.annualPriceAmount != null && plan.annualPriceAmount > 0;
}

/**
 * Yearly charge for one vehicle beyond `includedVehicles`. Falls back to
 * 12 × the monthly rate when no yearly rate is set, so a missing number never
 * undercharges. null when the plan has no per-vehicle add-on.
 */
export function annualPerVehiclePrice(plan: PlanDef): number | null {
  if (plan.perVehiclePrice == null) return null;
  return plan.annualPerVehiclePrice ?? cents(plan.perVehiclePrice * 12);
}

/**
 * Yearly charge for a plan at a given vehicle count:
 *   annualBase + max(0, vehicles − includedVehicles) × annualPerVehicle
 * null when the plan has no yearly option.
 * e.g. Pro with 15 vehicles: 336 + 5 × 28.80 = 480.
 */
export function annualPriceFor(plan: PlanDef, vehicles: number): number | null {
  if (!offersAnnual(plan)) return null;
  const base = plan.annualPriceAmount as number;
  const included = plan.includedVehicles;
  const perVehicle = annualPerVehiclePrice(plan);
  if (included == null || perVehicle == null) return base;
  const extra = Math.max(0, vehicles - included);
  return cents(base + extra * perVehicle);
}

/**
 * What one billing period costs on `interval`: the monthly charge, or the
 * full yearly charge. null when the plan isn't sold on that interval.
 */
export function priceForInterval(plan: PlanDef, vehicles: number, interval: BillingInterval): number | null {
  return interval === 'year' ? annualPriceFor(plan, vehicles) : monthlyPriceFor(plan, vehicles);
}

/**
 * How much a fleet saves in a year by paying yearly instead of 12 monthly
 * payments (Pro with 15 vehicles: 12 × 50 − 480 = 120). null without a yearly option.
 */
export function annualSavingFor(plan: PlanDef, vehicles: number): number | null {
  const annual = annualPriceFor(plan, vehicles);
  if (annual == null) return null;
  return cents(monthlyPriceFor(plan, vehicles) * 12 - annual);
}

/**
 * The smallest yearly discount any plan gives, as a whole percent rounded
 * down. Base prices and extra-vehicle prices both count, so a "Save N% or
 * more" label built from it is true for every plan and every fleet size.
 * null when no plan can be bought yearly.
 */
export function minAnnualDiscountPercent(plans: PlanDef[]): number | null {
  let min: number | null = null;
  for (const p of plans) {
    if (!offersAnnual(p) || p.priceAmount <= 0) continue;
    const ratios = [(p.annualPriceAmount as number) / (p.priceAmount * 12)];
    const perVehicle = annualPerVehiclePrice(p);
    if (p.perVehiclePrice && perVehicle != null) ratios.push(perVehicle / (p.perVehiclePrice * 12));
    for (const r of ratios) {
      // The epsilon stops 336 / 420 (0.8 in floating point) landing on 19%.
      const pct = Math.floor((1 - r) * 100 + 1e-9);
      min = min == null ? pct : Math.min(min, pct);
    }
  }
  return min;
}

/** True when a plan is wired to Stripe (an explicit price or a product to resolve). */
export function hasStripeTarget(plan: PlanDef): boolean {
  return !!(plan.stripePriceId || plan.stripeProductId);
}

/** True when a plan has room for the given count (null cap = unlimited). */
function fits(cap: number | null, count: number): boolean {
  return cap === null || count <= cap;
}

/**
 * Smallest package (by sortOrder) that can hold the given usage — drivers AND
 * vehicles both matter. Falls back to the largest package if none fit. Returns
 * the last catalogue entry's key if the catalogue is empty-ish.
 */
export function requiredPlanFor(plans: PlanDef[], drivers: number, vehicles: number): PaidPlan {
  const ordered = sortedByRank(plans);
  if (ordered.length === 0) return TRIAL_PLAN;
  const fit = ordered.find((p) => fits(p.maxDrivers, drivers) && fits(p.maxVehicles, vehicles));
  return (fit ?? ordered[ordered.length - 1]).id;
}

export interface FleetBilling {
  plan: Plan;
  status: string; // organizations.status: active | suspended | cancelled
  trialEndsAt: string | null;
  /** Whole days remaining in the trial (0 if past / not on trial). */
  trialDaysLeft: number;
  onTrial: boolean;
  trialExpired: boolean;
  /**
   * Signed up while a card was required and hasn't added one yet: locked
   * behind /billing until they pick a plan and add a card (Stripe Checkout).
   */
  needsCard: boolean;
  /**
   * Card on file and the free period still running (Stripe subscription in
   * 'trialing'): when it ends and the card is charged. null otherwise.
   */
  freeUntil: string | null;
  /** Whole days until `freeUntil` (0 when not in a card free period). */
  freeDaysLeft: number;
  /** They cancelled: the subscription ends at the end of the current (or free) period. */
  cancelling: boolean;
  drivers: number;
  vehicles: number;
  /** Smallest paid plan that fits current usage. */
  requiredPlan: PaidPlan;
  /**
   * True when the current paid plan is smaller than usage requires. Does NOT
   * lock the dashboard: the API refuses further driver/vehicle creates and the
   * dashboard shows an upgrade banner until they upgrade or remove the extras.
   */
  overLimit: boolean;
  /**
   * True when the fleet dashboard should be blocked behind the upgrade screen:
   *   - trial has expired, or
   *   - org was suspended/cancelled by a platform admin.
   */
  locked: boolean;
}
