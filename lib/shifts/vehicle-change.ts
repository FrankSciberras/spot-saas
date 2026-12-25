// =============================================================================
// MOVING A SHIFT TO ANOTHER CAR (server only)
// =============================================================================
// Going online with the wrong car also moves THAT car's odometer forward, and
// its next driver is then refused ("lower than last recorded"). So when the
// office corrects the car, both odometers are put right as well.
// Call it after the shift row has been updated.
// =============================================================================

import type { createAdminClient } from '@/lib/supabase/server';

type Admin = ReturnType<typeof createAdminClient>;

/**
 * A bigger jump than this most likely means the reading on the shift belongs to
 * the other car, so the new car's odometer is left alone.
 */
export const MAX_PLAUSIBLE_JUMP_KM = 2000;

interface VehicleOdometer {
  id: string;
  registration_number: string;
  mileage: number | null;
}

interface Params {
  orgId: string;
  shiftId: string;
  oldVehicleId: string | null;
  newVehicle: VehicleOdometer;
  /** Readings stored on the shift BEFORE the edit. */
  previousReadings: (number | null)[];
  /** Highest reading on the shift AFTER the edit. */
  finalReading: number;
}

/** Highest odometer reading on record for a car, ignoring one shift. */
async function highestOtherReading(
  admin: Admin,
  orgId: string,
  vehicleId: string,
  shiftId: string
): Promise<number | null> {
  const fromShifts = (column: 'starting_mileage' | 'ending_mileage') =>
    admin
      .from('driver_shifts')
      .select(column)
      .eq('organization_id', orgId)
      .eq('vehicle_id', vehicleId)
      .neq('id', shiftId)
      .not(column, 'is', null)
      .order(column, { ascending: false })
      .limit(1);
  const [starts, ends, services] = await Promise.all([
    fromShifts('starting_mileage'),
    fromShifts('ending_mileage'),
    admin
      .from('vehicle_services')
      .select('mileage_at_service')
      .eq('organization_id', orgId)
      .eq('vehicle_id', vehicleId)
      .not('mileage_at_service', 'is', null)
      .order('mileage_at_service', { ascending: false })
      .limit(1),
  ]);
  const failed = starts.error || ends.error || services.error;
  if (failed) throw new Error(failed.message);

  const values = [...(starts.data ?? []), ...(ends.data ?? []), ...(services.data ?? [])]
    .flatMap((row) => Object.values(row as Record<string, unknown>))
    .map(Number)
    .filter(Number.isFinite);
  return values.length ? Math.max(...values) : null;
}

/** Returns plain-English notes about what changed, for the person editing. */
export async function correctOdometers(admin: Admin, p: Params): Promise<string[]> {
  const notes: string[] = [];
  const km = (n: number) => `${n.toLocaleString('en-GB')} km`;

  if (p.oldVehicleId) {
    const { data: old } = await admin
      .from('vehicles')
      .select('id, registration_number, mileage')
      .eq('id', p.oldVehicleId)
      .eq('organization_id', p.orgId)
      .maybeSingle();
    // Only undo a reading that came from this shift.
    if (old?.mileage != null && p.previousReadings.includes(Number(old.mileage))) {
      const restored = await highestOtherReading(admin, p.orgId, old.id, p.shiftId);
      if (restored === null) {
        notes.push(`${old.registration_number} still shows ${km(Number(old.mileage))}. Check its mileage on the vehicle page.`);
      } else if (restored < Number(old.mileage)) {
        const { error } = await admin
          .from('vehicles')
          .update({ mileage: restored })
          .eq('id', old.id)
          .eq('organization_id', p.orgId)
          .eq('mileage', old.mileage);
        if (error) throw new Error(error.message);
        notes.push(`${old.registration_number} mileage put back to ${km(restored)}.`);
      }
    }
  }

  const current = p.newVehicle.mileage === null ? null : Number(p.newVehicle.mileage);
  if (current === null || p.finalReading > current) {
    if (current !== null && p.finalReading - current > MAX_PLAUSIBLE_JUMP_KM) {
      notes.push(
        `${p.newVehicle.registration_number} mileage left at ${km(current)}, because this shift's reading (${km(p.finalReading)}) looks like the other car's.`
      );
    } else {
      const { error } = await admin
        .from('vehicles')
        .update({ mileage: p.finalReading })
        .eq('id', p.newVehicle.id)
        .eq('organization_id', p.orgId);
      if (error) throw new Error(error.message);
      notes.push(`${p.newVehicle.registration_number} mileage updated to ${km(p.finalReading)}.`);
    }
  }
  return notes;
}
