// Browser side of POST /api/auth/email (see that route for why these aren't
// Server Actions: a page opened before a deploy must keep working after it).

import type { SignupVerifyType } from '@/lib/actions/auth-email';

export interface SignupCodeResult {
  ok: boolean;
  error?: string;
  verifyType?: SignupVerifyType;
  retryAfter?: number;
  alreadyConfirmed?: boolean;
}

export interface ResetResult {
  ok: boolean;
  error?: string;
  retryAfter?: number;
}

export interface ChatSignupResult {
  status?: 'code' | 'signed_in';
  verifyType?: SignupVerifyType;
  error?: string;
}

type Body =
  | { op: 'signup'; email: string; password: string }
  | { op: 'resend'; email: string }
  | { op: 'reset'; email: string }
  | { op: 'chat-signup'; email: string; password: string }
  | { op: 'chat-verify'; email: string; code: string; verifyType: SignupVerifyType };

/** Throws only when the server couldn't be reached or failed — callers show their generic error then. */
async function post<T>(body: Body): Promise<T> {
  const res = await fetch('/api/auth/email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
    body: JSON.stringify(body),
  });
  if (res.status >= 500) throw new Error(`auth email request failed (${res.status})`);
  return (await res.json()) as T;
}

/** Create the (unconfirmed) account and email the 6-digit code. */
export const requestSignupCode = (email: string, password: string) =>
  post<SignupCodeResult>({ op: 'signup', email, password });

/** Email a fresh code to an account that hasn't verified yet. */
export const resendSignupCode = (email: string) => post<SignupCodeResult>({ op: 'resend', email });

/** Email a password-reset link (same answer whether or not the account exists). */
export const requestPasswordReset = (email: string) => post<ResetResult>({ op: 'reset', email });

/** Website chat: create the account (signs straight in when no code is needed). */
export const chatSignup = (email: string, password: string) =>
  post<ChatSignupResult>({ op: 'chat-signup', email, password });

/** Website chat: check the code and sign in (the server sets the session cookie). */
export const chatVerifyCode = (email: string, code: string, verifyType: SignupVerifyType) =>
  post<{ ok: boolean; error?: string }>({ op: 'chat-verify', email, code, verifyType });
