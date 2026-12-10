import { Suspense } from 'react';
import { requireRole } from '@/lib/auth/session';
import { requireModule } from '@/lib/modules/guard';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { attachReadState } from '@/lib/notifications/reads';
import FleetShell from '@/components/fleet/FleetShell';
import FleetPageSkeleton from '@/components/fleet/FleetPageSkeleton';
import NotificationManager from '@/components/admin/NotificationManager';
import RunRulesButton from './RunRulesButton';
import styles from './notifications.module.css';
import { can, requirePermission } from '@/lib/permissions';

export default async function NotificationsPage() {
  // Admins, or staff whose fleet opened Notify to them (Admin → Permissions).
  const user = await requireRole(['admin', 'staff']);
  await requireModule(user.organization_id, 'reminders');
  await requirePermission(user, 'notifications', 'view');
  const [canCreate, canEdit, canDelete] = await Promise.all([
    can(user, 'notifications', 'create'),
    can(user, 'notifications', 'edit'),
    can(user, 'notifications', 'delete'),
  ]);
  return (
    <FleetShell user={user} title="Notifications">
      <Suspense fallback={<FleetPageSkeleton variant="list" />}>
        <NotificationsContent
          orgId={user.organization_id}
          userId={user.id}
          isAdmin={user.role === 'admin'}
          perms={{ canCreate, canEdit, canDelete }}
        />
      </Suspense>
    </FleetShell>
  );
}

async function NotificationsContent({
  orgId,
  userId,
  isAdmin,
  perms,
}: {
  orgId: string;
  userId: string;
  isAdmin: boolean;
  perms: { canCreate: boolean; canEdit: boolean; canDelete: boolean };
}) {
  // RLS shows these tables to admins; staff let in by Admin → Permissions read
  // them with the service role. Every query below is scoped to the fleet.
  const supabase = isAdmin ? await createClient() : createAdminClient();

  // Get notification rules
  const { data: rules } = await supabase
    .from('notification_rules')
    .select('*')
    .eq('organization_id', orgId)
    .order('trigger_type')
    .order('name');

  // Get recent notification logs from notification_log table
  const { data: logEntries } = await supabase
    .from('notification_log')
    .select('*')
    .eq('organization_id', orgId)
    .order('created_at', { ascending: false })
    .limit(20);

  // Also get recent notifications from notifications table (actual sent notifications)
  const { data: recentRows } = await supabase
    .from('notifications')
    .select('id, driver_id, title, body, type, created_at, read_at, action_url')
    .eq('organization_id', orgId)
    .order('created_at', { ascending: false })
    .limit(30);

  // "Read" here means read by THIS admin: broadcasts keep per-user read state
  // (notification_reads), so the shared read_at column is not the truth for them.
  const recentNotifications = await attachReadState(supabase, userId, recentRows || []);

  // Combine both sources for history, converting notifications to log format
  const notificationLogs = (recentNotifications || []).map(n => ({
    id: n.id,
    channel: 'app',
    title: n.title,
    body: n.body,
    status: n.read_at ? 'read' : 'sent',
    created_at: n.created_at,
    metadata: { type: n.type, action_url: n.action_url },
  }));

  // Merge and sort by date, remove duplicates by title+date
  const allLogs = [...(logEntries || []), ...notificationLogs]
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, 30);

  const logs = allLogs;

  // Get drivers for recipient selection
  const { data: drivers } = await supabase
    .from('drivers')
    .select('id, full_name, status')
    .eq('organization_id', orgId)
    .eq('status', 'active')
    .order('full_name');

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div className={styles.headerLeft}>
          <h2>Notification Management</h2>
          <p className={styles.subtitle}>
            Manage automated notifications and send custom messages
          </p>
        </div>
        {perms.canCreate && <RunRulesButton />}
      </div>

      <NotificationManager
        initialRules={rules || []}
        initialLogs={logs || []}
        drivers={drivers || []}
        canCreate={perms.canCreate}
        canEdit={perms.canEdit}
        canDelete={perms.canDelete}
      />
    </div>
  );
}
