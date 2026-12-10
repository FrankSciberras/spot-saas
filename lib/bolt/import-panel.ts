import type { createAdminClient } from '@/lib/supabase/server';
import { boltImportReady, type BoltConnection } from '@/lib/bolt/sync';
import { loadImportRows, loadLastImport, type NewMemberMode } from '@/lib/bolt/import';
import { boltDriverName, classifyDriver, classifyVehicle, sortDriversForImport, sortVehiclesForImport } from '@/lib/bolt/import-plan';
import { planRoom } from '@/lib/api/capacity';

// =============================================================================
// What the "bring your Bolt fleet into Rovora" panel shows. Read on the server
// by both places that offer the import: Operations → Bolt, and the pop-up on
// the fleet dashboard that a new Bolt fleet lands on after sign-up.
// =============================================================================

type Admin = ReturnType<typeof createAdminClient>;

/** One Bolt driver or car that could become a Rovora record. */
export interface ImportItem {
  /** Bolt's id for it. */
  id: string;
  kind: 'driver' | 'vehicle';
  /** Driver's name, or the car's plate. */
  name: string;
  /** Phone number, or make / model / year. */
  detail: string | null;
  /** For a driver: the plate of the car they drive on Bolt. */
  car: string | null;
  group: 'new' | 'pending' | 'inactive' | 'ignored';
}

export interface ImportPanelData {
  /** first = the fleet hasn't been through the import yet. */
  stage: 'first' | 'ongoing';
  items: ImportItem[];
  /** Already in Rovora and linked. */
  linked: { drivers: number; vehicles: number };
  /** Room left on the plan (null = no limit). */
  room: { drivers: number | null; vehicles: number | null; planName: string };
  lastImport: { batchId: string; at: string; drivers: number; vehicles: number } | null;
  mode: NewMemberMode;
}

/** Everything the import panel shows. Null when the import isn't switched on yet. */
export async function loadImportPanel(admin: Admin, orgId: string, conn: BoltConnection): Promise<ImportPanelData | null> {
  if (!boltImportReady(conn)) return null;
  try {
    const [{ drivers, vehicles }, lastImport, room] = await Promise.all([
      loadImportRows(admin, orgId),
      loadLastImport(admin, orgId),
      planRoom(orgId),
    ]);

    const items: ImportItem[] = [];
    const linked = { drivers: 0, vehicles: 0 };
    for (const d of sortDriversForImport(drivers)) {
      const group = classifyDriver(d);
      if (group === 'linked') linked.drivers += 1;
      if (group === 'linked' || group === 'excluded') continue;
      items.push({
        id: d.bolt_uuid,
        kind: 'driver',
        name: boltDriverName(d),
        detail: d.phone,
        car: d.selected_vehicle_reg,
        group,
      });
    }
    for (const v of sortVehiclesForImport(vehicles)) {
      const group = classifyVehicle(v);
      if (group === 'linked') linked.vehicles += 1;
      if (group === 'linked' || group === 'excluded') continue;
      items.push({
        id: v.bolt_uuid,
        kind: 'vehicle',
        name: v.registration_number || 'No plate',
        detail: [v.make, v.model, v.year].filter(Boolean).join(' ') || null,
        car: null,
        group,
      });
    }

    return {
      stage: conn.first_import_at ? 'ongoing' : 'first',
      items,
      linked,
      room,
      lastImport,
      mode: conn.new_member_mode ?? 'review',
    };
  } catch (error) {
    // Whatever else the page shows still matters; the import can wait for a reload.
    console.error('Bolt import panel: loading failed:', error);
    return null;
  }
}
