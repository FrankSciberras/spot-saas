import type { ReactNode } from 'react';
import { requireRole } from '@/lib/auth/session';

// The Permissions page is a client page; its data API is admin-only, and so
// is the page itself (staff used to be able to open an empty table).
export default async function PermissionsLayout({ children }: { children: ReactNode }) {
  await requireRole(['admin']);
  return children;
}
