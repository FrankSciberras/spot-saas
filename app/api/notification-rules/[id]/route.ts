import { NextResponse } from 'next/server';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { getSession } from '@/lib/auth/session';
import { permissionDenied } from '@/lib/permissions';

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/notification-rules/[id]
 * Get a single notification rule
 */
export async function GET(request: Request, { params }: RouteParams) {
  const { id } = await params;
  const supabase = await createClient();
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const viewBlocked = await permissionDenied(session, 'notifications', 'view');
  if (viewBlocked) return viewBlocked;

  const { data: rule, error } = await supabase
    .from('notification_rules')
    .select('*')
    .eq('id', id)
    // active-fleet scope (RLS alone merges a multi-fleet user's orgs)
    .eq('organization_id', session.organization_id)
    .single();

  if (error || !rule) {
    return NextResponse.json({ error: 'Rule not found' }, { status: 404 });
  }

  return NextResponse.json({ data: rule });
}

/**
 * PUT /api/notification-rules/[id]
 * Update a notification rule
 */
export async function PUT(request: Request, { params }: RouteParams) {
  const { id } = await params;
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Admins, or staff allowed by Admin → Permissions (Notify → edit). RLS only lets admins
  // write here, so staff use the service role — every query below is scoped to the fleet.
  const denied = await permissionDenied(session, 'notifications', 'edit');
  if (denied) return denied;
  const supabase = session.role === 'admin' ? await createClient() : createAdminClient();

  const body = await request.json();

  const { data: rule, error } = await supabase
    .from('notification_rules')
    .update({
      name: body.name,
      description: body.description,
      trigger_type: body.trigger_type,
      channel: body.channel,
      is_active: body.is_active,
      trigger_config: body.trigger_config,
      title_template: body.title_template,
      body_template: body.body_template,
      target_role: body.target_role,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    // active-fleet scope (RLS alone merges a multi-fleet user's orgs)
    .eq('organization_id', session.organization_id)
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ data: rule });
}

/**
 * DELETE /api/notification-rules/[id]
 * Delete a notification rule
 */
export async function DELETE(request: Request, { params }: RouteParams) {
  const { id } = await params;
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Admins, or staff allowed by Admin → Permissions (Notify → delete). RLS only lets admins
  // write here, so staff use the service role — every query below is scoped to the fleet.
  const denied = await permissionDenied(session, 'notifications', 'delete');
  if (denied) return denied;
  const supabase = session.role === 'admin' ? await createClient() : createAdminClient();

  const { error } = await supabase
    .from('notification_rules')
    .delete()
    .eq('id', id)
    // active-fleet scope (RLS alone merges a multi-fleet user's orgs)
    .eq('organization_id', session.organization_id);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
