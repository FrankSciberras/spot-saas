// =============================================================================
// Driver adjustment helpers
// =============================================================================
// One source of truth for the adjustment sign convention, shared by the
// settlement API (freezing), the fleet workspace, and the PDF export so the
// number can never drift between where it's computed and where it's shown.

import type { AdjustmentType } from '@/lib/types/database';

/**
 * Signed contribution of an adjustment to a driver's payable balance:
 *   expense / deduction      → negative (driver owes / is charged),
 *   bonus / reimbursement    → positive (driver is paid),
 *   other                    → zero (informational only).
 */
export function signedAdjustmentAmount(type: AdjustmentType, amount: number): number {
  const value = Number(amount) || 0;
  if (type === 'expense' || type === 'deduction') return -value;
  if (type === 'bonus' || type === 'reimbursement') return value;
  return 0;
}

/** Net signed total of a list of adjustments. */
export function calculateAdjustmentsNet(
  adjustments: Array<{ type: AdjustmentType; amount: number }>
): number {
  return adjustments.reduce((sum, adj) => sum + signedAdjustmentAmount(adj.type, adj.amount), 0);
}

/** The parts of a saved settlement needed to work out where an adjustment belongs. */
export interface SettlementWeek {
  id: string;
  driver_id: string;
  week_start: string;
  week_end: string;
  week_label: string;
  paid_at: string | null;
}

/**
 * The driver's saved settlement whose dates cover `date`, or null when that
 * week hasn't been created yet. If periods overlap, one that is still unpaid
 * wins, then the latest. Callers must check `paid_at`: a paid week is closed,
 * so nothing new may be added to it.
 */
export function settlementWeekFor(
  weeks: SettlementWeek[],
  driverId: string,
  date: string
): SettlementWeek | null {
  const day = (date || '').slice(0, 10);
  if (!day) return null;
  const covering = weeks
    .filter((w) => w.driver_id === driverId && w.week_start.slice(0, 10) <= day && day <= w.week_end.slice(0, 10))
    .sort((a, b) => b.week_start.localeCompare(a.week_start));
  return covering.find((w) => !w.paid_at) ?? covering[0] ?? null;
}
