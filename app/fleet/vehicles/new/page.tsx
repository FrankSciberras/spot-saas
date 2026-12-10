import { requireRole } from '@/lib/auth/session';
import { createClient } from '@/lib/supabase/server';
import FleetShell from '@/components/fleet/FleetShell';
import FleetBackLink from '@/components/fleet/FleetBackLink';
import VehicleForm from '@/components/admin/VehicleForm';
import styles from '@/components/admin/AdminForms.module.css';
import { requirePermission } from '@/lib/permissions';

/**
 * Add New Vehicle Page
 */
export default async function NewVehiclePage() {
  const user = await requireRole(['admin', 'staff']);
  await requirePermission(user, 'vehicles', 'create');
  const supabase = await createClient();

  // Fetch drivers for assignment
  const { data: drivers } = await supabase
    .from('drivers')
    .select('id, full_name, phone, assigned_vehicle_id')
    .eq('organization_id', user.organization_id)
    .eq('status', 'active')
    .order('full_name');

  return (
    <FleetShell user={user} title="Add New Vehicle">
      <div className={`${styles.pageHeader} header-mobile-row`}>
        <div className={styles.pageTitleMain}>
          <div className={styles.breadcrumb}>Operations / Vehicles / New</div>
          <div className="fleetTitleRow">
            <FleetBackLink href="/fleet/vehicles" label="Back to vehicles" />
            <h2>Add New Vehicle</h2>
          </div>
          <span className={styles.subtitle}>Register a new vehicle to your fleet</span>
        </div>
      </div>

      <VehicleForm 
        drivers={drivers || []} 
        mode="create" 
      />
    </FleetShell>
  );
}
