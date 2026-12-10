'use client';

import type { CSSProperties } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import type { SessionUser } from '@/lib/types/database';
import { useBranding } from '@/components/shared/BrandingProvider';
import { useEnabledModules } from './FleetModulesProvider';
import { useFleetTheme } from './FleetThemeRoot';
import FleetOrgSwitcher from './FleetOrgSwitcher';
import {
  BOTTOM_TAB_FALLBACKS,
  BOTTOM_TABS,
  DRIVER_BOTTOM_TABS,
  DRIVER_MESSAGES_FALLBACK_TAB,
  DRIVER_NAV_GROUPS,
  NAV_GROUPS,
  canSeeNavItem,
  type NavItem,
} from './navConfig';
import { useCollapsedNavGroups } from './useCollapsedNavGroups';
import { useCan, usePermissionSnapshot } from './FleetPermissionsProvider';
import FleetIcon from './FleetIcon';
import { badgeText, useUnreadMessages } from '@/components/messages/useUnreadMessages';

/** Small unread pill for the Messages nav item / tab. */
function UnreadPill({ count, railed = false, tab = false }: { count: number; railed?: boolean; tab?: boolean }) {
  if (count <= 0) return null;
  const pos: CSSProperties = tab
    ? { position: 'absolute', top: 4, left: 'calc(50% + 6px)' }
    : railed
      ? { position: 'absolute', top: 2, right: 2 }
      : { marginLeft: 'auto' };
  return (
    <span
      aria-label={`${count} unread`}
      style={{
        ...pos,
        minWidth: 18,
        height: 18,
        padding: '0 5px',
        borderRadius: 9,
        background: 'var(--accent)',
        color: '#fff',
        fontSize: 10,
        fontWeight: 600,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        lineHeight: 1,
        ...(tab || railed ? { border: '2px solid var(--bg-1)' } : {}),
      }}
    >
      {badgeText(count)}
    </span>
  );
}

/**
 * Raised centre button in the driver's mobile tab bar: one press to go online
 * (→ /driver/go-online) or, while on shift, to end it (→ /driver/end-shift,
 * which records the closing odometer before calling /api/shifts/end).
 */
function DriverShiftFab({ driverId }: { driverId: string | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const [onShift, setOnShift] = useState(false);
  const [busy, setBusy] = useState(false);
  // Admin → Permissions → Driver: starting a shift can be switched off (ending one never is).
  const canStart = useCan()('shifts', 'create');

  // Re-check whenever the driver navigates (e.g. right after starting a shift).
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      const supabase = createClient();
      // Prefer the ACTIVE fleet's driver id (resolved server-side in the
      // session). A driver in two fleets has two rows, so a bare user_id lookup
      // could pick the wrong one; it stays only as a fallback.
      let resolvedDriverId = driverId;
      if (!resolvedDriverId) {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return;
        const { data: driver } = await supabase
          .from('drivers')
          .select('id')
          .eq('user_id', user.id)
          .limit(1)
          .maybeSingle();
        if (!driver) return;
        resolvedDriverId = driver.id;
      }
      const { data: shift } = await supabase
        .from('driver_shifts')
        .select('id')
        .eq('driver_id', resolvedDriverId)
        .is('end_time', null)
        .limit(1)
        .maybeSingle();
      if (!cancelled) setOnShift(Boolean(shift));
    };
    void check();
    return () => { cancelled = true; };
  }, [pathname, driverId]);

  const handlePress = async () => {
    if (busy) return;
    if (!onShift) {
      if (!canStart) return;
      router.push('/driver/go-online');
      return;
    }
    // Ending a shift records the closing odometer (and optional photos) on its
    // own page, so the button just takes the driver there.
    setBusy(true);
    router.push('/driver/end-shift');
    setBusy(false);
  };

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <button
        onClick={handlePress}
        disabled={busy || (!onShift && !canStart)}
        aria-label={onShift ? 'End shift' : 'Go online'}
        title={!onShift && !canStart ? 'Your fleet hasn’t switched on starting shifts in the app' : undefined}
        style={{
          width: 52,
          height: 52,
          borderRadius: '50%',
          marginTop: -20,
          background: onShift ? 'var(--neg)' : 'var(--accent)',
          opacity: !onShift && !canStart ? 0.4 : 1,
          color: '#fff',
          border: '4px solid var(--bg-1)',
          boxShadow: '0 6px 16px rgba(0, 0, 0, 0.35)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          cursor: busy ? 'wait' : 'pointer',
          transition: 'background 160ms ease',
        }}
      >
        {onShift ? (
          <svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18" aria-hidden>
            <rect x="6" y="6" width="12" height="12" rx="2" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20" aria-hidden>
            <path d="M8 5.5v13l11-6.5-11-6.5z" />
          </svg>
        )}
      </button>
      <span style={{ fontSize: 9.5, marginTop: 2, fontWeight: 600, color: onShift ? 'var(--neg)' : 'var(--accent)' }}>
        {busy ? 'Ending…' : onShift ? 'End shift' : 'Go online'}
      </span>
    </div>
  );
}

interface FleetSidebarProps {
  user: SessionUser;
  variant?: 'fleet' | 'driver';
  isMobile: boolean;
  open: boolean;
  onClose: () => void;
  onMenuToggle: () => void;
  /** Desktop only: render as a narrow icon rail. */
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
}

export default function FleetSidebar({
  user,
  variant = 'fleet',
  isMobile,
  open,
  onClose,
  onMenuToggle,
  collapsed = false,
  onToggleCollapsed,
}: FleetSidebarProps) {
  const pathname = usePathname();
  const { logoUrl } = useBranding();
  const enabledModules = useEnabledModules();
  const permissions = usePermissionSnapshot();
  const { theme } = useFleetTheme();
  const unreadMessages = useUnreadMessages();

  const railed = collapsed && !isMobile;

  // Rail tooltip. Portalled to <body> because the nav scrolls (overflow-y:
  // auto forces overflow-x to clip too), so anything drawn outside the 64px
  // rail would be cut off. Position comes from the hovered item's own rect.
  const [tip, setTip] = useState<{ label: string; top: number; left: number } | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const showTip = useCallback((e: { currentTarget: HTMLElement }, label: string) => {
    if (!railed) return;
    const r = e.currentTarget.getBoundingClientRect();
    setTip({ label, top: r.top + r.height / 2, left: r.right + 10 });
  }, [railed]);

  const hideTip = useCallback(() => setTip(null), []);

  // Expanding the sidebar mid-hover would otherwise strand the tooltip.
  useEffect(() => { if (!railed) setTip(null); }, [railed]);

  const isDriver = variant === 'driver';
  const rootHref = isDriver ? '/driver' : '/fleet';
  const navGroups = isDriver ? DRIVER_NAV_GROUPS : NAV_GROUPS;
  // Sections the person has folded away (remembered per browser).
  const { collapsed: foldedGroups, toggle: toggleGroup } = useCollapsedNavGroups();

  // Identity, billing, profile, help and sign-out now live in the topbar
  // account menu (FleetAccountMenu) — the sidebar is navigation only.
  // Driver pages aren't module-gated (no FleetModulesProvider there), so the
  // driver's Messages item follows the unread endpoint's "enabled" answer.
  const messagesOffForDriver = isDriver && unreadMessages.enabled === false;
  const canSee = (item: NavItem) =>
    !(item.id === 'messages' && messagesOffForDriver) &&
    canSeeNavItem(item, {
      role: user?.role,
      alsoStaff: user?.also_staff,
      enabledModules,
      isDriver,
      permissions,
    });

  const isActive = (href: string) =>
    pathname === href || (href !== rootHref && pathname.startsWith(href));

  // Mobile tab bar respects the same gates as the sidebar, topping up from the
  // fallback list so a fleet with modules switched off still gets a full bar.
  const bottomTabs: NavItem[] = isDriver
    ? DRIVER_BOTTOM_TABS.map((t) => (t.id === 'messages' && messagesOffForDriver ? DRIVER_MESSAGES_FALLBACK_TAB : t))
    : (() => {
        const picked = BOTTOM_TABS.filter(canSee);
        for (const extra of BOTTOM_TAB_FALLBACKS) {
          if (picked.length >= BOTTOM_TABS.length) break;
          if (canSee(extra) && !picked.some((p) => p.id === extra.id)) picked.push(extra);
        }
        return picked;
      })();

  // Sits in the top-right of the sidebar header, beside the org switcher. In
  // rail mode there's no room alongside the monogram, so it drops to its own
  // centred row directly underneath — still at the top, not buried at the foot
  // of the nav where it used to live.
  const collapseToggle =
    !isMobile && onToggleCollapsed ? (
      <button
        onClick={() => { hideTip(); onToggleCollapsed(); }}
        onMouseEnter={(e) => showTip(e, 'Expand sidebar')}
        onMouseLeave={hideTip}
        className="fleetCollapseBtn"
        style={s.collapseBtn}
        // Native title only when expanded — in the rail it would double up with
        // the custom tooltip.
        title={railed ? undefined : 'Collapse sidebar  ['}
        aria-label={railed ? 'Expand sidebar' : 'Collapse sidebar'}
      >
        <FleetIcon name={railed ? 'chevron-right' : 'chevron-left'} size={16} stroke={1.7} />
      </button>
    ) : null;

  const body = (
    <>
      <div style={{ ...s.logoWrap, ...(railed ? s.logoWrapRail : {}), ...(isMobile ? s.logoWrapMobile : {}) }}>
        {/* The drawer covers most of the screen, leaving barely any scrim to
            tap — so give it an explicit close control. */}
        {isMobile && (
          <button onClick={onClose} style={s.closeBtn} className="fleetIconBtn fleetIconBtnBare" aria-label="Close menu">
            <FleetIcon name="close" size={20} stroke={2} />
          </button>
        )}
        {/* Handlers sit on the wrapper so the switcher itself needs no tooltip
            plumbing — hover bubbles up from the trigger inside it. */}
        <div
          style={s.orgSlot}
          onMouseEnter={(e) => showTip(e, user?.organization_name || 'Rovora')}
          onMouseLeave={hideTip}
          onClick={hideTip}
        >
          <FleetOrgSwitcher
            user={user}
            logoUrl={logoUrl}
            railed={railed}
            isMobile={isMobile}
            onNavigate={onClose}
          />
        </div>
        {!railed && collapseToggle}
      </div>

      {railed && collapseToggle && <div style={s.railToggleRow}>{collapseToggle}</div>}

      <nav className="fleetSideNav" style={{ ...s.nav, ...(railed ? s.navRail : {}), ...(isMobile ? s.navMobile : {}) }}>
        {navGroups.map((g, gi) => {
          const allItems = g.items.filter(canSee);
          if (!allItems.length) return null;
          // A folded section still shows the page you're on, so you never lose
          // your place. The icon rail never folds (no headers to click there).
          const folded = !railed && !!g.label && foldedGroups.has(g.label);
          const items = folded ? allItems.filter((item) => isActive(item.href)) : allItems;
          const listId = `fleet-nav-${gi}`;
          return (
            <div key={gi} style={{ marginBottom: railed ? 8 : folded ? 6 : 14 }}>
              {g.label &&
                (railed ? (
                  <div style={s.railDivider} />
                ) : (
                  <button
                    type="button"
                    onClick={() => toggleGroup(g.label!)}
                    aria-expanded={!folded}
                    aria-controls={listId}
                    className="fleetNavGroupBtn"
                    style={s.navGroupBtn}
                    title={folded ? `Show ${g.label}` : `Hide ${g.label}`}
                  >
                    <span>{g.label}</span>
                    <span style={{ display: 'flex', transition: 'transform 0.15s ease', transform: folded ? 'rotate(-90deg)' : 'none' }}>
                      <FleetIcon name="chevron-down" size={12} stroke={2} />
                    </span>
                  </button>
                ))}
              <div id={listId}>
              {items.map((item) => {
                const active = isActive(item.href);
                return (
                  <Link
                    key={item.id}
                    href={item.href}
                    onClick={() => { hideTip(); onClose(); }}
                    onMouseEnter={(e) => showTip(e, item.name)}
                    onMouseLeave={hideTip}
                    onBlur={hideTip}
                    onFocus={(e) => showTip(e, item.name)}
                    data-tour={`nav-${item.id}`}
                    // No `title` — that draws the OS's own grey tooltip. The
                    // rail renders its own (portalled, see railTip below).
                    aria-label={railed ? item.name : undefined}
                    className={`fleetNavItem${active ? ' fleetNavItemActive' : ''}`}
                    style={{
                      ...s.navItem,
                      ...(railed ? s.navItemRail : {}),
                      textDecoration: 'none',
                      position: 'relative',
                    }}
                  >
                    {/* Colours come from .fleetNavItem / .fleetNavItemActive in
                        fleet-theme.css — inline colours here would outrank the
                        hover rules and freeze the transition. */}
                    <span style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
                      <FleetIcon name={item.icon} size={17} stroke={1.6} />
                      {!railed && (
                        <span style={{ fontWeight: active ? 500 : 400 }}>{item.name}</span>
                      )}
                    </span>
                    {item.id === 'messages' && <UnreadPill count={unreadMessages.count} railed={railed} />}
                  </Link>
                );
              })}
              </div>
            </div>
          );
        })}
      </nav>

    </>
  );

  const renderBottomTab = (tab: NavItem) => {
    const active = isActive(tab.href);
    return (
      <Link
        key={tab.href}
        href={tab.href}
        className={`fleetBottomTab${active ? ' fleetBottomTabActive' : ''}`}
        style={{ ...s.bottomTab, ...(active ? s.bottomTabActive : {}), position: 'relative' }}
      >
        <FleetIcon name={tab.icon} size={20} stroke={active ? 1.9 : 1.6} />
        <span style={{ fontSize: 10.5, marginTop: 2 }}>{tab.name}</span>
        {tab.id === 'messages' && <UnreadPill count={unreadMessages.count} tab />}
      </Link>
    );
  };

  if (isMobile) {
    return (
      <>
        {open && <div style={s.scrim} onClick={onClose} />}
        <aside
          className="fleetDrawer"
          // The shadow only while open — parked off-screen it bled a grey band down the left edge.
          style={{ ...s.sidebar, ...s.sidebarMobile, transform: open ? 'translateX(0)' : 'translateX(-100%)', boxShadow: open ? s.sidebarMobile.boxShadow : 'none' }}
          aria-hidden={!open}
        >
          {body}
        </aside>
        <nav style={s.bottomBar}>
          {(isDriver ? bottomTabs.slice(0, 2) : bottomTabs).map(renderBottomTab)}
          {/* `user` is still null while a client page (driver Notifications) loads
              its session — reading it unguarded crashed the page on phones. */}
          {isDriver && <DriverShiftFab driverId={user?.driver_id ?? null} />}
          {isDriver && bottomTabs.slice(2).map(renderBottomTab)}
          <button
            onClick={onMenuToggle}
            style={{ ...s.bottomTab, ...(open ? s.bottomTabActive : {}) }}
            className={`fleetBottomTab${open ? ' fleetBottomTabActive' : ''}`}
          >
            <FleetIcon name="dots" size={20} stroke={1.6} />
            <span style={{ fontSize: 10.5, marginTop: 2 }}>More</span>
          </button>
        </nav>
      </>
    );
  }

  return (
    <>
      <aside className="fleetSidebar" style={{ ...s.sidebar, ...(railed ? s.sidebarRail : {}) }}>{body}</aside>
      {railed && tip && mounted && createPortal(
        <div
          className="fleetRailTip fleetTheme"
          data-fleet-theme={theme}
          role="tooltip"
          style={{ top: tip.top, left: tip.left }}
        >
          {tip.label}
        </div>,
        document.body,
      )}
    </>
  );
}

const s: Record<string, CSSProperties> = {
  // Height comes from .fleetSidebar / .fleetDrawer in fleet-theme.css (they
  // need a dvh-with-vh-fallback pair, which an inline style can't express).
  // The bar is exactly one screen tall and its <nav> scrolls inside it: left
  // to stretch with the page it scrolled away on long pages, and on a short
  // tablet screen the last sections sat below the fold.
  sidebar: {
    width: 'var(--sidebar-w)',
    alignSelf: 'flex-start',
    background: 'var(--bg-0)',
    borderRight: '1px solid var(--line-1)',
    display: 'flex',
    flexDirection: 'column',
    position: 'sticky',
    top: 0,
    flexShrink: 0,
    zIndex: 1,
    transition: 'width 180ms cubic-bezier(.4,.0,.2,1)',
  },
  sidebarRail: { width: 'var(--sidebar-rail-w)' },
  sidebarMobile: {
    position: 'fixed',
    top: 0,
    left: 0,
    bottom: 0,
    width: 'min(300px, 86vw)',
    // Full-screen on an iPhone the drawer starts behind the status bar.
    paddingTop: 'env(safe-area-inset-top, 0px)',
    zIndex: 50,
    transition: 'transform 220ms cubic-bezier(.4,.0,.2,1), box-shadow 220ms ease',
    boxShadow: '8px 0 32px rgba(0,0,0,0.3)',
    background: 'var(--bg-1)',
  },
  scrim: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 49, backdropFilter: 'blur(2px)' },
  bottomBar: {
    position: 'fixed',
    bottom: 0,
    left: 0,
    right: 0,
    // Everything here is border-box, so the home-indicator inset has to be
    // ADDED to the height — otherwise the padding eats the tabs and they end
    // up ~26px tall on an iPhone once the app runs full-screen.
    height: 'calc(60px + env(safe-area-inset-bottom, 0px))',
    background: 'var(--bg-1)',
    borderTop: '1px solid var(--line-1)',
    display: 'flex',
    zIndex: 30,
    paddingBottom: 'env(safe-area-inset-bottom, 0px)',
  },
  bottomTab: {
    flex: 1,
    background: 'transparent',
    border: 'none',
    color: 'var(--text-3)',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    fontFamily: 'inherit',
    padding: 0,
    textDecoration: 'none',
  },
  bottomTabActive: { color: 'var(--accent)' },
  // 9px padding + the 42px-tall switcher trigger + 1px border = 61px, matching
  // the topbar so the two headers line up across the seam.
  logoWrap: { display: 'flex', alignItems: 'center', gap: 4, padding: '9px 10px', borderBottom: '1px solid var(--line-1)', minHeight: 61 },
  logoWrapRail: { padding: '9px 6px', justifyContent: 'center', gap: 0 },
  logoWrapMobile: { padding: '9px 10px 9px 4px', gap: 2 },
  closeBtn: {
    width: 34,
    height: 34,
    flexShrink: 0,
    borderRadius: 7,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // minHeight: 0 lets the list shrink below its content so it — not the page
  // behind it — is what scrolls.
  nav:{ flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', padding: '14px 10px' },
  // The last links must clear the iPhone home indicator.
  navMobile: { padding: '12px 10px calc(28px + env(safe-area-inset-bottom, 0px))', WebkitOverflowScrolling: 'touch' },
  navRail: { padding: '14px 8px', overflowX: 'hidden' },
  railDivider: { height: 1, background: 'var(--line-1)', margin: '6px 8px 8px' },
  // Section header that folds its list: same look as the old static label.
  navGroupBtn: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    fontFamily: 'inherit',
    fontSize: 10,
    fontWeight: 500,
    letterSpacing: '0.1em',
    textTransform: 'uppercase',
    padding: '8px 10px 4px',
    background: 'none',
    border: 'none',
    borderRadius: 5,
    cursor: 'pointer',
    textAlign: 'left',
  },
  navItem: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    padding: '9px 10px',
    border: 'none',
    borderRadius: 7,
    fontSize: 13.5,
    textAlign: 'left',
    // Background, colour and transitions live in fleet-theme.css
    // (.fleetNavItem / .fleetNavItemActive). Setting them inline would outrank
    // the stylesheet and the hover state would never show.
    marginBottom: 1,
    fontFamily: 'inherit',
  },
  navItemRail: { justifyContent: 'center', padding: '10px 0' },
  /** Lets the org switcher shrink so the collapse button keeps its corner. */
  orgSlot: { flex: 1, minWidth: 0 },
  collapseBtn: {
    width: 30,
    height: 30,
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 0,
    border: 'none',
    borderRadius: 7,
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  railToggleRow: { display: 'flex', justifyContent: 'center', padding: '8px 0 0' },
};
