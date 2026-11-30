import { requireRole } from '@/lib/auth/session';
import { requireModule } from '@/lib/modules/guard';
import { createClient } from '@/lib/supabase/server';
import { notFound } from 'next/navigation';
import FleetShell from '@/components/fleet/FleetShell';
import RosterEditor from '@/components/admin/RosterEditor';
import { can, requirePermission } from '@/lib/permissions';

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function RosterDetailPage({ params }: PageProps) {
  const { id } = await params;
  const user = await requireRole(['admin', 'staff']);
  await requireModule(user.organization_id, 'rostering');
  await requirePermission(user, 'rosters', 'view');
  const isAdmin = user.role === 'admin';
  const [canSave, canAddDriver] = await Promise.all([can(user, 'rosters', 'edit'), can(user, 'drivers', 'create')]);
  const supabase = await createClient();

  // Get roster with assignments
  const { data: roster, error: rosterError } = await supabase
    .from('rosters')
    .select('*')
    .eq('id', id)
    .eq('organization_id', user.organization_id)
    .single();

  if (rosterError || !roster) {
    notFound();
  }

  // Get assignments
  const { data: assignments } = await supabase
    .from('roster_assignments')
    .select('*')
    .eq('roster_id', id);

  // Get all vehicles (active preferred, but show all if none active)
  const { data: activeVehicles } = await supabase
    .from('vehicles')
    .select('id, registration_number, make, model')
    .eq('organization_id', user.organization_id)
    .eq('status', 'active')
    .order('registration_number');

  let vehicles = activeVehicles;
  if (!activeVehicles || activeVehicles.length === 0) {
    const { data: allVehicles } = await supabase
      .from('vehicles')
      .select('id, registration_number, make, model')
      .eq('organization_id', user.organization_id)
      .order('registration_number');
    vehicles = allVehicles;
  }

  // Get all drivers (active preferred, but show all if none active)
  const { data: activeDrivers } = await supabase
    .from('drivers')
    .select('id, full_name, phone')
    .eq('organization_id', user.organization_id)
    .eq('status', 'active')
    .order('full_name');

  let drivers = activeDrivers;
  if (!activeDrivers || activeDrivers.length === 0) {
    const { data: allDrivers } = await supabase
      .from('drivers')
      .select('id, full_name, phone')
      .eq('organization_id', user.organization_id)
      .order('full_name');
    drivers = allDrivers;
  }

  const rosterWithAssignments = {
    ...roster,
    assignments: assignments || [],
  };

  return (
    <FleetShell user={user} title={roster.title || 'Edit Roster'}>
      <RosterEditor
        roster={rosterWithAssignments}
        vehicles={vehicles || []}
        drivers={drivers || []}
        mode="edit"
        isAdmin={isAdmin}
        canAddDriver={canAddDriver}
        canSave={canSave}
      />
    </FleetShell>
  );
}
