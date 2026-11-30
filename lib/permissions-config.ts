import type { PermissionResource, RolePermission } from '@/lib/types/database';

// =============================================================================
// ROLE PERMISSIONS — the rules for every cell of Admin → Permissions
// =============================================================================
// Shared by the server (lib/permissions.ts) and the Permissions page.
//
// Each role × area × action cell is either
//   • a switch — `def` is the access everyone had before the matrix was
//     enforced (30 Nov 2026), so a fleet sees no change until an admin edits
//     it; or
//   • locked — the action doesn't exist for that role, or stays with admins.
//     `def` is then the fixed value, and `why` is shown on the page.
// Whatever is stored in role_permissions for a locked cell is ignored.
// =============================================================================

export type PermissionAction = 'view' | 'create' | 'edit' | 'delete';

export type ResourcePermissions = Pick<
  RolePermission,
  'can_view' | 'can_create' | 'can_edit' | 'can_delete'
>;

export type PermissionRole = RolePermission['role'];

export const ALL_PERMISSION_RESOURCES: PermissionResource[] = [
  'dashboard',
  'drivers',
  'vehicles',
  'shifts',
  'rosters',
  'services',
  'damages',
  'notifications',
  'reports',
  'reminders',
  'settings',
];

export const ALL_PERMISSION_ROLES: PermissionRole[] = ['staff', 'driver'];

export const ALL_PERMISSION_ACTIONS: PermissionAction[] = ['view', 'create', 'edit', 'delete'];

/**
 * org_settings key recording that this fleet saved its matrix on the current
 * Permissions page (value: MATRIX_VERSION). See lib/permissions.ts for why
 * older rows aren't enforced outside LEGACY_ENFORCED_RESOURCES.
 */
export const MATRIX_VERSION_KEY = 'permissions.matrix_version';
export const MATRIX_VERSION = 2;

/** Areas whose saved rows were already enforced before matrix version 2. */
export const LEGACY_ENFORCED_RESOURCES: ReadonlySet<string> = new Set(['reminders']);

/** One cell. `why` set ⇒ locked (not a switch). */
export interface CellRule {
  def: boolean;
  why?: string;
}

const on = (): CellRule => ({ def: true });
const off = (): CellRule => ({ def: false });
const lockedOn = (why: string): CellRule => ({ def: true, why });
const lockedOff = (why: string): CellRule => ({ def: false, why });

type AreaRules = Record<PermissionAction, CellRule>;

const NA = 'Not something this role does';
const NOTHING_YET = 'Nothing in Rovora to control yet';

const all = (rule: CellRule): AreaRules => ({ view: rule, create: rule, edit: rule, delete: rule });

/** Staff (and drivers with staff access) in the fleet dashboard. */
const STAFF: Record<PermissionResource, AreaRules> = {
  dashboard: { view: on(), create: lockedOff(NA), edit: lockedOff(NA), delete: lockedOff(NA) },
  // Edit = driver details and car assignments; Delete = archive and remove.
  // Logins, passwords, invites and staff access always stay with admins.
  drivers: { view: on(), create: off(), edit: off(), delete: off() },
  vehicles: { view: on(), create: off(), edit: off(), delete: off() },
  // Shifts are started by drivers; there is no deleting a shift.
  shifts: { view: on(), create: lockedOff('Drivers start shifts in the driver app'), edit: on(), delete: lockedOff(NOTHING_YET) },
  // Edit includes publishing. Rosters can't be deleted in the app yet.
  rosters: { view: on(), create: on(), edit: on(), delete: lockedOff(NOTHING_YET) },
  services: { view: on(), create: on(), edit: off(), delete: off() },
  damages: { view: on(), create: on(), edit: on(), delete: off() },
  // The Notify page: send notifications and set up automated rules.
  // Everyone always gets their own notifications.
  notifications: { view: off(), create: off(), edit: off(), delete: off() },
  reports: all(lockedOff(NOTHING_YET)),
  reminders: { view: on(), create: on(), edit: on(), delete: on() },
  // Fleet-wide settings (Preferences are always each person's own).
  settings: { view: off(), create: lockedOff(NA), edit: off(), delete: lockedOff(NA) },
};

/** Plain drivers in the driver app — always about their own records. */
const DRIVER: Record<PermissionResource, AreaRules> = {
  dashboard: { view: on(), create: lockedOff(NA), edit: lockedOff(NA), delete: lockedOff(NA) },
  // Their own profile: Edit = phone, address and their own documents.
  drivers: { view: lockedOn('Drivers can always see their own profile'), create: lockedOff(NA), edit: on(), delete: lockedOff(NA) },
  vehicles: { view: on(), create: lockedOff(NA), edit: lockedOff(NA), delete: lockedOff(NA) },
  // Create = start a shift. Ending one they've started is always allowed.
  shifts: { view: on(), create: on(), edit: lockedOn('Drivers can always end their own shift'), delete: lockedOff(NA) },
  rosters: { view: on(), create: lockedOff(NA), edit: lockedOff(NA), delete: lockedOff(NA) },
  services: all(lockedOff(NA)),
  // View = damage counts on their vehicles.
  damages: { view: on(), create: lockedOff(NA), edit: lockedOff(NA), delete: lockedOff(NA) },
  notifications: {
    view: lockedOn('Drivers always get their own notifications'),
    create: lockedOff(NA),
    edit: lockedOff(NA),
    delete: lockedOff(NA),
  },
  reports: all(lockedOff(NOTHING_YET)),
  reminders: all(lockedOff(NA)),
  settings: all(lockedOff(NA)),
};

const RULES: Record<PermissionRole, Record<PermissionResource, AreaRules>> = { staff: STAFF, driver: DRIVER };

export function cellRule(role: PermissionRole, resource: PermissionResource, action: PermissionAction): CellRule {
  return RULES[role][resource][action];
}

/** Does any cell in this row do anything for this role? (Rows that don't are hidden on the page.) */
export function rowHasSwitches(role: PermissionRole, resource: PermissionResource): boolean {
  return ALL_PERMISSION_ACTIONS.some((a) => !RULES[role][resource][a].why);
}

const FIELD: Record<PermissionAction, keyof ResourcePermissions> = {
  view: 'can_view',
  create: 'can_create',
  edit: 'can_edit',
  delete: 'can_delete',
};

/** Today's access for a role — what applies until a fleet changes it. */
export function getDefaultResourcePermissions(role: PermissionRole, resource: PermissionResource): ResourcePermissions {
  const r = RULES[role][resource];
  return { can_view: r.view.def, can_create: r.create.def, can_edit: r.edit.def, can_delete: r.delete.def };
}

/** Stored values, with every locked cell forced to its fixed value. */
export function applyLocks(
  role: PermissionRole,
  resource: PermissionResource,
  stored: ResourcePermissions,
): ResourcePermissions {
  const out = { ...stored };
  for (const a of ALL_PERMISSION_ACTIONS) {
    const rule = RULES[role][resource][a];
    if (rule.why) out[FIELD[a]] = rule.def;
  }
  return out;
}

export function getFullResourcePermissions(): ResourcePermissions {
  return { can_view: true, can_create: true, can_edit: true, can_delete: true };
}

export function hasResourcePermission(permissions: ResourcePermissions, action: PermissionAction): boolean {
  return !!permissions[FIELD[action]];
}
