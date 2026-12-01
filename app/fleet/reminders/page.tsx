import { Suspense } from 'react';
import { requireRole } from '@/lib/auth/session';
import { requireModule } from '@/lib/modules/guard';
import { createAdminClient } from '@/lib/supabase/server';
import FleetShell from '@/components/fleet/FleetShell';
import FleetPageSkeleton from '@/components/fleet/FleetPageSkeleton';
import RemindersManager from '@/components/admin/RemindersManager';
import { getResourcePermissionsForUser, requirePermission } from '@/lib/permissions';

type FleetUser = Awaited<ReturnType<typeof requireRole>>;
type ReminderPerms = Awaited<ReturnType<typeof getResourcePermissionsForUser>>;

export default async function RemindersPage() {
  const user = await requireRole(['admin', 'staff']);
  await requireModule(user.organization_id, 'reminders');
  // Same guard as every other area: home, with a note saying why.
  await requirePermission(user, 'reminders', 'view');
  const permissions = await getResourcePermissionsForUser(user, 'reminders');

  return (
    <FleetShell user={user} title="Reminders">
      <Suspense fallback={<FleetPageSkeleton variant="list" stats={0} />}>
        <RemindersContent user={user} permissions={permissions} />
      </Suspense>
    </FleetShell>
  );
}

async function RemindersContent({ user, permissions }: { user: FleetUser; permissions: ReminderPerms }) {
  // The admin client bypasses RLS, so EVERY query below must be pinned to the
  // caller's active fleet — without the organization_id filter this page used
  // to list every fleet's reminders (and every fleet's staff directory).
  const supabase = createAdminClient();
  const isAdmin = user.role === 'admin';

  let remindersQuery = supabase
    .from('reminders')
    .select(`
      *,
      creator:created_by (full_name, email),
      assignee:assigned_to (full_name, email)
    `)
    .eq('organization_id', user.organization_id)
    .order('due_date', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: false });

  if (!isAdmin) {
    remindersQuery = remindersQuery.or(`created_by.eq.${user.id},assigned_to.eq.${user.id}`);
  }

  const { data: reminders } = await remindersQuery;

  // Assignable users = admins/staff of THIS fleet only. Membership role (not the
  // deprecated global users.role) decides who counts as staff in this fleet.
  const shouldLoadAssignableUsers = permissions.can_create || permissions.can_edit;
  const { data: staffMemberships } = shouldLoadAssignableUsers
    ? await supabase
        .from('memberships')
        .select('user_id')
        .eq('organization_id', user.organization_id)
        .or('role.eq.admin,role.eq.staff,also_staff.eq.true')
    : { data: [] as { user_id: string }[] };
  const memberIds = (staffMemberships || []).map((m) => m.user_id);

  const { data: users } = memberIds.length > 0
    ? await supabase
        .from('users')
        .select('id, full_name, email, role, also_staff')
        .in('id', memberIds)
        .order('full_name')
    : { data: [] };

  return (
    <RemindersManager
      initialReminders={reminders || []}
      users={users || []}
      isAdmin={isAdmin}
      permissions={permissions}
    />
  );
}
