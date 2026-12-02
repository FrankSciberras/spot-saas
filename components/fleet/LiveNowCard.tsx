'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import type { Map as LeafletMap, Marker } from 'leaflet';
import FleetIcon from './FleetIcon';
import { useMapStartView } from './FleetSettingsProvider';
import type { LiveDriver, LiveFleet } from './useLiveFleet';
import {
  CAR_SVG,
  MARKER_CSS,
  MOTION_COLOR,
  activityColor,
  activityIcon,
  activityText,
  agoLabel,
  colorFor,
  escapeHtml,
  initialsOf,
  isAlert,
} from './tracking/liveShared';
import { vehicleMotion, type VehicleGpsItem } from '@/lib/gps/live-map-shared';
import styles from './LiveNowCard.module.css';
import 'leaflet/dist/leaflet.css';

/** On-shift rows shown before "+ N more". */
const MAX_ROWS = 6;
/** Alerts older than this aren't "what's going on" any more. */
const ALERT_WINDOW_MS = 12 * 3_600_000;

interface MiniMarker {
  key: string;
  lat: number;
  lng: number;
  html: string;
  car: boolean;
  z: number;
  tooltip: string;
  driverId?: string;
}

function shiftLength(startIso: string, now: number): string {
  const mins = Math.max(0, Math.floor((now - new Date(startIso).getTime()) / 60_000));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h}h ${String(mins % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

function kmText(km: number): string {
  return km < 10 ? km.toFixed(1) : Math.round(km).toLocaleString('en-GB');
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function motionText(d: LiveDriver): string {
  if (d.motion === 'moving') return `Moving${d.speedKmh != null ? ` · ${d.speedKmh} km/h` : ''}`;
  if (d.motion === 'idling') return 'Engine on';
  if (d.motion === 'stopped') return d.source === 'car' ? 'Parked' : 'Stopped';
  return '';
}

function motionColor(d: LiveDriver): string {
  if (d.motion === 'moving') return MOTION_COLOR.moving;
  if (d.motion === 'idling') return MOTION_COLOR.idling;
  if (d.motion === 'stopped') return MOTION_COLOR.parked;
  return 'var(--text-4)';
}

function carPill(car: VehicleGpsItem, now: number, badge: { initials: string; color: string } | null, selected: boolean): string {
  const motion = vehicleMotion(car, now);
  const arrow =
    motion === 'moving' && car.heading != null
      ? `<span class="trkCarArrow" style="transform:rotate(${Math.round(car.heading)}deg)"></span>`
      : '';
  const badgeHtml = badge
    ? `<span class="trkCarDriver" style="--dc:${badge.color}">${escapeHtml(badge.initials)}</span>`
    : '';
  return `<div class="trkCar${selected ? ' trkCarSel' : ''}" style="--mk:${MOTION_COLOR[motion]}"><span class="trkCarIcon">${CAR_SVG}${arrow}</span><span class="trkCarLabel">${escapeHtml(car.label)}</span>${badgeHtml}</div>`;
}

/**
 * "Live now" — a snippet of the Live Map for the dashboard: a small map of
 * who's out, the headline counts, each driver on shift and what they're doing,
 * the latest alerts, Bolt's online count and today's totals.
 */
export default function LiveNowCard({
  live,
  wide = false,
  totalVehicles,
}: {
  live: LiveFleet;
  /** In the main column (no Earnings beside it) → a taller map. */
  wide?: boolean;
  totalVehicles: number;
}) {
  const { now, drivers, counts, tracking } = live;
  const startView = useMapStartView();
  const startViewRef = useRef(startView);
  const [selected, setSelected] = useState<string | null>(null);

  // ── Map ────────────────────────────────────────────────────────────────
  const mapDivRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const leafletRef = useRef<typeof import('leaflet') | null>(null);
  const markersRef = useRef(new Map<string, Marker>());
  /** Last html per marker, so an unchanged marker isn't rebuilt (that restarts its pulse). */
  const htmlRef = useRef(new Map<string, string>());
  const fittedRef = useRef('');
  const userMovedRef = useRef(false);
  const [userMoved, setUserMoved] = useState(false);
  const [mapReady, setMapReady] = useState(false);

  useEffect(() => {
    if (!tracking) return;
    let cancelled = false;
    let resizeObserver: ResizeObserver | null = null;
    const markers = markersRef.current;
    const htmls = htmlRef.current;
    (async () => {
      const L = await import('leaflet');
      if (cancelled || !mapDivRef.current || mapRef.current) return;
      leafletRef.current = L;
      const map = L.map(mapDivRef.current, {
        zoomControl: true,
        attributionControl: true,
        // A card on a scrolling page: the wheel scrolls the page, and on a
        // phone one finger scrolls too (pinch still zooms).
        scrollWheelZoom: false,
        dragging: !L.Browser.mobile,
      });
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(map);
      map.setView(startViewRef.current.center, startViewRef.current.zoom);
      const moved = () => {
        userMovedRef.current = true;
        setUserMoved(true);
      };
      map.on('dragstart', moved);
      map.zoomControl?.getContainer()?.addEventListener('click', moved);
      mapRef.current = map;
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => mapRef.current?.invalidateSize());
        resizeObserver.observe(mapDivRef.current);
      }
      setMapReady(true);
    })();
    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      mapRef.current?.remove();
      mapRef.current = null;
      markers.clear();
      htmls.clear();
      fittedRef.current = '';
    };
  }, [tracking]);

  const markers = useMemo(() => {
    const out: MiniMarker[] = [];
    for (const d of drivers) {
      if (d.latitude == null || d.longitude == null) continue;
      const head = `<strong>${escapeHtml(d.name)}</strong>${d.plate ? ` · ${escapeHtml(d.plate)}` : ''}`;
      const state = d.fresh ? motionText(d) : 'Last known position';
      if (d.inCar && d.car) {
        out.push({
          key: `d:${d.driverId}`,
          lat: d.car.latitude,
          lng: d.car.longitude,
          html: carPill(d.car, now, { initials: d.initials, color: d.color }, selected === d.driverId),
          car: true,
          z: 600,
          tooltip: `${head}<br/>${escapeHtml(state)}<br/>Car GPS · ${agoLabel(d.car.recordedAt, now)}`,
          driverId: d.driverId,
        });
      } else {
        const ring = selected === d.driverId ? 'box-shadow:0 0 0 3px rgba(59,106,217,0.6),0 2px 8px rgba(0,0,0,0.35);' : '';
        out.push({
          key: `d:${d.driverId}`,
          lat: d.latitude,
          lng: d.longitude,
          html: `<div class="trkMarker${d.fresh ? ' trkMarkerLive' : ''}" style="--mk:${d.color};opacity:${d.fresh ? 1 : 0.5};${ring}"><span>${escapeHtml(d.initials)}</span></div>`,
          car: false,
          z: 500,
          tooltip: `${head}<br/>${escapeHtml(state)}${d.seenAt ? ` · ${agoLabel(d.seenAt, now)}` : ''}`,
          driverId: d.driverId,
        });
      }
    }
    for (const p of live.offShiftLive) {
      out.push({
        key: `o:${p.driverId}`,
        lat: p.latitude,
        lng: p.longitude,
        html: `<div class="trkMarker trkMarkerLive" style="--mk:${colorFor(p.driverId)}"><span>${escapeHtml(initialsOf(p.name))}</span></div>`,
        car: false,
        z: 400,
        tooltip: `<strong>${escapeHtml(p.name)}</strong><br/>Sharing location · not on shift`,
      });
    }
    for (const v of live.unattendedCars) {
      out.push({
        key: `v:${v.deviceId}`,
        lat: v.latitude,
        lng: v.longitude,
        html: carPill(v, now, null, false),
        car: true,
        z: 450,
        tooltip: `<strong>${escapeHtml(v.label)}</strong>${v.model ? ` · ${escapeHtml(v.model)}` : ''}<br/>${vehicleMotion(v, now) === 'moving' ? 'Moving' : 'Engine on'} · nobody on shift`,
      });
    }
    return out;
  }, [drivers, live.offShiftLive, live.unattendedCars, now, selected]);

  const fitAll = useCallback((list: MiniMarker[]) => {
    const L = leafletRef.current;
    const map = mapRef.current;
    if (!L || !map) return;
    if (list.length === 0) map.setView(startViewRef.current.center, startViewRef.current.zoom);
    else map.fitBounds(L.latLngBounds(list.map((m) => [m.lat, m.lng] as [number, number])).pad(0.3), { maxZoom: 14 });
  }, []);

  // Sync Leaflet markers; re-frame when someone appears or drops off (unless
  // the viewer has moved the map themselves).
  useEffect(() => {
    const L = leafletRef.current;
    const map = mapRef.current;
    if (!L || !map || !mapReady) return;
    const wanted = new Set<string>();
    for (const m of markers) {
      wanted.add(m.key);
      const icon = () =>
        L.divIcon({
          html: m.html,
          className: m.car ? 'trkCarWrap' : 'trkMarkerWrap',
          iconSize: m.car ? [0, 0] : [34, 34],
          iconAnchor: m.car ? [0, 0] : [17, 17],
        });
      let marker = markersRef.current.get(m.key);
      if (!marker) {
        marker = L.marker([m.lat, m.lng], { icon: icon(), zIndexOffset: m.z, keyboard: false }).addTo(map);
        marker.bindTooltip(m.tooltip, { direction: 'top', offset: m.car ? [0, -14] : [0, -16] });
        markersRef.current.set(m.key, marker);
      } else {
        marker.setLatLng([m.lat, m.lng]);
        if (htmlRef.current.get(m.key) !== m.html) marker.setIcon(icon());
        marker.setZIndexOffset(m.z);
        // Update in place: re-binding would close a tooltip someone is reading.
        marker.setTooltipContent(m.tooltip);
      }
      htmlRef.current.set(m.key, m.html);
      marker.off('click');
      if (m.driverId) {
        const id = m.driverId;
        marker.on('click', () => setSelected(id));
      }
    }
    for (const [key, marker] of markersRef.current) {
      if (!wanted.has(key)) {
        marker.remove();
        markersRef.current.delete(key);
        htmlRef.current.delete(key);
      }
    }
    const keys = markers.map((m) => m.key).sort().join('|');
    if (!userMovedRef.current && keys !== fittedRef.current) {
      fittedRef.current = keys;
      fitAll(markers);
    }
  }, [markers, mapReady, fitAll]);

  const focusDriver = (driverId: string) => {
    const marker = markersRef.current.get(`d:${driverId}`);
    const map = mapRef.current;
    setSelected(driverId);
    if (!marker || !map) return;
    userMovedRef.current = true;
    setUserMoved(true);
    map.flyTo(marker.getLatLng(), Math.max(map.getZoom(), 14), { duration: 0.6 });
    marker.openTooltip();
  };

  const showEveryone = () => {
    userMovedRef.current = false;
    setUserMoved(false);
    setSelected(null);
    fittedRef.current = markers.map((m) => m.key).sort().join('|');
    fitAll(markers);
  };

  // ── Content ────────────────────────────────────────────────────────────
  const alerts = tracking
    ? live.activity
        .filter((a) => (isAlert(a) || a.kind === 'zone') && now - new Date(a.occurredAt).getTime() < ALERT_WINDOW_MS)
        .slice(0, 3)
    : [];
  const shown = drivers.slice(0, MAX_ROWS);
  const hidden = drivers.length - shown.length;
  const onMap = drivers.filter((d) => d.fresh).length + live.offShiftLive.length + live.unattendedCars.length;
  const today = live.today;

  const mapNote =
    markers.length === 0
      ? drivers.length === 0
        ? 'Nobody on shift right now'
        : live.expectSharing
          ? 'No one on shift is sharing a location'
          : 'Live location during shifts is off'
      : onMap === 0
        ? 'No live positions — showing last known'
        : null;

  const stats: { label: string; value: ReactNode; tone?: 'warn' | 'pos' }[] = tracking
    ? [
        { label: 'On shift', value: counts.onShift },
        { label: 'Moving', value: counts.moving, tone: counts.moving > 0 ? 'pos' : undefined },
        { label: 'Cars out', value: totalVehicles > 0 ? <>{counts.carsOut}<small>/{totalVehicles}</small></> : counts.carsOut },
        { label: 'Attention', value: counts.attention, tone: counts.attention > 0 ? 'warn' : undefined },
      ]
    : [
        { label: 'On shift', value: counts.onShift },
        { label: 'Cars out', value: totalVehicles > 0 ? <>{counts.carsOut}<small>/{totalVehicles}</small></> : counts.carsOut },
        { label: 'Started today', value: today?.shiftsStarted ?? '—' },
      ];

  return (
    <div className={`${styles.rail} ${wide ? styles.wide : ''}`}>
      {tracking && <style>{MARKER_CSS}</style>}
      <section className={styles.card} aria-label="Live now">
        <div className={styles.head}>
          <div className={styles.title}>
            <span className={styles.pulse} data-idle={counts.onShift === 0 ? '' : undefined} aria-hidden />
            Live now
            <span className={styles.sub}>
              {!tracking ? '· who’s on shift' : live.streaming === false ? '· refreshes every 30 s' : '· updating live'}
            </span>
          </div>
          {tracking ? (
            <Link href="/fleet/tracking" className={`${styles.link} fleetHover`}>
              Live map <FleetIcon name="arrow-right" size={11} />
            </Link>
          ) : (
            <Link href="/fleet/shifts" className={`${styles.link} fleetHover`}>
              All shifts <FleetIcon name="arrow-right" size={11} />
            </Link>
          )}
        </div>

        {tracking ? (
          <div className={styles.mapWrap}>
            <div ref={mapDivRef} className={styles.map} aria-label="Map of your drivers and cars right now" />
            {userMoved && markers.length > 0 && (
              <button type="button" className={styles.fitBtn} onClick={showEveryone}>
                Show everyone
              </button>
            )}
            {mapNote && <div className={styles.mapNote}>{mapNote}</div>}
          </div>
        ) : null}

        <div className={styles.stats} style={{ ['--cols' as string]: stats.length }}>
          {stats.map((s) => (
            <div key={s.label} className={styles.stat}>
              <div className={styles.statLabel}>{s.label}</div>
              <div className={styles.statValue} data-tone={s.tone}>{s.value}</div>
            </div>
          ))}
        </div>

        {live.unattendedCars.length > 0 && (
          <Link href="/fleet/tracking" className={`${styles.warnStrip} fleetHover`}>
            <FleetIcon name="warning" size={13} />
            <span className={styles.boltText}>
              {live.unattendedCars.length === 1
                ? `${live.unattendedCars[0].label} is ${vehicleMotion(live.unattendedCars[0], now) === 'moving' ? 'moving' : 'running'} with nobody on shift`
                : `${live.unattendedCars.length} cars out with nobody on shift: ${live.unattendedCars.map((v) => v.label).join(', ')}`}
            </span>
            <FleetIcon name="arrow-right" size={11} />
          </Link>
        )}

        {live.boltConnected && (
          <Link href="/fleet/bolt" className={`${styles.bolt} fleetHover`}>
            <FleetIcon name="bolt" size={13} />
            <span className={styles.boltLabel}>Bolt now</span>
            <span className={styles.boltText}>
              {live.bolt ? (
                live.bolt.onRide + live.bolt.waiting + live.bolt.onBreak === 0 ? (
                  'Nobody online'
                ) : (
                  <>
                    <b>{live.bolt.onRide}</b> on a ride · <b>{live.bolt.waiting}</b> waiting
                    {live.bolt.onBreak > 0 && <> · <b>{live.bolt.onBreak}</b> on a break</>}
                  </>
                )
              ) : live.boltError ? (
                'Couldn’t reach Bolt just now'
              ) : (
                'Checking who’s online…'
              )}
            </span>
            <FleetIcon name="arrow-right" size={11} />
          </Link>
        )}

        <div className={styles.list}>
          <div className={styles.section}>On shift now</div>
          {drivers.length === 0 ? (
            <div className={styles.empty}>
              Nobody is on shift right now.
              {live.offShiftLive.length > 0 && <> {plural(live.offShiftLive.length, 'driver is', 'drivers are')} sharing their location.</>}
            </div>
          ) : (
            shown.map((d) => <DriverRow key={d.driverId} d={d} now={now} tracking={tracking} selected={selected === d.driverId} onFocus={focusDriver} />)
          )}
          {hidden > 0 && (
            <Link href={tracking ? '/fleet/tracking' : '/fleet/shifts'} className={styles.more}>
              + {hidden} more on shift →
            </Link>
          )}

          {tracking && (
            <>
              <div className={styles.section}>Latest alerts</div>
              {alerts.length === 0 ? (
                <div className={styles.allQuiet}>✓ No alerts in the last 12 hours.</div>
              ) : (
                alerts.map((a) => (
                  <div key={a.id} className={styles.event}>
                    <span className={styles.eventIcon} style={{ color: activityColor(a) }} aria-hidden>
                      {activityIcon(a)}
                    </span>
                    <span className={styles.eventText}>{activityText(a)}</span>
                    <span className={styles.eventTime}>{agoLabel(a.occurredAt, now)}</span>
                  </div>
                ))
              )}
            </>
          )}
        </div>

        {tracking && (
          <div className={styles.foot}>
            <span>Today</span>
            {today ? (
              <>
                {today.km != null && <span><b>{kmText(today.km)}</b> km driven</span>}
                {today.shiftsStarted != null && <span><b>{today.shiftsStarted}</b> {today.shiftsStarted === 1 ? 'shift' : 'shifts'} started</span>}
                {today.speedAlerts != null && <span><b>{today.speedAlerts}</b> speed {today.speedAlerts === 1 ? 'alert' : 'alerts'}</span>}
              </>
            ) : (
              <span>…</span>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function DriverRow({
  d,
  now,
  tracking,
  selected,
  onFocus,
}: {
  d: LiveDriver;
  now: number;
  tracking: boolean;
  selected: boolean;
  onFocus: (driverId: string) => void;
}) {
  const body = (
    <>
      <span className={styles.avatar} style={{ background: d.color }} data-faded={tracking && !d.fresh ? '' : undefined}>
        {d.initials}
      </span>
      <span className={styles.rowBody}>
        <span className={styles.nameLine}>
          <span className={styles.name}>{d.name}</span>
          {d.plate && <span className={styles.plate}>{d.plate}</span>}
        </span>
        <span className={styles.meta}>
          {d.issue ? (
            <span className={styles.issue} data-tone={d.issue.tone}>⚠ {d.issue.text}</span>
          ) : d.fresh ? (
            <>
              <span className={styles.dot} style={{ background: motionColor(d) }} />
              <span>
                {motionText(d)}
                {d.source === 'car' ? ' · car GPS' : ''}
              </span>
            </>
          ) : d.seenAt && d.latitude != null ? (
            <span>Last seen {agoLabel(d.seenAt, now)}</span>
          ) : (
            <span>{tracking ? 'Location not shared' : 'On shift'}</span>
          )}
        </span>
      </span>
      <span className={styles.dur} title="Time on shift">{shiftLength(d.startTime, now)}</span>
    </>
  );

  if (tracking && d.latitude != null) {
    return (
      <button type="button" className={`${styles.row} fleetHover`} data-selected={selected ? '' : undefined} onClick={() => onFocus(d.driverId)}>
        {body}
      </button>
    );
  }
  if (tracking && d.issue) {
    // The Live Map explains why they're not showing and what to do about it.
    return (
      <Link href="/fleet/tracking" className={`${styles.row} fleetHover`}>
        {body}
      </Link>
    );
  }
  return <div className={styles.row} style={{ cursor: 'default' }}>{body}</div>;
}
