'use client';

import { useEffect, useState } from 'react';
import { DEFAULT_FLEET_NAME } from '@/lib/onboarding';
import styles from './onboarding.module.css';

const STEPS = ['Creating your fleet', 'Switching on every feature', 'Opening your dashboard'];
/** Card up front: the last stop before the dashboard is Stripe's card page. */
const CHECKOUT_STEPS = ['Creating your fleet', 'Switching on every feature', 'Opening the secure card page'];

/**
 * The loading card between "Create my fleet" and the dashboard.
 *
 * Shown on /onboarding while the fleet is created ('creating'), then again —
 * same card over the same dimmed dashboard — on /thank-you/welcome while that
 * stop forwards into the app ('opening'). The two read as one loading step,
 * not a separate "thank you" page between the set-up card and the dashboard.
 */
export default function SettingUp({
  phase,
  fleetName,
  next,
  toCheckout = false,
}: {
  phase: 'creating' | 'opening';
  /** 'creating' only: heading to Stripe to add a card next, not the dashboard. */
  toCheckout?: boolean;
  fleetName: string;
  /** 'opening' only: where we're headed, for a fallback link if the forward stalls. */
  next?: string;
}) {
  // Steps finished so far. Arriving at 'opening', the fleet exists (1); the
  // second ticks a beat later so the list visibly moves.
  const [done, setDone] = useState(phase === 'opening' ? 1 : 0);
  useEffect(() => {
    if (phase !== 'opening') return;
    const t = window.setTimeout(() => setDone(2), 700);
    return () => window.clearTimeout(t);
  }, [phase]);

  // A skipped name reads as "your fleet" here; the preview behind still says Default Fleet.
  const name = fleetName.trim() === DEFAULT_FLEET_NAME ? '' : fleetName.trim();
  const title =
    phase === 'creating' ? (name ? `Setting up ${name}` : 'Setting up your fleet') : name ? `${name} is ready` : 'Your fleet is ready';

  return (
    <div className={`${styles.inner} ${styles.settingUp}`} role="status" aria-live="polite">
      <div className={styles.brand}>
        {/* eslint-disable-next-line @next/next/no-img-element -- static logo, same as the set-up card */}
        <img src="/logo-full.png" alt="Rovora" className={styles.brandLogo} />
      </div>
      <h1 className={styles.settingTitle}>{title}</h1>
      <p className={styles.settingSub}>
        {phase === 'creating' ? 'This only takes a few seconds.' : 'Taking you to your dashboard…'}
      </p>
      <ol className={styles.setupSteps}>
        {(toCheckout ? CHECKOUT_STEPS : STEPS).map((label, i) => {
          const state = i < done ? 'done' : i === done ? 'working' : 'todo';
          return (
            <li key={label} className={styles.setupStep} data-state={state}>
              <span className={styles.setupIcon} aria-hidden>
                {state === 'done' && (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20 6L9 17l-5-5" />
                  </svg>
                )}
                {state === 'working' && <span className={styles.setupSpin} />}
              </span>
              {label}
            </li>
          );
        })}
      </ol>
      {next && (
        <a href={next} className={styles.handoffLink}>
          Not moving? Open your dashboard
        </a>
      )}
    </div>
  );
}
