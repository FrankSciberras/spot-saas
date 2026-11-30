import type { PermissionResource } from '@/lib/types/database';

// Shown on the dashboard (and the driver home) after a page sent someone back
// because their role may not do that there (?denied=<area>[.<action>], from
// requirePermission / requireDriverPermission).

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

const ACTION_TEXT: Record<string, string> = {
  create: 'add new records in',
  edit: 'make changes in',
  delete: 'delete records in',
};

export interface DeniedInfo {
  area: string;
  /** Undefined = opening the area at all. */
  action?: string;
}

export function deniedArea(value: string | undefined): DeniedInfo | null {
  if (!value) return null;
  const [resource, action] = value.split('.');
  const area = AREA_NAME[resource as PermissionResource];
  if (!area) return null;
  return { area, action: action && ACTION_TEXT[action] ? action : undefined };
}

export default function AccessDeniedNotice({ denied, driver = false }: { denied: DeniedInfo; driver?: boolean }) {
  const what = denied.action ? `${ACTION_TEXT[denied.action]} ${denied.area}` : null;
  return (
    <div className="alert alert-info" role="status" style={{ marginBottom: 16 }}>
      {driver
        ? what
          ? `Your fleet hasn’t let drivers ${what === `add new records in Shifts` ? 'start shifts in the app' : what}. Ask your fleet manager if you need it.`
          : `Your fleet hasn’t switched on ${denied.area} for drivers. Ask your fleet manager if you need it.`
        : what
          ? `Your role can’t ${what} in this fleet. A fleet admin can change that in Admin → Permissions.`
          : `Your role doesn’t have access to ${denied.area} in this fleet. A fleet admin can change that in Admin → Permissions.`}
    </div>
  );
}
