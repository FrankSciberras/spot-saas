'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import FleetIcon from './FleetIcon';
import { WELCOME_VIDEO } from '@/lib/onboarding';
import styles from './WelcomeTourModal.module.css';

const VIDEO_LABEL = 'Rovora welcome tour';

/**
 * The one-minute welcome video (public/videos), in a pop-up over the dashboard.
 *
 * 'welcome': a new admin's first visit, straight after creating the fleet —
 *   says the fleet is ready and offers the video; skipping is one click.
 * 'help': "Help and tour" in the account menu — the same video any time.
 *
 * Either way there's also the click-through tour of the real dashboard
 * (FleetTour), for people who'd rather poke around than watch.
 *
 * The player only mounts once Play is pressed, so nothing downloads unless
 * they choose to watch, and closing the pop-up stops it.
 */
export default function WelcomeTourModal({
  mode,
  fleetName,
  unnamed,
  onClose,
  onGuidedTour,
}: {
  mode: 'welcome' | 'help';
  fleetName?: string;
  /** Still called "Default Fleet" (skipped naming at sign-up): say where to rename it. */
  unnamed?: boolean;
  onClose: () => void;
  onGuidedTour: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [stage, setStage] = useState<'intro' | 'playing' | 'ended'>('intro');
  const video = useRef<HTMLVideoElement>(null);
  const watchBtn = useRef<HTMLButtonElement>(null);

  // Open on mount. No close() on unmount: removing the element takes it out of
  // the top layer anyway, and a close event then would fire onClose a second
  // time (and in dev, Strict Mode's re-run would close it straight away).
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    // showModal focuses the first button (the ✕); start on "Watch" instead.
    watchBtn.current?.focus();
  }, []);

  const close = () => dialog.current?.close(); // → onClose, via the dialog's close event
  const play = () => setStage('playing');
  const replay = () => {
    setStage('playing');
    const v = video.current;
    if (v) {
      v.currentTime = 0;
      void v.play();
    }
  };

  const name = fleetName?.trim();
  const title = mode === 'help' ? 'See how Rovora works' : name && !unnamed ? `${name} is ready` : 'Your fleet is ready';

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby="welcome-tour-title"
      onClose={onClose}
      // A click on the dialog box itself (not its contents) is the backdrop.
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className={styles.card}>
        <button type="button" className={styles.x} onClick={close} aria-label="Close">
          <FleetIcon name="close" size={16} />
        </button>

        <div className={styles.head}>
          {mode === 'welcome' && <div className={styles.eyebrow}>Welcome to Rovora</div>}
          <h2 id="welcome-tour-title" className={styles.title}>{title}</h2>
          <p className={styles.sub}>
            {mode === 'welcome'
              ? 'Want to see how it all works first? This one-minute video shows the dashboard, adding drivers and cars, planning the roster and the driver app.'
              : 'A one-minute video of the dashboard, adding drivers and cars, planning the roster and the driver app.'}
          </p>
        </div>

        <div className={styles.stage}>
          {stage === 'intro' ? (
            <button type="button" className={styles.poster} onClick={play} aria-label={`Play the ${WELCOME_VIDEO.length} welcome tour`}>
              {/* eslint-disable-next-line @next/next/no-img-element -- static poster frame */}
              <img src={WELCOME_VIDEO.poster} alt="" />
              <span className={styles.playBtn} aria-hidden>
                <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" /></svg>
              </span>
              <span className={styles.length}>{WELCOME_VIDEO.length}</span>
            </button>
          ) : (
            <video
              ref={video}
              className={styles.video}
              controls
              autoPlay
              playsInline
              poster={WELCOME_VIDEO.poster}
              aria-label={VIDEO_LABEL}
              onEnded={() => setStage('ended')}
              onPlay={() => setStage('playing')}
            >
              <source src={WELCOME_VIDEO.mp4} type="video/mp4" />
            </video>
          )}
          {stage === 'ended' && (
            <div className={styles.endCard}>
              <div className={styles.endTitle}>That’s the tour</div>
              <div className={styles.endActions}>
                <button type="button" className="btn btn-primary" onClick={close}>
                  {mode === 'welcome' ? 'Start setting up' : 'Back to Rovora'}
                </button>
                <button type="button" className="btn btn-secondary" onClick={replay}>
                  Watch again
                </button>
              </div>
            </div>
          )}
        </div>

        {mode === 'welcome' && unnamed && (
          <p className={styles.note}>
            We’ve called your fleet “{name}” for now.{' '}
            <Link href="/fleet/settings?tab=general" onClick={close}>
              Give it your own name in Settings
            </Link>
          </p>
        )}

        <div className={styles.foot}>
          {stage === 'intro' ? (
            <>
              <button ref={watchBtn} type="button" className="btn btn-primary" onClick={play}>
                <FleetIcon name="play" size={14} />
                Watch the 1-minute tour
              </button>
              <button type="button" className="btn btn-secondary" onClick={close}>
                {mode === 'welcome' ? 'Skip for now' : 'Close'}
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-secondary" onClick={close}>
              {mode === 'welcome' ? 'Go to my dashboard' : 'Close'}
            </button>
          )}
          <button type="button" className={styles.guided} onClick={onGuidedTour}>
            Or click through a guided tour of the dashboard
          </button>
        </div>
      </div>
    </dialog>
  );
}
