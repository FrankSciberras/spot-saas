import { redirect } from 'next/navigation';
import { requireRole } from '@/lib/auth/session';
import { getFleetBilling } from '@/lib/billing/fleet-billing';
import { getPlans } from '@/lib/billing/plans-data';
import { getPlanDef } from '@/lib/billing/plans';
import { getEnabledModuleKeys } from '@/lib/modules/server';
import { getFleetSettingsResolved, getUserPreferencesResolved } from '@/lib/settings/server';
import BrandingShell from '@/components/shared/BrandingShell';
import { FleetBillingProvider } from '@/components/shared/FleetBillingProvider';
import { FleetModulesProvider } from '@/components/fleet/FleetModulesProvider';
import { FleetSettingsProvider } from '@/components/fleet/FleetSettingsProvider';
import { FleetThemeRoot } from '@/components/fleet/FleetThemeRoot';
import { FleetPermissionsProvider } from '@/components/fleet/FleetPermissionsProvider';
import { getPermissionSnapshot } from '@/lib/permissions';
import './fleet-theme.css';

export const dynamic = 'force-dynamic';

/**
 * Fleet operator (Tier 2) gate. If the fleet's trial has expired, it has
 * outgrown its plan, or it was suspended, the whole /fleet dashboard is blocked
 * behind the upgrade screen at /billing (which lives OUTSIDE /fleet, so there is
 * no redirect loop).
 */
export default async function FleetLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await requireRole(['admin', 'staff']);

  // Everything the shell needs, read side by side: one wait instead of two.
  //  - billing + plans: the lock check and the plan banner.
  //  - which product modules this fleet has switched on (drives the sidebar,
  //    the "+ New" menu and dashboard quick actions),
  //  - the fleet's settings and this person's preferences (lib/settings).
  // The last three are cached per request, so the per-page module guards and
  // pages asking again reuse these same reads.
  const [billing, plans, enabledModules, fleetSettings, preferences, permissions] = await Promise.all([
    getFleetBilling(user.organization_id),
    getPlans(),
    getEnabledModuleKeys(user.organization_id),
    getFleetSettingsResolved(user.organization_id),
    getUserPreferencesResolved(user.id),
    // What this person may do in each area (Admin → Permissions) — buttons and
    // menu items follow it; every page and route checks again on the server.
    getPermissionSnapshot(user),
  ]);

  // Locked = expired trial, a card still to add (card-up-front sign-up) or
  // platform suspension. Outgrowing a paid plan no
  // longer locks the dashboard (see fleet-billing.ts); it shows a banner and the
  // create endpoints refuse additions instead.
  if (billing.locked) {
    redirect('/billing');
  }

  return (
    <BrandingShell>
      <FleetModulesProvider enabled={Array.from(enabledModules)}>
        <FleetSettingsProvider fleet={fleetSettings} prefs={preferences}>
          <FleetBillingProvider
            value={{
              onTrial: billing.onTrial,
              trialExpired: billing.trialExpired,
              trialDaysLeft: billing.trialDaysLeft,
              freeDaysLeft: billing.freeDaysLeft,
              freeUntilLabel: billing.freeUntil
                ? new Date(billing.freeUntil).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Europe/Malta' })
                : null,
              cancelling: billing.cancelling,
              overLimit: billing.overLimit,
              planName: getPlanDef(plans, billing.plan)?.name ?? billing.plan,
              requiredPlanName: getPlanDef(plans, billing.requiredPlan)?.name ?? billing.requiredPlan,
            }}
          >
            <FleetPermissionsProvider value={permissions}>
              <FleetThemeRoot>{children}</FleetThemeRoot>
            </FleetPermissionsProvider>
          </FleetBillingProvider>
        </FleetSettingsProvider>
      </FleetModulesProvider>
    </BrandingShell>
  );
}
