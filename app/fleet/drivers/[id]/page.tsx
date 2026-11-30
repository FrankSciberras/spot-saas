import { notFound } from 'next/navigation';
import { requireRole } from '@/lib/auth/session';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import FleetShell from '@/components/fleet/FleetShell';
import DriverProfile from '@/components/admin/DriverProfile';
import { can, requirePermission } from '@/lib/permissions';

interface PageProps {
  params: Promise<{ id: string }>;
}

/**
 * Driver Detail Page — Modern unified view + inline edit
 */
export default async function DriverDetailPage({ params }: PageProps) {
  const { id } = await params;
  const user = await requireRole(['admin', 'staff']);
  await requirePermission(user, 'drivers', 'view');
  const supabase = await createClient();
  const isAdmin = user.role === 'admin';
  const [canEdit, canDelete] = await Promise.all([can(user, 'drivers', 'edit'), can(user, 'drivers', 'delete')]);

  const { data: driver, error } = await supabase
    .from('drivers')
    .select(`
      *,
      users:user_id (id, email, full_name, also_staff),
      vehicles:assigned_vehicle_id (id, registration_number, make, model)
    `)
    .eq('id', id)
    .eq('organization_id', user.organization_id)
    .single();

  if (error || !driver) {
    notFound();
  }

  const alsoStaff = (driver.users as { also_staff?: boolean } | null)?.also_staff ?? false;

  // Fetch documents
  const { data: documents } = await supabase
    .from('files')
    .select('id, type, file_url, file_name, uploaded_at')
    .eq('owner_type', 'driver')
    .eq('owner_id', id)
    .order('uploaded_at', { ascending: false });

  // Fetch recent shifts
  const { data: recentShifts } = await supabase
    .from('driver_shifts')
    .select('id, start_time, end_time, starting_mileage')
    .eq('driver_id', id)
    .order('start_time', { ascending: false })
    .limit(5);

  // Fetch all vehicles for assignment dropdown
  const { data: vehicles } = await supabase
    .from('vehicles')
    .select('id, registration_number, make, model, assigned_driver_id')
    .order('registration_number');

  // No login yet (e.g. imported from Bolt): prefill the driver-app invite with
  // the email Bolt has for them. Service role — bolt_* tables have no browser
  // access — and still scoped to this fleet.
  let suggestedEmail: string | null = null;
  if (isAdmin && !driver.user_id) {
    const { data: bolt } = await createAdminClient()
      .from('bolt_drivers')
      .select('email')
      .eq('organization_id', user.organization_id)
      .eq('driver_id', id)
      .maybeSingle();
    suggestedEmail = (bolt as { email: string | null } | null)?.email ?? null;
  }

  return (
    <FleetShell user={user} title={driver.full_name}>
      <DriverProfile
        driver={driver}
        vehicles={vehicles || []}
        documents={documents || []}
        recentShifts={recentShifts || []}
        isAdmin={isAdmin}
        canEdit={canEdit}
        canDelete={canDelete}
        alsoStaff={alsoStaff}
        suggestedEmail={suggestedEmail}
      />
    </FleetShell>
  );
}
