// help_guide — "how do I…?" answers about using Rovora itself, from the in-app
// help articles in ./articles.ts (exact page and button names), so Rovora AI
// can help with the product, not only with the fleet's data.

import type { AssistantContext, AssistantTool, Source } from '../../types';
import { argString } from '../args';
import { FLEET_MODULES } from '@/lib/modules/catalog';
import { SUPPORT_EMAIL } from '@/lib/marketing/rovora-knowledge';
import { HELP_ARTICLES, type HelpArticle } from './articles';

const STOP = new Set(
  'a an and are as at be can do does for from how i in is it me my of on or the to what where which who why will with you your'.split(' '),
);

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w));

/** Lower-case, punctuation to spaces, padded — so phrases match as whole words ("car" ≠ "cards"). */
const norm = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;

/** Crude but predictable relevance: keyword phrases first, then title words, then body words. */
function score(article: HelpArticle, query: string, queryWords: Set<string>): number {
  const q = norm(query);
  let total = 0;
  for (const k of article.keywords) {
    const kw = k.toLowerCase();
    if (q.includes(norm(kw))) total += kw.includes(' ') ? 4 : 3;
    else if (kw.split(' ').every((w) => queryWords.has(w))) total += 2;
  }
  for (const w of words(article.title)) if (queryWords.has(w)) total += 1.5;
  let body = 0;
  for (const w of new Set(words(article.body))) if (queryWords.has(w)) body += 0.3;
  return total + Math.min(body, 2);
}

function moduleName(key: string): string {
  return FLEET_MODULES.find((m) => m.key === key)?.name ?? key;
}

/**
 * Modules that switch themselves on when the fleet connects the account
 * (lib/modules/catalog: Bolt, GPS trackers) — "turn it on in Integrations" would
 * be wrong advice for these.
 */
export const CONNECT_TO_TURN_ON = new Set(['bolt', 'gps']);

/** What the model needs to know about one article for THIS person and fleet. */
function present(article: HelpArticle, ctx: AssistantContext) {
  const notes: string[] = [];
  if (!ctx.isAdmin) {
    // The fleet's own switch decides, when the article has one (Admin → Permissions).
    const p = article.perm ? ctx.perms?.[article.perm[0]] : undefined;
    const field = article.perm ? (`can_${article.perm[1]}` as const) : undefined;
    if (p && field) {
      if (!p[field]) notes.push('This person’s role can’t do this in their fleet — a fleet admin can allow it in Admin → Permissions.');
    } else if (article.adminOnly) {
      notes.push('Only fleet admins can do this — this person should ask their fleet admin.');
    }
  }
  if (article.module && !ctx.modules.has(article.module)) {
    notes.push(
      CONNECT_TO_TURN_ON.has(article.module)
        ? `${moduleName(article.module)} isn't connected for this fleet yet, so this shows once it is (connecting is how the import starts — see "Import drivers and cars from Bolt" / "Connect GPS trackers").`
        : `Part of ${moduleName(article.module)}, which is switched off for this fleet — an admin can turn it on in Integrations.`,
    );
  }
  return { title: article.title, how: article.body, page: article.href, ...(notes.length ? { note: notes.join(' ') } : {}) };
}

export const helpGuideTool: AssistantTool = {
  name: 'help_guide',
  status: 'Checking the Rovora guide…',
  description:
    'How to use Rovora itself: where things are and step-by-step how to do something in the dashboard or the driver app (add a driver or car, import from Bolt, set up driver pay, run settlements, rosters, documents, billing and plans, settings, theme, staff and permissions, integrations, the tour, support…). Use for any "how do I / where is / can I / what does … do" question about the product. Returns the matching help articles with exact page and button names.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'What the person wants to do or find, in a few words, e.g. "import drivers from Bolt" or "change to dark mode".' },
    },
    required: ['query'],
    additionalProperties: false,
  },
  roles: ['admin', 'staff'],
  async run(ctx, args) {
    const query = argString(args, 'query', 200) ?? '';
    const qWords = new Set(words(query));
    const scored = HELP_ARTICLES.map((a) => ({ a, s: score(a, query, qWords) })).sort((x, y) => y.s - x.s);
    // The best match, plus others only when they're nearly as relevant — loose
    // extras pull the answer (and its links) off topic.
    const top = scored[0]?.s ?? 0;
    const ranked = scored.filter((r) => r.s >= 2 && r.s >= top * 0.6).slice(0, 3);

    if (!ranked.length) {
      return {
        data: {
          no_match: true,
          note: `Nothing in the Rovora guide matches. Don't describe pages or buttons you aren't sure exist — say so, and offer support at ${SUPPORT_EMAIL}.`,
          topics_covered: HELP_ARTICLES.map((a) => a.title),
        },
      };
    }

    const sources: Source[] = ranked
      .filter((r) => r.a.href.startsWith('/fleet'))
      .map((r) => ({ label: r.a.title, href: r.a.href }));
    return {
      data: { articles: ranked.map((r) => present(r.a, ctx)), support: SUPPORT_EMAIL },
      sources,
    };
  },
};
