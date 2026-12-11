import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { MessageType, Permission, botSelectorPublicSchema, type BotSelectorPublic } from '@monky/shared';
import { canAnswerSelectors, channelViewSignature, isSelectorClosed } from '@monky/client-core';
import { userSettingsPayload } from '../../app/bots';
import { haptic } from '../../app/haptics';
import type { MobileSession } from '../../app/monky';
import { getLanguage, t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { Dropdown } from '../bots/BotFields';
import { reportError } from '../feedback';
import { Button } from '../ui';

function parseSelector(input: unknown): BotSelectorPublic | null {
  const parsed = botSelectorPublicSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

export interface ChannelSelectors {
  /** Each open or closed choice of a bot, by the message it belongs to. */
  byMessage: ReadonlyMap<string, BotSelectorPublic>;
  pending: ReadonlySet<string>;
  respond: (selector: BotSelectorPublic, value: string) => void;
}

/**
 * The public choices bots posted in a channel, rebuilt from the server's
 * snapshots as the desktop does: listed when the channel opens or the access to
 * it changes, then kept current by each snapshot the server sends.
 */
export function useChannelSelectors(session: MobileSession | undefined, channelId: string): ChannelSelectors {
  const [selectors, setSelectors] = useState<ReadonlyMap<string, BotSelectorPublic>>(new Map());
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [, setTick] = useState(0);
  const listedWith = useRef('');
  const errorShown = useRef(false);

  useEffect(() => {
    if (!session) return undefined;
    let alive = true;
    let loading = false;
    const { client, stores: { server } } = session;
    const keep = (selector: BotSelectorPublic) => setSelectors(current => new Map(current).set(selector.id, selector));
    const load = async () => {
      if (!alive || loading || client.getStatus() !== 'CONNECTED') return;
      const signature = channelViewSignature(server, channelId);
      if (!server.hasPermission(Permission.READ_MESSAGES, channelId)) {
        listedWith.current = signature;
        setSelectors(new Map());
        return;
      }
      loading = true;
      try {
        const result = await client.sendRequest<{ selectors: unknown[] }>(MessageType.SELECTOR_LIST, { channelId });
        if (!alive || !Array.isArray(result.selectors)) return;
        listedWith.current = signature;
        errorShown.current = false;
        const next = new Map<string, BotSelectorPublic>();
        for (const entry of result.selectors) {
          const parsed = parseSelector(entry);
          if (parsed && parsed.channelId === channelId) next.set(parsed.id, parsed);
        }
        setSelectors(next);
      } catch (error) {
        if (!alive) return;
        listedWith.current = '';
        if (!errorShown.current) reportError(null, t('botSelector.loadError'));
        errorShown.current = true;
      } finally {
        loading = false;
        // The channel or the access changed while the list was on its way: it is asked for again.
        if (alive && listedWith.current && channelViewSignature(server, channelId) !== listedWith.current) void load();
      }
    };
    const changed = () => {
      if (channelViewSignature(server, channelId) !== listedWith.current) void load();
    };
    const stops = [
      session.events.on(`message.${MessageType.SELECTOR_SNAPSHOT}`, (payload: unknown) => {
        const parsed = parseSelector(payload);
        if (alive && parsed?.channelId === channelId) keep(parsed);
      }),
      session.events.on('network.connected', () => void load()),
      session.bus.on('server.updated', changed),
      session.bus.on('server.roles_updated', changed),
    ];
    void load();
    return () => {
      alive = false;
      stops.forEach(stop => stop());
    };
  }, [session, channelId]);

  // A deadline closes a choice by itself: the screen is drawn again when it passes.
  useEffect(() => {
    const next = [...selectors.values()].filter(selector => !isSelectorClosed(selector) && selector.expiresAt !== undefined)
      .reduce((soonest, selector) => Math.min(soonest, selector.expiresAt ?? Infinity), Infinity);
    if (!Number.isFinite(next)) return undefined;
    const timer = setTimeout(() => setTick(value => value + 1), Math.min(2_147_483_647, Math.max(1, next - Date.now())));
    return () => clearTimeout(timer);
  }, [selectors]);

  const respond = (selector: BotSelectorPublic, value: string) => {
    if (!session || pending.has(selector.id)) return;
    setPending(current => new Set(current).add(selector.id));
    session.client.sendRequest<unknown>(MessageType.SELECTOR_RESPOND, { id: selector.id, value, ...userSettingsPayload(session, selector.botId) })
      .then(result => {
        const parsed = parseSelector(result);
        if (!parsed) throw new Error(t('botSelector.responseFailed'));
        setSelectors(current => current.has(parsed.id) ? new Map(current).set(parsed.id, parsed) : current);
      })
      .catch((error: unknown) => reportError(error, t('botSelector.responseFailed')))
      .finally(() => setPending(current => {
        const next = new Set(current);
        next.delete(selector.id);
        return next;
      }));
  };

  const byMessage = new Map<string, BotSelectorPublic>();
  for (const selector of selectors.values()) byMessage.set(selector.messageId, selector);
  return { byMessage, pending, respond };
}

/** The answers to one bot's public choice, under its message. */
export function SelectorControls({ session, channelId, selector, pending, onRespond }: {
  session: MobileSession; channelId: string; selector: BotSelectorPublic; pending: boolean; onRespond: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const closed = isSelectorClosed(selector);
  const permitted = canAnswerSelectors(session.stores.server, channelId, session.client.getStatus() === 'CONNECTED');
  const disabled = closed || !permitted || !selector.canRespond || pending;
  const selected = draft ?? selector.ownResponse ?? selector.choices[0]?.value;
  const conditions = [
    selector.expiresAt === undefined ? '' : t('botSelector.deadline', { time: new Date(selector.expiresAt).toLocaleString(getLanguage()) }),
    selector.maxResponders === undefined ? '' : t('botSelector.participants', { count: selector.responseCount, max: selector.maxResponders }),
  ].filter(Boolean).join(' · ');
  const label = (value: string, text: string) => `${text} (${selector.counts[value] ?? 0})`;
  return (
    <View style={styles.selector} accessibilityLabel={selector.title}>
      {selector.presentation === 'buttons' ? (
        <View style={styles.buttons}>
          {selector.choices.map(choice => {
            const own = selector.ownResponse === choice.value;
            return (
              <Pressable key={choice.value} accessibilityRole="button" accessibilityLabel={label(choice.value, choice.label)}
                accessibilityState={{ selected: own, disabled }} disabled={disabled}
                onPress={() => { haptic('selection'); onRespond(choice.value); }}
                style={({ pressed }) => [styles.choice, own && styles.choiceOwn, pressed && styles.pressed, disabled && styles.disabled]}>
                <Text style={styles.choiceText}>{label(choice.value, choice.label)}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : (
        <View style={styles.dropdown}>
          <Dropdown label={t('botSelector.choose')} placeholder={t('botSelector.choose')} value={selected} required invalid={false}
            disabled={disabled} choices={selector.choices.map(choice => ({ value: choice.value, label: label(choice.value, choice.label) }))}
            onValue={value => setDraft(value)} />
          <Button label={t('common.confirm')} disabled={disabled || !selected} onPress={() => selected && onRespond(selected)} />
        </View>
      )}
      <View style={styles.statusRow} accessibilityLiveRegion="polite">
        {pending ? <ActivityIndicator size="small" color={colors.accentPrimary} /> : null}
        <Text style={styles.status}>{closed ? t('botSelector.closed') : pending ? t('botChat.submitting')
          : t('botSelector.responses', { count: selector.responseCount })}</Text>
      </View>
      {conditions ? <Text style={styles.conditions}>{conditions}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  selector: { gap: spacing.sm, marginTop: spacing.xs },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  choice: {
    minHeight: 36, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  choiceOwn: { borderColor: colors.accentPrimary, backgroundColor: translucent(colors.accentPrimary, 15) },
  choiceText: { fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textPrimary },
  pressed: { backgroundColor: colors.bgCardHover },
  disabled: { opacity: 0.5 },
  dropdown: { gap: spacing.sm },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  status: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  conditions: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
});
