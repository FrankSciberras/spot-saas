import type { Metadata, Viewport } from 'next';
import './globals.css';
import './rovora-site.css';
import ServiceWorkerRegistration from '@/components/shared/ServiceWorkerRegistration';
import ErrorRecovery from '@/components/shared/ErrorRecovery';
import SplashScreen from '@/components/shared/SplashScreen';
import { ThemeProvider } from '@/components/shared/ThemeProvider';
import SiteAnalytics from '@/components/analytics/SiteAnalytics';
import SitePopups from '@/components/marketing/popups/SitePopups';
import { figtree } from '@/lib/rovoraFonts';
import { HANDOFF_ATTR, HANDOFF_FLAG_KEY } from '@/lib/onboarding';
import { OG_IMAGE, OG_LOCALE } from '@/lib/seo';

export const metadata: Metadata = {
  metadataBase: new URL('https://rovora.eu'),
  applicationName: 'Rovora',
  // `template` brands every page that sets a bare title (and the whole signed-in
  // app) without each one hand-appending " — Rovora"; `default` covers routes
  // that set no title at all. Pages that need full control over the 60-char
  // budget still set `title.absolute` via marketingMetadata().
  title: {
    default: 'Rovora — Fleet Management Software for Taxi & Rideshare',
    template: '%s — Rovora',
  },
  description: 'Fleet management software for taxi and rideshare operators. Track vehicles, maintenance, damage, rosters and driver pay in one dashboard.',
  authors: [{ name: 'Rovora', url: 'https://rovora.eu' }],
  creator: 'Rovora',
  publisher: 'Rovora',
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-image-preview': 'large',
      'max-snippet': -1,
      'max-video-preview': -1,
    },
  },
  openGraph: {
    type: 'website',
    siteName: 'Rovora',
    locale: OG_LOCALE,
    images: [OG_IMAGE],
  },
  twitter: {
    card: 'summary_large_image',
    images: [{ url: OG_IMAGE.url, alt: OG_IMAGE.alt }],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Rovora',
  },
  formatDetection: {
    telephone: false,
  },
  icons: {
    icon: '/favicon.ico',
    apple: '/icons/apple-touch-icon.png',
  },
  // Domain ownership checks. Rendered as <meta> tags in the server HTML <head>
  // of every page (Meta Business Manager reads the home page).
  verification: {
    other: {
      'facebook-domain-verification': 'ew3jf3he9969hrjkeltpuvasa3457l',
    },
  },
};

export const viewport: Viewport = {
  // Was a hard-coded #2e7fdb — a leftover Spot-era blue that matched nothing in
  // the Rovora palette and tinted mobile browser chrome against every page.
  // Following the colour scheme lets the chrome blend with the white marketing
  // site and the dark dashboard alike.
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#0a0c11' },
  ],
  width: 'device-width',
  initialScale: 1,
  // Without this, env(safe-area-inset-*) reports 0 on notched iPhones — so the
  // insets the bottom nav and topbar ask for only do anything once the app is
  // installed and running full-screen.
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    // iOS Safari reads only the PREFIXED -webkit-text-size-adjust, and the CSS
    // minifier strips that prefix from globals.css (its browser targets don't
    // include iOS), so without this iPhones blew table text up to ~2× size.
    // An inline style is never rewritten by the minifier.
    // suppressHydrationWarning: the hand-off script below may add an attribute to <html> before React loads.
    <html lang="en" style={{ WebkitTextSizeAdjust: '100%' }} suppressHydrationWarning>
      {/*
        The inline <head> style block that used to live here is gone. It defined
        a `.splash-fallback` class no component ever applied, and its
        `body { background: #0a0c11 }` beat the theme-aware
        `body { background: var(--bg-secondary) }` in globals.css purely because
        Next emits inline styles after the stylesheet links — painting a dark
        canvas behind the light marketing site. `margin: 0` is already covered by
        the universal reset in globals.css.
      */}
      <body className={figtree.className}>
        {/* Before first paint: arriving from the sign-up hand-off (/thank-you/welcome,
            itself a loading screen), hide the boot splash with CSS so the dashboard
            appears straight away instead of flashing green first. See SplashScreen. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{if(sessionStorage.getItem(${JSON.stringify(HANDOFF_FLAG_KEY)}))document.documentElement.setAttribute(${JSON.stringify(HANDOFF_ATTR)},'')}catch(e){}`,
          }}
        />
        <ThemeProvider>
          <ServiceWorkerRegistration />
          <SplashScreen>
            {children}
          </SplashScreen>
          <ErrorRecovery />
          {/* First-party, cookieless website analytics + the cookie banner,
              plus Google Tag Manager once a visitor clicks "Allow". Inert
              inside the signed-in app (see lib/analytics/client.ts + gtm.ts). */}
          <SiteAnalytics />
          {/* Pop-ups set in Admin Console → Popups. Public pages only. */}
          <SitePopups />
        </ThemeProvider>
      </body>
    </html>
  );
}
