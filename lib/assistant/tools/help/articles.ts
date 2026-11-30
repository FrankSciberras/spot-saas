export interface HelpArticle { id: string; title: string; keywords: string[]; href: string; adminOnly?: boolean; module?: string; body: string }
export const HELP_ARTICLES: HelpArticle[] = [];
