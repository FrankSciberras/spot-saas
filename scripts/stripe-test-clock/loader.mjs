// =============================================================================
// Module resolve hook for the Stripe test-clock script
// =============================================================================
// Lets the app's billing code (lib/billing/*.ts) run in plain Node:
//   - '@/…' resolves to the repo root, and extensionless imports find the .ts
//     file, the way Next's bundler does;
//   - the database, the plan list, email, the site URL and the billing history
//     are swapped for the stand-ins in ./stubs, so nothing touches Supabase or
//     sends mail.
// Stripe itself is real — the script only runs with a TEST-mode key.
// =============================================================================

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

const STUBS = {
  '@/lib/supabase/server': 'database.mjs',
  '@/lib/email': 'email.mjs',
  '@/lib/email/renewal': 'email-renewal.mjs',
  '@/lib/urls': 'urls.mjs',
  './plans-data': 'plans-data.mjs',
  './billing-events': 'billing-events.mjs',
};

export async function resolve(specifier, context, next) {
  const stub = STUBS[specifier];
  if (stub) return { url: pathToFileURL(path.join(HERE, 'stubs', stub)).href, shortCircuit: true };

  let target = null;
  if (specifier.startsWith('@/')) {
    target = path.join(ROOT, specifier.slice(2));
  } else if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
    target = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
  }
  if (target && !path.extname(target)) {
    if (existsSync(`${target}.ts`)) return { url: pathToFileURL(`${target}.ts`).href, shortCircuit: true };
    const index = path.join(target, 'index.ts');
    if (existsSync(index)) return { url: pathToFileURL(index).href, shortCircuit: true };
  }
  if (target) return next(pathToFileURL(target).href, context);
  return next(specifier, context);
}
