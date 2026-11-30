import { NextResponse } from 'next/server';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { getSession, isAdminOrStaff } from '@/lib/auth/session';
import { removeMemberFromOrg, type RemoveMemberResult } from '@/lib/members/removeMember';
import { hasArchivedDriverRecord } from '@/lib/members/archiveDriver';
import { createAuditLogEntry, getAuditActor } from '@/lib/audit/log';
import type { UpdateDriverInput } from '@/lib/types/database';
import { permissionDenied } from '@/lib/permissions';
import { isPlainDriver, NOT_PLAIN_DRIVER } from '@/lib/members/plain-driver';

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/drivers/[id] - Get a single driver
 */
export async function GET(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    const supabase = await createClient();

    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (!isAdminOrStaff(session)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const viewDenied = await permissionDenied(session, 'drivers', 'view');
    if (viewDenied) return viewDenied;

    // Active-fleet scope (RLS alone merges a multi-fleet user's orgs).
    const { data: driver, error } = await supabase
      .from('drivers')
      .select(`
        *,
        users:user_id (id, email, full_name),
        vehicles:assigned_vehicle_id (id, registration_number, make, model)
      `)
      .eq('id', id)
      .eq('organization_id', session.organization_id)
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }

    const { data: assignments } = await supabase
      .from('driver_vehicle_assignments')
      .select(`
        vehicle_id,
        vehicles:vehicle_id (id, registration_number, make, model)
      `)
      .eq('driver_id', id)
      .eq('organization_id', session.organization_id);

    const normalizeVehicle = (v: unknown): { id: string; registration_number: string; make: string; model: string } | null => {
      if (!v) return null;
      if (Array.isArray(v)) return (v[0] as { id: string; registration_number: string; make: string; model: string } | undefined) || null;
      return v as { id: string; registration_number: string; make: string; model: string };
    };

    const typedAssignments = (assignments || []) as Array<{ vehicle_id?: string | null; vehicles?: unknown }>;

    const assignedVehicles = typedAssignments
      .map((a) => normalizeVehicle(a.vehicles))
      .filter(Boolean);

    const assignedVehicleIds = typedAssignments
      .map((a) => a.vehicle_id || null)
      .filter(Boolean);

    return NextResponse.json({
      data: {
        ...driver,
        assigned_vehicle_ids: assignedVehicleIds,
        assigned_vehicles: assignedVehicles,
      },
    });
  } catch (error) {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * PUT /api/drivers/[id] - Update a driver
 */
export async function PUT(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;

    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    // Admins, or staff allowed to edit drivers (Admin → Permissions).
    const denied = await permissionDenied(session, 'drivers', 'edit');
    if (denied) return denied;
    // RLS only lets admins update drivers, so staff who passed the check above
    // write with the service role — every query below filters by the fleet.
    const supabase = session.role === 'admin' ? await createClient() : createAdminClient();

    const body: UpdateDriverInput = await request.json();

    const requestedVehicleIds = body.assigned_vehicle_ids;

    const updateData: Record<string, unknown> = {};
    if (body.full_name !== undefined) updateData.full_name = body.full_name;
    if (body.phone !== undefined) updateData.phone = body.phone;
    if (body.address !== undefined) updateData.address = body.address;
    if (body.status !== undefined) updateData.status = body.status;
    if (body.employment_type !== undefined) updateData.employment_type = body.employment_type;
    if (body.id_card_number !== undefined) updateData.id_card_number = body.id_card_number;
    if (body.id_card_expiry_date !== undefined) updateData.id_card_expiry_date = body.id_card_expiry_date;
    if (body.police_conduct_expiry_date !== undefined) updateData.police_conduct_expiry_date = body.police_conduct_expiry_date;
    if (body.driving_license_number !== undefined) updateData.driving_license_number = body.driving_license_number;
    if (body.driving_license_expiry_date !== undefined) updateData.driving_license_expiry_date = body.driving_license_expiry_date;
    if (body.tag_license_expiry_date !== undefined) updateData.tag_license_expiry_date = body.tag_license_expiry_date;
    if (body.notes !== undefined) updateData.notes = body.notes;

    if (requestedVehicleIds !== undefined) {
      updateData.assigned_vehicle_id = requestedVehicleIds[0] || null;
    } else if (body.assigned_vehicle_id !== undefined) {
      updateData.assigned_vehicle_id = body.assigned_vehicle_id;
    }

    updateData.updated_at = new Date().toISOString();

    const orgId = session.organization_id;

    // Every requested vehicle must belong to THIS fleet before we touch anything.
    const uniqueVehicleIds = requestedVehicleIds ? Array.from(new Set(requestedVehicleIds)) : [];
    if (uniqueVehicleIds.length > 0) {
      const { data: fleetVehicles } = await supabase
        .from('vehicles')
        .select('id')
        .eq('organization_id', orgId)
        .in('id', uniqueVehicleIds);
      if ((fleetVehicles?.length ?? 0) !== uniqueVehicleIds.length) {
        return NextResponse.json({ error: 'One or more vehicles are not in this fleet' }, { status: 400 });
      }
    }

    // Active-fleet scope (RLS alone merges a multi-fleet user's orgs).
    const { data: driver, error } = await supabase
      .from('drivers')
      .update(updateData)
      .eq('id', id)
      .eq('organization_id', orgId)
      .select()
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    if (!driver) {
      return NextResponse.json({ error: 'Driver not found' }, { status: 404 });
    }

    if (requestedVehicleIds !== undefined) {
      const { error: deleteError } = await supabase
        .from('driver_vehicle_assignments')
        .delete()
        .eq('driver_id', id)
        .eq('organization_id', orgId);

      if (deleteError) {
        return NextResponse.json({ error: deleteError.message }, { status: 500 });
      }

      if (uniqueVehicleIds.length > 0) {
        // Stamp the org explicitly: the DB auto-stamp trigger leaves it NULL for
        // admins who belong to more than one fleet, which failed RLS and wiped
        // the assignments that had just been deleted above.
        const records = uniqueVehicleIds.map((vehicleId) => ({
          driver_id: id,
          vehicle_id: vehicleId,
          organization_id: orgId,
        }));

        const { error: insertError } = await supabase
          .from('driver_vehicle_assignments')
          .insert(records);

        if (insertError) {
          return NextResponse.json({ error: insertError.message }, { status: 500 });
        }
      }
    }

    return NextResponse.json({ data: driver });
  } catch (error) {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * DELETE /api/drivers/[id] - Completely remove a driver from the caller's fleet.
 *
 * If the driver has a linked account, this fully removes them: the driver row
 * and their membership are deleted, and if they belong to no other fleet their
 * account (profile + auth identity) is hard-deleted — so getting them back
 * requires a fresh invite. Legacy drivers with no linked account just have
 * their driver row removed.
 */
export async function DELETE(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;

    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    // Admins, or staff allowed to delete drivers (Admin → Permissions).
    const denied = await permissionDenied(session, 'drivers', 'delete');
    if (denied) return denied;

    const orgId = session.organization_id;
    const admin = createAdminClient();

    // Resolve the driver (scoped to this fleet) to find the linked account.
    const { data: driver } = await admin
      .from('drivers')
      .select('id, user_id, full_name')
      .eq('id', id)
      .eq('organization_id', orgId)
      .maybeSingle();

    if (!driver) {
      return NextResponse.json({ error: 'Driver not found in this fleet' }, { status: 404 });
    }

    // Driver without a linked account → just remove the driver row.
    if (!driver.user_id) {
      const { error } = await admin
        .from('drivers')
        .delete()
        .eq('id', id)
        .eq('organization_id', orgId);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      return NextResponse.json({ success: true, fullyDeleted: false });
    }

    // Prevent removing yourself.
    if (driver.user_id === session.id) {
      return NextResponse.json({ error: 'You cannot remove your own account' }, { status: 400 });
    }
    // Staff may only remove plain drivers — never an admin or someone with staff access.
    if (session.role !== 'admin' && !(await isPlainDriver(admin, orgId, id))) {
      return NextResponse.json({ error: NOT_PLAIN_DRIVER }, { status: 403 });
    }

    // An archived driver no longer has a membership here, so the usual member
    // removal can't find them — delete their record directly, then clean up an
    // account that belongs nowhere any more.
    const { data: archivedRow } = await admin
      .from('drivers')
      .select('archived_at')
      .eq('id', id)
      .eq('organization_id', orgId)
      .maybeSingle();
    const result = (archivedRow as { archived_at?: string | null } | null)?.archived_at
      ? await deleteArchivedDriver(admin, id, orgId, driver.user_id)
      : // Full removal (deletes driver row + membership, and the account if last).
        await removeMemberFromOrg({ targetUserId: driver.user_id, organizationId: orgId });

    if (!result.success) {
      return NextResponse.json({ error: result.error }, { status: result.status ?? 500 });
    }

    const actor = await getAuditActor(session.id);
    await createAuditLogEntry({
      actor,
      organizationId: orgId,
      action: 'delete',
      entityType: 'driver',
      entityId: id,
      summary: result.fullyDeleted
        ? `Removed driver ${driver.full_name ?? ''} and deleted their account`.trim()
        : `Removed driver ${driver.full_name ?? ''} from fleet`.trim(),
      details: { fullyDeleted: result.fullyDeleted, user_id: driver.user_id },
    });

    return NextResponse.json({ success: true, fullyDeleted: result.fullyDeleted });
  } catch (error) {
    console.error('Error removing driver:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * Permanently delete an ARCHIVED driver: their record (cascading their
 * history) goes, and so does their account if they now belong to no fleet and
 * have no archived record anywhere else.
 */
async function deleteArchivedDriver(
  admin: ReturnType<typeof createAdminClient>,
  driverId: string,
  orgId: string,
  userId: string
): Promise<RemoveMemberResult> {
  const { error } = await admin.from('drivers').delete().eq('id', driverId).eq('organization_id', orgId);
  if (error) return { success: false, status: 500, error: error.message };

  const { count } = await admin
    .from('memberships')
    .select('organization_id', { count: 'exact', head: true })
    .eq('user_id', userId);
  if ((count ?? 0) > 0 || (await hasArchivedDriverRecord(userId))) {
    return { success: true, fullyDeleted: false };
  }

  const { error: profileError } = await admin.from('users').delete().eq('id', userId);
  if (profileError) return { success: true, fullyDeleted: false };
  const { error: authError } = await admin.auth.admin.deleteUser(userId);
  if (authError) console.error('Error deleting auth user of archived driver:', authError);
  return { success: true, fullyDeleted: true };
}
