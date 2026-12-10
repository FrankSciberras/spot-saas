'use client';

import { useState, useEffect } from 'react';
import FleetShell from '@/components/fleet/FleetShell';
import FleetPageSkeleton from '@/components/fleet/FleetPageSkeleton';
import FleetIcon from '@/components/fleet/FleetIcon';
import { SessionUser, RolePermission } from '@/lib/types/database';
import { cellRule, rowHasSwitches, type PermissionAction, type PermissionRole } from '@/lib/permissions-config';
import styles from './permissions.module.css';

/** `icon` is a FleetIcon name — the same one the sidebar uses for that page. */
const RESOURCE_INFO: Record<string, { label: string; icon: string; description: string }> = {
  dashboard: { label: 'Dashboard', icon: 'dashboard', description: 'The home page with live stats' },
  drivers: { label: 'Drivers', icon: 'driver', description: 'Add drivers · Edit details and car assignments · Delete = archive or remove' },
  vehicles: { label: 'Vehicles', icon: 'vehicle', description: 'Add vehicles · Edit details and assigned drivers · Delete vehicles' },
  shifts: { label: 'Shifts', icon: 'shift', description: 'Shift history · Edit = correct a shift (times, mileage, notes)' },
  rosters: { label: 'Rosters', icon: 'roster', description: 'Weekly rosters · Edit includes publishing to drivers' },
  services: { label: 'Services', icon: 'wrench', description: 'Service and repair records' },
  damages: { label: 'Damages', icon: 'damage', description: 'Damage reports on each vehicle' },
  notifications: { label: 'Notify', icon: 'bell', description: 'Send notifications to drivers and set up automated rules' },
  reports: { label: 'Reports', icon: 'chart', description: 'View and export reports' },
  settings: { label: 'Settings', icon: 'adjust', description: 'Fleet-wide settings (everyone keeps their own Preferences)' },
};

/** What a row means for drivers (the driver app — always their own records). */
const DRIVER_DESCRIPTIONS: Record<string, string> = {
  dashboard: 'Their home screen in the driver app',
  drivers: 'Their own profile · Edit = phone, address and their own documents',
  vehicles: 'The fleet’s cars in the driver app',
  shifts: 'Their shift history · Create = start a shift',
  rosters: 'Published rosters',
  damages: 'Damage counts on the cars',
  notifications: 'Their own notifications',
};

const ACTION_OF: Record<PermField, PermissionAction> = {
  can_view: 'view',
  can_create: 'create',
  can_edit: 'edit',
  can_delete: 'delete',
};

/** A cell that isn't a switch — fixed for this role, with the reason. */
const lockOf = (role: string, resource: string, field: PermField) =>
  cellRule(role as PermissionRole, resource as RolePermission['resource'], ACTION_OF[field]);

// Reminders share the sidebar's bell with Notifications, so they take the tick
// instead — two identical icons in one list would be unreadable.
RESOURCE_INFO.reminders = {
  label: 'Reminders',
  icon: 'check',
  description: 'View and manage reminders and to-dos',
};

type PermField = 'can_view' | 'can_create' | 'can_edit' | 'can_delete';

const ACTION_INFO: { field: PermField; label: string; icon: string; description: string }[] = [
  { field: 'can_view', label: 'View', icon: 'eye', description: 'Can see the page and data' },
  { field: 'can_create', label: 'Create', icon: 'plus', description: 'Can add new records' },
  { field: 'can_edit', label: 'Edit', icon: 'pencil', description: 'Can modify existing records' },
  { field: 'can_delete', label: 'Delete', icon: 'trash', description: 'Can remove records' },
];

const ROLE_INFO: Record<string, { label: string; color: string; description: string }> = {
  staff: { 
    label: 'Staff', 
    color: '#8b5cf6',
    description: 'Staff members who help manage operations'
  },
  driver: { 
    label: 'Driver', 
    color: '#1a8f5a',
    description: 'Drivers who use the mobile app'
  },
};

export default function PermissionsPage() {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [permissions, setPermissions] = useState<RolePermission[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [activeRole, setActiveRole] = useState<string>('staff');
  const [hasChanges, setHasChanges] = useState(false);

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    try {
      // Fetch current user
      const userRes = await fetch('/api/auth/user');
      const userData = await userRes.json();
      setUser(userData);

      // Fetch permissions
      const permRes = await fetch('/api/permissions');
      if (permRes.ok) {
        const permData = await permRes.json();
        setPermissions(permData);
      }
    } catch (error) {
      console.error('Error fetching data:', error);
      showMessage('error', 'Failed to load permissions');
    } finally {
      setLoading(false);
    }
  };

  const showMessage = (type: 'success' | 'error', text: string) => {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 4000);
  };

  const togglePermission = (permId: string, field: keyof RolePermission) => {
    setPermissions(prev => 
      prev.map(p => {
        if (p.id === permId && !lockOf(p.role, p.resource, field as PermField).why) {
          return { ...p, [field]: !p[field] };
        }
        return p;
      })
    );
    setHasChanges(true);
  };

  const toggleAllForResource = (resource: string, field: keyof RolePermission) => {
    const rolePerms = permissions.filter(p => p.role === activeRole && p.resource === resource);
    const allEnabled = rolePerms.every(p => p[field]);
    
    setPermissions(prev =>
      prev.map(p => {
        if (p.role === activeRole && p.resource === resource) {
          return { ...p, [field]: !allEnabled };
        }
        return p;
      })
    );
    setHasChanges(true);
  };

  const setAllPermissions = (role: string, value: boolean) => {
    // Locked cells keep their fixed value.
    const pick = (p: RolePermission, f: PermField) => (lockOf(p.role, p.resource, f).why ? p[f] : value);
    setPermissions(prev =>
      prev.map(p => {
        if (p.role === role) {
          return {
            ...p,
            can_view: pick(p, 'can_view'),
            can_create: pick(p, 'can_create'),
            can_edit: pick(p, 'can_edit'),
            can_delete: pick(p, 'can_delete'),
          };
        }
        return p;
      })
    );
    setHasChanges(true);
  };

  const savePermissions = async () => {
    setSaving(true);
    try {
      const rolePerms = permissions.filter(p => p.role === activeRole);
      
      const res = await fetch('/api/permissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ permissions: rolePerms }),
      });

      if (res.ok) {
        showMessage('success', `${ROLE_INFO[activeRole].label} permissions saved successfully`);
        setHasChanges(false);
      } else {
        throw new Error('Failed to save');
      }
    } catch (error) {
      console.error('Error saving permissions:', error);
      showMessage('error', 'Failed to save permissions');
    } finally {
      setSaving(false);
    }
  };

  // Rows with nothing to switch for this role (e.g. Reports, or Services for drivers) aren't shown.
  const rolePermissions = permissions.filter(
    p => p.role === activeRole && rowHasSwitches(p.role as PermissionRole, p.resource)
  );

  if (loading || !user) {
    return (
      <FleetShell user={user as SessionUser} title="Permissions">
        <FleetPageSkeleton variant="list" stats={0} />
      </FleetShell>
    );
  }

  return (
    <FleetShell user={user} title="Role Permissions">
      <div className={styles.container}>
        {/* Header */}
        <div className={`${styles.header} header-mobile-row`}>
          <div>
            <div className={styles.breadcrumb}>Admin / Permissions</div>
            <div className={styles.titleRow}>
              <h1 className={styles.title}>Role Permissions</h1>
              {hasChanges && (
                <button
                  className="btn btn-primary"
                  onClick={savePermissions}
                  disabled={saving}
                >
                  {saving ? 'Saving…' : 'Save Changes'}
                </button>
              )}
            </div>
            <p className={styles.subtitle}>Configure what each role can see and do in the system</p>
          </div>
        </div>

        {/* Message */}
        {message && (
          <div className={`${styles.message} ${styles[message.type]}`}>
            {message.text}
          </div>
        )}

        {/* Role Tabs */}
        <div className={styles.roleTabs}>
          {Object.entries(ROLE_INFO).map(([role, info]) => (
            <button
              key={role}
              className={`${styles.roleTab} ${activeRole === role ? styles.active : ''}`}
              onClick={() => setActiveRole(role)}
              style={{ '--role-color': info.color } as React.CSSProperties}
            >
              <span className={styles.roleLabel}>{info.label}</span>
              <span className={styles.roleDescription}>{info.description}</span>
            </button>
          ))}
        </div>

        {/* Quick Actions */}
        <div className={styles.quickActions}>
          <span>Quick actions:</span>
          <button 
            className={styles.quickBtn}
            onClick={() => setAllPermissions(activeRole, true)}
          >
            Enable All
          </button>
          <button 
            className={styles.quickBtn}
            onClick={() => setAllPermissions(activeRole, false)}
          >
            Disable All
          </button>
        </div>

        {/* Permissions Table */}
        <div className={styles.tableWrapper}>
          <table className={styles.permissionsTable}>
            <thead>
              <tr>
                <th className={styles.resourceCol}>Resource</th>
                {ACTION_INFO.map((action) => (
                  <th key={action.field} className={styles.permCol}>
                    <div className={styles.permHeader}>
                      <FleetIcon name={action.icon} size={14} stroke={1.7} />
                      <span>{action.label}</span>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rolePermissions.map(perm => {
                const base = RESOURCE_INFO[perm.resource] || {
                  label: perm.resource,
                  icon: 'doc',
                  description: '',
                };
                const resourceInfo =
                  perm.role === 'driver' && DRIVER_DESCRIPTIONS[perm.resource]
                    ? { ...base, description: DRIVER_DESCRIPTIONS[perm.resource] }
                    : base;

                return (
                  <tr key={perm.id}>
                    <td className={styles.resourceCell}>
                      <div className={styles.resourceInfo}>
                        <span className={styles.resourceIcon}>
                          <FleetIcon name={resourceInfo.icon} size={17} stroke={1.6} />
                        </span>
                        <div>
                          <span className={styles.resourceName}>{resourceInfo.label}</span>
                          <span className={styles.resourceDesc}>{resourceInfo.description}</span>
                        </div>
                      </div>
                    </td>
                    {ACTION_INFO.map((action) => {
                      const lock = lockOf(perm.role, perm.resource, action.field);
                      return (
                        <td key={action.field} className={styles.permCell}>
                          {lock.why ? (
                            <span
                              className={`${styles.locked} ${lock.def ? styles.lockedOn : ''}`}
                              title={lock.why}
                              aria-label={`${action.label} — ${resourceInfo.label}: ${lock.def ? 'always' : 'not available'} (${lock.why})`}
                            >
                              {lock.def ? 'Always' : '—'}
                            </span>
                          ) : (
                            <label className={styles.toggle} title={`${action.label} — ${resourceInfo.label}`}>
                              <input
                                type="checkbox"
                                checked={perm[action.field]}
                                onChange={() => togglePermission(perm.id, action.field)}
                              />
                              <span className={styles.toggleSlider}></span>
                            </label>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Legend */}
        <div className={styles.legend}>
          {ACTION_INFO.map((action) => (
            <div key={action.field} className={styles.legendItem}>
              <span className={styles.legendIcon}>
                <FleetIcon name={action.icon} size={14} stroke={1.7} />
              </span>
              <span>
                <strong>{action.label}</strong> — {action.description}
              </span>
            </div>
          ))}
        </div>

        {/* Note */}
        <div className={styles.note}>
          <strong>Note:</strong> Admins always have full access. These switches apply to Staff (and drivers given
          staff access) and to Drivers, and take effect straight away. Logins, passwords, invites, staff access, billing
          and money pages always stay with admins. Staff can always add and remove driver and vehicle documents. A dash
          (—) means there is nothing to switch on for that role; hover it to see why.
        </div>
      </div>
    </FleetShell>
  );
}
