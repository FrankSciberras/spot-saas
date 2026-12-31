// =============================================================================
// Keeping saved settlements in step with driver adjustments
// =============================================================================
// A settlement stores the net of its adjustments (total_adjustments) and links
// each one to itself (driver_adjustments.settlement_id). Creating or re-saving a
// settlement does that for the whole week; these helpers do it for a single
// adjustment that is added, edited or deleted AFTER its week was saved.
//
// The line is drawn at PAID, not at finalized: an unpaid week follows its
// adjustments, a paid week is closed and never changes from here.

import type { createClient } from '@/lib/supabase/server';
import { calculateAdjustmentsNet, settlementWeekFor, type SettlementWeek } from '@/lib/utils/adjustments';
import { round2 } from '@/lib/utils/settlementCalculations';

type Supabase = Awaited<ReturnType<typeof createClient>>;

const WEEK_COLUMNS = 'id, driver_id, week_start, week_end, week_label, paid_at';

/** Re-add the adjustments linked to a settlement and store the net on it. Skips paid weeks. */
export async function refreshAdjustmentsTotal(supabase: Supabase, orgId: string, settlementId: string): Promise<void> {
  const { data: linked, error: linkedError } = await supabase
    .from('driver_adjustments')
    .select('type, amount')
    .eq('settlement_id', settlementId)
    // active-fleet scope (RLS alone merges a multi-fleet user's orgs)
    .eq('organization_id', orgId);
  if (linkedError) throw new Error(linkedError.message);

  const { error } = await supabase
    .from('driver_settlements')
    .update({
      total_adjustments: round2(calculateAdjustmentsNet(linked || [])),
      updated_at: new Date().toISOString(),
    })
    .eq('id', settlementId)
    .eq('organization_id', orgId)
    .is('paid_at', null);
  if (error) throw new Error(error.message);
}

async function setLink(supabase: Supabase, orgId: string, adjustmentId: string, settlementId: string | null) {
  const { error } = await supabase
    .from('driver_adjustments')
    .update({ settlement_id: settlementId })
    .eq('id', adjustmentId)
    .eq('organization_id', orgId);
  if (error) throw new Error(error.message);
}

/**
 * Put an adjustment on the saved settlement that covers its date and refresh
 * that settlement's total. Does nothing when the week isn't created yet (it's
 * picked up on creation) or is already paid.
 *
 * `dateChanged` lets an edited adjustment move to the week of its new date.
 */
export async function syncAdjustment(
  supabase: Supabase,
  orgId: string,
  adjustmentId: string,
  { dateChanged = false }: { dateChanged?: boolean } = {}
): Promise<void> {
  const { data: adj, error: adjError } = await supabase
    .from('driver_adjustments')
    .select('id, driver_id, date, settlement_id')
    .eq('id', adjustmentId)
    .eq('organization_id', orgId)
    .single();
  if (adjError) throw new Error(adjError.message);

  if (adj.settlement_id) {
    const { data: current, error: currentError } = await supabase
      .from('driver_settlements')
      .select(WEEK_COLUMNS)
      .eq('id', adj.settlement_id)
      .eq('organization_id', orgId)
      .single();
    if (currentError) throw new Error(currentError.message);

    if (current.paid_at) return;
    if (!dateChanged || settlementWeekFor([current], adj.driver_id, adj.date)) {
      await refreshAdjustmentsTotal(supabase, orgId, current.id);
      return;
    }
    await setLink(supabase, orgId, adj.id, null);
    await refreshAdjustmentsTotal(supabase, orgId, current.id);
  }

  const { data: weeks, error: weeksError } = await supabase
    .from('driver_settlements')
    .select(WEEK_COLUMNS)
    .eq('driver_id', adj.driver_id)
    .eq('organization_id', orgId)
    .lte('week_start', adj.date)
    .gte('week_end', adj.date);
  if (weeksError) throw new Error(weeksError.message);

  const week = settlementWeekFor((weeks || []) as SettlementWeek[], adj.driver_id, adj.date);
  if (!week || week.paid_at) return;

  await setLink(supabase, orgId, adj.id, week.id);
  try {
    await refreshAdjustmentsTotal(supabase, orgId, week.id);
  } catch (error) {
    // Never leave it looking counted when the total didn't move.
    await setLink(supabase, orgId, adj.id, null);
    throw error;
  }
}
