'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import BoltMark from '@/components/shared/BoltMark';
import styles from './GettingStartedCard.module.css';
import { useEnabledModules } from './FleetModulesProvider';

export interface OnboardingState {
  hasDrivers: boolean;
  hasVehicles: boolean;
  /** Fleet has configured how drivers are paid (at least one settlement preset). */
  hasPay: boolean;
  /** Fleet has created at least one settlement. */
  hasSettlement: boolean;
  /**
   * false = the owner skipped naming the fleet at sign-up and it's still
   * "Default Fleet": adds a "Give your fleet a name" step (gone once renamed).
   */
  hasName?: boolean;
  /**
   * An empty fleet that works with Bolt (or hasn't said): 'offer' = not
   * connected yet, 'finish' = connected but the drivers & cars aren't in yet.
   * Shown above the steps — one import instead of typing everyone in.
   */
  boltImport?: 'offer' | 'finish' | null;
}

type StepKey = 'hasName' | 'hasDrivers' | 'hasVehicles' | 'hasPay' | 'hasSettlement';

const DISMISS_KEY = 'rovora-getting-started-dismissed';

interface Step {
  key: StepKey;
  label: string;
  hint: string;
  href: string;
  cta: string;
  /** Only shown when the fleet has this module on (undefined = always shown). */
  module?: string;
  /** Only shown while this is false (not merely missing) in the state. */
  onlyWhenFalse?: boolean;
}

const STEPS: Step[] = [
  { key: 'hasName', label: 'Give your fleet a name', hint: 'It’s called “Default Fleet” for now', href: '/fleet/settings?tab=general', cta: 'Rename', onlyWhenFalse: true },
  { key: 'hasDrivers', label: 'Add your first driver', hint: 'Invite the people who drive for you', href: '/fleet/drivers/new', cta: 'Add driver' },
  { key: 'hasVehicles', label: 'Add your first vehicle', hint: 'Register a car in your fleet', href: '/fleet/vehicles/new', cta: 'Add vehicle' },
  { key: 'hasPay', label: 'Set up how you pay drivers', hint: 'A 2-minute guided interview', href: '/fleet/settlements/setup', cta: 'Set up pay', module: 'settlements' },
  { key: 'hasSettlement', label: 'Run your first settlement', hint: 'Reconcile a driver’s week', href: '/fleet/settlements', cta: 'Open settlements', module: 'settlements' },
];

/**
 * Dismissible "getting started" checklist on the fleet dashboard. Each step
 * auto-checks from real data; the card hides itself once every step is done or
 * the admin dismisses it. This is the low-friction whole-dashboard onboarding —
 * a checklist, not a forced tour.
 */
export default function GettingStartedCard({
  state,
  onOpenBolt,
}: {
  state: OnboardingState;
  /** Opens the Bolt set-up pop-up on the dashboard (otherwise the button goes to the Bolt page). */
  onOpenBolt?: () => void;
}) {
  const enabledModules = useEnabledModules();
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(DISMISS_KEY) === '1') setDismissed(true);
    } catch {
      /* ignore */
    }
  }, []);

  // Hide steps for modules the fleet has switched off (e.g. settlements pay setup).
  const steps = STEPS.filter(
    (s) => (!s.module || enabledModules.has(s.module)) && (!s.onlyWhenFalse || state[s.key] === false),
  );
  const done = steps.filter((s) => state[s.key]).length;
  const allDone = done === steps.length;

  // Nothing to nudge once everything's done (or the admin closed it).
  if (allDone || dismissed) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      /* ignore */
    }
    setDismissed(true);
  };

  // The first not-yet-done step is the "next" one — highlighted (unless the
  // Bolt import above is the better next move).
  const nextKey = state.boltImport ? undefined : steps.find((s) => !state[s.key])?.key;

  return (
    <div className={styles.card}>
      <div className={styles.head}>
        <div>
          <div className={styles.title}>Get your fleet up and running</div>
          <div className={styles.sub}>{done} of {steps.length} done — finish setup to unlock the full dashboard.</div>
        </div>
        <button type="button" className={styles.dismiss} onClick={dismiss} title="Dismiss" aria-label="Dismiss getting started">
          ✕
        </button>
      </div>

      <div className={styles.progressTrack}>
        <div className={styles.progressFill} style={{ width: `${(done / steps.length) * 100}%` }} />
      </div>

      {state.boltImport && (
        <div className={styles.boltOffer}>
          <span className={styles.boltMark} aria-hidden><BoltMark size={20} /></span>
          <span className={styles.stepText}>
            <span className={styles.stepLabel}>
              {state.boltImport === 'finish' ? 'Finish bringing your Bolt fleet in' : 'Work with Bolt? Bring your whole fleet across in one go'}
            </span>
            <span className={styles.stepHint}>
              {state.boltImport === 'finish'
                ? 'Your Bolt account is connected — add every driver and car with one click.'
                : 'Connect your Bolt account and every driver and car is added for you. Or add them by hand below.'}
            </span>
          </span>
          {onOpenBolt ? (
            <button type="button" className="btn btn-sm btn-primary" onClick={onOpenBolt}>
              {state.boltImport === 'finish' ? 'Add my fleet' : 'Import from Bolt'}
            </button>
          ) : (
            <Link href={state.boltImport === 'finish' ? '/fleet/bolt#bolt-import' : '/fleet/bolt'} className="btn btn-sm btn-primary">
              {state.boltImport === 'finish' ? 'Add my fleet' : 'Import from Bolt'}
            </Link>
          )}
        </div>
      )}

      <div className={styles.steps}>
        {steps.map((s) => {
          const complete = state[s.key];
          const isNext = s.key === nextKey;
          return (
            <div key={s.key} className={`${styles.step} ${complete ? styles.stepDone : ''} ${isNext ? styles.stepNext : ''}`}>
              <span className={`${styles.check} ${complete ? styles.checkDone : ''}`} aria-hidden>
                {complete ? '✓' : ''}
              </span>
              <span className={styles.stepText}>
                <span className={styles.stepLabel}>{s.label}</span>
                <span className={styles.stepHint}>{s.hint}</span>
              </span>
              {!complete && (
                <Link href={s.href} className={`btn btn-sm ${isNext ? 'btn-primary' : 'btn-secondary'}`}>
                  {s.cta}
                </Link>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
