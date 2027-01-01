import { useEffect, useRef, useState } from 'react';
import { Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { MESSAGE_CONCEAL_TEXT_MAX_LENGTH, type MessageConceal, type MessageConcealRequest } from '@monky/shared';
import {
  CONCEAL_CHOICES, concealChoiceOf, concealChoiceText, concealFromChoice, concealReasonOf, concealedMessageText,
  concealedTextShape,
} from '@monky/client-core';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { Sheet } from '../Sheet';
import { Button, Field, Icon, PillChoices } from '../ui';
import type { MessageAction } from './MessageActionsSheet';

/**
 * The hidden messages this reader opened, for as long as the conversation is on screen. One shown to
 * everyone and hidden again later starts covered.
 */
export function useRevealedMessages(messages: ReadonlyArray<{ id: string; concealed?: MessageConceal | null }>) {
  const revealed = useRef(new Set<string>()).current;
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!revealed.size) return;
    for (const message of messages) if (!message.concealed) revealed.delete(message.id);
  });
  return {
    has: (messageId: string) => revealed.has(messageId),
    /** Whether the reader has not opened `message` yet: nothing of its content may be shown or copied. */
    covers: (message: { id: string; concealed?: MessageConceal | null }) => !!message.concealed && !revealed.has(message.id),
    toggle: (messageId: string) => {
      if (!revealed.delete(messageId)) revealed.add(messageId);
      redraw(value => value + 1);
    },
  };
}

/** What a hidden message is made of, so that its cover takes the room and the look of the content. */
export interface ConcealedContent {
  text?: string;
  /** Photos and videos (which have no picture here) at the proportions they open with, and stickers. */
  media?: ReadonlyArray<{ key: string; kind: 'image' | 'video' | 'sticker'; uri?: string; aspectRatio: number }>;
  /** Files, audios, polls: anything drawn as a card. */
  cards?: number;
}

/**
 * Android blurs by pixels of the decoded picture, so a large photo would stay recognizable: it is
 * decoded at a fraction of its box first, and every photo loses the same detail.
 */
const BLUR = Platform.OS === 'android' ? { blurRadius: 12, resizeMethod: 'resize' as const, resizeMultiplier: 0.2 } : { blurRadius: 40 };
const LETTER_WIDTH = 7;
/** The same icons as the desktop's cover. */
const SEAL_ICONS = {
  none: 'visibility-off', spoiler: 'theaters', surprise: 'celebration', sensitive: 'warning', other: 'visibility-off',
} as const;

/**
 * What a hidden message shows until the reader opens it: its pictures blurred beyond recognition, at
 * their own size, and bars in place of words and cards. No text or file name of it is in here.
 */
export function ConcealCover({ conceal, content: { text = '', media = [], cards = 0 }, disabled = false, onPress, onLongPress }: {
  conceal: MessageConceal; content: ConcealedContent; disabled?: boolean; onPress: () => void; onLongPress?: () => void;
}) {
  const [sealHeight, setSealHeight] = useState(0);
  const lines = concealedTextShape(text);
  const title = concealedMessageText(conceal);
  const hint = `${conceal.byModerator ? `${t('chat.concealByModerator')} ` : ''}${t('chat.concealTapHint')}`;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${title}, ${hint}`} accessibilityState={{ expanded: false, disabled }}
      disabled={disabled} onPress={onPress} onLongPress={onLongPress}
      style={({ pressed }) => [styles.cover, { minHeight: sealHeight + spacing.sm * 2 }, pressed && styles.pressed]}>
      {lines.length ? (
        <View style={styles.lines}>
          {lines.map((words, line) => (
            <View key={line} style={styles.line}>
              {words.map((letters, word) => <View key={word} style={[styles.bar, { width: letters * LETTER_WIDTH }]} />)}
            </View>
          ))}
        </View>
      ) : null}
      {media.map(({ key, kind, uri, aspectRatio }) => (
        <View key={key} style={[styles.picture, kind === 'sticker' ? styles.sticker : { aspectRatio }]}>
          {uri && kind !== 'video' ? <Image source={{ uri }} style={styles.pictureImage} resizeMode="cover" {...BLUR} /> : null}
        </View>
      ))}
      {Array.from({ length: Math.min(cards, 3) }, (_, index) => (
        <View key={index} style={styles.card}>
          <View style={[styles.bar, styles.cardName]} />
          <View style={[styles.bar, styles.cardSize]} />
        </View>
      ))}
      <View style={styles.sealArea} pointerEvents="none">
        <View style={styles.seal} onLayout={event => setSealHeight(event.nativeEvent.layout.height)}>
          <Icon name={SEAL_ICONS[concealChoiceOf(conceal)]} size={20} color={colors.textPrimary} />
          <View style={styles.sealText}>
            <Text style={styles.coverTitle}>{title}</Text>
            <Text style={styles.coverHint}>{hint}</Text>
          </View>
        </View>
      </View>
    </Pressable>
  );
}

/** Goes under the content of a hidden message the reader opened. */
export function ConcealCollapse({ conceal, disabled = false, onPress, onLongPress }: {
  conceal: MessageConceal; disabled?: boolean; onPress: () => void; onLongPress?: () => void;
}) {
  const reason = concealReasonOf(conceal);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={reason ? `${t('chat.concealCollapse')}, ${reason}` : t('chat.concealCollapse')}
      accessibilityState={{ expanded: true, disabled }} disabled={disabled} onPress={onPress} onLongPress={onLongPress}
      style={({ pressed }) => [styles.collapse, pressed && styles.pressed]}>
      <Icon name="visibility-off" size={14} color={colors.textMuted} />
      <Text style={styles.collapseText} numberOfLines={1}>{t('chat.concealCollapse')}{reason ? ` · ${reason}` : ''}</Text>
    </Pressable>
  );
}

function ReasonPicker({ value, onChange }: { value: MessageConcealRequest | null; onChange: (conceal: MessageConcealRequest) => void }) {
  // "Other" without words yet asks for the same as no reason, so the choice is kept here.
  const [choice, setChoice] = useState(() => concealChoiceOf(value));
  const [text, setText] = useState(value?.text ?? '');
  return (
    <>
      <PillChoices label={t('chat.concealReasonTitle')} value={choice}
        options={CONCEAL_CHOICES.map(option => ({ value: option, label: concealChoiceText(option) }))}
        onChange={next => { setChoice(next); onChange(concealFromChoice(next, text)); }} />
      {choice === 'other' ? (
        <Field label={t('chat.concealTextLabel')} placeholder={t('chat.concealTextPlaceholder')} value={text}
          maxLength={MESSAGE_CONCEAL_TEXT_MAX_LENGTH}
          onChangeText={next => { setText(next); onChange(concealFromChoice(choice, next)); }} />
      ) : null}
    </>
  );
}

/** Over the text box while the next message will go out hidden: says so, and lets the author tell why. */
export function ConcealPanel({ value, onChange, onCancel }: {
  value: MessageConcealRequest; onChange: (conceal: MessageConcealRequest) => void; onCancel: () => void;
}) {
  return (
    <View style={styles.panel}>
      <View style={styles.heading}>
        <Icon name="visibility-off" size={18} color={colors.accentPrimary} />
        <View style={styles.text}>
          <Text style={styles.panelTitle}>{t('chat.concealToggle')}</Text>
          <Text style={styles.hint}>{t('chat.concealToggleHint')}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={t('common.cancel')} onPress={onCancel} hitSlop={12}>
          <Icon name="close" size={20} />
        </Pressable>
      </View>
      <ReasonPicker value={value} onChange={onChange} />
    </View>
  );
}

/** The entries of a message's menu that hide it or show it again; shared by channels and direct messages. */
export function concealActions(conceal: MessageConceal | null | undefined, blocker: string | null,
  actions: { ask: () => void; reveal: () => void }): MessageAction[] {
  const disabledReason = blocker ?? undefined;
  if (!conceal) return [{ key: 'conceal', icon: 'visibility-off', label: t('chat.concealMessage'), onPress: actions.ask, disabledReason }];
  return [
    { key: 'conceal-change', icon: 'edit-note', label: t('chat.concealChange'), onPress: actions.ask, disabledReason },
    { key: 'conceal-reveal', icon: 'visibility', label: t('chat.concealReveal'), onPress: actions.reveal, disabledReason },
  ];
}

/** Asks why a message already sent should be hidden, or changes the reason it carries. */
export function ConcealReasonSheet({ message, onClose, onConfirm }: {
  message: { id: string; concealed?: MessageConceal | null } | null;
  onClose: () => void;
  onConfirm: (messageId: string, conceal: MessageConcealRequest) => void;
}) {
  return (
    <Sheet visible={!!message} onClose={onClose} title={t(message?.concealed ? 'chat.concealChange' : 'chat.concealMessage')}>
      {message ? <ReasonForm key={message.id} current={message.concealed ?? null} onConfirm={conceal => onConfirm(message.id, conceal)} /> : null}
    </Sheet>
  );
}

function ReasonForm({ current, onConfirm }: { current: MessageConceal | null; onConfirm: (conceal: MessageConcealRequest) => void }) {
  const [conceal, setConceal] = useState<MessageConcealRequest>(() => concealFromChoice(concealChoiceOf(current), current?.text ?? ''));
  return (
    <View style={styles.form}>
      <Text style={styles.formHint}>{t('chat.concealMessageHint')}</Text>
      <ReasonPicker value={current} onChange={setConceal} />
      <Button label={t(current ? 'common.save' : 'chat.concealAction')} icon="visibility-off" onPress={() => onConfirm(conceal)} />
    </View>
  );
}

const styles = StyleSheet.create({
  cover: {
    width: '100%', maxWidth: 320, justifyContent: 'center', gap: spacing.sm, marginTop: spacing.xs, borderRadius: radius.md,
    overflow: 'hidden', backgroundColor: colors.bgCard,
  },
  lines: { gap: spacing.sm, padding: spacing.md },
  line: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  bar: { height: 10, borderRadius: radius.sm, backgroundColor: translucent(colors.textMuted, 40) },
  picture: { width: '100%', borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.bgPanel },
  pictureImage: { width: '100%', height: '100%' },
  sticker: { width: 128, height: 128, alignSelf: 'center' },
  card: { gap: spacing.sm, padding: spacing.md },
  cardName: { width: '80%' },
  cardSize: { width: '35%' },
  sealArea: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.sm },
  seal: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, maxWidth: '100%', paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
    borderRadius: radius.md, backgroundColor: translucent(colors.bgApp, 80), borderWidth: 1, borderColor: translucent(colors.textPrimary, 18),
  },
  sealText: { flexShrink: 1 },
  coverHint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textPrimary },
  pressed: { backgroundColor: colors.bgCardHover },
  text: { flex: 1 },
  coverTitle: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  collapse: {
    flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: spacing.xs, minHeight: 44, paddingHorizontal: spacing.xs, borderRadius: radius.md,
  },
  collapseText: { flexShrink: 1, fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.textMuted },
  panel: { gap: spacing.sm, padding: spacing.sm, borderRadius: radius.md, backgroundColor: translucent(colors.accentPrimary, 15) },
  heading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  panelTitle: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textPrimary },
  form: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  formHint: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
});
