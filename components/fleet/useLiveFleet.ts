'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { loadActivity, type ActivityItem } from '@/lib/tracking/activity';
import {
  loadLivePositions,
  loadOpenShifts,
  loadTodayTotals,
  loadTrackers,
  toLivePosition,
  type LivePosition,
  type LiveShift,
  type TodayTotals,
} from '@/lib/tracking/live-snapshot';
import {
  metersApart,
  toVehicleGpsItem,
  vehicleMotion,
  type GpsDeviceMapRow,
  type VehicleGpsItem,
} from '@/lib/gps/live-map-shared';
import { colorFor, initialsOf, kmh, statusOf } from './tracking/liveShared';

// =============================================================================
// The dashboard's live picture of the fleet: who's on shift, where they are,
// what they're doing and what needs a look. Seeded by the server, then kept
// current in the browser — phone positions stream in (Realtime), shifts and
// alerts refresh every 30 s, Bolt's "online now" every minute — all paused
// while the tab is hidden. One instance feeds both the hero tiles and the
// Live now card, so they never disagree.
// =============================================================================

export interface LiveFleetInit {
  orgId: string;
  /** The server's clock at render, so the first client render matches it. */
  serverNow: number;
  /** The Live Tracking module is on. */
  tracking: boolean;
  /** "Live location during shifts" is on — a driver on shift not sharing is worth a flag. */
  expectSharing: boolean;
  gpsConnected: boolean;
  /** Privacy: cars only show while someone is on shift in them. */
  gpsHideOffShift: boolean;
  /** Admin of a fleet with Bolt connected → show who's online on Bolt. */
  boltConnected: boolean;
  onShift: LiveShift[];
  positions: LivePosition[];
  trackers: VehicleGpsItem[];
  activity: ActivityItem[];
}

export type LiveMotion = 'moving' | 'idling' | 'stopped';

export interface LiveIssue {
  tone: 'warn' | 'neg';
  text: string;
}

/** One driver on shift, as the dashboard shows them. */
export interface LiveDriver {
  driverId: string;
  name: string;
  initials: string;
  color: string;
  plate: string | null;
  startTime: string;
  /** Where the position comes from: their phone, or their shift car's GPS tracker. */
  source: 'phone' | 'car' | null;
  latitude: number | null;
  longitude: number | null;
  /** The position is current (phone live, or the car's tracker reporting). */
  fresh: boolean;
  motion: LiveMotion | null;
  speedKmh: number | null;
  /** When the position was recorded. */
  seenAt: string | null;
  /** Their shift car's tracker, when it's reporting. */
  car: VehicleGpsItem | null;
  /** The phone is with the car (or quiet) → draw one marker: the car, with them in it. */
  inCar: boolean;
  issue: LiveIssue | null;
}

export interface BoltNow {
  onRide: number;
  waiting: number;
  onBreak: number;
}

export interface LiveFleet {
  now: number;
  tracking: boolean;
  expectSharing: boolean;
  gpsConnected: boolean;
  boltConnected: boolean;
  /** On-shift drivers: problems first, then moving, then the rest. */
  drivers: LiveDriver[];
  /** Phones sharing live with no shift open (they turned sharing on themselves). */
  offShiftLive: LivePosition[];
  /** Cars driving or idling while nobody is on shift in them (only when the privacy setting shows such cars). */
  unattendedCars: VehicleGpsItem[];
  counts: { onShift: number; moving: number; attention: number; carsOut: number };
  activity: ActivityItem[];
  today: TodayTotals | null;
  /** null while loading, or when Bolt isn't connected. */
  bolt: BoltNow | null;
  boltError: string;
  /** Position stream: true = streaming, false = fell back to polling, null = connecting / not tracking. */
  streaming: boolean | null;
}

const REFRESH_MS = 30_000;
const TICK_MS = 15_000;
const BOLT_MS = 60_000;
const TODAY_MS = 5 * 60_000;
/** Sharing, but nothing for this long → "phone quiet" (as on the Live Map). */
const SILENT_MS = 5 * 60_000;
/** km/h at or above which a phone counts as moving (GPS jitter stays below). */
const MOVING_KMH = 4;
/** A driver's phone this close to their shift car = the same place → one marker (as on the Live Map). */
const MERGE_DISTANCE_M = 300;

const isVisible = () => document.visibilityState === 'visible';

function localMidnight(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

type CarInfo = { registration_number: string | null; make: string | null; model: string | null };

export function useLiveFleet(init: LiveFleetInit): LiveFleet {
  const { orgId, tracking, expectSharing, gpsConnected, gpsHideOffShift, boltConnected } = init;
  const supabase = useMemo(() => createClient(), []);

  const [now, setNow] = useState(init.serverNow);
  const [onShift, setOnShift] = useState<LiveShift[]>(init.onShift);
  const [positions, setPositions] = useState<Map<string, LivePosition>>(
    () => new Map(init.positions.map((p) => [p.driverId, p])),
  );
  const [trackers, setTrackers] = useState<Map<string, VehicleGpsItem>>(
    () => new Map(init.trackers.map((v) => [v.deviceId, v])),
  );
  const [activity, setActivity] = useState<ActivityItem[]>(init.activity);
  const [today, setToday] = useState<TodayTotals | null>(null);
  const [bolt, setBolt] = useState<BoltNow | null>(null);
  const [boltError, setBoltError] = useState('');
  const [streaming, setStreaming] = useState<boolean | null>(null);
  const [trackersStreaming, setTrackersStreaming] = useState<boolean | null>(null);

  // Names for Realtime rows, which arrive without the driver join.
  const namesRef = useRef(new Map<string, string>());
  // Plate/model per linked car, for tracker rows that arrive without the vehicle join.
  const carInfoRef = useRef(new Map<string, CarInfo>());
  useEffect(() => {
    for (const s of onShift) namesRef.current.set(s.driverId, s.name);
    for (const p of positions.values()) namesRef.current.set(p.driverId, p.name);
  }, [onShift, positions]);
  useEffect(() => {
    for (const v of trackers.values()) {
      if (v.vehicleId) carInfoRef.current.set(v.vehicleId, { registration_number: v.label, make: v.model, model: null });
    }
  }, [trackers]);

  // ── Clock ──────────────────────────────────────────────────────────────
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- swap the server's clock for the real one once hydrated
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(t);
  }, []);

  // ── Phone positions: Realtime, with polling as the fallback ─────────────
  useEffect(() => {
    if (!tracking) return;
    const channel = supabase
      .channel(`dashboard-positions-${orgId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'driver_positions', filter: `organization_id=eq.${orgId}` },
        async (payload) => {
          const row = payload.new as Record<string, unknown> | null;
          if (!row?.driver_id) return;
          const driverId = String(row.driver_id);
          let name = namesRef.current.get(driverId);
          if (!name) {
            const { data } = await supabase.from('drivers').select('full_name').eq('id', driverId).maybeSingle();
            name = (data?.full_name as string | undefined) || 'Unknown driver';
            namesRef.current.set(driverId, name);
          }
          const pos = toLivePosition(row, name);
          if (!pos) return;
          setPositions((prev) => new Map(prev).set(driverId, pos));
          setNow(Date.now());
        },
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') setStreaming(true);
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') setStreaming(false);
      });
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [supabase, orgId, tracking]);

  // ── Car trackers: Realtime (the server writes them ~every minute) ───────
  const applyTrackerRow = useCallback(
    async (row: GpsDeviceMapRow) => {
      let info = row.vehicle_id ? carInfoRef.current.get(row.vehicle_id) : undefined;
      if (row.vehicle_id && !info && !row.vehicles) {
        const { data } = await supabase
          .from('vehicles')
          .select('registration_number, make, model')
          .eq('id', row.vehicle_id)
          .maybeSingle();
        if (data) {
          info = data as CarInfo;
          carInfoRef.current.set(row.vehicle_id, info);
        }
      }
      const item = toVehicleGpsItem(row, info ?? null);
      setTrackers((prev) => {
        const next = new Map(prev);
        if (item) next.set(item.deviceId, item);
        else next.delete(row.id);
        return next;
      });
    },
    [supabase],
  );

  useEffect(() => {
    if (!tracking || !gpsConnected) return;
    const channel = supabase
      .channel(`dashboard-gps-${orgId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'gps_devices', filter: `organization_id=eq.${orgId}` },
        (payload) => {
          if (payload.eventType === 'DELETE') {
            const id = (payload.old as { id?: string } | null)?.id;
            if (id) {
              setTrackers((prev) => {
                const next = new Map(prev);
                next.delete(id);
                return next;
              });
            }
            return;
          }
          const row = payload.new as GpsDeviceMapRow | null;
          if (row?.id) void applyTrackerRow(row);
        },
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') setTrackersStreaming(true);
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') setTrackersStreaming(false);
      });
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [supabase, orgId, tracking, gpsConnected, applyTrackerRow]);

  // ── Shifts, alerts (and positions/cars when a stream is down): every 30 s ─
  const refresh = useCallback(async () => {
    const [shifts, events, pos, cars] = await Promise.all([
      loadOpenShifts(supabase, orgId),
      tracking ? loadActivity(supabase, orgId) : Promise.resolve(null),
      tracking && streaming !== true ? loadLivePositions(supabase, orgId) : Promise.resolve(null),
      tracking && gpsConnected && trackersStreaming !== true ? loadTrackers(supabase, orgId) : Promise.resolve(null),
    ]);
    // Shifts unreadable = most likely offline: keep what's on screen (the
    // alerts read can't tell "none" from "failed", so it waits too).
    if (!shifts) return;
    setOnShift(shifts);
    if (events) setActivity(events);
    if (pos) setPositions(new Map(pos.map((p) => [p.driverId, p])));
    if (cars) setTrackers(new Map(cars.map((v) => [v.deviceId, v])));
    setNow(Date.now());
  }, [supabase, orgId, tracking, gpsConnected, streaming, trackersStreaming]);

  const refreshToday = useCallback(async () => {
    const next = await loadTodayTotals(supabase, orgId, localMidnight(), tracking);
    // Nothing readable → keep the last numbers rather than blanking them.
    setToday((prev) => (next.shiftsStarted == null && next.km == null && prev ? prev : next));
  }, [supabase, orgId, tracking]);

  const refreshBolt = useCallback(async () => {
    try {
      const res = await fetch('/api/fleet/bolt/online', { cache: 'no-store' });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || 'Could not check Bolt.');
      const drivers = (body.drivers ?? []) as { state: string }[];
      setBolt({
        onRide: drivers.filter((d) => d.state === 'on_ride').length,
        waiting: drivers.filter((d) => d.state === 'waiting').length,
        onBreak: drivers.filter((d) => d.state === 'on_break').length,
      });
      setBoltError('');
    } catch (e) {
      setBoltError(e instanceof Error ? e.message : 'Could not check Bolt.');
    }
  }, []);

  // Keep the latest callbacks for the timers without restarting them.
  const refreshRef = useRef(refresh);
  const todayRef = useRef(refreshToday);
  const boltRef = useRef(refreshBolt);
  useEffect(() => {
    refreshRef.current = refresh;
    todayRef.current = refreshToday;
    boltRef.current = refreshBolt;
  }, [refresh, refreshToday, refreshBolt]);

  useEffect(() => {
    // "Today" is the viewer's day, so it's only read in the browser.
    const first = setTimeout(() => {
      void todayRef.current();
      if (boltConnected) void boltRef.current();
    }, 0);
    // One refresh at a time: offline, the reads retry for longer than 30 s.
    let busy = false;
    const runRefresh = async () => {
      if (busy) return;
      busy = true;
      try {
        await refreshRef.current();
      } finally {
        busy = false;
      }
    };
    const main = setInterval(() => {
      if (isVisible()) void runRefresh();
    }, REFRESH_MS);
    const todayTimer = setInterval(() => {
      if (isVisible()) void todayRef.current();
    }, TODAY_MS);
    const boltTimer = boltConnected
      ? setInterval(() => {
          if (isVisible()) void boltRef.current();
        }, BOLT_MS)
      : null;
    // Back on the tab after a while: catch up straight away.
    let hiddenAt = 0;
    const onVisibility = () => {
      if (!isVisible()) {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt && Date.now() - hiddenAt > REFRESH_MS) {
        void runRefresh();
        void todayRef.current();
        if (boltConnected) void boltRef.current();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(first);
      clearInterval(main);
      clearInterval(todayTimer);
      if (boltTimer) clearInterval(boltTimer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [boltConnected]);

  // ── What it all means ──────────────────────────────────────────────────
  return useMemo(() => {
    // The tracker in each on-shift driver's car, when it's reporting.
    const trackerByVehicle = new Map<string, VehicleGpsItem>();
    if (tracking && gpsConnected) for (const v of trackers.values()) if (v.vehicleId) trackerByVehicle.set(v.vehicleId, v);
    const shiftCarIds = new Set<string>();

    const drivers: LiveDriver[] = onShift.map((s) => {
      const p = tracking ? positions.get(s.driverId) : undefined;
      const status = p ? statusOf(p, now) : 'offline';
      const tracker = s.vehicleId ? trackerByVehicle.get(s.vehicleId) : undefined;
      if (tracker) shiftCarIds.add(tracker.deviceId);
      const carMotion = tracker ? vehicleMotion(tracker, now) : null;
      const car = tracker && carMotion !== 'no-signal' ? tracker : null;

      const d: LiveDriver = {
        driverId: s.driverId,
        name: s.name,
        initials: initialsOf(s.name),
        color: colorFor(s.driverId),
        plate: s.vehiclePlate,
        startTime: s.startTime,
        source: null,
        latitude: null,
        longitude: null,
        fresh: false,
        motion: null,
        speedKmh: null,
        seenAt: p?.recordedAt ?? null,
        car,
        inCar: false,
        issue: null,
      };

      if (p && status === 'live') {
        const speed = kmh(p.speed);
        d.source = 'phone';
        d.latitude = p.latitude;
        d.longitude = p.longitude;
        d.fresh = true;
        d.motion = (speed ?? 0) >= MOVING_KMH ? 'moving' : 'stopped';
        d.speedKmh = speed;
        d.inCar = !!car && metersApart(p.latitude, p.longitude, car.latitude, car.longitude) <= MERGE_DISTANCE_M;
      } else if (car) {
        d.source = 'car';
        d.latitude = car.latitude;
        d.longitude = car.longitude;
        d.fresh = true;
        d.motion = carMotion === 'moving' ? 'moving' : carMotion === 'idling' ? 'idling' : 'stopped';
        d.speedKmh = carMotion === 'moving' && car.speedKmh != null ? Math.round(car.speedKmh) : null;
        d.seenAt = car.recordedAt;
        d.inCar = true;
      } else if (p && status === 'stale') {
        // Last seen a few minutes ago — still worth a (faded) dot on the map.
        d.source = 'phone';
        d.latitude = p.latitude;
        d.longitude = p.longitude;
      }

      // What needs a look. Only when the fleet expects location during shifts.
      if (tracking && expectSharing) {
        if (p?.gpsEnabled === false) d.issue = { tone: 'neg', text: 'Location services off' };
        else if (p?.locationPermission === 'denied') d.issue = { tone: 'neg', text: 'No location access' };
        else if (!d.fresh) {
          if (p?.isTracking && now - new Date(p.recordedAt).getTime() >= SILENT_MS) d.issue = { tone: 'warn', text: 'Phone gone quiet' };
          else if (!p?.isTracking) d.issue = { tone: 'warn', text: 'Not sharing location' };
        }
        if (!d.issue && p && !p.batteryCharging && p.batteryPct != null && p.batteryPct <= 20 && status !== 'offline') {
          d.issue = { tone: p.batteryPct <= 10 ? 'neg' : 'warn', text: `Phone battery ${p.batteryPct}%` };
        }
      }
      return d;
    });

    const motionRank = (d: LiveDriver) => (d.motion === 'moving' ? 0 : d.motion === 'idling' ? 1 : d.motion === 'stopped' ? 2 : 3);
    drivers.sort(
      (a, b) =>
        (a.issue ? (a.issue.tone === 'neg' ? 0 : 1) : 2) - (b.issue ? (b.issue.tone === 'neg' ? 0 : 1) : 2) ||
        motionRank(a) - motionRank(b) ||
        a.name.localeCompare(b.name),
    );

    const onShiftIds = new Set(onShift.map((s) => s.driverId));
    const offShiftLive = tracking
      ? Array.from(positions.values()).filter((p) => !onShiftIds.has(p.driverId) && statusOf(p, now) === 'live')
      : [];

    const unattendedCars =
      tracking && gpsConnected && !gpsHideOffShift
        ? Array.from(trackers.values()).filter((v) => {
            if (shiftCarIds.has(v.deviceId)) return false;
            const m = vehicleMotion(v, now);
            return m === 'moving' || m === 'idling';
          })
        : [];

    const carsOut = new Set(onShift.map((s) => s.vehicleId).filter(Boolean)).size;

    return {
      now,
      tracking,
      expectSharing,
      gpsConnected,
      boltConnected,
      drivers,
      offShiftLive,
      unattendedCars,
      counts: {
        onShift: drivers.length,
        moving: drivers.filter((d) => d.motion === 'moving').length,
        attention: drivers.filter((d) => d.issue).length + unattendedCars.length,
        carsOut,
      },
      activity,
      today,
      bolt: boltConnected ? bolt : null,
      boltError: boltConnected ? boltError : '',
      streaming: tracking ? streaming : null,
    };
  }, [
    now,
    onShift,
    positions,
    trackers,
    activity,
    today,
    bolt,
    boltError,
    streaming,
    tracking,
    expectSharing,
    gpsConnected,
    gpsHideOffShift,
    boltConnected,
  ]);
}
