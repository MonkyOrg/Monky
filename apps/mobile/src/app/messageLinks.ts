import { createServerInviteAppLink, normalizeHttpUrl, type ServerInvite } from '@monky/shared';
import { serverInviteFromLink } from '@monky/client-core';
import type { HtmlNode } from './htmlTree';

/** The links of a message that get a card: the invitations to servers and the pages. */
export interface MessageLinks {
  invites: Array<{ link: string; invite: ServerInvite }>;
  pages: string[];
}

function hrefs(nodes: readonly HtmlNode[], into: string[] = []): string[] {
  for (const node of nodes) {
    if (typeof node === 'string') continue;
    if (node.tag === 'a' && node.attrs.href) into.push(node.attrs.href);
    hrefs(node.children, into);
  }
  return into;
}

/** One card per link of the formatted text, however many times it was written; a file already drawn by the message gets none. */
export function messageLinks(nodes: readonly HtmlNode[], attachmentUrls: readonly string[] = []): MessageLinks {
  const invites = new Map<string, { link: string; invite: ServerInvite }>();
  const pages = new Set<string>();
  for (const link of hrefs(nodes)) {
    const invite = serverInviteFromLink(link);
    if (invite) {
      const same = createServerInviteAppLink(invite);
      if (!invites.has(same)) invites.set(same, { link, invite });
      continue;
    }
    const page = normalizeHttpUrl(link);
    if (page && !attachmentUrls.includes(page)) pages.add(page);
  }
  return { invites: [...invites.values()], pages: [...pages] };
}
