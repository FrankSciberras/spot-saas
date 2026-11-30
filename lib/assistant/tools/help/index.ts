// Product help: how to use Rovora, and what changed lately. No fleet data, so
// every role the assistant serves may use them and no module gates them.

import type { AssistantTool } from '../../types';
import { helpGuideTool } from './guide';
import { whatsNewTool } from './whats-new';

export const HELP_TOOLS: AssistantTool[] = [helpGuideTool, whatsNewTool];
