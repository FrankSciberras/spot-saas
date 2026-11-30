'use server';

// =============================================================================
// RUN NOTIFICATION RULES NOW (fleet admin, own org)
// =============================================================================
// Lets a fleet admin evaluate their own org's active rules on demand — useful to
// test rule config without waiting for the scheduled sweep. Scoped to the
// caller's active organization; the cross-org sweep is the cron endpoint.
// =============================================================================

import { getSession } from '@/lib/auth/session';
import { evaluateNotificationRules, type EngineReport } from '@/lib/notifications/engine';
import { can } from '@/lib/permissions';

export async function runRulesNowAction(): Promise<{ error?: string; report?: EngineReport }> {
  const session = await getSession();
  if (!session) return { error: 'Not signed in.' };
  // Running the rules sends notifications: admins, or staff allowed to send (Admin → Permissions).
  if (!(await can(session, 'notifications', 'create'))) return { error: 'Your role can’t send notifications in this fleet.' };

  const report = await evaluateNotificationRules({ orgId: session.organization_id });
  return { report };
}
