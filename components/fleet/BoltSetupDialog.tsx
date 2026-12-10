'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import BoltMark, { BOLT_GREEN } from '@/components/shared/BoltMark';
import BoltConnect from '@/app/fleet/bolt/BoltConnect';
import BoltImport from '@/app/fleet/bolt/BoltImport';
import type { ImportPanelData } from '@/lib/bolt/import-panel';
import FleetIcon from './FleetIcon';
import { SETUP_DIALOG_CLOSED_EVENT, SETUP_DIALOG_FLAG } from './setupDialogSignals';


interface Props {
  onClose: () => void;
  /**
   * Where the fleet is with Bolt, from the server: 'offer' = not connected yet,
   * 'finish' = connected but the drivers & cars aren't in Rovora yet, null =
   * nothing left to do (the import just filled the fleet).
   */
  stage: 'offer' | 'finish' | null;
  /** The import panel's data once Bolt is connected (null before, or if the import isn't switched on). */
  importPanel: ImportPanelData | null;
}

/**
 * "Bring your fleet in from Bolt", as a pop-up over the fleet dashboard — so a
 * new Bolt fleet does the import without leaving the dashboard, and watches it
 * fill in behind when they're done.
 *
 *   Step 1  Connect: where to find the key in the Bolt Fleet Portal, two fields,
 *           and "I'll do this later" (the checklist keeps the offer).
 *   Step 2  "We found 24 drivers and 19 cars" → Import everything / Let me choose
 *           (the same panel as Operations → Bolt), then back to the dashboard.
 *
 * Connecting and importing both refresh the page underneath (router.refresh),
 * so the server-rendered `stage` and `importPanel` move on while this stays open.
 */
export default function BoltSetupDialog({ onClose, stage, importPanel }: Props) {
  // Once connected, stay on the import step even after the page underneath
  // moves on (a full fleet has no `stage` any more, but the result still shows).
  const [step, setStep] = useState<'connect' | 'import'>(stage === 'offer' ? 'connect' : 'import');
  if (step === 'connect' && stage === 'finish') setStep('import');

  // Keep the last panel data for the same reason: after "Import everything" the
  // dashboard no longer offers the import, but the result screen is still up.
  const [panel, setPanel] = useState<ImportPanelData | null>(importPanel);
  if (importPanel && importPanel !== panel) setPanel(importPanel);

  // Escape closes. Read through a ref so a new onClose from the parent doesn't
  // re-run the open/close bookkeeping below (which would tell the tour we closed).
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    document.body.dataset[SETUP_DIALOG_FLAG] = '1';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      delete document.body.dataset[SETUP_DIALOG_FLAG];
      window.dispatchEvent(new Event(SETUP_DIALOG_CLOSED_EVENT));
    };
  }, []);

  return (
    <div style={st.overlay} className="fleetModalOverlay">
      <div
        style={st.modal}
        className="fleetModalCard"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bolt-setup-title"
      >
        <div style={st.header}>
          <div style={st.headerIco} aria-hidden>
            <BoltMark size={22} />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={st.stepChip}>
              Step {step === 'connect' ? 1 : 2} of 2 · {step === 'connect' ? 'Connect Bolt' : 'Add your fleet'}
            </div>
            <h3 style={st.title} id="bolt-setup-title">Bring your fleet in from Bolt</h3>
            <p style={st.subtitle}>
              {step === 'connect'
                ? 'Connect your Bolt account and every driver and car is added for you — no typing.'
                : 'Your Bolt account is connected.'}
            </p>
          </div>
          <button type="button" style={st.closeBtn} className="fleetHover" onClick={onClose} aria-label="Close">
            <FleetIcon name="close" size={16} />
          </button>
        </div>

        <div style={st.body}>
          {step === 'connect' ? (
            <BoltConnect variant="dialog" onLater={onClose} />
          ) : panel ? (
            <BoltImport data={panel} onDone={onClose} />
          ) : (
            <div>
              <p style={st.text}>
                Bolt is connected. Your Bolt drivers, cars and rides are on the Bolt page — the first update takes a
                minute or two.
              </p>
              <div style={st.actions}>
                <Link href="/fleet/bolt" className="btn btn-primary">
                  Open the Bolt page
                </Link>
                <button type="button" className="btn btn-secondary" onClick={onClose}>
                  Back to my dashboard
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const st: Record<string, CSSProperties> = {
  overlay: {
    position: 'fixed',
    inset: 0,
    zIndex: 1000,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    background: 'rgba(4, 6, 12, 0.55)',
    backdropFilter: 'blur(3px)',
  },
  modal: {
    width: '100%',
    maxWidth: 620,
    maxHeight: 'calc(100dvh - 32px)',
    display: 'flex',
    flexDirection: 'column',
    background: 'var(--bg-1)',
    border: '1px solid var(--line-2)',
    borderRadius: 'var(--radius-lg)',
    boxShadow: 'var(--shadow-elevated)',
    overflow: 'hidden',
  },
  header: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 14,
    padding: '20px 20px 16px',
    borderBottom: '1px solid var(--line-1)',
    flexShrink: 0,
  },
  headerIco: {
    flexShrink: 0,
    width: 44,
    height: 44,
    display: 'grid',
    placeItems: 'center',
    borderRadius: 11,
    background: BOLT_GREEN,
    color: '#fff',
  },
  stepChip: {
    display: 'inline-block',
    marginBottom: 6,
    padding: '2px 9px',
    borderRadius: 20,
    fontSize: 11,
    fontWeight: 600,
    color: 'var(--accent)',
    background: 'var(--accent-soft)',
  },
  title: { margin: 0, fontSize: 17, fontWeight: 600, letterSpacing: '-0.01em', color: 'var(--text-1)' },
  subtitle: { margin: '4px 0 0', fontSize: 13, color: 'var(--text-3)', lineHeight: 1.45 },
  closeBtn: {
    flexShrink: 0,
    width: 30,
    height: 30,
    display: 'grid',
    placeItems: 'center',
    borderRadius: 8,
    border: 'none',
    background: 'transparent',
    color: 'var(--text-3)',
  },
  body: { padding: '18px 20px 20px', overflowY: 'auto', minHeight: 0 },
  text: { margin: 0, fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-2)' },
  actions: { display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 18 },
};
