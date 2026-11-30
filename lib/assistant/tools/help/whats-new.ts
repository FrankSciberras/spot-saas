// whats_new — recent Rovora updates, read from the public changelog
// (components/marketing/changelog/releases.ts). That file is updated with every
// customer-facing change (see AGENTS.md), so the assistant is current the
// moment a release ships — nothing to keep in sync here.

import type { AssistantTool } from '../../types';
import { argInt } from '../args';
import { RELEASES } from '@/components/marketing/changelog/releases';

export const whatsNewTool: AssistantTool = {
  name: 'whats_new',
  status: 'Checking what’s new in Rovora…',
  description:
    'Recent Rovora product updates (newest first): what was added, improved or fixed, with dates. Use for "what\'s new", "what changed", "any updates", or when someone asks whether a feature exists that might be recent.',
  parameters: {
    type: 'object',
    properties: {
      releases: { type: 'integer', description: 'How many recent releases to return (1–8, default 3).' },
    },
    additionalProperties: false,
  },
  roles: ['admin', 'staff'],
  async run(_ctx, args) {
    const n = argInt(args, 'releases', 3, 1, 8);
    return {
      data: {
        releases: RELEASES.slice(0, n).map((r) => ({
          date: r.date,
          title: r.title,
          summary: r.summary,
          changes: r.items.map((i) => ({ kind: i.tag, area: i.area, what: i.text })),
        })),
        full_changelog: 'rovora.eu/changelog',
      },
    };
  },
};
