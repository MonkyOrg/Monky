import { getMessageTexts, type ChatMessage, type MentionMatcher } from '@monky/shared';
import { coreText } from '../i18n/text';

/** How a channel's messages call for attention, after channel → server → global settings are resolved (#153). */
export type ResolvedChatSoundMode = 'all' | 'mentions' | 'none';

/** A server's or a channel's own choice; 'inherit' follows the level above. */
export type ChatSoundMode = 'inherit' | ResolvedChatSoundMode;
export const CHAT_SOUND_MODES: readonly ChatSoundMode[] = ['inherit', 'all', 'mentions', 'none'];

/** The app-wide choice, from its two switches: sounds on, and only for mentions. */
export function globalChatSoundMode(soundEnabled: boolean, mentionsOnly: boolean): ResolvedChatSoundMode {
  if (!soundEnabled) return 'none';
  return mentionsOnly ? 'mentions' : 'all';
}

/** The channel's choice wins, then the server's, then the app's (#153). */
export function resolveChatSoundMode(channel: ChatSoundMode, server: ChatSoundMode, global: ResolvedChatSoundMode): ResolvedChatSoundMode {
  if (channel !== 'inherit') return channel;
  return server !== 'inherit' ? server : global;
}

/** What a server's or a channel's notification menu offers, in the reader's language; 'inherit' first. */
export function chatSoundChoices(level: 'server' | 'channel'): Array<{ mode: ChatSoundMode; label: string }> {
  return [
    { mode: 'inherit', label: coreText(level === 'server' ? 'chatSound.inheritGeneral' : 'chatSound.inheritServer') },
    { mode: 'all', label: coreText('chatSound.all') },
    { mode: 'mentions', label: coreText('chatSound.mentions') },
    { mode: 'none', label: coreText('chatSound.none') },
  ];
}

/** The saved per-server or per-channel choices that are still valid; 'inherit' is the absence of one. */
export function chatSoundModeMap(value: unknown): Record<string, Exclude<ChatSoundMode, 'inherit'>> {
  const result: Record<string, Exclude<ChatSoundMode, 'inherit'>> = {};
  if (!value || typeof value !== 'object') return result;
  for (const [key, mode] of Object.entries(value)) {
    if (mode === 'all' || mode === 'mentions' || mode === 'none') result[key] = mode;
  }
  return result;
}

/**
 * Whether a message names the member, by the rule the server records the mention with (#14):
 * a bot post counts in any of its languages, whatever language the reader shows (#843), so
 * the cue and the @ badge live match the badge after reconnecting. The feed highlight follows
 * the text on screen.
 */
export function mentionsMember(message: ChatMessage, matcher: MentionMatcher, nickname: string): boolean {
  return getMessageTexts(message).some(text => matcher.mentions(text, nickname));
}

/** How a message from someone else calls attention to itself. */
export interface ChatMessageNotice {
  /** The incoming-message cue (#152). */
  sound: boolean;
  /** The unread dot on the channel (#263). */
  unread: boolean;
  /**
   * A mention seen live is read at once on the server, so it is not delivered
   * again as unread on the next connection; one that was not seen keeps the
   * @-badge until the channel is opened (#14).
   */
  mention: 'read' | 'badge' | null;
}

/**
 * The notification settings of the channel (channel → server → global, #153)
 * decide both the cue and the unread dot: 'none' never marks, 'mentions' only
 * marks mentions and 'all' marks everything. A server the user is not looking
 * at gets the dot on the rail instead of a cue, which would have no visible
 * cause (#400).
 */
export function chatMessageNotice(message: {
  soundMode: ResolvedChatSoundMode;
  isMention: boolean;
  /** The message came from the server on screen. */
  foreground: boolean;
  /** Its conversation is on screen right now. */
  viewing: boolean;
}): ChatMessageNotice {
  const notify = message.soundMode === 'all' || (message.soundMode === 'mentions' && message.isMention);
  return {
    sound: notify && message.foreground,
    unread: notify && !message.viewing,
    mention: !message.isMention ? null : message.viewing ? 'read' : 'badge',
  };
}
