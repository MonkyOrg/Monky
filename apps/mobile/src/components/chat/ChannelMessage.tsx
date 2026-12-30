import { memo, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  getMessageText, messageBlocksContent, type AttachmentMeta, type BotSelectorPublic, type ChatMessage, type MentionMatcher, type MessageForward, type MessageReply,
  type NativePoll,
} from '@monky/shared';
import {
  extractStickerIds, formatCommandContext, replyPreviewText, resolveAttachmentUrl, resolveImageUrl, stripStickerTokens, type NativePollVoterProfile, type OutgoingMessage,
} from '@monky/client-core';
import { getLanguage, t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { ImageCarousel } from '../ImageCarousel';
import { Markdown, MessageCodeBlock } from '../Markdown';
import type { MediaItem } from '../MediaViewer';
import { Avatar, Icon } from '../ui';
import { Attachments, Stickers, mediaAspectRatio } from './Attachments';
import { ConcealCollapse, ConcealCover, type ConcealedContent } from './MessageConceal';
import { PollCard } from './PollCard';

export interface ReactionView {
  emoji: string;
  count: number;
  mine: boolean;
  names: string[];
}

export function formatTime(value: number): string {
  return new Date(value).toLocaleTimeString(getLanguage(), { hour: '2-digit', minute: '2-digit' });
}

export function formatDateTime(value: number): string {
  return `${new Date(value).toLocaleDateString(getLanguage())} ${formatTime(value)}`;
}

function concealedContent(m: ChatMessage, text: string, stickers: readonly AttachmentMeta[], attachments: readonly AttachmentMeta[],
  baseUrl: string): ConcealedContent {
  const media = attachments.filter(({ kind, url }) => !!url && (kind === 'image' || kind === 'video'));
  return {
    text: m.poll ? '' : m.blocks?.length ? messageBlocksContent(m.blocks.filter(block => block.type !== 'reply')) : text,
    media: [
      ...media.map(attachment => ({ key: attachment.id, kind: attachment.kind === 'video' ? 'video' as const : 'image' as const,
        uri: resolveAttachmentUrl(attachment.url, baseUrl) || undefined, aspectRatio: mediaAspectRatio(attachment) })),
      ...stickers.filter(({ url }) => !!url).map(sticker => ({ key: sticker.id, kind: 'sticker' as const,
        uri: resolveAttachmentUrl(sticker.url, baseUrl) || undefined, aspectRatio: 1 })),
    ],
    cards: attachments.length - media.length + (m.poll ? 1 : 0) + (m.botComponents?.length ?? 0),
  };
}

/** "Forwarded from #channel · Server" above a forwarded message: where it came from and when, never who wrote it. */
export function ForwardedBadge({ forwarded }: { forwarded: MessageForward }) {
  return (
    <View style={styles.forwarded}>
      <Icon name="forward" size={14} color={colors.textMuted} />
      <Text style={styles.forwardedText} numberOfLines={1}>
        {forwarded.source ? t('chat.forwardedFrom', { source: forwarded.source }) : t('chat.forwarded')}
        {forwarded.createdAt !== null ? ` · ${formatDateTime(forwarded.createdAt)}` : ''}
      </Text>
    </View>
  );
}

/** The quoted original above a reply; a tap goes to it when it is still there. */
export function ReplyQuote({ reply, onPress }: { reply: MessageReply; onPress?: () => void }) {
  const preview = replyPreviewText(reply, getLanguage());
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${t('chat.jumpToMessage')}: ${reply.deleted ? preview : `${reply.userNickname}, ${preview}`}`}
      disabled={reply.deleted || !onPress} onPress={onPress} style={({ pressed }) => [styles.quote, pressed && styles.quotePressed]}>
      {!reply.deleted ? (
        <Text style={styles.quoteAuthor} numberOfLines={1}>
          {reply.userNickname}{reply.createdAt !== undefined ? <Text style={styles.time}>  {formatDateTime(reply.createdAt)}</Text> : null}
        </Text>
      ) : null}
      <View style={styles.quotePreview}>
        {reply.deleted ? <Text style={styles.deleted}>{preview}</Text> : <Markdown text={preview} interactive={false} style={styles.quoteText} />}
      </View>
    </Pressable>
  );
}

/** Reactions below a message: a tap adds or removes this person's own, holding one tells who reacted. */
export function Reactions({ reactions, disabled, onToggle, onDetails, onAdd }: {
  reactions: ReactionView[];
  disabled: boolean;
  onToggle: (emoji: string, mine: boolean) => void;
  onDetails: (reaction: ReactionView) => void;
  onAdd?: () => void;
}) {
  return (
    <View style={styles.reactions}>
      {reactions.map(reaction => (
        <Pressable
          key={reaction.emoji}
          accessibilityRole="button"
          accessibilityLabel={t('chat.reactedBy', { emoji: reaction.emoji, users: reaction.names.join(', ') })}
          accessibilityState={{ selected: reaction.mine, disabled }}
          disabled={disabled}
          onPress={() => onToggle(reaction.emoji, reaction.mine)}
          onLongPress={() => onDetails(reaction)}
          style={({ pressed }) => [styles.reaction, reaction.mine && styles.reactionMine, pressed && styles.reactionPressed]}
        >
          <Text style={styles.reactionText}>{reaction.emoji} {reaction.count}</Text>
        </Pressable>
      ))}
      {onAdd && !disabled ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t('chat.addReaction')} onPress={onAdd}
          style={({ pressed }) => [styles.reaction, pressed && styles.reactionPressed]}>
          <Icon name="add-reaction" size={16} />
        </Pressable>
      ) : null}
    </View>
  );
}

export interface ChannelMessageProps {
  message: ChatMessage;
  baseUrl: string;
  currentUserId: string | undefined;
  currentNickname: string | undefined;
  mentions: MentionMatcher;
  /** Current names and pictures, by user id. */
  member: (userId: string) => { nickname: string; avatarUrl: string | null; isBot: boolean } | undefined;
  outgoing: OutgoingMessage | undefined;
  canSend: boolean;
  canUndoDeletion: boolean;
  pendingVote: readonly string[] | undefined;
  voterProfile: NativePollVoterProfile;
  highlighted: boolean;
  selected: boolean;
  selecting: boolean;
  /** Whether this reader opened the message, when it is hidden. */
  revealed: boolean;
  onToggleConceal: (message: ChatMessage) => void;
  onLongPress: (message: ChatMessage) => void;
  onPress: (message: ChatMessage) => void;
  onRetry: (message: ChatMessage) => void;
  onReact: (message: ChatMessage, emoji: string, mine: boolean) => void;
  onAddReaction: (message: ChatMessage) => void;
  onReactionDetails: (reaction: ReactionView) => void;
  onOpenMedia: (items: MediaItem[], index: number) => void;
  onVote: (poll: NativePoll, optionId: string) => void;
  onViewVoters: (poll: NativePoll, optionId?: string) => void;
  onUndoDelete: (message: ChatMessage) => void;
  onJumpTo: (messageId: string) => void;
  /** Opens the author's card; absent where there is no card to open. */
  onAuthor?: (userId: string) => void;
  /** A bot's public choice posted with this message, and how its answers are drawn. */
  selector?: BotSelectorPublic;
  renderSelector?: (selector: BotSelectorPublic) => ReactNode;
}

/** One message of a channel, as the desktop's feed row: author, quote, text, poll, media and reactions. */
export const ChannelMessage = memo(function ChannelMessage(props: ChannelMessageProps) {
  const { message: m, baseUrl, outgoing, member } = props;
  const time = formatTime(m.createdAt);
  if (m.isSystem) {
    return (
      <View style={styles.system}>
        <Icon name="info" size={14} color={colors.accentPrimary} />
        <Text style={styles.systemText}>{m.content}</Text>
        <Text style={styles.time}>{time}</Text>
      </View>
    );
  }
  const author = member(m.userId);
  const isBot = m.isBot || author?.isBot === true;
  const text = getMessageText(m, getLanguage());
  const mentioned = !!text && props.mentions.mentions(text, props.currentNickname ?? '');
  const mine = !!props.currentUserId && m.userId === props.currentUserId && !isBot;

  const stickers: AttachmentMeta[] = [];
  for (const id of extractStickerIds(text)) {
    const found = m.attachments?.find(attachment => attachment.id === id);
    if (found?.kind === 'image') stickers.push(found);
  }
  const stickerIds = stickers.map(sticker => sticker.id);
  const visibleText = stickerIds.length ? stripStickerTokens(text, stickerIds) : text;
  const others = stickerIds.length ? m.attachments?.filter(attachment => !stickerIds.includes(attachment.id)) : m.attachments;
  const actionable = !m.isEphemeral && !outgoing;
  // A bot's choice shows its current question in place of the text it was posted with.
  const shownText = props.selector ? props.selector.title : visibleText;

  const reactions: ReactionView[] = (m.reactions ?? []).map(reaction => ({
    emoji: reaction.emoji,
    count: reaction.users.length,
    mine: reaction.users.some(user => user.userId === props.currentUserId),
    names: reaction.users.map(user => member(user.userId)?.nickname ?? user.userNickname),
  }));

  // Covered, only the blurred pictures and the outline of the rest are mounted: no text or file name for a screen reader.
  const covered = !!m.concealed && !props.revealed;
  const onLongPress = actionable || m.deletedAt ? () => props.onLongPress(m) : undefined;

  return (
    <Pressable
      onLongPress={onLongPress}
      onPress={props.selecting || outgoing?.status === 'failed' ? () => props.onPress(m) : undefined}
      accessibilityHint={outgoing?.status === 'failed' ? t('chat.failedRetry') : undefined}
      accessibilityState={props.selecting ? { selected: props.selected } : undefined}
      style={({ pressed }) => [styles.row, mentioned && styles.mentioned, props.highlighted && styles.highlighted,
        props.selected && styles.selected, pressed && styles.pressed, outgoing?.status === 'sending' && styles.sending]}
    >
      {props.selecting ? (
        <Icon name={props.selected ? 'check-circle' : 'radio-button-unchecked'} size={22}
          color={props.selected ? colors.accentPrimary : colors.textMuted} />
      ) : null}
      <Pressable disabled={!props.onAuthor || props.selecting} accessibilityRole={props.onAuthor ? 'button' : undefined}
        accessibilityLabel={author?.nickname ?? m.userNickname} onPress={() => props.onAuthor?.(m.userId)}>
        <Avatar name={author?.nickname ?? m.userNickname} uri={resolveImageUrl(author?.avatarUrl ?? m.userAvatarUrl, baseUrl)} />
      </Pressable>
      <View style={styles.body}>
        {m.botCommand ? (
          <View style={styles.botContext}>
            <Icon name="subdirectory-arrow-right" size={14} color={colors.textMuted} />
            <Text style={styles.botContextText} numberOfLines={1}>{formatCommandContext(m.botCommand)}</Text>
          </View>
        ) : null}
        <View style={styles.header}>
          <Text style={styles.author} numberOfLines={1}>{author?.nickname ?? m.userNickname}</Text>
          {isBot ? <Text style={styles.botBadge}>{t('botChat.badge')}</Text> : null}
          {m.isEphemeral ? (
            <View style={styles.private}>
              <Icon name="lock" size={12} color={colors.textMuted} />
              <Text style={styles.time}>{t('botChat.private')}</Text>
            </View>
          ) : null}
          <Text style={styles.time}>{time}</Text>
          {m.editedAt && !m.deletedAt ? <Text style={styles.time}>{t('chat.messageEdited')}</Text> : null}
        </View>
        {m.deletedAt ? (
          <View style={styles.deletedRow}>
            <Text style={styles.deleted}>{t('chat.messageDeleted')}</Text>
            {props.canUndoDeletion ? (
              <Pressable accessibilityRole="button" accessibilityLabel={t('chat.undoDelete')} onPress={() => props.onUndoDelete(m)}
                style={({ pressed }) => [styles.undo, pressed && styles.reactionPressed]}>
                <Text style={styles.undoText}>{t('chat.undoDelete')}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          <>
            {m.concealed && covered ? (
              <ConcealCover conceal={m.concealed} content={concealedContent(m, shownText, stickers, others ?? [], baseUrl)} disabled={props.selecting} onPress={() => props.onToggleConceal(m)} onLongPress={onLongPress} />
            ) : (
            <>
            {m.forwarded ? <ForwardedBadge forwarded={m.forwarded} /> : null}
            {m.reply && !m.blocks?.length ? <ReplyQuote reply={m.reply} onPress={() => props.onJumpTo(m.reply?.messageId ?? '')} /> : null}
            {m.poll ? null : m.blocks?.length ? m.blocks.map((block, index) => block.type === 'reply'
              ? <ReplyQuote key={index} reply={block.reply} onPress={() => props.onJumpTo(block.reply.messageId)} />
              : block.type === 'code'
                ? <MessageCodeBlock key={index} language={block.language} code={block.code} />
                : <Markdown key={index} text={block.text} currentNickname={props.currentNickname} mentions={props.mentions} />)
              : shownText.trim() ? <Markdown text={shownText} currentNickname={props.currentNickname} mentions={props.mentions} /> : null}
            {m.poll ? (
              <PollCard poll={m.poll} canVote={props.canSend} pending={props.pendingVote} baseUrl={baseUrl} formatTime={formatDateTime}
                profile={props.voterProfile}
                onVote={optionId => m.poll && props.onVote(m.poll, optionId)}
                onViewVoters={optionId => m.poll && props.onViewVoters(m.poll, optionId)} />
            ) : null}
            {m.botComponents?.map((component, index) => {
              const urls = component.imageUrls.flatMap(url => resolveImageUrl(url, baseUrl) ?? []);
              const caption = component.label ?? t('community.images');
              return (
                <ImageCarousel key={index} urls={urls} label={caption} presentation={component.presentation}
                  onOpen={at => props.onOpenMedia(urls.map((url, position) => ({
                    key: `${m.id}-${index}-${position}`, kind: 'image', url, name: caption, mime: 'image/png', caption,
                  })), at)} />
              );
            })}
            {props.selector && props.renderSelector ? props.renderSelector(props.selector) : null}
            {stickers.length ? <Stickers stickers={stickers} baseUrl={baseUrl} /> : null}
            {others?.length ? (
              <Attachments attachments={others} baseUrl={baseUrl} caption={`${author?.nickname ?? m.userNickname} · ${formatDateTime(m.createdAt)}`}
                onOpenMedia={props.onOpenMedia} />
            ) : null}
            {m.concealed ? (
              <ConcealCollapse conceal={m.concealed} disabled={props.selecting} onPress={() => props.onToggleConceal(m)} onLongPress={onLongPress} />
            ) : null}
            </>
            )}
            {actionable && reactions.length ? (
              <Reactions reactions={reactions} disabled={!props.canSend} onToggle={(emoji, own) => props.onReact(m, emoji, own)}
                onDetails={props.onReactionDetails} onAdd={() => props.onAddReaction(m)} />
            ) : null}
          </>
        )}
        {mine && outgoing ? (
          <Text style={[styles.delivery, outgoing.status === 'failed' && styles.deliveryFailed]}>
            {outgoing.status === 'failed' ? `${outgoing.error ?? t('chat.deliveryFailed')} · ${t('chat.failedRetry')}` : t('chat.sending')}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  pressed: { backgroundColor: colors.bgCardHover },
  mentioned: { backgroundColor: translucent(colors.warning, 8), borderLeftWidth: 2, borderLeftColor: colors.warning, paddingLeft: spacing.lg - 2 },
  highlighted: { backgroundColor: translucent(colors.accentPrimary, 15) },
  selected: { backgroundColor: translucent(colors.accentPrimary, 20) },
  sending: { opacity: 0.6 },
  body: { flex: 1, gap: 2 },
  header: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: spacing.sm },
  author: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  botBadge: {
    fontFamily: fonts.bold, fontSize: 9, color: colors.textPrimary, backgroundColor: colors.accentPrimary,
    paddingHorizontal: 4, borderRadius: radius.sm, overflow: 'hidden',
  },
  private: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  time: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  botContext: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  botContextText: { flexShrink: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
  deletedRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  deleted: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textMuted, fontStyle: 'italic' },
  undo: { paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radius.full, borderWidth: 1, borderColor: colors.accentPrimary },
  undoText: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.accentPrimary },
  forwarded: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  forwardedText: { flexShrink: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted, fontStyle: 'italic' },
  quote: {
    borderLeftWidth: 3, borderLeftColor: colors.accentPrimary, paddingLeft: spacing.sm, paddingVertical: 2, marginVertical: 2,
    backgroundColor: colors.bgPanel, borderRadius: radius.sm,
  },
  quotePressed: { backgroundColor: colors.bgCardHover },
  quoteAuthor: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
  quotePreview: { maxHeight: 60, overflow: 'hidden' },
  quoteText: { fontSize: fontSize.md, color: colors.textSecondary, lineHeight: 18 },
  reactions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginTop: spacing.xs },
  reaction: {
    minHeight: 28, flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.sm, borderRadius: radius.full,
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  reactionMine: { borderColor: colors.accentPrimary, backgroundColor: translucent(colors.accentPrimary, 15) },
  reactionPressed: { backgroundColor: colors.bgCardHover },
  reactionText: { fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.textPrimary },
  delivery: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  deliveryFailed: { color: colors.dangerText },
  system: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.xs },
  systemText: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
});
