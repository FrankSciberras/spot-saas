import 'server-only';

import { cache } from 'react';
import { redirect } from 'next/navigation';
import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import type { PermissionResource, SessionUser, UserRole } from '@/lib/types/database';
import {
  ALL_PERMISSION_RESOURCES,
  ALL_PERMISSION_ROLES,
  LEGACY_ENFORCED_RESOURCES,
  MATRIX_VERSION,
  applyLocks,
  MATRIX_VERSION_KEY,
  getDefaultResourcePermissions,
  getFullResourcePermissions,
  hasResourcePermission,
  type PermissionAction,
  type PermissionRole,
  type ResourcePermissions,
} from '@/lib/permissions-config';

// =============================================================================
// ROLE PERMISSIONS — what staff and drivers may do, per fleet (Admin → Permissions)
// =============================================================================
// Admins can always do everything. For staff and drivers, each fleet keeps a
// View / Create / Edit / Delete matrix per area in role_permissions.
//
// Until 30 Nov 2026 only Reminders read that matrix; every other area was
// gated by role alone, and opening the Permissions page saved rows with
// defaults that didn't match what staff could really do (e.g. "no access to
// Drivers"). Enforcing those old rows would have locked staff out overnight.
// So the matrix is honoured for the other areas only once the fleet has saved
// it on the current page, which records `permissions.matrix_version` = 2 in
// org_settings. Before that, those areas use the defaults in
// lib/permissions-config.ts, which are exactly today's access — nothing changes
// for a fleet until an admin changes it.
// =============================================================================

type Matrix = { current: boolean; rows: Map<string, ResourcePermissions> };

/** This fleet's saved matrix, read once per request. */
const loadMatrix = cache(async (organizationId: string): Promise<Matrix> => {
  const db = createAdminClient();
  const [{ data: rows, error }, { data: marker }] = await Promise.all([
    db
      .from('role_permissions')
      .select('role, resource, can_view, can_create, can_edit, can_delete')
      .eq('organization_id', organizationId),
    db.from('org_settings').select('value').eq('organization_id', organizationId).eq('key', MATRIX_VERSION_KEY).maybeSingle(),
  ]);
  if (error) console.error('[permissions] loading the matrix failed:', error);
  const map = new Map<string, ResourcePermissions>();
  for (const r of (rows ?? []) as (ResourcePermissions & { role: string; resource: string })[]) {
    map.set(`${r.role}:${r.resource}`, {
      can_view: !!r.can_view,
      can_create: !!r.can_create,
      can_edit: !!r.can_edit,
      can_delete: !!r.can_delete,
    });
  }
  return { current: Number((marker as { value?: unknown } | null)?.value) >= MATRIX_VERSION, rows: map };
});

/** Has this fleet saved its matrix on the current Permissions page? */
export async function isMatrixCurrent(organizationId: string): Promise<boolean> {
  return (await loadMatrix(organizationId)).current;
}

export function getEffectivePermissionRole(
  user: { role: UserRole; also_staff?: boolean }
): PermissionRole | null {
  if (user.role === 'admin') {
    return null;
  }

  if (user.role === 'staff' || (user.role === 'driver' && user.also_staff)) {
    return 'staff';
  }

  return 'driver';
}

/** The matrix value for a role, before any user is involved. */
async function permissionsForRole(
  organizationId: string,
  role: PermissionRole,
  resource: PermissionResource,
): Promise<ResourcePermissions> {
  const fallback = getDefaultResourcePermissions(role, resource);
  const matrix = await loadMatrix(organizationId);
  // Old rows count only where they always did (Reminders), until the fleet
  // saves on the current page — see the note at the top.
  if (!matrix.current && !LEGACY_ENFORCED_RESOURCES.has(resource)) return fallback;
  return applyLocks(role, resource, matrix.rows.get(`${role}:${resource}`) ?? fallback);
}

export async function getResourcePermissionsForUser(
  user: Pick<SessionUser, 'id' | 'role' | 'also_staff' | 'organization_id'>,
  resource: PermissionResource
): Promise<ResourcePermissions> {
  if (user.role === 'admin') {
    return getFullResourcePermissions();
  }

  const permissionRole = getEffectivePermissionRole(user);
  if (!permissionRole) {
    return getFullResourcePermissions();
  }

  // Without an org we cannot resolve a per-fleet matrix — fall back to defaults.
  if (!user.organization_id) {
    return getDefaultResourcePermissions(permissionRole, resource);
  }

  return permissionsForRole(user.organization_id, permissionRole, resource);
}

type PermUser = Pick<SessionUser, 'id' | 'role' | 'also_staff' | 'organization_id'>;

/** May this person do `action` on `resource` in their active fleet? */
export async function can(user: PermUser, resource: PermissionResource, action: PermissionAction): Promise<boolean> {
  if (user.role === 'admin') return true;
  return hasResourcePermission(await getResourcePermissionsForUser(user, resource), action);
}

/**
 * Every area's permissions for this person, for the browser (FleetPermissionsProvider)
 * to show or hide buttons and menu items. The server checks again on every page
 * and route — this only keeps the UI honest.
 */
export async function getPermissionSnapshot(user: PermUser): Promise<Record<PermissionResource, ResourcePermissions>> {
  const entries = await Promise.all(
    ALL_PERMISSION_RESOURCES.map(async (r) => [r, await getResourcePermissionsForUser(user, r)] as const),
  );
  return Object.fromEntries(entries) as Record<PermissionResource, ResourcePermissions>;
}

// ── Driver app ───────────────────────────────────────────────────────────────
// What someone may do AS A DRIVER, on their own records in the driver app. This
// always uses the Driver row — including for a driver with staff access, who
// uses the Staff row in the fleet dashboard. Admins and staff who aren't
// drivers aren't limited by it (they reach a few driver pages too).

export async function canAsDriver(user: PermUser, resource: PermissionResource, action: PermissionAction): Promise<boolean> {
  if (user.role !== 'driver') return true;
  const p = user.organization_id
    ? await permissionsForRole(user.organization_id, 'driver', resource)
    : getDefaultResourcePermissions('driver', resource);
  return hasResourcePermission(p, action);
}

/** Driver-app page guard: back to the driver home (?denied=<area>) when not allowed. */
export async function requireDriverPermission(
  user: PermUser,
  resource: PermissionResource,
  action: PermissionAction = 'view',
): Promise<void> {
  if (await canAsDriver(user, resource, action)) return;
  redirect(`/driver?denied=${resource}${action === 'view' ? '' : `.${action}`}`);
}

/** Driver-app API guard: null when allowed, else the 403 to return. */
export async function driverPermissionDenied(
  user: PermUser,
  resource: PermissionResource,
  action: PermissionAction,
): Promise<NextResponse | null> {
  if (await canAsDriver(user, resource, action)) return null;
  return NextResponse.json({ error: 'Your fleet hasn’t switched this on for drivers. Ask your fleet manager.' }, { status: 403 });
}

/**
 * API read guard for data both the dashboard and the driver app read (vehicles,
 * damages, rosters…): drivers by the Driver row, everyone else by the Staff row.
 */
export async function viewDenied(user: PermUser, resource: PermissionResource): Promise<NextResponse | null> {
  return getEffectivePermissionRole(user) === 'driver'
    ? driverPermissionDenied(user, resource, 'view')
    : permissionDenied(user, resource, 'view');
}

/** The driver app's snapshot (FleetPermissionsProvider on /driver pages). */
export async function getDriverPermissionSnapshot(user: PermUser): Promise<Record<PermissionResource, ResourcePermissions>> {
  const entries = await Promise.all(
    ALL_PERMISSION_RESOURCES.map(async (r) => {
      if (user.role !== 'driver') return [r, getFullResourcePermissions()] as const;
      const p = user.organization_id
        ? await permissionsForRole(user.organization_id, 'driver', r)
        : getDefaultResourcePermissions('driver', r);
      return [r, p] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<PermissionResource, ResourcePermissions>;
}

/** Where someone lands when a page isn't open to them. */
function homeFor(user: PermUser): string {
  return getEffectivePermissionRole(user) === 'driver' ? '/driver' : '/fleet';
}

/**
 * Page guard: sends the person to their home page (with ?denied=<area>, which
 * the dashboard explains) when their role may not do `action` here.
 */
export async function requirePermission(
  user: PermUser,
  resource: PermissionResource,
  action: PermissionAction = 'view',
): Promise<void> {
  if (await can(user, resource, action)) return;
  redirect(`${homeFor(user)}?denied=${resource}${action === 'view' ? '' : `.${action}`}`);
}

const ACTION_WORD: Record<PermissionAction, string> = {
  view: 'view',
  create: 'add',
  edit: 'change',
  delete: 'delete',
};

/**
 * API guard: null when allowed, else the 403 response to return. Usage:
 *   const denied = await permissionDenied(session, 'drivers', 'edit');
 *   if (denied) return denied;
 */
export async function permissionDenied(
  user: PermUser,
  resource: PermissionResource,
  action: PermissionAction,
): Promise<NextResponse | null> {
  if (await can(user, resource, action)) return null;
  return NextResponse.json(
    { error: `Your role can’t ${ACTION_WORD[action]} ${resource} in this fleet. Ask a fleet admin (Admin → Permissions).` },
    { status: 403 },
  );
}

/** Rows to seed for a fleet that has none yet: today's access. */
export function defaultMatrixRows(organizationId: string) {
  return ALL_PERMISSION_ROLES.flatMap((role) =>
    ALL_PERMISSION_RESOURCES.map((resource) => ({
      organization_id: organizationId,
      role,
      resource,
      ...getDefaultResourcePermissions(role, resource),
    })),
  );
}
