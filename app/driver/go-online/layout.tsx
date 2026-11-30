import type { ReactNode } from 'react';
import { requireRole } from '@/lib/auth/session';
import { requireDriverPermission } from '@/lib/permissions';

// Starting a shift is a client page that writes the shift itself (under the
// database's own rules), so the Admin → Permissions → Driver "Shifts → Create"
// switch is checked here, before the page loads.
export default async function GoOnlineLayout({ children }: { children: ReactNode }) {
  const user = await requireRole(['driver', 'admin', 'staff']);
  await requireDriverPermission(user, 'shifts', 'create');
  return children;
}
