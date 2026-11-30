import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Is this driver record a plain driver — not someone who is also an admin or
 * staff member of the fleet, or a driver with staff access? Staff who may
 * delete drivers (Admin → Permissions) can only archive or remove plain
 * drivers; anyone with more access needs an admin. Records with no login are
 * plain drivers.
 */
export async function isPlainDriver(admin: SupabaseClient, organizationId: string, driverId: string): Promise<boolean> {
  const { data: driver } = await admin
    .from('drivers')
    .select('user_id')
    .eq('id', driverId)
    .eq('organization_id', organizationId)
    .maybeSingle();
  const userId = (driver as { user_id: string | null } | null)?.user_id;
  if (!userId) return true;
  const [{ data: membership }, { data: profile }] = await Promise.all([
    admin.from('memberships').select('role').eq('organization_id', organizationId).eq('user_id', userId).maybeSingle(),
    admin.from('users').select('also_staff').eq('id', userId).maybeSingle(),
  ]);
  const role = (membership as { role?: string } | null)?.role;
  if (role && role !== 'driver') return false;
  return !(profile as { also_staff?: boolean } | null)?.also_staff;
}

export const NOT_PLAIN_DRIVER =
  'This driver is also an admin or has staff access, so only a fleet admin can archive or remove them.';
