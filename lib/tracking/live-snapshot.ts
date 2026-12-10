import type { SupabaseClient } from '@supabase/supabase-js';
import {
  GPS_DEVICE_MAP_COLUMNS,
  toVehicleGpsItem,
  type GpsDeviceMapRow,
  type VehicleGpsItem,
} from '@/lib/gps/live-map-shared';

// =============================================================================
// "What's happening right now" for the dashboard's Live now card.
// Shared by the dashboard page (server, first paint) and the card's refresh
// (browser), like lib/tracking/activity.ts — so both read the fleet the same
// way. Every read is the signed-in user's own client (RLS: the fleet's admins
// and staff). A read that fails returns null, so a refresh during a network
// blip keeps the last good picture instead of emptying the card.
// =============================================================================

/** A driver's latest phone position (driver_positions keeps one row per driver). */
export interface LivePosition {
  driverId: string;
  name: string;
  latitude: number;
  longitude: number;
  heading: number | null;
  /** m/s */
  speed: number | null;
  isTracking: boolean;
  recordedAt: string;
  batteryPct: number | null;
  batteryCharging: boolean | null;
  gpsEnabled: boolean | null;
  locationPermission: string | null;
}

/** A driver with an open shift. */
export interface LiveShift {
  driverId: string;
  name: string;
  startTime: string;
  vehicleId: string | null;
  vehiclePlate: string | null;
}

/** Today so far (from the viewer's midnight). Null = couldn't be read / not applicable. */
export interface TodayTotals {
  km: number | null;
  shiftsStarted: number | null;
  speedAlerts: number | null;
}

const POSITION_COLUMNS =
  'driver_id, latitude, longitude, heading, speed, is_tracking, recorded_at, battery_pct, battery_charging, gps_enabled, location_permission, drivers:driver_id (full_name)';

type NameRel = { full_name: string | null } | { full_name: string | null }[] | null;
type PlateRel = { registration_number: string | null } | { registration_number: string | null }[] | null;
const one = <T,>(rel: T | T[] | null | undefined): T | null => (Array.isArray(rel) ? rel[0] ?? null : rel ?? null);

/** A driver_positions row (a select or a Realtime payload) → LivePosition. */
export function toLivePosition(row: Record<string, unknown>, name: string): LivePosition | null {
  const lat = row.latitude == null ? NaN : Number(row.latitude);
  const lng = row.longitude == null ? NaN : Number(row.longitude);
  if (!row.driver_id || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return {
    driverId: String(row.driver_id),
    name,
    latitude: lat,
    longitude: lng,
    heading: row.heading == null ? null : Number(row.heading),
    speed: row.speed == null ? null : Number(row.speed),
    isTracking: !!row.is_tracking,
    recordedAt: (row.recorded_at as string) || new Date(0).toISOString(),
    batteryPct: row.battery_pct == null ? null : Number(row.battery_pct),
    batteryCharging: (row.battery_charging as boolean | null) ?? null,
    gpsEnabled: (row.gps_enabled as boolean | null) ?? null,
    locationPermission: (row.location_permission as string | null) ?? null,
  };
}

export async function loadOpenShifts(supabase: SupabaseClient, orgId: string): Promise<LiveShift[] | null> {
  const { data, error } = await supabase
    .from('driver_shifts')
    .select('driver_id, start_time, vehicle_id, drivers:driver_id (full_name), vehicles:vehicle_id (registration_number)')
    .eq('organization_id', orgId)
    .is('end_time', null)
    .order('start_time', { ascending: true });
  if (error) return null;
  type Row = { driver_id: string; start_time: string; vehicle_id: string | null; drivers: NameRel; vehicles: PlateRel };
  // One driver can't really have two open shifts, but don't list them twice if they do.
  const seen = new Set<string>();
  const out: LiveShift[] = [];
  for (const s of (data ?? []) as unknown as Row[]) {
    if (seen.has(s.driver_id)) continue;
    seen.add(s.driver_id);
    out.push({
      driverId: s.driver_id,
      name: one(s.drivers)?.full_name || 'Unknown driver',
      startTime: s.start_time,
      vehicleId: s.vehicle_id ?? null,
      vehiclePlate: one(s.vehicles)?.registration_number ?? null,
    });
  }
  return out;
}

export async function loadLivePositions(supabase: SupabaseClient, orgId: string): Promise<LivePosition[] | null> {
  const { data, error } = await supabase.from('driver_positions').select(POSITION_COLUMNS).eq('organization_id', orgId);
  if (error) return null;
  return ((data ?? []) as unknown as (Record<string, unknown> & { drivers: NameRel })[])
    .map((r) => toLivePosition(r, one(r.drivers)?.full_name || 'Unknown driver'))
    .filter((p): p is LivePosition => p !== null);
}

/** GPS trackers with a fix. Only call when a GPS platform is connected. */
export async function loadTrackers(supabase: SupabaseClient, orgId: string): Promise<VehicleGpsItem[] | null> {
  const { data, error } = await supabase.from('gps_devices').select(GPS_DEVICE_MAP_COLUMNS).eq('organization_id', orgId);
  if (error) return null;
  return ((data ?? []) as unknown as GpsDeviceMapRow[])
    .map((r) => toVehicleGpsItem(r))
    .filter((v): v is VehicleGpsItem => v !== null);
}

/**
 * Today's totals since `since` (the viewer's local midnight, so "today" means
 * their day). Distance and speed alerts need the Live Tracking module.
 */
export async function loadTodayTotals(
  supabase: SupabaseClient,
  orgId: string,
  since: Date,
  tracking: boolean,
): Promise<TodayTotals> {
  const iso = since.toISOString();
  const [shiftsRes, distRes, speedRes] = await Promise.all([
    supabase
      .from('driver_shifts')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', orgId)
      .gte('start_time', iso),
    tracking ? supabase.rpc('driver_distances', { p_since: iso }) : Promise.resolve(null),
    tracking
      ? supabase
          .from('speeding_events')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', orgId)
          .gte('occurred_at', iso)
      : Promise.resolve(null),
  ]);
  const distRows = (distRes && !distRes.error ? distRes.data : null) as { distance_m: number | string | null }[] | null;
  return {
    shiftsStarted: shiftsRes.error ? null : shiftsRes.count ?? 0,
    km: distRows ? distRows.reduce((sum, r) => sum + (Number(r.distance_m) || 0), 0) / 1000 : null,
    speedAlerts: speedRes && !speedRes.error ? speedRes.count ?? 0 : null,
  };
}
