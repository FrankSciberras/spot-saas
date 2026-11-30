import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { createAdminClient } from '@/lib/supabase/server';
import {
  ALL_PERMISSION_RESOURCES,
  ALL_PERMISSION_ROLES,
  LEGACY_ENFORCED_RESOURCES,
  MATRIX_VERSION,
  MATRIX_VERSION_KEY,
  applyLocks,
  getDefaultResourcePermissions,
  type PermissionRole,
} from '@/lib/permissions-config';
import type { PermissionResource } from '@/lib/types/database';

type Admin = ReturnType<typeof createAdminClient>;
type Row = {
  id: string;
  role: PermissionRole;
  resource: PermissionResource;
  can_view: boolean;
  can_create: boolean;
  can_edit: boolean;
  can_delete: boolean;
};

async function matrixIsCurrent(db: Admin, orgId: string): Promise<boolean> {
  const { data } = await db
    .from('org_settings')
    .select('value')
    .eq('organization_id', orgId)
    .eq('key', MATRIX_VERSION_KEY)
    .maybeSingle();
  return Number((data as { value?: unknown } | null)?.value) >= MATRIX_VERSION;
}

/**
 * What a stored row means today. Before a fleet saves on the current page
 * (no matrix_version marker), only Reminders rows were ever enforced — every
 * other area runs on today's defaults, so that's what the page shows. Locked
 * cells always show their fixed value. (Mirrors lib/permissions.ts.)
 */
function effective<T extends Row>(row: T, current: boolean): T {
  const base =
    !current && !LEGACY_ENFORCED_RESOURCES.has(row.resource) ? getDefaultResourcePermissions(row.role, row.resource) : row;
  return { ...row, ...applyLocks(row.role, row.resource, base) };
}

/**
 * First save on the current page: rewrite every non-Reminders row of BOTH roles
 * to what it means today, then mark the fleet's matrix current. Without this,
 * saving the Staff tab would start enforcing the Driver tab's old rows (which
 * may say drivers can't start shifts).
 */
async function makeMatrixCurrent(db: Admin, orgId: string): Promise<void> {
  if (await matrixIsCurrent(db, orgId)) return;
  const { data: rows, error } = await db.from('role_permissions').select('*').eq('organization_id', orgId);
  if (error) throw error;
  for (const row of (rows ?? []) as Row[]) {
    if (LEGACY_ENFORCED_RESOURCES.has(row.resource)) continue;
    const d = getDefaultResourcePermissions(row.role, row.resource);
    const { error: upErr } = await db
      .from('role_permissions')
      .update({ ...d, updated_at: new Date().toISOString() })
      .eq('id', row.id)
      .eq('organization_id', orgId);
    if (upErr) throw upErr;
  }
  const { error: markErr } = await db
    .from('org_settings')
    .upsert(
      { organization_id: orgId, key: MATRIX_VERSION_KEY, value: MATRIX_VERSION, updated_at: new Date().toISOString() },
      { onConflict: 'organization_id,key' },
    );
  if (markErr) throw markErr;
}

/**
 * Role permissions are PER-FLEET (scoped to organization_id). Every handler
 * here operates only on the caller's active fleet, and the caller must be an
 * admin OF THAT FLEET (resolved from memberships via getSession, not the
 * deprecated global users.role column). Writes go through the service-role
 * client with an explicit organization_id stamp + filter so one fleet can never
 * read or mutate another fleet's matrix.
 */

// GET - Fetch this fleet's permissions (auto-creates missing resource rows)
export async function GET() {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (session.role !== 'admin') {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
    }

    const orgId = session.organization_id;
    const supabase = createAdminClient();

    // Fetch existing permissions for this fleet.
    const { data: existing, error } = await supabase
      .from('role_permissions')
      .select('*')
      .eq('organization_id', orgId)
      .order('role')
      .order('resource');

    if (error) throw error;

    // Determine which role+resource combos are missing for this fleet.
    const existingKeys = new Set(
      (existing || []).map((p: { role: string; resource: string }) => `${p.role}:${p.resource}`)
    );

    const missing: {
      organization_id: string;
      role: string;
      resource: string;
      can_view: boolean;
      can_create: boolean;
      can_edit: boolean;
      can_delete: boolean;
    }[] = [];
    for (const role of ALL_PERMISSION_ROLES) {
      for (const resource of ALL_PERMISSION_RESOURCES) {
        if (!existingKeys.has(`${role}:${resource}`)) {
          const defaults = getDefaultResourcePermissions(role, resource);
          missing.push({
            organization_id: orgId,
            role,
            resource,
            can_view: defaults.can_view,
            can_create: defaults.can_create,
            can_edit: defaults.can_edit,
            can_delete: defaults.can_delete,
          });
        }
      }
    }

    // Insert any missing rows for this fleet.
    if (missing.length > 0) {
      const { error: insertError } = await supabase
        .from('role_permissions')
        .insert(missing);

      if (insertError) {
        console.error('Error seeding missing permissions:', insertError);
      }

      const { data: refreshed, error: refreshError } = await supabase
        .from('role_permissions')
        .select('*')
        .eq('organization_id', orgId)
        .order('role')
        .order('resource');

      if (refreshError) throw refreshError;
      const current = await matrixIsCurrent(supabase, orgId);
      return NextResponse.json(((refreshed ?? []) as Row[]).map((r) => effective(r, current)));
    }

    const current = await matrixIsCurrent(supabase, orgId);
    return NextResponse.json(((existing ?? []) as Row[]).map((r) => effective(r, current)));
  } catch (error) {
    console.error('Error fetching permissions:', error);
    return NextResponse.json({ error: 'Failed to fetch permissions' }, { status: 500 });
  }
}

// PUT - Update a single permission (scoped to this fleet)
export async function PUT(request: Request) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (session.role !== 'admin') {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
    }

    const orgId = session.organization_id;
    const supabase = createAdminClient();

    const body = await request.json();
    const { id } = body;

    await makeMatrixCurrent(supabase, orgId);
    const { data: target } = await supabase
      .from('role_permissions')
      .select('role, resource')
      .eq('id', id)
      .eq('organization_id', orgId)
      .maybeSingle();
    if (!target) return NextResponse.json({ error: 'Permission not found' }, { status: 404 });
    const values = applyLocks(target.role as PermissionRole, target.resource as PermissionResource, {
      can_view: !!body.can_view,
      can_create: !!body.can_create,
      can_edit: !!body.can_edit,
      can_delete: !!body.can_delete,
    });

    const { data, error } = await supabase
      .from('role_permissions')
      .update({
        ...values,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('organization_id', orgId) // never touch another fleet's row
      .select()
      .single();

    if (error) throw error;

    return NextResponse.json(data);
  } catch (error) {
    console.error('Error updating permission:', error);
    return NextResponse.json({ error: 'Failed to update permission' }, { status: 500 });
  }
}

// POST - Bulk update permissions for a role (scoped to this fleet)
export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (session.role !== 'admin') {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
    }

    const orgId = session.organization_id;
    const supabase = createAdminClient();

    const body = await request.json();
    const { permissions } = body; // Array of permission updates
    if (!Array.isArray(permissions)) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });

    await makeMatrixCurrent(supabase, orgId);
    // Role + area come from the stored row, never the request, so locks can't be dodged.
    const { data: stored } = await supabase.from('role_permissions').select('id, role, resource').eq('organization_id', orgId);
    const byId = new Map(((stored ?? []) as Pick<Row, 'id' | 'role' | 'resource'>[]).map((r) => [r.id, r]));

    for (const perm of permissions) {
      const known = byId.get(perm?.id);
      if (!known) continue;
      const values = applyLocks(known.role, known.resource, {
        can_view: !!perm.can_view,
        can_create: !!perm.can_create,
        can_edit: !!perm.can_edit,
        can_delete: !!perm.can_delete,
      });
      const { error } = await supabase
        .from('role_permissions')
        .update({
          ...values,
          updated_at: new Date().toISOString(),
        })
        .eq('id', perm.id)
        .eq('organization_id', orgId); // never touch another fleet's row

      if (error) throw error;
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error updating permissions:', error);
    return NextResponse.json({ error: 'Failed to update permissions' }, { status: 500 });
  }
}
