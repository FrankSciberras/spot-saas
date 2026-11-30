import type { PermissionResource } from '@/lib/types/database';

// Shown on the dashboard (and the driver home) after a page sent someone back
// because their role may not open it (?denied=<area>, from requirePermission).

const AREA_NAME: Partial<Record<PermissionResource, string>> = {
  dashboard: 'the dashboard',
  drivers: 'Drivers',
  vehicles: 'Vehicles',
  shifts: 'Shifts',
  rosters: 'Rosters',
  services: 'Services',
  damages: 'Damages',
  notifications: 'Notify',
  reminders: 'Reminders',
  settings: 'Settings',
};

export function deniedArea(value: string | undefined): string | null {
  return value && value in AREA_NAME ? AREA_NAME[value as PermissionResource]! : null;
}

export default function AccessDeniedNotice({ area, driver = false }: { area: string; driver?: boolean }) {
  return (
    <div className="alert alert-info" role="status" style={{ marginBottom: 16 }}>
      {driver
        ? `Your fleet hasn’t switched on ${area} for drivers. Ask your fleet manager if you need it.`
        : `Your role doesn’t have access to ${area} in this fleet. A fleet admin can change that in Admin → Permissions.`}
    </div>
  );
}
