'use client';

import { useEffect, useSyncExternalStore } from 'react';
import DashboardPreview from '@/app/onboarding/DashboardPreview';
import SettingUp from '@/app/onboarding/SettingUp';
import styles from '@/app/onboarding/onboarding.module.css';
import { rovoraFontVars } from '@/lib/rovoraFonts';
import { HANDOFF_FLAG_KEY, HANDOFF_NAME_KEY } from '@/lib/onboarding';
import { FORWARD_AFTER_MS } from '../ThankYou';

const noSubscribe = () => () => {};

/** The name typed on /onboarding a moment ago (sessionStorage), or '' — read after hydration. */
function useHandoffName(): string {
  return useSyncExternalStore(
    noSubscribe,
    () => {
      try {
        return sessionStorage.getItem(HANDOFF_NAME_KEY) ?? '';
      } catch {
        return '';
      }
    },
    () => '',
  );
}

/**
 * /thank-you/welcome as the new fleet sees it: still the sign-up's loading
 * card over the dimmed dashboard, now saying the fleet is ready — not a
 * separate "thank you" page between the set-up card and the dashboard.
 *
 * The stop itself stays (Google Tag Manager counts the sign-up here, see
 * ../ThankYou.tsx), as does the pause before forwarding that gives its tags
 * time to fire. On the way out it flags the hand-off so the dashboard opens
 * without the boot splash: this was the loading screen already.
 */
export default function WelcomeHandoff({ next }: { next: string }) {
  const fleetName = useHandoffName();

  useEffect(() => {
    const t = window.setTimeout(() => {
      try {
        sessionStorage.setItem(HANDOFF_FLAG_KEY, '1');
        sessionStorage.removeItem(HANDOFF_NAME_KEY);
      } catch {
        /* the splash just plays as usual */
      }
      window.location.replace(next);
    }, FORWARD_AFTER_MS);
    return () => window.clearTimeout(t);
  }, [next]);

  return (
    <div className={`${styles.page} ${rovoraFontVars}`}>
      <DashboardPreview fleetName={fleetName} />
      <div className={styles.scrim} aria-hidden />
      <div className={styles.stage}>
        <SettingUp phase="opening" fleetName={fleetName} next={next} />
      </div>
    </div>
  );
}
