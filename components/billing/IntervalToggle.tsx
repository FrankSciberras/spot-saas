'use client';

import type { BillingInterval } from '@/lib/billing/plans';
import styles from './IntervalToggle.module.css';

/**
 * Monthly / Annual switch for the in-app plan screens (/billing, onboarding).
 * The marketing pricing page has its own, styled for the public site.
 * `savePercent` is the smallest yearly discount (minAnnualDiscountPercent), so
 * the "Save N% or more" label holds for every plan.
 */
export default function IntervalToggle({
  value,
  onChange,
  savePercent,
  disabled = false,
}: {
  value: BillingInterval;
  onChange: (value: BillingInterval) => void;
  savePercent: number | null;
  disabled?: boolean;
}) {
  return (
    <div className={styles.row}>
      <div className={styles.toggle} role="radiogroup" aria-label="Billing period">
        {(['month', 'year'] as const).map((iv) => (
          <button
            key={iv}
            type="button"
            role="radio"
            aria-checked={value === iv}
            className={`${styles.opt} ${value === iv ? styles.on : ''}`}
            disabled={disabled}
            onClick={() => onChange(iv)}
          >
            {iv === 'month' ? 'Monthly' : 'Annual'}
          </button>
        ))}
      </div>
      {savePercent != null && savePercent > 0 && <span className={styles.save}>Save {savePercent}% or more</span>}
    </div>
  );
}
