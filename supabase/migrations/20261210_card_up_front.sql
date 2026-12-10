-- =============================================================================
-- CARD UP FRONT — new fleets add a card before their free period starts
-- =============================================================================
-- With the trial offer's "Ask for a card up front" switch on (Admin → Trials,
-- on by default), a fleet created at sign-up must go through Stripe Checkout
-- before it can use the dashboard. The free days become a Stripe trial on the
-- subscription: €0 today, charged automatically when the free period ends,
-- nothing at all if they cancel before then.
--
--   card_required                       this fleet signed up while a card was
--                                       required: until it has a subscription,
--                                       the dashboard asks for a card instead.
--                                       Fleets created before stay false and
--                                       keep the old "no card" free period.
--   subscription_cancel_at_period_end   mirrored from Stripe: they cancelled,
--                                       and the subscription ends at the end of
--                                       the current (or free) period.
--
-- Safe to re-run. The app tolerates these columns being missing (falls back
-- to the old behaviour) so the deploy order doesn't matter, but apply it
-- before relying on card-up-front sign-ups.
-- =============================================================================

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS card_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS subscription_cancel_at_period_end boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.organizations.card_required IS
  'Signed up while a card was required: dashboard asks for a card (Stripe Checkout with a trial) until a subscription exists.';
COMMENT ON COLUMN public.organizations.subscription_cancel_at_period_end IS
  'Mirrored from Stripe: the subscription is set to end at the end of the current (or free) period.';
