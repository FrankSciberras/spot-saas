'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { cancelSubscriptionAction, keepSubscriptionAction } from '@/lib/actions/billing';

/**
 * Cancel the subscription at the end of the current period — during the free
 * period that's before the first charge, so they pay nothing — or take a
 * cancellation back. Two taps to cancel (the second confirms), one to undo.
 * Admin-only on the server; the button simply isn't rendered for staff.
 */
export default function CancelPlanButton({
  cancelling,
  freePeriod,
  endsLabel,
  className,
  primaryClassName,
}: {
  /** Already set to end — show "Keep my plan" instead. */
  cancelling: boolean;
  /** Still in the free period (nothing charged yet). */
  freePeriod: boolean;
  /** '12 January 2027' — when access ends / the first charge would be. */
  endsLabel: string;
  className: string;
  primaryClassName: string;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [isPending, startTransition] = useTransition();

  const run = (cancel: boolean) => {
    setError('');
    startTransition(async () => {
      const res = cancel ? await cancelSubscriptionAction() : await keepSubscriptionAction();
      if ('error' in res) {
        setError(res.error);
        return;
      }
      setConfirming(false);
      router.refresh();
    });
  };

  if (cancelling) {
    return (
      <>
        <button type="button" className={primaryClassName} onClick={() => run(false)} disabled={isPending}>
          {isPending ? 'Saving…' : 'Keep my plan'}
        </button>
        {error && <div style={{ fontSize: 12.5, color: 'var(--neg)', marginTop: 6 }}>{error}</div>}
      </>
    );
  }

  if (!confirming) {
    return (
      <button type="button" className={className} onClick={() => setConfirming(true)}>
        {freePeriod ? 'Cancel before you’re charged' : 'Cancel plan'}
      </button>
    );
  }

  return (
    <div style={{ maxWidth: 280, fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-2)', textAlign: 'right' }}>
      <div style={{ marginBottom: 8 }}>
        {freePeriod
          ? `You won’t be charged anything. Rovora stays open until ${endsLabel}, then your dashboard pauses — your data is kept.`
          : `No more charges after this period. Rovora stays open until ${endsLabel}, then your dashboard pauses — your data is kept.`}
      </div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <button type="button" className={className} onClick={() => setConfirming(false)} disabled={isPending}>
          Go back
        </button>
        <button
          type="button"
          className={className}
          style={{ color: 'var(--neg)', borderColor: 'var(--neg)' }}
          onClick={() => run(true)}
          disabled={isPending}
        >
          {isPending ? 'Cancelling…' : 'Yes, cancel'}
        </button>
      </div>
      {error && <div style={{ color: 'var(--neg)', marginTop: 6 }}>{error}</div>}
    </div>
  );
}
