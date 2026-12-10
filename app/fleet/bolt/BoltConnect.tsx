'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { connectBoltAction, type BoltCompanyChoice } from '@/lib/actions/bolt';
import FleetIcon from '@/components/fleet/FleetIcon';
import BoltMark from '@/components/shared/BoltMark';
import styles from './bolt.module.css';

/** Where the key lives in the Bolt Fleet Portal — shown beside the form, or above it in the pop-up. */
function KeySteps() {
  return (
    <ol className={styles.stepList}>
      <li>
        Sign in to the{' '}
        <a href="https://fleets.bolt.eu" target="_blank" rel="noopener noreferrer">Bolt Fleet Portal</a>.
      </li>
      <li>Open <strong>Settings</strong> → <strong>Fleet API keys (v2)</strong>.</li>
      <li>Press <strong>Create API key</strong>. Leave Companies and Endpoints on <strong>All</strong>.</li>
      <li>Copy the <strong>Client ID</strong> and <strong>Client secret</strong> and paste them here.</li>
    </ol>
  );
}

/**
 * The "connect your Bolt account" card: where to find the key in the Bolt Fleet
 * Portal, then the two fields. Also used to RE-connect when Bolt has refused
 * the stored key (`reconnect`), in which case the imported data is kept.
 *
 * `variant="dialog"` is the compact form inside the dashboard's Bolt set-up
 * pop-up: the key steps sit above the fields, and `onLater` lets the person
 * close it and carry on with an empty dashboard (the checklist keeps the offer).
 */
export default function BoltConnect({
  reconnect = false,
  variant = 'page',
  onLater,
}: {
  reconnect?: boolean;
  variant?: 'page' | 'dialog';
  onLater?: () => void;
}) {
  const router = useRouter();
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [companies, setCompanies] = useState<BoltCompanyChoice[] | null>(null);
  const [companyId, setCompanyId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(false);
  const [pending, startTransition] = useTransition();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    startTransition(async () => {
      const res = await connectBoltAction({ clientId, clientSecret, companyId });
      if (res.ok) {
        // The secret has done its job — don't leave it sitting in the page.
        setClientSecret('');
        setConnected(true);
        router.refresh();
        return;
      }
      if ('chooseCompany' in res) {
        setCompanies(res.chooseCompany);
        setCompanyId(res.chooseCompany[0]?.company_id ?? null);
        return;
      }
      setError(res.error);
    });
  };

  const fields = (
    <>
      {error && <div className={styles.error}>{error}</div>}

      <label className={styles.label} htmlFor="bolt-client-id">Client ID</label>
      <input
        id="bolt-client-id"
        className={styles.input}
        value={clientId}
        onChange={(e) => setClientId(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        placeholder="From Bolt → Settings → Fleet API keys (v2)"
        disabled={pending || connected}
      />

      <label className={styles.label} htmlFor="bolt-client-secret">Client secret</label>
      <input
        id="bolt-client-secret"
        className={styles.input}
        type="password"
        value={clientSecret}
        onChange={(e) => setClientSecret(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        placeholder="Shown once when you create the key"
        disabled={pending || connected}
      />
      <p className={styles.hint}>
        <FleetIcon name="lock" size={12} stroke={1.8} /> Stored encrypted and only ever used to read your
        data from Bolt. Rovora can&rsquo;t change anything in your Bolt account.
      </p>

      {companies && (
        <>
          <label className={styles.label} htmlFor="bolt-company">Which Bolt company?</label>
          <select
            id="bolt-company"
            className={styles.input}
            value={companyId ?? ''}
            onChange={(e) => setCompanyId(Number(e.target.value))}
            disabled={pending || connected}
          >
            {companies.map((c) => (
              <option key={c.company_id} value={c.company_id}>
                {c.name}{c.city ? ` — ${c.city}` : ''}
              </option>
            ))}
          </select>
          <p className={styles.hint}>This key can see more than one Bolt company. Pick the one for this fleet.</p>
        </>
      )}
    </>
  );

  if (variant === 'dialog') {
    return (
      <form className={styles.connectDialog} onSubmit={submit}>
        <div className={styles.keyBox}>
          <div className={styles.keyBoxTitle}>Get your key from Bolt — it takes about a minute</div>
          <KeySteps />
        </div>

        {fields}

        <div className={styles.formActions}>
          <button
            className={styles.primary}
            type="submit"
            disabled={pending || connected || !clientId.trim() || !clientSecret.trim()}
          >
            {connected
              ? 'Connected — loading your drivers and cars…'
              : pending
                ? 'Connecting — finding your drivers and cars…'
                : 'Connect Bolt'}
          </button>
          {onLater && !pending && !connected && (
            <button type="button" className={styles.linkBtn} onClick={onLater}>
              I&rsquo;ll do this later
            </button>
          )}
        </div>
        {onLater && !connected && (
          <p className={styles.laterNote}>
            No key to hand? Close this and look around — &ldquo;Import from Bolt&rdquo; stays at the top of your
            dashboard until you&rsquo;re ready.
          </p>
        )}
      </form>
    );
  }

  return (
    <div className={styles.connectWrap}>
      <form className={styles.connectCard} onSubmit={submit}>
        <div className={styles.connectHead}>
          <div className={styles.boltLogo} aria-hidden><BoltMark size={26} /></div>
          <div>
            <h2 className={styles.connectTitle}>{reconnect ? 'Reconnect your Bolt account' : 'Connect your Bolt account'}</h2>
            <p className={styles.connectLead}>
              {reconnect
                ? 'Paste a working API key and Rovora carries on where it left off — nothing already imported is lost.'
                : 'Paste an API key from your Bolt Fleet Portal. Rovora finds every driver and car on your Bolt account so you can add them all in one click, then keeps rides and earnings up to date every hour.'}
            </p>
          </div>
        </div>

        {fields}

        <div className={styles.formActions}>
          <button className={styles.primary} type="submit" disabled={pending || !clientId.trim() || !clientSecret.trim()}>
            {pending ? 'Connecting — finding your drivers and cars…' : reconnect ? 'Reconnect Bolt' : 'Connect Bolt'}
          </button>
          {pending && <span className={styles.pendingNote}>This only takes a few seconds.</span>}
        </div>
      </form>

      <aside className={styles.steps}>
        <h3 className={styles.stepsTitle}>Where do I find the key?</h3>
        <KeySteps />
        <p className={styles.stepsNote}>
          The secret is only shown once by Bolt. If you&rsquo;ve lost it, just create a new key — it takes a few
          seconds.
        </p>

        <h3 className={styles.stepsTitle}>What you get</h3>
        <ul className={styles.benefits}>
          <li>Every driver and car added to Rovora in one click — or pick who</li>
          <li>Rides, fares and tips per driver for any period</li>
          <li>Acceptance rate and earnings per hour on the job</li>
          <li>Who is online on Bolt right now</li>
          <li>Drivers and cars Bolt has suspended, and why</li>
        </ul>
      </aside>
    </div>
  );
}
