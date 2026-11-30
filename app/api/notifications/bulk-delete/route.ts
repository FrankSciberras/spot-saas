import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getSession } from '@/lib/auth/session';
import { removeForViewer } from '@/lib/notifications/reads';

/**
 * POST — remove several notifications from the caller's own list. Their own
 * driver-addressed notifications are deleted; broadcasts are only hidden for
 * them — see lib/notifications/reads.ts.
 */
export async function POST(request: Request) {
  try {
    const supabase = await createClient();

    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { ids } = await request.json();

    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json({ error: 'No notification IDs provided' }, { status: 400 });
    }
    const cleanIds = ids.filter((v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v));

    // Get driver_id if user is a driver in the ACTIVE fleet
    // (active-fleet scope: RLS alone merges a multi-fleet user's orgs)
    const { data: driver } = await supabase
      .from('drivers')
      .select('id')
      .eq('user_id', session.id)
      .eq('organization_id', session.organization_id)
      .maybeSingle();

    const removed = await removeForViewer(supabase, session, driver?.id ?? null, cleanIds);
    return NextResponse.json({ success: true, deleted: removed });
  } catch (error) {
    console.error('Error bulk deleting notifications:', error);
    return NextResponse.json({ error: 'Failed to delete notifications' }, { status: 500 });
  }
}
