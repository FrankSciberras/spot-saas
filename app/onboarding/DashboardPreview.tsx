import type { CSSProperties } from 'react';
import FleetIcon from '@/components/fleet/FleetIcon';
import { NAV_GROUPS } from '@/components/fleet/navConfig';
import '@/app/fleet/fleet-theme.css';
import styles from './onboarding.module.css';

/**
 * The fleet dashboard as it will look in a moment, drawn behind the set-up
 * card on /onboarding — so "Name your fleet" reads as the last step before
 * the app, not a separate form. The name typed in the card appears in the
 * sidebar as you type.
 *
 * Drawn in the light theme, which is what a new fleet's dashboard opens in
 * (completeOnboardingAction saves it as the creator's theme).
 *
 * Decoration only: hidden from screen readers, takes no clicks or focus, and
 * holds no data (the fleet doesn't exist yet). Sidebar entries come from the
 * real navigation list so it doesn't drift from the app.
 */
export default function DashboardPreview({ fleetName }: { fleetName: string }) {
  const name = fleetName.trim();
  const groups = NAV_GROUPS.filter((g) => g.label !== 'Admin').map((g) => ({
    ...g,
    // GPS Trackers only appears once a tracker platform is connected.
    items: g.items.filter((item) => item.id !== 'gps'),
  }));

  return (
    <div className="fleetTheme" data-fleet-theme="light" style={st.root} aria-hidden inert>
      <div className="fleetCanvas" style={st.canvas}>
        <aside style={st.sidebar} className={styles.previewSidebar}>
          <div style={st.org}>
            <span style={{ ...st.orgName, ...(name ? null : st.orgPlaceholder) }}>{name || 'Your fleet'}</span>
            <FleetIcon name="chevron-down" size={14} />
          </div>
          <nav style={st.nav}>
            {groups.map((g) => (
              <div key={g.label ?? 'top'} style={{ marginBottom: 14 }}>
                {g.label && <div style={st.groupLabel}>{g.label}</div>}
                {g.items.map((item) => (
                  <div key={item.id} style={{ ...st.navItem, ...(item.id === 'dashboard' ? st.navItemActive : null) }}>
                    <FleetIcon name={item.icon} size={16} />
                    <span>{item.name}</span>
                  </div>
                ))}
              </div>
            ))}
          </nav>
        </aside>

        <main style={st.main}>
          <div style={st.trial}>
            Free trial · <span style={{ color: 'var(--accent)' }}>Choose a plan →</span>
          </div>
          <div style={st.topbar}>
            <span style={st.search}>
              <FleetIcon name="search" size={14} /> Search drivers, plates, settlements…
            </span>
            <span style={st.newBtn}>
              <FleetIcon name="plus" size={14} /> New
            </span>
          </div>

          <div style={st.content}>
            <div style={st.card}>
              <div style={st.cardTitle}>Get your fleet up and running</div>
              <div style={st.cardSub}>0 of 4 done</div>
              {['Add your first driver', 'Add your first vehicle', 'Set up how you pay drivers', 'Run your first settlement'].map(
                (label) => (
                  <div key={label} style={st.step}>
                    <span style={st.check} />
                    <span>{label}</span>
                  </div>
                ),
              )}
            </div>

            <div style={st.greeting}>{name ? `Welcome to ${name}.` : 'Welcome to Rovora.'}</div>
            <div style={st.tiles}>
              {['Active drivers', 'Active vehicles', 'Recent shifts', 'Total fleet'].map((label) => (
                <div key={label} style={st.tile}>
                  <div style={st.tileLabel}>{label}</div>
                  <div style={st.tileValue}>0</div>
                </div>
              ))}
            </div>
            <div style={st.tiles}>
              {['Fleet', 'Recent shifts', 'Expiring soon'].map((label) => (
                <div key={label} style={{ ...st.tile, height: 150 }}>
                  <div style={st.tileLabel}>{label}</div>
                </div>
              ))}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}

const st: Record<string, CSSProperties> = {
  root: { position: 'fixed', inset: 0, zIndex: 0, overflow: 'hidden', pointerEvents: 'none', userSelect: 'none' },
  canvas: { height: '100%', minHeight: 0 },
  sidebar: {
    width: 'var(--sidebar-w)',
    flexShrink: 0,
    background: 'var(--bg-1)',
    borderRight: '1px solid var(--line-1)',
    position: 'relative',
    zIndex: 1,
  },
  org: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    height: 'var(--topbar-h)',
    padding: '0 18px',
    borderBottom: '1px solid var(--line-1)',
    color: 'var(--text-2)',
  },
  orgName: { fontSize: 15, fontWeight: 600, color: 'var(--text-1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  orgPlaceholder: { color: 'var(--text-3)', fontWeight: 500 },
  nav: { padding: '14px 10px' },
  groupLabel: {
    padding: '0 10px 6px',
    fontSize: 10.5,
    fontWeight: 600,
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    color: 'var(--text-4)',
  },
  navItem: {
    display: 'flex',
    alignItems: 'center',
    gap: 11,
    padding: '8px 10px',
    borderRadius: 8,
    fontSize: 13.5,
    color: 'var(--text-2)',
  },
  navItemActive: { background: 'var(--bg-hover)', color: 'var(--text-1)' },
  main: { flex: 1, minWidth: 0, position: 'relative', zIndex: 1 },
  trial: {
    padding: '9px 16px',
    textAlign: 'center',
    fontSize: 13,
    color: 'var(--text-2)',
    background: 'var(--bg-2)',
    borderBottom: '1px solid var(--line-1)',
  },
  topbar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 12,
    height: 'var(--topbar-h)',
    padding: '0 24px',
    borderBottom: '1px solid var(--line-1)',
  },
  search: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    width: 300,
    maxWidth: '50%',
    padding: '8px 12px',
    border: '1px solid var(--line-2)',
    borderRadius: 8,
    fontSize: 13,
    color: 'var(--text-3)',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
  },
  newBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '8px 14px',
    borderRadius: 8,
    background: 'var(--accent)',
    color: '#fff',
    fontSize: 13,
    fontWeight: 600,
  },
  content: { padding: '22px 24px' },
  card: {
    padding: '18px 20px 10px',
    marginBottom: 22,
    background: 'var(--bg-1)',
    border: '1px solid var(--accent-line)',
    borderRadius: 'var(--radius-lg)',
  },
  cardTitle: { fontSize: 15, fontWeight: 600, color: 'var(--text-1)' },
  cardSub: { marginTop: 3, marginBottom: 10, fontSize: 12.5, color: 'var(--text-3)' },
  step: {
    display: 'flex',
    alignItems: 'center',
    gap: 12,
    padding: '11px 0',
    borderTop: '1px solid var(--line-1)',
    fontSize: 13.5,
    color: 'var(--text-2)',
  },
  check: { width: 18, height: 18, borderRadius: '50%', border: '1.5px solid var(--line-3)', flexShrink: 0 },
  greeting: { margin: '6px 0 14px', fontSize: 24, fontWeight: 500, letterSpacing: '-0.02em', color: 'var(--text-1)' },
  tiles: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 14, marginBottom: 14 },
  tile: {
    padding: '16px 16px 18px',
    background: 'var(--bg-1)',
    border: '1px solid var(--line-1)',
    borderRadius: 'var(--radius)',
  },
  tileLabel: { fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-3)' },
  tileValue: { marginTop: 10, fontSize: 30, fontWeight: 500, color: 'var(--text-1)' },
};
