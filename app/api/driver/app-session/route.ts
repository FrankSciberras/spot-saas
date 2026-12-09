import { NextResponse } from 'next/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/server';

// =============================================================================
// POST /api/driver/app-session — a sign-in of the Rovora Driver app's own
// =============================================================================
// The app is the driver portal in a WebView plus a native part that sends
// location in the background. Until app 1.0.5 the native part borrowed the
// portal's sign-in (same tokens). Both halves then refreshed that one sign-in
// on their own: the phone refreshes it in the background during a shift, so
// when the driver next opened the app the portal's copy was already used up,
// Supabase treated the reuse as a stolen token and signed the driver out
// everywhere — and signing out stopped location sharing mid-shift.
//
// The app now asks here, once, for a separate sign-in of its own (same user,
// its own refresh chain), so the two never trip over each other.
//
// Auth: `Authorization: Bearer <the portal's access token>` (handed to the app
// by components/driver/NativeBridge). Drivers only. Nothing is emailed:
// generateLink just returns a one-time token, which is used straight away.
// =============================================================================

const WINDOW_MS = 60 * 60_000;
const MAX_PER_WINDOW = 6;
const recent = new Map<string, number[]>();

function allow(userId: string): boolean {
  const now = Date.now();
  const hits = (recent.get(userId) ?? []).filter((t) => now - t < WINDOW_MS);
  if (hits.length >= MAX_PER_WINDOW) {
    recent.set(userId, hits);
    return false;
  }
  hits.push(now);
  recent.set(userId, hits);
  return true;
}

export async function POST(request: Request) {
  const token = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const admin = createAdminClient();
  // Also fails for a token whose sign-in was ended (signed out / revoked).
  const { data: { user }, error: userError } = await admin.auth.getUser(token);
  if (userError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!user.email) return NextResponse.json({ error: 'no_email' }, { status: 409 });

  // Only for current (not archived) drivers — the app has no other use for it.
  const { count } = await admin
    .from('drivers')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', user.id)
    .is('archived_at', null);
  if (!count) return NextResponse.json({ error: 'not_a_driver' }, { status: 403 });

  if (!allow(user.id)) return NextResponse.json({ error: 'rate_limited' }, { status: 429 });

  const { data: link, error: linkError } = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email: user.email,
  });
  const hash = link?.properties?.hashed_token;
  if (linkError || !hash) {
    console.error('app-session: generateLink failed', linkError);
    return NextResponse.json({ error: 'unavailable' }, { status: 503 });
  }

  const anon = createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  let { data, error } = await anon.auth.verifyOtp({ token_hash: hash, type: 'magiclink' });
  if (error || !data.session) ({ data, error } = await anon.auth.verifyOtp({ token_hash: hash, type: 'email' }));
  const session = data.session;
  if (error || !session || session.user.id !== user.id) {
    console.error('app-session: verifyOtp failed', error);
    return NextResponse.json({ error: 'unavailable' }, { status: 503 });
  }

  return NextResponse.json(
    { access_token: session.access_token, refresh_token: session.refresh_token, user_id: user.id },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
