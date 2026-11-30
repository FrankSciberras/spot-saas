// =============================================================================
// POST /api/auth/email — the email sign-up and password-reset calls from the
// public site (the sign-in page and the website chat).
// =============================================================================
// These used to be called as Server Actions straight from the page. A Server
// Action is addressed by an ID that Next.js regenerates on every build, so a
// sign-up page opened before a deploy (a tab left open, a phone restoring it,
// the service worker's offline copy) still sent the OLD id after it. The new
// server answered "Server action not found", and the visitor saw "An
// unexpected error occurred" on pressing Create account — while Google sign-in,
// which isn't a Server Action, kept working.
//
// A route's URL doesn't change between deploys, so any copy of the page keeps
// working. The work itself is unchanged: each op calls the same function in
// lib/actions/auth-email.ts, with its validation and rate limits.
//
// Called through lib/auth/email-client.ts.
// =============================================================================

import { NextResponse, type NextRequest } from 'next/server';
import {
  chatSignupAction,
  chatVerifyCodeAction,
  requestPasswordResetAction,
  requestSignupCodeAction,
  resendSignupCodeAction,
} from '@/lib/actions/auth-email';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

export async function POST(request: NextRequest) {
  // Same-site pages only. Requiring a JSON body also means another site can't
  // post here without a CORS preflight, which this route never answers.
  if (request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Not allowed.' }, 403);
  if (!request.headers.get('content-type')?.includes('application/json')) {
    return json({ error: 'Expected JSON.' }, 415);
  }

  let body: Record<string, unknown>;
  try {
    const text = await request.text();
    if (text.length > 2000) return json({ error: 'Request too large.' }, 413);
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid request.' }, 400);
  }

  const email = str(body.email, 320);
  const password = str(body.password, 200);

  switch (body.op) {
    case 'signup':
      return json(await requestSignupCodeAction(email, password));
    case 'resend':
      return json(await resendSignupCodeAction(email));
    case 'reset':
      return json(await requestPasswordResetAction(email));
    case 'chat-signup':
      return json(await chatSignupAction(email, password));
    case 'chat-verify':
      return json(
        await chatVerifyCodeAction(email, str(body.code, 20), body.verifyType === 'email' ? 'email' : 'signup'),
      );
    default:
      return json({ error: 'Unknown request.' }, 400);
  }
}
