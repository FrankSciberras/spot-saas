-- =============================================================================
-- ANNUAL BILLING — yearly prices per package + the fleet's billing interval
-- =============================================================================
-- Fleets can now pay for a year up front at a discount (brief: 08 Dec 2026).
-- Monthly prices are unchanged. The yearly amounts are stored as exact figures,
-- not derived from a percentage, because the discount differs per plan
-- (Starter is ~22% off, Pro and Fleet 20%).
--
--   plans.annual_price_amount        yearly charge for the base plan (EUR).
--                                    NULL = the package has no yearly option.
--   plans.annual_per_vehicle_price   yearly charge per vehicle beyond
--                                    included_vehicles. NULL = fall back to
--                                    12 × per_vehicle_price (no discount).
--
--   organizations.billing_interval      'month' | 'year', mirrored from Stripe.
--   organizations.cancel_at_period_end  set when the fleet cancelled but the
--                                       paid period hasn't ended yet.
--   organizations.billing_amount_cents  what the subscription charges per
--                                       interval (base + extra vehicles), so
--                                       MRR = amount ÷ 12 on yearly plans.
--   organizations.renewal_reminder_sent_for
--                                       the period end the last yearly
--                                       renewal reminder was emailed for, so
--                                       the daily cron sends one per renewal.
--
-- Stripe prices are created by the app (lib/billing/checkout.ts) on the same
-- products as the monthly ones, so nothing needs creating by hand in Stripe.
-- Safe to re-run.
-- =============================================================================

ALTER TABLE plans ADD COLUMN IF NOT EXISTS annual_price_amount      numeric;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS annual_per_vehicle_price numeric;

ALTER TABLE organizations ADD COLUMN IF NOT EXISTS billing_interval     TEXT    NOT NULL DEFAULT 'month';
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS cancel_at_period_end BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS billing_amount_cents INTEGER;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS renewal_reminder_sent_for TIMESTAMPTZ;

ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_billing_interval_check;
ALTER TABLE organizations
  ADD CONSTRAINT organizations_billing_interval_check CHECK (billing_interval IN ('month', 'year'));

-- Yearly rates from the brief. Keyed by the stable catalogue key
-- (Pro = growth, Fleet = scale). Enterprise stays custom-priced. Only fills
-- empty values, so re-running never overwrites prices edited in the admin.
UPDATE plans SET annual_price_amount = 84,  annual_per_vehicle_price = 38.40 WHERE key = 'starter' AND annual_price_amount IS NULL;
UPDATE plans SET annual_price_amount = 336, annual_per_vehicle_price = 28.80 WHERE key = 'growth'  AND annual_price_amount IS NULL;
UPDATE plans SET annual_price_amount = 948, annual_per_vehicle_price = 19.20 WHERE key = 'scale'   AND annual_price_amount IS NULL;

SELECT 'Annual billing columns installed.' AS message;
