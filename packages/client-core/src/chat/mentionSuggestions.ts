import { EVERYONE_MENTION_TOKENS, type UserSummary } from '@monky/shared';
import type { ServerStore } from '../state/ServerStore';

/** An entry of the @-mention suggestions: a member or the channel-wide token (#464). */
export type MentionCandidate =
  | { kind: 'user'; user: UserSummary }
  | { kind: 'everyone'; token: string };

/** The mention being typed: where its "@" sits and the name typed after it so far. */
export interface MentionQuery {
  readonly at: number;
  readonly query: string;
}

const MAX_SUGGESTED_MEMBERS = 8;

/**
 * The mention being typed before the caret (#14), or null. A mention token is an "@" at the start or
 * after whitespace, followed by the nickname typed so far: no spaces, since the full name is inserted on
 * selection, but any other visible character, since nicknames take accents and emoji (#567).
 */
export function mentionQueryAt(text: string, caret: number): MentionQuery | null {
  const before = text.substring(0, caret);
  const match = before.match(/(?:^|\s)@([^\s@]*)$/u);
  return match ? { at: caret - match[1].length - 1, query: match[1] } : null;
}

/**
 * Who to suggest for `query` in a channel: the members who may read it (humans only), names that start
 * with what is typed first, and the channel-wide token leading the list when it matches and the server
 * allows it. Every spelling of that token is accepted on the way in, so suggesting `preferredToken` (the
 * one in the reader's language) is enough when it fits.
 */
export function mentionCandidates(
  server: Pick<ServerStore, 'getMentionableUsers' | 'serverDetails'>, channelId: string, query: string, preferredToken: string,
): MentionCandidate[] {
  const lower = query.toLowerCase();
  const all = server.getMentionableUsers(channelId);
  const startsFirst = (user: UserSummary) => user.nickname.toLowerCase().startsWith(lower) ? 0 : 1;
  const users = (lower ? all.filter(user => user.nickname.toLowerCase().includes(lower)) : all)
    .sort((a, b) => startsFirst(a) - startsFirst(b))
    .slice(0, MAX_SUGGESTED_MEMBERS);
  const matches: MentionCandidate[] = users.map(user => ({ kind: 'user', user }));
  if (server.serverDetails?.allowEveryoneMention !== false) {
    const preferred = (EVERYONE_MENTION_TOKENS as readonly string[]).includes(preferredToken) && preferredToken.startsWith(lower)
      ? preferredToken : undefined;
    const token = preferred ?? EVERYONE_MENTION_TOKENS.find(entry => entry.startsWith(lower));
    if (token) matches.unshift({ kind: 'everyone', token });
  }
  return matches;
}

/** The text with the chosen name in place of what was typed, and where the caret goes after it. */
export function applyMention(text: string, caret: number, mention: MentionQuery, candidate: MentionCandidate): { text: string; caret: number } {
  const before = text.substring(0, mention.at);
  const insert = candidate.kind === 'everyone' ? `@${candidate.token} ` : `@${candidate.user.nickname} `;
  return { text: `${before}${insert}${text.substring(caret)}`, caret: before.length + insert.length };
}
