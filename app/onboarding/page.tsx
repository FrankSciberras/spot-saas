import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { loadMemberships } from '@/lib/auth/org-context';
import { getTrialCopy } from '@/lib/billing/trial-offer-data';
import { getPlans } from '@/lib/billing/plans-data';
import { hasStripeTarget } from '@/lib/billing/plans';
import { isStripeEnabled } from '@/lib/billing/stripe';
import { hasArchivedDriverRecord } from '@/lib/members/archiveDriver';
import OnboardingForm, { type PlanOption } from './OnboardingForm';

export const dynamic = 'force-dynamic';

/**
 * Self-serve onboarding. A signed-in user who belongs to NO organization lands
 * here (sent by requireAuth) to create their first fleet. Users who already
 * have a membership are bounced to their dashboard.
 */
export default async function OnboardingPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login');

  const memberships = await loadMemberships(supabase, user.id);
  if (memberships.length > 0) {
    redirect('/');
  }
  // A driver their fleet archived has no fleet to set up here.
  if (await hasArchivedDriverRecord(user.id)) redirect('/account-archived');

  const trial = await getTrialCopy();
  // Card up front (Admin → Trials): they pick the plan the free period runs on
  // here, then add the card on Stripe's page. Only self-serve plans that can
  // actually be checked out are offered; none → the older no-card sign-up.
  let planOptions: PlanOption[] = [];
  if (trial.cardRequired && isStripeEnabled()) {
    planOptions = (await getPlans())
      .filter((p) => !p.isCustom && hasStripeTarget(p))
      .map((p) => ({
        id: p.id,
        name: p.name,
        price: `${p.priceLabel}${p.priceUnit ? ` ${p.priceUnit}` : ''}`,
        note: p.includedVehicles != null ? `${p.includedVehicles} vehicles included` : null,
        popular: p.isPopular,
      }));
  }

  return <OnboardingForm trial={trial} planOptions={planOptions} />;
}
