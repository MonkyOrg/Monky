import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  MessageType, Permission, botInstallPreviewSchema, botStorageInfoSchema,
  type BotCapability, type BotCreatedPayload, type BotInfo, type BotInstallPreview, type BotListResponsePayload,
} from '@monky/shared';
import {
  botCompatibilityWarning, botDisplayName, botInstallError, botListDetails, botManifestUrlError, botRequestError, formatBytes,
  resolveImageUrl, serverHasBotStorage, type ServerSettingsOperations,
} from '@monky/client-core';
import type { MobileSession } from '../../app/monky';
import { assertAllowed, bindSession, confirmAction } from '../../app/serverAdmin';
import { BotPermissionToggles } from '../../components/bots/BotPermissionToggles';
import { reportError, reportSuccess } from '../../components/feedback';
import { Sheet } from '../../components/Sheet';
import { Avatar, Badge, Button, EmptyState, Field, Icon, Section, StatusDot } from '../../components/ui';
import { mobileLog } from '../../platform/log';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';

/** Reading a bot's page and linking it depend on the bot answering the server. */
const PREVIEW_TIMEOUT_MS = 15_000;
const INSTALL_TIMEOUT_MS = 30_000;

interface Review {
  preview: BotInstallPreview;
  answer: (granted: BotCapability[] | null) => void;
}

/** The server's bots, the desktop's Bots tab: linking one, what each may do, its settings and unlinking it. */
export function BotsTab({ session, operations, onConfigure }: {
  session: MobileSession;
  operations: ServerSettingsOperations;
  onConfigure: (botId: string) => void;
}) {
  const [bots, setBots] = useState<BotInfo[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [url, setUrl] = useState('');
  const [urlInvalid, setUrlInvalid] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [token, setToken] = useState<{ botId: string; value: string } | null>(null);
  const listRequest = useRef(0);
  const mounted = useRef(true);
  const reviewing = useRef<Review | null>(null);

  const refresh = useCallback(async () => {
    const request = ++listRequest.current;
    const binding = bindSession(session);
    const current = () => mounted.current && request === listRequest.current && !binding.failure();
    setFailed(false);
    try {
      const response = await session.client.sendRequest<BotListResponsePayload>(MessageType.BOT_LIST, {});
      if (current()) setBots(response.bots);
    } catch (error) {
      if (!current()) return;
      setFailed(true);
      reportError(null, botRequestError(error));
    }
  }, [session]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const again = () => { void refresh(); };
    const off = [
      session.bus.on('server.members_updated', again),
      session.bus.on('user.updated', again),
      session.events.on(`message.${MessageType.BOT_SETTINGS_LIST_RESPONSE}`, again),
    ];
    return () => {
      mounted.current = false;
      for (const remove of off) remove();
      // The page went away, with the permission or the connection: nobody allowed anything.
      reviewing.current?.answer(null);
    };
  }, [session, refresh]);

  const askPermissions = (preview: BotInstallPreview) => new Promise<BotCapability[] | null>(resolve => {
    if (!mounted.current) return resolve(null);
    const next: Review = {
      preview,
      answer: granted => {
        if (reviewing.current !== next) return;
        reviewing.current = null;
        setReview(null);
        resolve(granted);
      },
    };
    reviewing.current = next;
    setReview(next);
  });

  const install = async () => {
    if (operations.isPending('bot-install')) return;
    const manifestUrl = url.trim();
    const invalid = botManifestUrlError(manifestUrl);
    setUrlInvalid(invalid !== null);
    if (invalid) return reportError(null, invalid);
    const result = await operations.run('bot-install', t('bots.installTitle'), Permission.MANAGE_BOTS, async () => {
      try {
        setStatus(t('botPermissions.loadingPreview'));
        const preview = botInstallPreviewSchema.parse(await session.client.sendRequest<unknown>(
          MessageType.BOT_INSTALL_PREVIEW, { manifestUrl }, undefined, PREVIEW_TIMEOUT_MS,
        ));
        setStatus(null);
        const grantedCapabilities = await askPermissions(preview);
        if (!grantedCapabilities) return false;
        assertAllowed(session, Permission.MANAGE_BOTS);
        setStatus(t('bots.installing'));
        await session.client.sendRequest(
          MessageType.BOT_INSTALL, { previewId: preview.previewId, grantedCapabilities }, undefined, INSTALL_TIMEOUT_MS,
        );
        return true;
      } catch (error) {
        throw new Error(botInstallError(error));
      } finally {
        setStatus(null);
      }
    });
    if (!result.ok || !result.value || !mounted.current) return;
    setUrl('');
    reportSuccess(t('bots.installSuccess'));
    void refresh();
  };

  const create = async () => {
    if (operations.isPending('bot-create')) return;
    const agreed = await confirmAction({
      title: t('bots.createTitle'), message: t('botPermissions.manualPending'), confirm: t('bots.createBtn'),
    });
    if (!agreed || !mounted.current) return;
    const result = await operations.run('bot-create', t('bots.createTitle'), Permission.MANAGE_BOTS,
      () => session.client.sendRequest<BotCreatedPayload>(MessageType.BOT_CREATE, {}));
    if (!result.ok || !mounted.current) return;
    setToken({ botId: result.value.bot.id, value: result.value.token });
    void refresh();
  };

  const copyToken = async () => {
    if (!token) return;
    try {
      await Clipboard.setStringAsync(token.value);
      reportSuccess(t('common.copied'));
    } catch {
      reportError(null, t('chat.copyFailed'));
    }
  };

  /** What unlinking the bot would delete from this server; an unknown size never blocks it. */
  const storedBytes = async (botId: string): Promise<number> => {
    if (!serverHasBotStorage(session.stores.server)) return 0;
    try {
      const info = botStorageInfoSchema.parse(await session.client.sendRequest<unknown>(MessageType.BOT_STORAGE_INFO_GET, { botId }));
      return info.botId === botId ? info.server?.usage.usedBytes ?? 0 : 0;
    } catch (error) {
      mobileLog.warn('NETWORK', 'Could not read what a bot stored before unlinking it', { error: String(error) });
      return 0;
    }
  };

  const revoke = (bot: BotInfo) => {
    const key = `bot-revoke:${bot.id}`;
    if (operations.isPending(key)) return;
    void operations.run(key, t('bots.revoke'), Permission.MANAGE_BOTS, async () => {
      const stored = await storedBytes(bot.id);
      if (!mounted.current) return;
      const agreed = await confirmAction({
        title: t('bots.revoke'),
        message: [
          t('bots.revokeConfirm', { name: botDisplayName(bot) }),
          ...(stored ? [t('bots.revokeStorageWarning', { size: formatBytes(stored) })] : []),
        ].join('\n\n'),
        confirm: t('bots.revoke'), destructive: true,
      });
      if (!agreed) return;
      assertAllowed(session, Permission.MANAGE_BOTS);
      await session.client.sendRequest(MessageType.BOT_REVOKE, { botId: bot.id });
      if (!mounted.current) return;
      setBots(current => current?.filter(entry => entry.id !== bot.id) ?? null);
      setToken(current => current?.botId === bot.id ? null : current);
      void refresh();
    });
  };

  const installing = operations.isPending('bot-install');
  const base = session.client.getHttpBaseUrl();
  return (
    <>
      <Section icon="link" title={t('bots.installTitle')} description={t('bots.installDescription')}>
        <View style={styles.badges}><Badge label={t('bots.recommended')} /></View>
        <Field label={t('bots.manifestUrlLabel')} placeholder={t('bots.manifestUrlPlaceholder')} value={url} invalid={urlInvalid}
          keyboardType="url" autoCapitalize="none" autoCorrect={false} editable={!installing} returnKeyType="go"
          onChangeText={value => { setUrl(value); setUrlInvalid(false); }} onSubmitEditing={() => void install()} />
        <Button label={t('bots.installBtn')} icon="add-circle" busy={installing} disabled={installing} onPress={() => void install()} />
        {status ? <Text style={styles.text} accessibilityLiveRegion="polite">{status}</Text> : null}
      </Section>

      <Section icon="vpn-key" title={t('bots.createTitle')} description={t('bots.createDescription')}>
        <View style={styles.badges}><Badge label={t('bots.advanced')} /></View>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: advanced }} onPress={() => setAdvanced(open => !open)}
          style={({ pressed }) => [styles.expander, pressed && styles.pressed]}>
          <Text style={styles.expanderText}>{t(advanced ? 'bots.hideAdvanced' : 'bots.showAdvanced')}</Text>
          <Icon name={advanced ? 'expand-less' : 'expand-more'} />
        </Pressable>
        {advanced ? (
          <>
            <Text style={styles.text}>{t('bots.createHint')}</Text>
            <Button label={t('bots.createBtn')} icon="vpn-key" variant="secondary" busy={operations.isPending('bot-create')}
              disabled={operations.isPending('bot-create')} onPress={() => void create()} />
          </>
        ) : null}
        {token ? (
          <View style={styles.token} accessibilityLiveRegion="polite">
            <Text style={styles.tokenWarning}>{t('bots.tokenWarning')}</Text>
            <Text style={styles.tokenValue} selectable>{token.value}</Text>
            <Button label={t('bots.copyToken')} icon="content-copy" variant="secondary" onPress={() => void copyToken()} />
          </View>
        ) : null}
      </Section>

      <Section icon="smart-toy" title={t('bots.listTitle')}>
        {!bots && !failed ? <ActivityIndicator color={colors.accentPrimary} accessibilityLabel={t('bots.loading')} /> : null}
        {!bots && failed ? <Button label={t('botSettings.reload')} variant="secondary" icon="refresh" onPress={() => void refresh()} /> : null}
        {bots && !bots.length ? <EmptyState icon="smart-toy" text={t('bots.noBots')} /> : null}
        {bots?.map(bot => {
          const warning = botCompatibilityWarning(bot);
          const removing = operations.isPending(`bot-revoke:${bot.id}`);
          return (
            <View key={bot.id} style={styles.bot}>
              <View style={styles.header}>
                <Avatar name={botDisplayName(bot)} uri={bot.profilePending ? null : resolveImageUrl(bot.avatarUrl, base)} />
                <View style={styles.grow}>
                  <View style={styles.nameRow}>
                    <Text style={styles.name} numberOfLines={1}>{botDisplayName(bot)}</Text>
                    <Badge label={t('botChat.badge')} />
                    <StatusDot tone={bot.online ? 'online' : 'offline'} />
                  </View>
                  <Text style={styles.text}>{botListDetails(bot).join(' • ')}</Text>
                </View>
              </View>
              {warning ? <Text style={styles.warning}>{warning}</Text> : null}
              {bot.profilePending ? <Text style={styles.text}>{t('bots.configurePending')}</Text> : null}
              <View style={styles.header}>
                <Button label={t('bots.configure')} icon="settings" variant="secondary" style={styles.grow}
                  accessibilityLabel={`${t('bots.configure')}: ${botDisplayName(bot)}`}
                  disabled={bot.profilePending} onPress={() => onConfigure(bot.id)} />
                <Button label={t('bots.revoke')} icon="delete" variant="danger" style={styles.grow}
                  accessibilityLabel={`${t('bots.revoke')}: ${botDisplayName(bot)}`}
                  busy={removing} disabled={removing} onPress={() => revoke(bot)} />
              </View>
            </View>
          );
        })}
      </Section>
      <InstallReview review={review} />
    </>
  );
}

/** What the bot asks for before it is linked: everything starts off, and closing the sheet links nothing. */
function InstallReview({ review }: { review: Review | null }) {
  const [last, setLast] = useState<Review | null>(review);
  if (review && review !== last) setLast(review);
  // What was asked stays in place while the sheet slides out.
  const shown = review ?? last;
  return (
    <Sheet visible={review !== null} onClose={() => review?.answer(null)}
      title={shown ? t('botPermissions.reviewTitle', { name: shown.preview.manifest.name }) : undefined}>
      {shown ? <ReviewContent key={shown.preview.previewId} review={shown} active={review !== null} /> : null}
    </Sheet>
  );
}

function ReviewContent({ review: { preview: { manifest }, answer }, active }: { review: Review; active: boolean }) {
  const [granted, setGranted] = useState<BotCapability[]>([]);
  return (
    <>
      <ScrollView style={styles.review} contentContainerStyle={styles.reviewBody}>
        {manifest.description ? <Text style={styles.description}>{manifest.description}</Text> : null}
        <Text style={styles.description}>{t('botPermissions.reviewHint')}</Text>
        <BotPermissionToggles requested={manifest.requestedCapabilities} granted={granted} disabled={!active} onChange={setGranted} />
      </ScrollView>
      <View style={styles.reviewButtons}>
        <Button variant="secondary" style={styles.grow} label={t('common.cancel')} disabled={!active} onPress={() => answer(null)} />
        <Button style={styles.grow} label={t('botPermissions.confirmInstall')} disabled={!active} onPress={() => answer(granted)} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  text: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  description: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  badges: { flexDirection: 'row' },
  expander: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44 },
  expanderText: { flex: 1, fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  pressed: { opacity: 0.7 },
  token: {
    gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.warning,
    backgroundColor: translucent(colors.warning, 8),
  },
  tokenWarning: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.warning },
  tokenValue: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textPrimary },
  bot: {
    gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor,
    backgroundColor: colors.bgCard,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  name: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  warning: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.warning },
  review: { flexShrink: 1 },
  reviewBody: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  reviewButtons: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
});
