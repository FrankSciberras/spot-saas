'use client';

import { useEffect, useState, useTransition } from 'react';
import { completeOnboardingAction } from '@/lib/actions/org';
import { promoHeadline, type TrialCopy } from '@/lib/billing/trial-offer';
import { rovoraFontVars } from '@/lib/rovoraFonts';
import { HEARD_ABOUT_OPTIONS, RIDE_PLATFORM_OPTIONS, type RidePlatform } from '@/lib/analytics/constants';
import { ONBOARDING_PROGRESS_PATH } from '@/lib/analytics/signup-funnel';
import { DEFAULT_FLEET_NAME, HANDOFF_NAME_KEY } from '@/lib/onboarding';
import DashboardPreview from './DashboardPreview';
import SettingUp from './SettingUp';
import styles from './onboarding.module.css';

/**
 * Tell the server this account opened the set-up screen, so the admin funnel
 * can tell "verified but never saw it" from "saw it and left". Fire-and-forget:
 * it never delays the page, and a failure is simply a step that goes uncounted.
 */
function reportOpened() {
  // fetch rather than sendBeacon: the request passes through the session
  // refresh in proxy.ts, and a refreshed session cookie must be kept.
  fetch(ONBOARDING_PROGRESS_PATH, {
    method: 'POST',
    body: JSON.stringify({ step: 1 }),
    keepalive: true,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'text/plain' },
  }).catch(() => {});
}

/** A plan the free period can run on (card up front). */
export interface PlanOption {
  id: string;
  name: string;
  /** '€55 / month' */
  price: string;
  /** '5 vehicles included', or null */
  note: string | null;
  popular: boolean;
}

/**
 * Self-serve set-up: ONE screen, then straight into the dashboard.
 *
 * This used to be five screens — name, driver count, vehicle count, tools,
 * plan — before anything existed. Only the name is needed to create a fleet:
 * the counts only fed a plan suggestion (Billing recommends one from the real
 * fleet), every tool starts switched on (Integrations turns them off), and
 * every fleet starts on the free trial (Billing picks a plan). Each extra
 * screen was another place to give up.
 *
 * What to do next lives in the dashboard's getting-started checklist. The one
 * extra tap — which ride apps the drivers work on — is optional and costs no
 * screen: a Bolt fleet lands on the dashboard with the Bolt import open, where
 * connecting brings every driver and car in at once.
 *
 * The card sits over a dimmed preview of that dashboard (DashboardPreview), with
 * the fleet name filling in as it's typed — the last step before the app.
 *
 * Even the name can wait: "Skip for now" creates the fleet as "Default Fleet",
 * renamed any time in Settings → General (the dashboard checklist reminds them).
 * Once submitted, the card turns into the "Setting up…" loader (SettingUp),
 * which /thank-you/welcome carries on showing until the dashboard opens.
 *
 * Card up front (Admin → Trials, when `planOptions` is non-empty): the same
 * screen also picks the plan (the 'Most popular' one pre-selected), then hands
 * off to Stripe's page to add the card — €0 today, charged when the free
 * period ends unless they cancel — and comes back through /thank-you/welcome.
 */
export default function OnboardingForm({ trial, planOptions = [] }: { trial: TrialCopy; planOptions?: PlanOption[] }) {
  const promo = promoHeadline(trial);
  const askCard = planOptions.length > 0;
  const [plan, setPlan] = useState(
    () => (planOptions.find((p) => p.popular) ?? planOptions[Math.min(1, planOptions.length - 1)])?.id ?? 'trial',
  );
  const [name, setName] = useState('');
  // Optional "How did you hear about Rovora?" — feeds Admin → Analytics.
  const [heardAbout, setHeardAbout] = useState('');
  // Optional "Which apps do your drivers work on?" — Bolt fleets go straight to the import.
  const [platforms, setPlatforms] = useState<RidePlatform[]>([]);
  const togglePlatform = (id: RidePlatform) =>
    setPlatforms((prev) => {
      if (prev.includes(id)) return prev.filter((p) => p !== id);
      // "Other or none" and a named app don't go together.
      if (id === 'other') return ['other'];
      return [...prev.filter((p) => p !== 'other'), id];
    });
  const [error, setError] = useState('');
  const [isPending, startTransition] = useTransition();
  // The name being created — what was typed, or DEFAULT_FLEET_NAME after "Skip for now".
  const [creating, setCreating] = useState('');

  useEffect(() => {
    reportOpened();
  }, []);

  const create = (fleetName: string) => {
    setError('');
    setCreating(fleetName);
    // For the hand-off screen (/thank-you/welcome), which shows the name while it loads.
    try {
      sessionStorage.setItem(HANDOFF_NAME_KEY, fleetName);
    } catch {
      /* private mode: the hand-off just says "Your fleet" */
    }
    startTransition(async () => {
      // On success the action redirects (via /thank-you/welcome) into the app;
      // only an error comes back.
      const result = await completeOnboardingAction(fleetName, askCard ? plan : 'trial', [], heardAbout || null, platforms);
      if (result && 'url' in result && result.url) {
        // Stripe's page to add the card; the loader stays up until it opens.
        window.location.assign(result.url);
        return;
      }
      if (result && 'error' in result && result.error) {
        setError(result.error);
        setCreating('');
      }
    });
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Please enter a name for your fleet.');
      return;
    }
    create(name.trim());
  };

  return (
    <div className={`${styles.page} ${rovoraFontVars}`}>
      {/* The dashboard they're about to land in, dimmed behind the card. */}
      <DashboardPreview fleetName={creating || name} />
      <div className={styles.scrim} aria-hidden />

      <div className={styles.stage}>
        {creating ? (
          <SettingUp phase="creating" fleetName={creating} toCheckout={askCard} />
        ) : (
        <div className={styles.inner} role="dialog" aria-modal="true" aria-labelledby="onboarding-title">
          <div className={styles.head}>
            <div className={styles.brand}>
              <img src="/logo-full.png" alt="Rovora" className={styles.brandLogo} />
            </div>
            <h1 id="onboarding-title">{askCard ? 'Name your fleet and pick a plan' : 'Name your fleet'}</h1>
            {askCard ? (
              <p>
                Next you’ll add a card on Stripe’s secure page — <strong>€0 today</strong>.{' '}
                <strong>{trial.freeLabel}, {trial.cardClause}.</strong>
              </p>
            ) : (
              <p>
                That’s all we need — you’ll be in your dashboard in a few seconds.{' '}
                <strong>{trial.freeLabel}, {trial.cardClause}.</strong>
              </p>
            )}
            {promo && (
              <p className={styles.promo}>
                <strong>{promo.tag}:</strong> {promo.text}
              </p>
            )}
          </div>

          {error && <div className={styles.error}>{error}</div>}

          <form className={styles.formWrap} onSubmit={submit}>
            <label htmlFor="fleet-name" className={styles.fieldLabel}>Fleet or company name</label>
            <input
              id="fleet-name"
              type="text"
              className={styles.input}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Acme Cabs"
              autoComplete="organization"
              maxLength={120}
              autoFocus
            />
            <p className={styles.fieldHint}>You can change it later in Settings.</p>

            {askCard && (
              <>
                <div className={styles.fieldLabel} id="plan-label" style={{ marginTop: 18 }}>
                  Plan after your free {trial.span}
                </div>
                <div className={styles.planOptions} role="radiogroup" aria-labelledby="plan-label">
                  {planOptions.map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      role="radio"
                      aria-checked={plan === o.id}
                      className={styles.planOption}
                      onClick={() => setPlan(o.id)}
                    >
                      {o.popular && <span className={styles.planOptionBadge}>Most popular</span>}
                      <span className={styles.planOptionName}>{o.name}</span>
                      <span className={styles.planOptionPrice}>{o.price}</span>
                      {o.note && <span className={styles.planOptionNote}>{o.note}</span>}
                    </button>
                  ))}
                </div>
                <p className={styles.fieldHint}>Switch plans any time, even during your free period.</p>
              </>
            )}

            <div className={styles.fieldLabel} id="platforms-label" style={{ marginTop: 18 }}>
              Which apps do your drivers work on? <span className={styles.optional}>(optional)</span>
            </div>
            <div className={styles.chips} role="group" aria-labelledby="platforms-label">
              {RIDE_PLATFORM_OPTIONS.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  className={styles.chip}
                  aria-pressed={platforms.includes(o.id)}
                  onClick={() => togglePlatform(o.id)}
                >
                  {o.label}
                </button>
              ))}
            </div>
            {platforms.includes('bolt') && (
              <p className={styles.fieldHint}>
                Great — next you&rsquo;ll connect Bolt and bring all your drivers and cars across in one go.
              </p>
            )}

            <label htmlFor="heard-about" className={styles.fieldLabel} style={{ marginTop: 18 }}>
              How did you hear about Rovora? <span className={styles.optional}>(optional)</span>
            </label>
            <select
              id="heard-about"
              className={`${styles.input} ${styles.select}`}
              value={heardAbout}
              onChange={(e) => setHeardAbout(e.target.value)}
            >
              <option value="">Choose one…</option>
              {HEARD_ABOUT_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>{o.label}</option>
              ))}
            </select>

            <button
              type="submit"
              className={`${styles.btn} ${styles.btnPrimary} ${styles.btnFull} ${styles.btnLg}`}
              style={{ marginTop: 22 }}
              disabled={isPending || !name.trim()}
            >
              {askCard ? 'Continue — €0 today' : 'Create my fleet'}
            </button>

            <div className={styles.skipRow}>
              <button type="button" className={styles.skipBtn} onClick={() => create(DEFAULT_FLEET_NAME)} disabled={isPending}>
                Skip for now
              </button>
              <span className={styles.skipHint}>We’ll call it “{DEFAULT_FLEET_NAME}” — rename it any time in Settings.</span>
            </div>

            <ul className={styles.perks}>
              <li>Every feature switched on — turn tools off any time from Integrations</li>
              <li>Add vehicles and drivers from your dashboard, at your own pace</li>
              {askCard ? (
                <li>
                  Nothing is charged for {trial.span}. We email you a few days before the first charge — cancel any time
                  before then from Billing and you pay nothing
                </li>
              ) : (
                <li>Nothing is charged when the free period ends — you choose a plan only if you want to keep going</li>
              )}
            </ul>
          </form>

          <p className={styles.foot}>
            Want us to set it up with you? <a href="/contact?topic=onboarding#form">Book a 15-minute walkthrough</a>
          </p>
        </div>
        )}
      </div>
    </div>
  );
}
