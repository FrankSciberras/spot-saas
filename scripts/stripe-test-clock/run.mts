// =============================================================================
// YEARLY BILLING — END-TO-END CHECK AGAINST STRIPE TEST MODE (test clocks)
// =============================================================================
// Runs the app's real billing code (checkout, plan changes, the extra-vehicle
// sync, the renewal-reminder job) against Stripe TEST mode, and uses Stripe
// test clocks to fast-forward each fleet through its year. Supabase and email
// are replaced by an in-memory stand-in (./stubs), so no real fleet is touched
// and no email is sent.
//
//   npm run test:stripe-clock                 all three scenarios (~5–10 min)
//   npm run test:stripe-clock -- --only=B     one scenario (A, B or C)
//   npm run test:stripe-clock -- --keep       keep the test clocks to inspect
//                                             in the Stripe dashboard
//
// Needs STRIPE_SECRET_KEY = an sk_test_… key, in .env.local or the
// environment. It refuses to run with a live key.
//
// Scenarios
//   A  Pro, paid yearly with 15 vehicles: add vehicles mid-year (charged for
//      the rest of the year), remove some (still billed), renewal reminder 14
//      days out, reductions applied at renewal, the renewal invoice, then a
//      cancellation that stops the next renewal.
//   B  Pro, paid monthly: switch to yearly with a declined card (nothing
//      changes), then with a good card (charged now, credit for the unused
//      month); yearly → monthly and yearly → smaller plan refused; upgrade
//      to Fleet mid-year (difference charged now, renewal date kept).
//   C  Starter, paid yearly with no extra vehicles: the first extra vehicle
//      mid-year, then removing it again so the renewal bills the base only.
//
// What it leaves in Stripe test mode: the test clocks are deleted at the end
// (with their customers and subscriptions) unless --keep is passed. The plan
// products it uses (rovora_testclock_<plan>) and the extra-vehicle products
// (rovora_extra_vehicles_<plan>, the same ones the app uses) stay, with their
// prices, and are reused on the next run.
// =============================================================================

import type Stripe from 'stripe';
import { annualPerVehiclePrice, FALLBACK_PLANS, type PlanDef } from '@/lib/billing/plans';
import { getStripe } from '@/lib/billing/stripe';
import { createPlanCheckoutSession } from '@/lib/billing/checkout';
import {
  isExtraVehicleItem,
  subscriptionInterval,
  subscriptionPeriodEnd,
  syncExtraVehicleBilling,
} from '@/lib/billing/vehicle-billing';
import { isCancelling, recordSubscriptionBilling } from '@/lib/billing/subscription-mirror';
import { sendDueRenewalReminders } from '@/lib/billing/renewal-reminder';
import { db } from './stubs/database.mjs';

// ── settings ─────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const KEEP = args.includes('--keep');
const ONLY = (args.find((a) => a.startsWith('--only='))?.slice(7) ?? 'A,B,C')
  .toUpperCase()
  .split(',')
  .map((s) => s.trim());

const key = process.env.STRIPE_SECRET_KEY ?? '';
if (!/^(sk|rk)_test_/.test(key)) {
  console.error(
    key
      ? 'STRIPE_SECRET_KEY is not a test-mode key. This script only runs against Stripe TEST mode (sk_test_…).'
      : 'STRIPE_SECRET_KEY is not set. Put your Stripe test secret key (sk_test_…) in .env.local and run again.'
  );
  process.exit(2);
}

const stripe = getStripe();
const DAY = 86_400; // seconds
const HOUR = 3_600;
const cents = (euros: number) => Math.round(euros * 100);
const eur = (c: number) => `€${(c / 100).toFixed(2)}`;
const when = (secs: number) => new Date(secs * 1000).toISOString().slice(0, 16).replace('T', ' ');

// ── reporting ────────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;
const failures: string[] = [];
let scenario = '';

function section(title: string) {
  scenario = title.slice(0, 1);
  console.log(`\n${title}\n${'─'.repeat(Math.min(title.length, 78))}`);
}
function step(text: string) {
  console.log(`\n  ${text}`);
}
function check(label: string, ok: boolean, detail = '') {
  if (ok) passed++;
  else {
    failed++;
    failures.push(`${scenario}: ${label}${detail ? ` (${detail})` : ''}`);
  }
  console.log(`    ${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? `\n          ${detail}` : ''}`);
}
/** Stripe prorates each line separately, so allow a few cents of rounding. */
function checkAmount(label: string, actual: number, expected: number, tolerance = 0) {
  check(
    `${label}: ${eur(actual)}${tolerance ? ` (expected ≈ ${eur(expected)})` : ''}`,
    Math.abs(actual - expected) <= tolerance,
    `expected ${eur(expected)}${tolerance ? ` ± ${tolerance}c` : ''}, got ${eur(actual)}`
  );
}

// ── Stripe helpers ───────────────────────────────────────────────────────────

const clocks: string[] = [];

async function newClock(name: string, frozenTime: number): Promise<string> {
  const clock = await stripe.testHelpers.testClocks.create({ frozen_time: frozenTime, name });
  clocks.push(clock.id);
  return clock.id;
}

/** Move the clock forward and wait for Stripe to finish processing (invoices, payments). */
async function advance(clockId: string, to: number): Promise<number> {
  await stripe.testHelpers.testClocks.advance(clockId, { frozen_time: to });
  const deadline = Date.now() + 5 * 60_000;
  for (;;) {
    const clock = await stripe.testHelpers.testClocks.retrieve(clockId);
    if (clock.status === 'ready') break;
    if (clock.status === 'internal_failure') throw new Error(`test clock ${clockId} failed to advance`);
    if (Date.now() > deadline) throw new Error(`test clock ${clockId} still advancing after 5 minutes`);
    await new Promise((r) => setTimeout(r, 2000));
  }
  console.log(`    ·     clock moved to ${when(to)}`);
  return to;
}

/** Attach a test card (e.g. pm_card_visa) and make it the customer's default. */
async function setCard(customerId: string, testCard: string): Promise<string> {
  const pm = await stripe.paymentMethods.attach(testCard, { customer: customerId });
  await stripe.customers.update(customerId, { invoice_settings: { default_payment_method: pm.id } });
  return pm.id;
}

async function newCustomer(clockId: string, fleet: string): Promise<{ id: string; card: string }> {
  const customer = await stripe.customers.create({
    test_clock: clockId,
    name: fleet,
    email: `${fleet.toLowerCase().replace(/[^a-z0-9]+/g, '-')}@example.com`,
    metadata: { created_by: 'scripts/stripe-test-clock' },
  });
  return { id: customer.id, card: await setCard(customer.id, 'pm_card_visa') };
}

const sub = (id: string) => stripe.subscriptions.retrieve(id);
const baseItem = (s: Stripe.Subscription) => s.items.data.find((it) => !isExtraVehicleItem(it))!;
const extraItems = (s: Stripe.Subscription) => s.items.data.filter(isExtraVehicleItem);
const periodEnd = (s: Stripe.Subscription) => subscriptionPeriodEnd(s)!;
/** Share of the current period still to run at `now` — what Stripe prorates by. */
function remaining(s: Stripe.Subscription, now: number): number {
  const it = baseItem(s);
  return (it.current_period_end - now) / (it.current_period_end - it.current_period_start);
}

async function invoiceIds(subId: string): Promise<Set<string>> {
  const list = await stripe.invoices.list({ subscription: subId, limit: 100 });
  return new Set(list.data.map((i) => i.id!));
}

/** Invoices created since `before`, each waited on until paid / void (or 20 s). */
async function newInvoices(subId: string, before: Set<string>): Promise<Stripe.Invoice[]> {
  const list = await stripe.invoices.list({ subscription: subId, limit: 100 });
  const fresh = list.data.filter((i) => !before.has(i.id!));
  const settled: Stripe.Invoice[] = [];
  for (const inv of fresh) {
    let cur = inv;
    const deadline = Date.now() + 20_000;
    while (!['paid', 'void', 'uncollectible'].includes(cur.status ?? '') && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500));
      cur = await stripe.invoices.retrieve(inv.id!);
    }
    settled.push(cur);
  }
  return settled;
}

const isProration = (line: Stripe.InvoiceLineItem) =>
  !!(line.parent?.subscription_item_details?.proration || line.parent?.invoice_item_details?.proration);

async function pendingInvoiceItems(customerId: string): Promise<number> {
  const list = await stripe.invoiceItems.list({ customer: customerId, pending: true, limit: 100 });
  return list.data.length;
}

// ── the fleet (in-memory database) ───────────────────────────────────────────

type OrgRow = Record<string, unknown> & { id: string; name: string };

function newOrg(name: string, plan: string, vehicles: number, customerId: string): OrgRow {
  // A fresh database per scenario, so one fleet's renewal never shows up in another's reminder run.
  db.organizations.length = 0;
  db.vehicles.length = 0;
  const org: OrgRow = {
    id: crypto.randomUUID(),
    name,
    plan,
    status: 'active',
    stripe_customer_id: customerId,
    stripe_subscription_id: null,
    subscription_status: null,
    current_period_end: null,
    billing_interval: null,
    billing_amount_cents: null,
    subscription_cancel_at_period_end: false,
    renewal_reminder_sent_for: null,
  };
  db.organizations.push(org);
  setVehicles(org, vehicles);
  return org;
}

function setVehicles(org: OrgRow, n: number) {
  for (let i = db.vehicles.length - 1; i >= 0; i--) {
    if (db.vehicles[i].organization_id === org.id) db.vehicles.splice(i, 1);
  }
  for (let i = 0; i < n; i++) db.vehicles.push({ id: crypto.randomUUID(), organization_id: org.id });
}

/** What the Stripe webhook does on customer.subscription.updated: copy Stripe's state onto the fleet. */
async function mirror(org: OrgRow, subId: string): Promise<Stripe.Subscription> {
  const s = await sub(subId);
  const end = subscriptionPeriodEnd(s);
  Object.assign(org, {
    stripe_subscription_id: s.id,
    subscription_status: s.status,
    current_period_end: end ? new Date(end * 1000).toISOString() : null,
    subscription_cancel_at_period_end: isCancelling(s),
    status: s.status === 'canceled' ? 'cancelled' : 'active',
  });
  await recordSubscriptionBilling(org.id, s);
  return s;
}

// ── plans ────────────────────────────────────────────────────────────────────

/** The brief's catalogue, each plan connected to a test-mode product of the script's own. */
async function setUpPlans(): Promise<PlanDef[]> {
  const plans = FALLBACK_PLANS.map((p) => ({ ...p }));
  for (const p of plans) {
    if (p.isCustom) continue;
    const id = `rovora_testclock_${p.id}`;
    try {
      await stripe.products.retrieve(id);
    } catch (e) {
      if ((e as { code?: string }).code !== 'resource_missing') throw e;
      await stripe.products.create({ id, name: p.name, metadata: { plan: p.id, created_by: 'scripts/stripe-test-clock' } });
    }
    p.stripeProductId = id;
    p.stripePriceId = null;
  }
  (globalThis as { __plans?: PlanDef[] }).__plans = plans;
  return plans;
}

function plan(plans: PlanDef[], id: string): PlanDef {
  const p = plans.find((x) => x.id === id);
  if (!p) throw new Error(`no plan ${id}`);
  return p;
}

const yearlyBase = (p: PlanDef) => cents(p.annualPriceAmount ?? 0);
const yearlyExtra = (p: PlanDef) => cents(annualPerVehiclePrice(p) ?? 0);
const extrasFor = (p: PlanDef, vehicles: number) => Math.max(0, vehicles - (p.includedVehicles ?? 0));

/**
 * Open Checkout the way the billing page does, check what Stripe was asked to
 * charge, then stand in for the customer paying: create the same subscription
 * on the test-clock customer and mirror it like the webhook would.
 */
async function checkoutAndPay(org: OrgRow, p: PlanDef, interval: 'month' | 'year', vehicles: number) {
  const base = interval === 'year' ? yearlyBase(p) : cents(p.priceAmount);
  const perExtra = interval === 'year' ? yearlyExtra(p) : cents(p.perVehiclePrice ?? 0);
  const extra = extrasFor(p, vehicles);
  const total = base + extra * perExtra;

  const open = () => createPlanCheckoutSession({ orgId: org.id, orgName: org.name, email: null, plan: p, interval });
  let res = await open();
  let plainCustomer: string | null = null;
  if ('error' in res) {
    // Stripe may refuse Checkout for a customer on a test clock. Look at the
    // session with an ordinary test customer instead; the year itself still
    // runs on the test-clock customer below.
    console.log('    ·     Checkout refused the test-clock customer; checking the session with a plain test customer');
    const clockCustomer = org.stripe_customer_id;
    org.stripe_customer_id = null;
    res = await open();
    plainCustomer = (org.stripe_customer_id as string | null) ?? null;
    org.stripe_customer_id = clockCustomer;
  }
  if ('error' in res) {
    check('checkout opens', false, res.error);
    throw new Error(`checkout refused: ${res.error}`);
  }
  const sessionId = res.url.match(/cs_test_[A-Za-z0-9]+/)?.[0];
  if (!sessionId) throw new Error(`no Checkout session in ${res.url}`);
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  const lines = (await stripe.checkout.sessions.listLineItems(sessionId, { limit: 10 })).data;
  const baseLine = lines.find((l) => !String(l.price?.product).startsWith('rovora_extra_vehicles_'));
  const extraLine = lines.find((l) => String(l.price?.product).startsWith('rovora_extra_vehicles_'));

  check(`checkout uses the fleet's Stripe customer`, session.customer === (plainCustomer ?? org.stripe_customer_id));
  check(
    `plan line: ${eur(base)} every ${interval}`,
    baseLine?.price?.unit_amount === base && baseLine?.price?.recurring?.interval === interval,
    `got ${eur(baseLine?.price?.unit_amount ?? 0)} / ${baseLine?.price?.recurring?.interval}`
  );
  if (extra > 0) {
    check(
      `extra vehicles line: ${extra} × ${eur(perExtra)} every ${interval}`,
      extraLine?.quantity === extra && extraLine?.price?.unit_amount === perExtra && extraLine?.price?.recurring?.interval === interval,
      `got ${extraLine?.quantity} × ${eur(extraLine?.price?.unit_amount ?? 0)} / ${extraLine?.price?.recurring?.interval}`
    );
  } else {
    check('no extra vehicles line', !extraLine);
  }
  checkAmount('checkout total', session.amount_total ?? -1, total);
  check(
    interval === 'year' ? 'promo codes off for yearly' : 'promo codes allowed for monthly',
    session.allow_promotion_codes === (interval === 'month')
  );
  if (interval === 'year') {
    check('yearly checkout explains the upfront charge and renewal', !!session.custom_text?.submit?.message?.includes('renews automatically'));
  }

  // Customer pays → the subscription Checkout would have made.
  const created = await stripe.subscriptions.create({
    customer: org.stripe_customer_id as string,
    items: lines.map((l) => ({ price: l.price!.id, quantity: l.quantity ?? 1 })),
    metadata: session.metadata ?? {},
  });
  await stripe.checkout.sessions.expire(sessionId);
  if (plainCustomer) await stripe.customers.del(plainCustomer).catch(() => undefined);
  const s = await mirror(org, created.id);
  const first = await newInvoices(s.id, new Set());
  check(`subscription active, billed every ${interval}`, s.status === 'active' && subscriptionInterval(s) === interval, `${s.status} / ${subscriptionInterval(s)}`);
  check(
    `first invoice paid: ${eur(first[0]?.amount_paid ?? 0)}`,
    first.length === 1 && first[0].status === 'paid' && first[0].amount_paid === total,
    `${first.length} invoice(s), ${first[0]?.status}, ${eur(first[0]?.amount_paid ?? 0)}`
  );
  check(
    `fleet record: ${interval === 'year' ? 'yearly' : 'monthly'}, ${eur(total)} per ${interval}`,
    org.billing_interval === interval && org.billing_amount_cents === total,
    `${org.billing_interval}, ${eur(Number(org.billing_amount_cents))}`
  );
  return s;
}

// ── A: Pro yearly — vehicles, reminder, renewal, cancellation ────────────────

async function scenarioA(plans: PlanDef[]) {
  section('A. Pro, paid yearly: vehicles mid-year, reminder, renewal, cancellation');
  const pro = plan(plans, 'growth');
  const t0 = Math.floor(Date.now() / 1000);
  const clock = await newClock('Rovora A: Pro yearly', t0);
  const cus = await newCustomer(clock, 'Test Fleet A');
  const org = newOrg('Test Fleet A', 'growth', 15, cus.id);

  step(`Day 0 (${when(t0)}): 15 vehicles, pays yearly`);
  let s = await checkoutAndPay(org, pro, 'year', 15);
  let before = await invoiceIds(s.id);
  await syncExtraVehicleBilling(org.id, { now: t0 * 1000 }); // the webhook's sync after checkout
  check('sync after checkout changes nothing', (await newInvoices(s.id, before)).length === 0);
  const end = periodEnd(s);
  check('renews in a year', Math.abs(end - t0 - 365 * DAY) <= DAY, `renews ${when(end)}`);

  step('Month 3: adds 3 vehicles (18) — charged now for the rest of the year');
  let now = await advance(clock, t0 + 91 * DAY);
  setVehicles(org, 18);
  s = await sub(s.id);
  const share = remaining(s, now);
  before = await invoiceIds(s.id);
  await syncExtraVehicleBilling(org.id, { now: now * 1000 });
  s = await sub(s.id);
  check('extra vehicles on the bill: 8', extraItems(s)[0]?.quantity === 8, `quantity ${extraItems(s)[0]?.quantity}`);
  let fresh = await newInvoices(s.id, before);
  check('one invoice for the added vehicles, paid', fresh.length === 1 && fresh[0].status === 'paid', `${fresh.length} invoice(s), ${fresh[0]?.status}`);
  if (fresh[0]) checkAmount('charged for 3 vehicles × the rest of the year', fresh[0].amount_paid, Math.round(3 * yearlyExtra(pro) * share), 3);
  check('renewal date unchanged', periodEnd(s) === end, `now ${when(periodEnd(s))}`);

  step('Month 3: removes 6 vehicles (12) — still billed until renewal, no refund');
  setVehicles(org, 12);
  before = await invoiceIds(s.id);
  await syncExtraVehicleBilling(org.id, { now: now * 1000 });
  s = await sub(s.id);
  check('extra vehicles stay at 8', extraItems(s)[0]?.quantity === 8, `quantity ${extraItems(s)[0]?.quantity}`);
  check('no invoice', (await newInvoices(s.id, before)).length === 0);
  check('no credit waiting for the next invoice', (await pendingInvoiceItems(cus.id)) === 0);

  step('Month 3: adds 2 back (14) — already paid for, so free');
  setVehicles(org, 14);
  before = await invoiceIds(s.id);
  await syncExtraVehicleBilling(org.id, { now: now * 1000 });
  s = await sub(s.id);
  check('extra vehicles stay at 8', extraItems(s)[0]?.quantity === 8, `quantity ${extraItems(s)[0]?.quantity}`);
  check('no invoice', (await newInvoices(s.id, before)).length === 0);

  const expectedRenewal = yearlyBase(pro) + extrasFor(pro, 14) * yearlyExtra(pro); // €336 + 4 × €28.80

  step('13½ days before renewal: the daily job sends the reminder');
  now = await advance(clock, end - 13 * DAY - 12 * HOUR);
  await mirror(org, s.id);
  const sent = ((globalThis as { __sentReminders?: Record<string, unknown>[] }).__sentReminders ??= []);
  sent.length = 0;
  let run = await sendDueRenewalReminders(stripe, now * 1000);
  check('one reminder sent', run.sent === 1 && sent.length === 1, JSON.stringify(run));
  const mail = sent[0] ?? {};
  check('to the billing email', mail.to === 'test-fleet-a@example.com', String(mail.to));
  check('quotes 14 vehicles, 4 extra at €28.80', mail.vehicles === 14 && mail.extraVehicles === 4 && mail.perExtraVehicle === 28.8, JSON.stringify(mail));
  check(`quotes ${eur(expectedRenewal)}`, mail.total === expectedRenewal / 100, `quoted €${mail.total}`);
  check('quotes the renewal date', (mail.renewsOn as Date | undefined)?.getTime() === end * 1000);
  run = await sendDueRenewalReminders(stripe, now * 1000 + 6 * HOUR * 1000);
  check('not sent twice', run.sent === 0 && sent.length === 1, JSON.stringify(run));

  step('20 hours before renewal: the daily job lowers the bill to the 14 vehicles they run');
  now = await advance(clock, end - 20 * HOUR);
  before = await invoiceIds(s.id);
  await syncExtraVehicleBilling(org.id, { now: now * 1000 }); // what billing-renewals runs in the window
  s = await sub(s.id);
  check('extra vehicles now 4', extraItems(s)[0]?.quantity === 4, `quantity ${extraItems(s)[0]?.quantity}`);
  check('no invoice or refund for the last hours', (await newInvoices(s.id, before)).length === 0 && (await pendingInvoiceItems(cus.id)) === 0);
  const preview = await stripe.invoices.createPreview({ subscription: s.id });
  checkAmount('Stripe’s preview of the renewal matches the reminder', preview.total, expectedRenewal);

  step('Renewal day');
  before = await invoiceIds(s.id);
  now = await advance(clock, end + 2 * HOUR);
  fresh = await newInvoices(s.id, before);
  const renewal = fresh.find((i) => i.billing_reason === 'subscription_cycle');
  check('renewal invoice paid', renewal?.status === 'paid', `${fresh.length} new invoice(s), ${renewal?.status}`);
  if (renewal) {
    checkAmount('renewal charged', renewal.amount_paid, expectedRenewal);
    check('no prorated lines on it', !renewal.lines.data.some(isProration));
  }
  s = await mirror(org, s.id);
  const end2 = periodEnd(s);
  check('next renewal a year later', Math.abs(end2 - end - 365 * DAY) <= DAY, `renews ${when(end2)}`);
  check('fleet record shows the new amount', org.billing_amount_cents === expectedRenewal, eur(Number(org.billing_amount_cents)));

  step('Cancels from the billing portal (at period end)');
  await stripe.subscriptions.update(s.id, { cancel_at_period_end: true });
  s = await mirror(org, s.id);
  check('fleet record shows the cancellation', org.subscription_cancel_at_period_end === true);
  check('still active until the end of the year', s.status === 'active');
  now = await advance(clock, end2 - 13 * DAY - 12 * HOUR);
  await mirror(org, s.id);
  run = await sendDueRenewalReminders(stripe, now * 1000);
  check('no renewal reminder for a cancelled plan', run.sent === 0 && sent.length === 1, JSON.stringify(run));
  before = await invoiceIds(s.id);
  now = await advance(clock, end2 + 2 * HOUR);
  s = await mirror(org, s.id);
  check('plan ends at the end of the paid year', s.status === 'canceled', s.status);
  check('no renewal charge', (await newInvoices(s.id, before)).filter((i) => i.amount_paid > 0).length === 0);
  check('fleet record: cancelled, no amount', org.status === 'cancelled' && org.billing_amount_cents === null);
}

// ── B: monthly → yearly, refused changes, yearly upgrade ─────────────────────

async function scenarioB(plans: PlanDef[]) {
  section('B. Pro monthly → yearly, refused changes, upgrade to Fleet mid-year');
  const pro = plan(plans, 'growth');
  const fleet = plan(plans, 'scale');
  const starter = plan(plans, 'starter');
  const t0 = Math.floor(Date.now() / 1000);
  const clock = await newClock('Rovora B: monthly to yearly', t0);
  const cus = await newCustomer(clock, 'Test Fleet B');
  const org = newOrg('Test Fleet B', 'growth', 12, cus.id);

  step(`Day 0 (${when(t0)}): 12 vehicles, pays monthly`);
  let s = await checkoutAndPay(org, pro, 'month', 12);
  const monthly = cents(pro.priceAmount) + 2 * cents(pro.perVehiclePrice ?? 0);

  step('Day 10: switches to yearly, but the card is declined');
  let now = await advance(clock, t0 + 10 * DAY);
  await setCard(cus.id, 'pm_card_chargeCustomerFail');
  let res = await createPlanCheckoutSession({ orgId: org.id, plan: pro, interval: 'year' });
  check('told the payment didn’t go through', 'error' in res && res.error.includes('didn’t go through'), JSON.stringify(res));
  s = await sub(s.id);
  check('still monthly in Stripe', subscriptionInterval(s) === 'month' && baseItem(s).price.unit_amount === cents(pro.priceAmount));
  check('still monthly on the fleet record', org.billing_interval === 'month');

  step('Day 10: tries again with a working card');
  await stripe.customers.update(cus.id, { invoice_settings: { default_payment_method: cus.card } });
  const credit = Math.round(monthly * remaining(s, now));
  const before = await invoiceIds(s.id);
  res = await createPlanCheckoutSession({ orgId: org.id, plan: pro, interval: 'year' });
  check('switch accepted, back to the billing page', 'url' in res && res.url.includes('/billing?checkout=success'), JSON.stringify(res));
  s = await sub(s.id);
  const yearly = yearlyBase(pro) + 2 * yearlyExtra(pro);
  check('yearly in Stripe: €336 plan + 2 × €28.80', subscriptionInterval(s) === 'year' && baseItem(s).price.unit_amount === yearlyBase(pro) && extraItems(s).length === 1 && extraItems(s)[0].quantity === 2 && extraItems(s)[0].price.unit_amount === yearlyExtra(pro) && extraItems(s)[0].price.recurring?.interval === 'year');
  const end = periodEnd(s);
  check('the year starts today', Math.abs(end - now - 365 * DAY) <= DAY, `renews ${when(end)}`);
  const fresh = await newInvoices(s.id, before);
  check('charged now, paid', fresh.length === 1 && fresh[0].status === 'paid', `${fresh.length} invoice(s), ${fresh[0]?.status}`);
  if (fresh[0]) checkAmount('the year minus the unused part of the month', fresh[0].amount_paid, yearly - credit, 3);
  check('fleet record: yearly, Pro, right amount', org.billing_interval === 'year' && org.plan === 'growth' && org.billing_amount_cents === yearly, `${org.billing_interval} ${org.plan} ${eur(Number(org.billing_amount_cents))}`);

  step('Day 10: tries yearly → monthly, and yearly → Starter');
  res = await createPlanCheckoutSession({ orgId: org.id, plan: pro, interval: 'month' });
  check('yearly → monthly refused, asked to contact us', 'error' in res && res.error.includes('switching to monthly'), JSON.stringify(res));
  res = await createPlanCheckoutSession({ orgId: org.id, plan: starter, interval: 'year' });
  check('yearly → smaller plan refused, asked to contact us', 'error' in res && res.error.includes('smaller plan'), JSON.stringify(res));
  const unchanged = await sub(s.id);
  check('nothing changed in Stripe', baseItem(unchanged).price.id === baseItem(s).price.id && extraItems(unchanged)[0]?.quantity === 2);

  step('Month 2½: upgrades to Fleet, still yearly');
  now = await advance(clock, now + 71 * DAY);
  s = await sub(s.id);
  const upgrade = Math.round((yearlyBase(fleet) - yearly) * remaining(s, now));
  const before2 = await invoiceIds(s.id);
  res = await createPlanCheckoutSession({ orgId: org.id, plan: fleet, interval: 'year' });
  check('upgrade accepted', 'url' in res, JSON.stringify(res));
  s = await sub(s.id);
  check('Fleet yearly in Stripe, no extra vehicles (30 included)', baseItem(s).price.unit_amount === yearlyBase(fleet) && subscriptionInterval(s) === 'year' && extraItems(s).length === 0);
  check('renewal date kept', periodEnd(s) === end, `renews ${when(periodEnd(s))}`);
  const fresh2 = await newInvoices(s.id, before2);
  check('difference charged now, paid', fresh2.length === 1 && fresh2[0].status === 'paid', `${fresh2.length} invoice(s), ${fresh2[0]?.status}`);
  if (fresh2[0]) checkAmount('Fleet minus Pro for the rest of the year', fresh2[0].amount_paid, upgrade, 3);
  check('fleet record: Fleet, €948 a year', org.plan === 'scale' && org.billing_amount_cents === yearlyBase(fleet), `${org.plan} ${eur(Number(org.billing_amount_cents))}`);
}

// ── C: Starter yearly — first extra vehicle, removed before renewal ──────────

async function scenarioC(plans: PlanDef[]) {
  section('C. Starter, paid yearly: first extra vehicles mid-year, removed by renewal');
  const starter = plan(plans, 'starter');
  const t0 = Math.floor(Date.now() / 1000);
  const clock = await newClock('Rovora C: Starter yearly', t0);
  const cus = await newCustomer(clock, 'Test Fleet C');
  const org = newOrg('Test Fleet C', 'starter', 3, cus.id);

  step(`Day 0 (${when(t0)}): 3 vehicles (all included), pays yearly`);
  let s = await checkoutAndPay(org, starter, 'year', 3);
  const end = periodEnd(s);

  step('Month 6: adds 2 vehicles (5) — the first extras, charged now');
  let now = await advance(clock, t0 + 182 * DAY);
  setVehicles(org, 5);
  const share = remaining(s, now);
  let before = await invoiceIds(s.id);
  await syncExtraVehicleBilling(org.id, { now: now * 1000 });
  s = await sub(s.id);
  check('extra vehicles line added: 2 × €38.40 a year', extraItems(s)[0]?.quantity === 2 && extraItems(s)[0]?.price.unit_amount === yearlyExtra(starter));
  let fresh = await newInvoices(s.id, before);
  check('one invoice, paid', fresh.length === 1 && fresh[0].status === 'paid', `${fresh.length} invoice(s), ${fresh[0]?.status}`);
  if (fresh[0]) checkAmount('charged for 2 vehicles × the rest of the year', fresh[0].amount_paid, Math.round(2 * yearlyExtra(starter) * share), 3);

  step('Month 6: removes them again (3) — still billed until renewal');
  setVehicles(org, 3);
  before = await invoiceIds(s.id);
  await syncExtraVehicleBilling(org.id, { now: now * 1000 });
  s = await sub(s.id);
  check('extra vehicles stay at 2', extraItems(s)[0]?.quantity === 2);
  check('no invoice or credit', (await newInvoices(s.id, before)).length === 0 && (await pendingInvoiceItems(cus.id)) === 0);

  step('20 hours before renewal: the extra vehicles line comes off');
  now = await advance(clock, end - 20 * HOUR);
  before = await invoiceIds(s.id);
  await syncExtraVehicleBilling(org.id, { now: now * 1000 });
  s = await sub(s.id);
  check('no extra vehicles line', extraItems(s).length === 0);
  check('no invoice or refund for the last hours', (await newInvoices(s.id, before)).length === 0 && (await pendingInvoiceItems(cus.id)) === 0);
  const preview = await stripe.invoices.createPreview({ subscription: s.id });
  checkAmount('Stripe’s preview of the renewal: the plan only', preview.total, yearlyBase(starter));

  step('Renewal day');
  before = await invoiceIds(s.id);
  now = await advance(clock, end + 2 * HOUR);
  fresh = await newInvoices(s.id, before);
  const renewal = fresh.find((i) => i.billing_reason === 'subscription_cycle');
  check('renewal invoice paid', renewal?.status === 'paid', `${fresh.length} new invoice(s), ${renewal?.status}`);
  if (renewal) checkAmount('renewal charged', renewal.amount_paid, yearlyBase(starter));
}

// ── run ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`Stripe test mode · ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`);
  const plans = await setUpPlans();

  section('Prices (brief 08 Dec 2026)');
  const brief: [string, number, number][] = [['starter', 84, 38.4], ['growth', 336, 28.8], ['scale', 948, 19.2]];
  for (const [id, base, extra] of brief) {
    const p = plan(plans, id);
    check(`${p.name}: €${base} a year + €${extra.toFixed(2)} per extra vehicle`, p.annualPriceAmount === base && annualPerVehiclePrice(p) === extra, `${p.annualPriceAmount} / ${annualPerVehiclePrice(p)}`);
  }

  const scenarios: [string, (plans: PlanDef[]) => Promise<void>][] = [['A', scenarioA], ['B', scenarioB], ['C', scenarioC]];
  for (const [name, fn] of scenarios) {
    if (!ONLY.includes(name)) continue;
    try {
      await fn(plans);
    } catch (e) {
      check(`scenario ${name} ran to the end`, false, e instanceof Error ? e.message : String(e));
    }
  }
}

try {
  await main();
} finally {
  if (KEEP) {
    console.log(`\nKept test clocks (Stripe dashboard → Billing → Test clocks): ${clocks.join(', ')}`);
  } else {
    for (const id of clocks) await stripe.testHelpers.testClocks.del(id).catch(() => undefined);
    if (clocks.length) console.log(`\nDeleted ${clocks.length} test clock(s) with their test customers.`);
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failures.length) console.log(failures.map((f) => `  - ${f}`).join('\n'));
process.exitCode = failed ? 1 : 0;
