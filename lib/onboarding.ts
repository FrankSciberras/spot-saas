// Sign-up hand-off: shared by /onboarding, /thank-you/welcome, the boot splash
// and the dashboard's welcome. Client-safe (no server imports).

/** What a fleet is called when its owner skips naming it at sign-up. Renamed in Settings → General. */
export const DEFAULT_FLEET_NAME = 'Default Fleet';

/** sessionStorage: the name just entered on /onboarding, shown on the hand-off screen while it loads. */
export const HANDOFF_NAME_KEY = 'rovora.handoff.fleetName';

/**
 * sessionStorage: set by /thank-you/welcome just before it forwards into the
 * dashboard. That page was already the loading screen, so the dashboard opens
 * without the boot splash on top of it (app/layout.tsx + SplashScreen).
 */
export const HANDOFF_FLAG_KEY = 'rovora.handoff';

/** <html> attribute the inline script in app/layout.tsx sets before first paint when HANDOFF_FLAG_KEY is present. */
export const HANDOFF_ATTR = 'data-handoff';

/** The one-minute welcome tour (public/videos), offered on a new admin's first dashboard visit. */
export const WELCOME_VIDEO = {
  mp4: '/videos/rovora-welcome-tour.mp4',
  poster: '/videos/rovora-welcome-tour.jpg',
  length: '1:05',
} as const;
