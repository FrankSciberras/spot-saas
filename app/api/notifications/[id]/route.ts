import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getSession } from '@/lib/auth/session';
import { removeForViewer } from '@/lib/notifications/reads';

/**
 * DELETE — remove a notification from the caller's own list. Their own
 * driver-addressed notification is deleted; a broadcast (sent to all drivers,
 * all admins, or everyone) is only hidden for them — see lib/notifications/reads.ts.
 */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const supabase = await createClient();

    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Get driver_id if user is a driver in the ACTIVE fleet
    // (active-fleet scope: RLS alone merges a multi-fleet user's orgs)
    const { data: driver } = await supabase
      .from('drivers')
      .select('id')
      .eq('user_id', session.id)
      .eq('organization_id', session.organization_id)
      .maybeSingle();

    const removed = await removeForViewer(supabase, session, driver?.id ?? null, [id]);
    if (!removed) return NextResponse.json({ error: 'Notification not found' }, { status: 404 });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting notification:', error);
    return NextResponse.json({ error: 'Failed to delete notification' }, { status: 500 });
  }
}
