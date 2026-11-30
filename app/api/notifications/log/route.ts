import { NextResponse } from 'next/server';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { getSession } from '@/lib/auth/session';
import { permissionDenied } from '@/lib/permissions';

/**
 * GET /api/notifications/log
 * Get notification history/log
 */
export async function GET(request: Request) {
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Admins, or staff allowed by Admin → Permissions (Notify → view). RLS only lets admins
  // write here, so staff use the service role — every query below is scoped to the fleet.
  const denied = await permissionDenied(session, 'notifications', 'view');
  if (denied) return denied;
  const supabase = session.role === 'admin' ? await createClient() : createAdminClient();

  const { searchParams } = new URL(request.url);
  const limit = parseInt(searchParams.get('limit') || '50');

  const { data: logs, error } = await supabase
    .from('notification_log')
    .select(`
      *,
      notification_rules:rule_id (name, trigger_type)
    `)
    // active-fleet scope (RLS alone merges a multi-fleet user's orgs)
    .eq('organization_id', session.organization_id)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ data: logs });
}
