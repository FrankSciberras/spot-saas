import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getSession } from '@/lib/auth/session';
import { checkCapacityToAdd } from '@/lib/billing/fleet-billing';
import { syncExtraVehicleBillingSafe } from '@/lib/billing/vehicle-billing';
import type { CreateVehicleInput } from '@/lib/types/database';
import { permissionDenied, viewDenied } from '@/lib/permissions';

/**
 * GET /api/vehicles - List all vehicles
 */
export async function GET() {
  try {
    const supabase = await createClient();
    
    // Check auth
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const denied = await viewDenied(session, 'vehicles');
    if (denied) return denied;

    // Fetch vehicles
    const { data: vehicles, error } = await supabase
      .from('vehicles')
      .select(`
        *,
        drivers:assigned_driver_id (id, full_name)
      `)
      // active-fleet scope (RLS alone merges a multi-fleet user's orgs)
      .eq('organization_id', session.organization_id)
      .order('registration_number');

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ data: vehicles });
  } catch (error) {
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/vehicles - Create a new vehicle
 * Requires admin role
 */
export async function POST(request: Request) {
  try {
    const supabase = await createClient();

    // Check auth
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    // Admins, or staff allowed to add vehicles (Admin → Permissions). RLS lets staff insert.
    const denied = await permissionDenied(session, 'vehicles', 'create');
    if (denied) return denied;

    // Parse request body
    const body: CreateVehicleInput = await request.json();

    // Validate required fields
    if (!body.registration_number || !body.make || !body.model) {
      return NextResponse.json(
        { error: 'registration_number, make, and model are required' },
        { status: 400 }
      );
    }

    // Plan cap: refuse the add with an upgrade message rather than letting the
    // fleet slip over its limit (which used to lock the whole dashboard).
    const capacity = await checkCapacityToAdd(session.organization_id, 'vehicles');
    if (!capacity.ok) {
      return NextResponse.json(
        { error: capacity.message, code: 'plan_limit', required_plan: capacity.requiredPlan },
        { status: 402 }
      );
    }

    // Create vehicle. Stamp the caller's ACTIVE org explicitly — the DB
    // auto-stamp trigger only fills organization_id for single-org users, so
    // multi-fleet admins would otherwise get a NULL org and fail RLS.
    const { data: vehicle, error } = await supabase
      .from('vehicles')
      .insert({
        organization_id: session.organization_id,
        registration_number: body.registration_number,
        make: body.make,
        model: body.model,
        year: body.year,
        mileage: body.mileage || 0,
        status: body.status || 'active',
        assigned_driver_id: body.assigned_driver_ids?.[0] || body.assigned_driver_id,
        insurance_expiry_date: body.insurance_expiry_date,
        road_license_expiry_date: body.road_license_expiry_date,
        color: body.color,
        notes: body.notes,
        vehicle_model_id: body.vehicle_model_id || null,
      })
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const driverIds = body.assigned_driver_ids;
    if (driverIds && driverIds.length > 0) {
      const records = driverIds.map((driverId) => ({
        driver_id: driverId,
        vehicle_id: vehicle.id,
        organization_id: session.organization_id,
      }));

      const { error: insertError } = await supabase
        .from('driver_vehicle_assignments')
        .insert(records);

      if (insertError) {
        return NextResponse.json({ error: insertError.message }, { status: 500 });
      }
    }

    // Vehicles past the plan's included count are billed per car.
    await syncExtraVehicleBillingSafe(session.organization_id);

    return NextResponse.json({ data: vehicle }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
