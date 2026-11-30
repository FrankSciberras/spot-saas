import { NextResponse } from 'next/server';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { getSession, isAdminOrStaff } from '@/lib/auth/session';
import { permissionDenied } from '@/lib/permissions';

/**
 * GET /api/notification-rules
 * List all notification rules
 */
export async function GET() {
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Admins, or staff allowed by Admin → Permissions (Notify → view). RLS only lets admins
  // write here, so staff use the service role — every query below is scoped to the fleet.
  const denied = await permissionDenied(session, 'notifications', 'view');
  if (denied) return denied;
  const supabase = session.role === 'admin' ? await createClient() : createAdminClient();

  const { data: rules, error } = await supabase
    .from('notification_rules')
    .select('*')
    // active-fleet scope (RLS alone merges a multi-fleet user's orgs)
    .eq('organization_id', session.organization_id)
    .order('trigger_type')
    .order('name');

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ data: rules });
}

/**
 * POST /api/notification-rules
 * Create a new notification rule
 */
export async function POST(request: Request) {
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Admins, or staff allowed by Admin → Permissions (Notify → create). RLS only lets admins
  // write here, so staff use the service role — every query below is scoped to the fleet.
  const denied = await permissionDenied(session, 'notifications', 'create');
  if (denied) return denied;
  const supabase = session.role === 'admin' ? await createClient() : createAdminClient();

  const body = await request.json();

  const { data: rule, error } = await supabase
    .from('notification_rules')
    .insert({
      organization_id: session.organization_id,
      name: body.name,
      description: body.description,
      trigger_type: body.trigger_type,
      channel: body.channel,
      is_active: body.is_active ?? true,
      trigger_config: body.trigger_config || {},
      title_template: body.title_template,
      body_template: body.body_template,
      target_role: body.target_role || 'driver',
      created_by: session.id,
    })
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ data: rule }, { status: 201 });
}
