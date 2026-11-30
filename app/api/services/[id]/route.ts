import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getSession, isAdminOrStaff } from '@/lib/auth/session';
import { getFleetSettings } from '@/lib/settings/server';
import { createAuditLogEntry, getAuditActor } from '@/lib/audit/log';
import { permissionDenied, viewDenied } from '@/lib/permissions';
import { createAdminClient } from '@/lib/supabase/server';

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/services/[id]
 * Get a single service record
 */
export async function GET(request: Request, { params }: RouteParams) {
  const { id } = await params;
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const viewBlocked = await viewDenied(session, 'services');
  if (viewBlocked) return viewBlocked;

  const supabase = await createClient();

  const { data: service, error } = await supabase
    .from('vehicle_services')
    .select(`
      *,
      vehicles:vehicle_id (id, registration_number, make, model)
    `)
    .eq('id', id)
    // active-fleet scope (RLS alone merges a multi-fleet user's orgs)
    .eq('organization_id', session.organization_id)
    .single();

  if (error || !service) {
    return NextResponse.json({ error: 'Service not found' }, { status: 404 });
  }

  return NextResponse.json({ data: service });
}

/**
 * PUT /api/services/[id]
 * Update a service record
 */
export async function PUT(request: Request, { params }: RouteParams) {
  const { id } = await params;
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Gate on the caller's role in their ACTIVE fleet (memberships.role — the
  // same thing RLS checks), not the legacy global users.role.
  if (!isAdminOrStaff(session)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  const denied = await permissionDenied(session, 'services', 'edit');
  if (denied) return denied;

  const supabase = await createClient();
  const actor = await getAuditActor(session.id);

  const body = await request.json();

  const { data: existingService } = await supabase
    .from('vehicle_services')
    .select('id, vehicle_id, service_type, service_date, mileage_at_service')
    .eq('id', id)
    // active-fleet scope (RLS alone merges a multi-fleet user's orgs)
    .eq('organization_id', session.organization_id)
    .single();

  const { data: service, error } = await supabase
    .from('vehicle_services')
    .update({
      service_date: body.service_date,
      service_type: body.service_type,
      mileage_at_service: body.mileage_at_service,
      next_service_mileage: body.next_service_mileage || null,
      next_service_date: body.next_service_date || null,
      cost: body.cost || null,
      currency: body.currency || (await getFleetSettings(session.organization_id))['finance.currency'],
      service_provider: body.service_provider || null,
      description: body.description || null,
      parts_replaced: body.parts_replaced || null,
      invoice_url: body.invoice_url || null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    // active-fleet scope (RLS alone merges a multi-fleet user's orgs)
    .eq('organization_id', session.organization_id)
    .select(`
      *,
      vehicles:vehicle_id (id, registration_number, make, model)
    `)
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  await createAuditLogEntry({
    actor,
    action: 'update',
    entityType: 'vehicle_service',
    entityId: id,
    summary: `Updated service record for ${service.vehicles?.registration_number || service.vehicle_id}`,
    details: {
      vehicle_id: service.vehicle_id,
      registration_number: service.vehicles?.registration_number || null,
      previous_service_type: existingService?.service_type || null,
      service_type: service.service_type,
      changed_fields: Object.keys(body),
    },
  });

  return NextResponse.json({ data: service });
}

/**
 * DELETE /api/services/[id]
 * Delete a service record
 */
export async function DELETE(request: Request, { params }: RouteParams) {
  const { id } = await params;
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Admins, or staff allowed to delete services (Admin → Permissions). RLS only
  // lets admins delete, so staff use the service role — scoped to the fleet below.
  const denied = await permissionDenied(session, 'services', 'delete');
  if (denied) return denied;
  const supabase = session.role === 'admin' ? await createClient() : createAdminClient();

  const { error } = await supabase
    .from('vehicle_services')
    .delete()
    .eq('id', id)
    .eq('organization_id', session.organization_id);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
