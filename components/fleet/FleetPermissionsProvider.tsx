'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { PermissionResource } from '@/lib/types/database';
import type { PermissionAction, ResourcePermissions } from '@/lib/permissions-config';

// What this person may do in each area (Admin → Permissions), for showing or
// hiding buttons and menu items. Loaded once by the fleet layout. The server
// checks again on every page and route — this only keeps the UI honest.

type Snapshot = Partial<Record<PermissionResource, ResourcePermissions>>;

const Ctx = createContext<Snapshot | null>(null);

export function FleetPermissionsProvider({ value, children }: { value: Snapshot; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The raw snapshot, or null outside a provider. */
export function usePermissionSnapshot(): Snapshot | null {
  return useContext(Ctx);
}

const FIELD: Record<PermissionAction, keyof ResourcePermissions> = {
  view: 'can_view',
  create: 'can_create',
  edit: 'can_edit',
  delete: 'can_delete',
};

/**
 * `useCan()('drivers', 'create')`. Outside the provider (driver pages, older
 * screens) it answers true and leaves the decision to the server.
 */
export function useCan(): (resource: PermissionResource, action: PermissionAction) => boolean {
  const snap = useContext(Ctx);
  return (resource, action) => {
    const p = snap?.[resource];
    return p ? p[FIELD[action]] : true;
  };
}
