import { Suspense } from 'react';
import { requireRole } from '@/lib/auth/session';
import { derivePeriodBounds, parseDate, toISODate } from '@/lib/utils/bookkeepingPeriods';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { getFleetSettings } from '@/lib/settings/server';
import FleetShell from '@/components/fleet/FleetShell';
import InviteBanner from '@/components/shared/InviteBanner';
import FleetDashboard, {
  type ExpiringDoc,
  type RecentShift,
} from '@/components/fleet/FleetDashboard';
import FleetDashboardSkeleton from '@/components/fleet/FleetDashboardSkeleton';
import { loadBoltConnection } from '@/lib/bolt/sync';
import { loadImportPanel, type ImportPanelData } from '@/lib/bolt/import-panel';
import { can } from '@/lib/permissions';
import AccessDeniedNotice, { deniedArea } from '@/components/shared/AccessDeniedNotice';
import { DEFAULT_FLEET_NAME } from '@/lib/onboarding';
import { getLiveTrackingSettings } from '@/lib/tracking/live-tracking';
import { loadActivity } from '@/lib/tracking/activity';
import { loadLivePositions, loadOpenShifts } from '@/lib/tracking/live-snapshot';
import { loadVehicleGps } from '@/lib/gps/live-map';
import type { LiveFleetInit } from '@/components/fleet/useLiveFleet';

type FleetUser = Awaited<ReturnType<typeof requireRole>>;

/**
 * Fleet Dashboard — overview of drivers, vehicles, shifts, finances and
 * expiring documents, plus a live snippet of who's out on the road right now,
 * rendered in the standalone Rovora Fleet design.
 *
 * The shell (sidebar + topbar) renders immediately; the data-heavy dashboard
 * body streams in behind a Suspense boundary, showing a skeleton meanwhile.
 */
export default async function FleetDashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ setup?: string; denied?: string }>;
}) {
  const user = await requireRole(['admin', 'staff']);
  const isAdmin = user.role === 'admin';
  const sp = await searchParams;
  // ?setup=bolt — a fleet that just signed up and said it works with Bolt
  // (see /thank-you/welcome): open the Bolt import pop-up over the dashboard.
  const openBoltSetup = sp.setup === 'bolt';
  // ?denied=<area> — a page sent this person back (Admin → Permissions).
  const denied = deniedArea(sp.denied);

  // Staff whose fleet hid the dashboard: no stats, just where to go. (Not a
  // redirect — this is everyone's home page, so that would loop.)
  if (!(await can(user, 'dashboard', 'view'))) {
    return (
      <FleetShell user={user} title="Home">
        {denied && <AccessDeniedNotice denied={denied} />}
        <div className="card" style={{ padding: 24, maxWidth: 560 }}>
          <h1 style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 600 }}>Welcome back{user.full_name ? `, ${user.full_name.split(' ')[0]}` : ''}</h1>
          <p style={{ margin: 0, color: 'var(--text-2)', lineHeight: 1.55 }}>
            Your fleet admin hasn’t opened the dashboard to your role. Use the menu to get to the pages you work in.
          </p>
        </div>
      </FleetShell>
    );
  }

  return (
    <FleetShell user={user} title="Dashboard">
      {denied && <AccessDeniedNotice denied={denied} />}
      <Suspense fallback={null}>
        <InviteBanner userId={user.id} />
      </Suspense>
      <Suspense fallback={<FleetDashboardSkeleton isAdmin={isAdmin} />}>
        <DashboardContent user={user} isAdmin={isAdmin} openBoltSetup={openBoltSetup} />
      </Suspense>
    </FleetShell>
  );
}

/**
 * For an EMPTY fleet: should the getting-started card lead with "import from
 * Bolt"? Yes unless the fleet said at sign-up that it doesn't use Bolt.
 * 'finish' once Bolt is connected but the drivers & cars aren't in yet — then
 * the import panel's data comes too, for the pop-up that does the import on
 * the dashboard itself.
 * Service-role reads: bolt_connections has no browser access at all.
 */
async function boltImportOffer(
  organizationId: string,
): Promise<{ stage: 'offer' | 'finish' | null; panel: ImportPanelData | null }> {
  const admin = createAdminClient();
  const [orgRes, conn] = await Promise.all([
    admin.from('organizations').select('ride_platforms').eq('id', organizationId).maybeSingle(),
    loadBoltConnection(admin, organizationId),
  ]);
  if (conn) return { stage: 'finish', panel: await loadImportPanel(admin, organizationId, conn) };
  // Before the migration adds the column the read errors — treat as "not answered".
  const platforms = orgRes.error ? null : ((orgRes.data as { ride_platforms: string[] | null } | null)?.ride_platforms ?? null);
  if (platforms && platforms.length > 0 && !platforms.includes('bolt')) return { stage: null, panel: null };
  return { stage: 'offer', panel: null };
}

/**
 * The Live now card's first picture: who's on shift, phone positions, car
 * trackers and recent alerts. The card keeps it current in the browser.
 * Positions, cars and alerts only when the Live Tracking module is on; Bolt's
 * "online now" only for admins (the endpoint behind it is admin-only).
 */
async function loadLiveInit(
  supabase: Awaited<ReturnType<typeof createClient>>,
  orgId: string,
  isAdmin: boolean,
): Promise<LiveFleetInit> {
  const admin = createAdminClient();
  const settings = await getLiveTrackingSettings(orgId);
  const tracking = settings.moduleEnabled;
  const [onShift, positions, gps, activity, bolt] = await Promise.all([
    loadOpenShifts(supabase, orgId),
    tracking ? loadLivePositions(supabase, orgId) : Promise.resolve([]),
    tracking ? loadVehicleGps(supabase, admin, orgId) : Promise.resolve({ connected: false, vehicles: [], hideOffShift: true }),
    tracking ? loadActivity(supabase, orgId) : Promise.resolve([]),
    // Service-role count: bolt_connections has no browser access at all.
    isAdmin
      ? admin.from('bolt_connections').select('organization_id', { count: 'exact', head: true }).eq('organization_id', orgId)
      : Promise.resolve({ count: 0, error: null }),
  ]);
  return {
    orgId,
    serverNow: Date.now(),
    tracking,
    expectSharing: settings.active,
    gpsConnected: gps.connected,
    gpsHideOffShift: gps.hideOffShift,
    boltConnected: !bolt.error && (bolt.count ?? 0) > 0,
    onShift: onShift ?? [],
    positions: positions ?? [],
    trackers: gps.vehicles,
    activity,
  };
}

/** Server component that performs every dashboard query, then renders. */
async function DashboardContent({
  user,
  isAdmin,
  openBoltSetup,
}: {
  user: FleetUser;
  isAdmin: boolean;
  openBoltSetup: boolean;
}) {
  const supabase = await createClient();
  // Started now, awaited last: runs alongside the queries below. (The no-op
  // catch only stops it being "unhandled" if something before the await throws.)
  const livePromise = loadLiveInit(supabase, user.organization_id, isAdmin);
  livePromise.catch(() => {});

  // Onboarding signals (admin only): whether pay is configured (any preset) and
  // whether a first settlement exists. `head + count` keeps these near-free.
  const onboardingProbe = isAdmin
    ? Promise.all([
        supabase.from('settlement_presets').select('id', { count: 'exact', head: true }).eq('organization_id', user.organization_id),
        supabase.from('driver_settlements').select('id', { count: 'exact', head: true }).eq('organization_id', user.organization_id),
      ])
    : Promise.resolve([{ count: 1 }, { count: 1 }] as { count: number | null }[]);

  const [driversResult, vehiclesResult, shiftsResult, [presetProbe, settlementProbe]] = await Promise.all([
    supabase.from('drivers').select('id, status').eq('organization_id', user.organization_id),
    supabase.from('vehicles').select('id, status').eq('organization_id', user.organization_id),
    supabase
      .from('driver_shifts')
      .select('id, start_time, driver_id, drivers(full_name), vehicles(registration_number)')
      .eq('organization_id', user.organization_id)
      .order('start_time', { ascending: false })
      .limit(6),
    onboardingProbe,
  ]);

  const drivers = driversResult.data || [];
  const vehicles = vehiclesResult.data || [];
  const activeDrivers = drivers.filter((d) => d.status === 'active').length;
  const totalDrivers = drivers.length;
  const totalVehicles = vehicles.length;
  const activeVehicles = vehicles.filter((v) => v.status === 'active').length;
  const idleVehicles = vehicles.filter((v) => v.status === 'idle').length;
  const serviceVehicles = vehicles.filter((v) => v.status === 'service').length;

  const recentShifts: RecentShift[] = (shiftsResult.data || []).map((s: any) => {
    const start = s.start_time ? new Date(s.start_time) : null;
    return {
      id: String(s.id),
      name: s.drivers?.full_name || 'Unknown driver',
      vehicle: s.vehicles?.registration_number ?? null,
      clockIn: start ? start.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '—',
      date: start ? start.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '',
    };
  });

  // Expiring / expired documents within the fleet's warning window
  // (Settings → Documents; 30 days unless changed).
  const warnDays = (await getFleetSettings(user.organization_id))['documents.expiry_warning_days'];
  const now = new Date();
  const warnUntil = new Date();
  warnUntil.setDate(warnUntil.getDate() + warnDays);
  const expiryDate = warnUntil.toISOString().split('T')[0];

  const [{ data: expiringDriverRows }, { data: expiringVehicleRows }] = await Promise.all([
    supabase
      .from('drivers')
      .select('id, full_name, id_card_expiry_date, police_conduct_expiry_date, driving_license_expiry_date')
      .eq('organization_id', user.organization_id)
      // Same as the reminder emails: only drivers still on the road (this also
      // leaves out archived drivers, who are always inactive).
      .eq('status', 'active')
      .or(`id_card_expiry_date.lte.${expiryDate},police_conduct_expiry_date.lte.${expiryDate},driving_license_expiry_date.lte.${expiryDate}`)
      .limit(20),
    supabase
      .from('vehicles')
      .select('id, registration_number, make, model, insurance_expiry_date, road_license_expiry_date')
      .eq('organization_id', user.organization_id)
      .or(`insurance_expiry_date.lte.${expiryDate},road_license_expiry_date.lte.${expiryDate}`)
      .limit(20),
  ]);

  const daysUntil = (dateStr: string) => Math.ceil((new Date(dateStr).getTime() - now.getTime()) / 86_400_000);

  // Admins go straight to the edit page to renew; staff can't edit, so they open the record.
  const expiringDocs: ExpiringDoc[] = [];
  for (const d of expiringDriverRows || []) {
    const items: [string, string | null][] = [
      ['ID Card', d.id_card_expiry_date],
      ['Police Conduct', d.police_conduct_expiry_date],
      ['Driving License', d.driving_license_expiry_date],
    ];
    for (const [doc, date] of items) {
      if (date && new Date(date) <= warnUntil) {
        expiringDocs.push({ kind: 'driver', subject: d.full_name, doc, expires: date, daysLeft: daysUntil(date), href: isAdmin ? `/fleet/drivers/${d.id}/edit` : `/fleet/drivers/${d.id}` });
      }
    }
  }
  for (const v of expiringVehicleRows || []) {
    const subject = v.make && v.model ? `${v.registration_number} · ${v.make} ${v.model}` : v.registration_number;
    const items: [string, string | null][] = [
      ['Insurance', v.insurance_expiry_date],
      ['Road License', v.road_license_expiry_date],
    ];
    for (const [doc, date] of items) {
      if (date && new Date(date) <= warnUntil) {
        expiringDocs.push({ kind: 'vehicle', subject, doc, expires: date, daysLeft: daysUntil(date), href: isAdmin ? `/fleet/vehicles/${v.id}/edit` : `/fleet/vehicles/${v.id}` });
      }
    }
  }
  expiringDocs.sort((a, b) => a.daysLeft - b.daysLeft);
  const topExpiringDocs = expiringDocs.slice(0, 8);

  // Financials (admin only) — the last 12 weeks of the ledger, bucketed by
  // Mon–Sun week. Categories are per-fleet data, so the expense breakdown is
  // built from whatever the fleet actually keeps books in.
  type LedgerRow = { txn_date: string; category_id: string; amount: number };
  type CategoryRow = { id: string; name: string; kind: string; color: string };
  const DASHBOARD_WEEKS = 12;
  const thisWeek = derivePeriodBounds('week', toISODate(new Date()));
  const windowStart = toISODate(new Date(parseDate(thisWeek.start).getTime() - (DASHBOARD_WEEKS - 1) * 7 * 86_400_000));

  const [transactionsResult, financeCategoriesResult] = isAdmin
    ? await Promise.all([
        supabase
          .from('finance_transactions')
          .select('txn_date, category_id, amount')
          .eq('organization_id', user.organization_id)
          .gte('txn_date', windowStart)
          .lte('txn_date', thisWeek.end)
          .order('txn_date', { ascending: true }),
        supabase
          .from('org_finance_categories')
          .select('id, name, kind, color, sort_order')
          .eq('organization_id', user.organization_id),
      ])
    : [{ data: [] as LedgerRow[] }, { data: [] as CategoryRow[] }];

  const ledger = (transactionsResult.data || []) as LedgerRow[];
  const allCategories = (financeCategoriesResult.data || []) as CategoryRow[];
  const categoryKind = new Map(allCategories.map((c) => [c.id, c.kind]));
  const expenseCategories = allCategories.filter((c) => c.kind === 'expense');

  // One point per week in the window, including empty weeks, so the line is
  // continuous and "vs prev week" always compares real neighbours.
  const weekBuckets = new Map<string, { label: string; income: number; expenses: number; profit: number }>();
  for (let i = 0; i < DASHBOARD_WEEKS; i += 1) {
    const ws = toISODate(new Date(parseDate(windowStart).getTime() + i * 7 * 86_400_000));
    weekBuckets.set(ws, {
      label: parseDate(ws).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' }),
      income: 0, expenses: 0, profit: 0,
    });
  }

  const totals = { income: 0, expenses: 0, profit: 0 };
  const expenseByCategory = new Map<string, number>();
  for (const t of ledger) {
    const amount = Number(t.amount) || 0;
    if (amount <= 0) continue;
    const bucket = weekBuckets.get(derivePeriodBounds('week', t.txn_date.split('T')[0]).start);
    const isIncome = categoryKind.get(t.category_id) === 'income';
    if (isIncome) {
      totals.income += amount;
      if (bucket) bucket.income += amount;
    } else {
      totals.expenses += amount;
      if (bucket) bucket.expenses += amount;
      expenseByCategory.set(t.category_id, (expenseByCategory.get(t.category_id) || 0) + amount);
    }
  }
  totals.profit = totals.income - totals.expenses;
  for (const b of weekBuckets.values()) b.profit = b.income - b.expenses;

  // Only plot once there is something in the window — an all-zero line is
  // noise, and the dashboard swaps in the onboarding cards instead.
  const financialSeries = ledger.length > 0 ? Array.from(weekBuckets.values()) : [];

  const expensePalette = ['#f06464', '#f5b54a', '#2bbd7e', '#a78bfa', '#22d3ee', '#3ecf8e', '#ec4899', '#94a3b8'];
  const expenseBreakdown = expenseCategories
    .map((c) => ({
      label: String(c.name),
      amount: expenseByCategory.get(c.id) || 0,
      color: c.color as string,
    }))
    .filter((e) => e.amount > 0)
    .sort((a, b) => b.amount - a.amount)
    .map((e, i) => ({ ...e, color: e.color || expensePalette[i % expensePalette.length] }));

  const userName = user.full_name?.split(' ')[0] || 'there';

  const bolt =
    isAdmin && totalDrivers === 0 && totalVehicles === 0
      ? await boltImportOffer(user.organization_id)
      : { stage: null, panel: null };

  const live = await livePromise;

  const onboarding = isAdmin
    ? {
        hasDrivers: totalDrivers > 0,
        hasVehicles: totalVehicles > 0,
        hasPay: (presetProbe.count ?? 0) > 0,
        hasSettlement: (settlementProbe.count ?? 0) > 0,
        // Skipped naming at sign-up and still "Default Fleet" → a "Give your fleet a name" step.
        hasName: user.organization_name !== DEFAULT_FLEET_NAME,
        boltImport: bolt.stage,
      }
    : undefined;

  return (
    <FleetDashboard
      userName={userName}
      isAdmin={isAdmin}
      stats={{
        activeDrivers,
        totalDrivers,
        activeVehicles,
        idleVehicles,
        serviceVehicles,
        totalVehicles,
        recentShiftsCount: recentShifts.length,
      }}
      financialSeries={financialSeries}
      totals={totals}
      expenseBreakdown={expenseBreakdown}
      expiringDocs={topExpiringDocs}
      recentShifts={recentShifts}
      onboarding={onboarding}
      boltImportPanel={bolt.panel}
      openBoltSetup={openBoltSetup}
      live={live}
    />
  );
}
