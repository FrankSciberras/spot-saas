// =============================================================================
// Live tracking — pieces shared by the Live Map (TrackingWorkspace) and the
// dashboard's "Live now" card, so both draw drivers and cars the same way and
// describe what happened in the same words. Client-safe, no I/O.
// =============================================================================

import type { VehicleMotion } from '@/lib/gps/live-map-shared';
import type { ActivityItem } from '@/lib/tracking/activity';

/** Avatar colours, handed out in order (or by driver id — see colorFor). */
export const PALETTE = ['#2bbd7e', '#3ecf8e', '#a78bfa', '#f5b54a', '#f472b6', '#f06464', '#38bdf8', '#facc15'];

export const MOTION_COLOR: Record<VehicleMotion, string> = {
  moving: '#2bbd7e',
  idling: '#f5b54a',
  parked: '#64748b',
  'no-signal': '#94a3b8',
};

export const MOTION_LABEL: Record<VehicleMotion, string> = {
  moving: 'Moving',
  idling: 'Engine on',
  parked: 'Parked',
  'no-signal': 'No signal',
};

export const CAR_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 17h14v-5l-2-5H7l-2 5v5z"/><path d="M5 12h14"/><circle cx="8" cy="17" r="1.6" fill="#fff"/><circle cx="16" cy="17" r="1.6" fill="#fff"/></svg>';

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export type LiveStatus = 'live' | 'stale' | 'offline';

/** A phone position: live (<2 min, sharing), stale (<15 min) or offline. */
export function statusOf(p: { isTracking: boolean; recordedAt: string }, now: number): LiveStatus {
  const age = now - new Date(p.recordedAt).getTime();
  if (p.isTracking && age < 120_000) return 'live';
  if (age < 15 * 60_000) return 'stale';
  return 'offline';
}

export function agoLabel(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

/** m/s → whole km/h. */
export function kmh(speedMs: number | null): number | null {
  return speedMs != null ? Math.round(Number(speedMs) * 3.6) : null;
}

export function initialsOf(name: string): string {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Stable avatar colour for a driver, from their id. */
export function colorFor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length];
}

/* ── Activity feed wording ─────────────────────────────────────────────── */

export function activityIcon(a: ActivityItem): string {
  if (a.kind === 'speed') return '⚠';
  if (a.kind === 'health') return a.event === 'low_battery' || a.event === 'battery_critical' ? '🔋' : '⚠';
  if (a.kind === 'tracking') return a.event === 'started' ? '▶' : a.event === 'lost' ? '⚡' : a.event === 'resumed' ? '↻' : '⏹';
  return a.event === 'enter' ? '⊕' : '⊖';
}

export function activityColor(a: ActivityItem): string {
  if (a.kind === 'speed') return 'var(--neg, #f06464)';
  if (a.kind === 'health') return a.event === 'low_battery' ? 'var(--warn, #f5b54a)' : 'var(--neg, #f06464)';
  if (a.kind === 'tracking') {
    if (a.event === 'started' || a.event === 'resumed') return 'var(--pos, #2bbd7e)';
    if (a.event === 'lost') return 'var(--neg, #f06464)';
    return 'var(--text-3)';
  }
  return 'var(--warn, #f5b54a)';
}

export function activityText(a: ActivityItem): string {
  if (a.kind === 'speed') return `${a.driverName} was speeding — ${a.detail}`;
  if (a.kind === 'health') {
    if (a.event === 'low_battery') return `${a.driverName}'s phone battery is low${a.detail ? ` (${a.detail})` : ''}`;
    if (a.event === 'battery_critical') return `${a.driverName}'s phone battery is critical${a.detail ? ` (${a.detail})` : ''}`;
    if (a.event === 'gps_off') return `${a.driverName} turned location services off`;
    return a.detail === 'denied'
      ? `${a.driverName} removed the app's location access`
      : `${a.driverName} limited location to “while using the app”`;
  }
  if (a.kind === 'tracking') {
    if (a.event === 'lost') return `${a.driverName}'s tracking signal was lost${a.detail ? ` — ${a.detail}` : ''}`;
    if (a.event === 'resumed') return `${a.driverName}'s signal came back${a.detail ? ` ${a.detail}` : ''}`;
    return `${a.driverName} ${a.event === 'started' ? 'started sharing' : 'stopped sharing'}`;
  }
  return `${a.driverName} ${a.event === 'enter' ? 'entered' : 'left'} “${a.zoneName}”`;
}

/** An event worth an operator's attention (vs. routine start/stop/zone lines). */
export function isAlert(a: ActivityItem): boolean {
  return a.kind === 'speed' || a.kind === 'health' || (a.kind === 'tracking' && a.event === 'lost');
}

/**
 * Map marker styles (Leaflet divIcons): round driver avatars, pulsing when
 * live, and car pills for GPS trackers. Injected with a <style> tag by each map.
 */
export const MARKER_CSS = `
.trkMarkerWrap { background: transparent; border: none; }
.trkMarker {
  width: 34px; height: 34px; border-radius: 50%;
  background: var(--mk, #2bbd7e); color: #fff;
  display: flex; align-items: center; justify-content: center;
  font-size: 12px; font-weight: 700; font-family: Geist, system-ui, sans-serif;
  border: 2.5px solid #fff; box-shadow: 0 2px 8px rgba(0,0,0,0.35);
}
.trkMarkerLive::after {
  content: ''; position: absolute; inset: -6px; border-radius: 50%;
  border: 2px solid var(--mk, #2bbd7e); opacity: 0.6;
  animation: trkPulse 2s ease-out infinite;
}
@keyframes trkPulse {
  0% { transform: scale(0.8); opacity: 0.6; }
  100% { transform: scale(1.5); opacity: 0; }
}
/* Driver shown at their car's GPS position (phone quiet): dashed ring. */
.trkMarkerViaCar { border-style: dashed; }

/* GPS tracker (car) pill: [car icon] PLATE [driver initials]. The divIcon is
   0x0, so the pill centres itself on the point. */
.trkCarWrap { background: transparent; border: none; }
.trkCar {
  position: absolute; left: 0; top: 0; transform: translate(-50%, -50%);
  display: flex; align-items: center; gap: 5px;
  padding: 3px 7px 3px 3px; border-radius: 9px;
  background: #1b2230; color: #fff; white-space: nowrap;
  border: 2px solid var(--mk, #64748b);
  box-shadow: 0 2px 8px rgba(0,0,0,0.35);
  font: 600 11.5px/1 Geist, system-ui, sans-serif; letter-spacing: 0.02em;
  cursor: pointer;
}
.trkCarSel { box-shadow: 0 0 0 3px rgba(59,106,217,0.55), 0 2px 8px rgba(0,0,0,0.35); }
.trkCarQuiet { opacity: 0.55; }
.trkCarIcon {
  position: relative; width: 20px; height: 20px; border-radius: 6px;
  background: var(--mk, #64748b);
  display: flex; align-items: center; justify-content: center;
}
.trkCarIcon svg { width: 14px; height: 14px; }
.trkCarArrow {
  position: absolute; inset: -7px; pointer-events: none;
}
.trkCarArrow::before {
  content: ''; position: absolute; left: 50%; top: -1px; transform: translateX(-50%);
  border-left: 4px solid transparent; border-right: 4px solid transparent;
  border-bottom: 6px solid var(--mk, #2bbd7e);
}
.trkCarDriver {
  width: 20px; height: 20px; border-radius: 50%;
  background: var(--dc, #2bbd7e); border: 1.5px solid #fff;
  display: flex; align-items: center; justify-content: center;
  font-size: 9px; font-weight: 700; margin-left: 1px;
}
.leaflet-container { font-family: inherit; }
.leaflet-tooltip { font-size: 12px; line-height: 1.45; }
`;
