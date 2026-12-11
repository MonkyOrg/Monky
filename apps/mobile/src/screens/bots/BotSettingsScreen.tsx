import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  BOT_LOCALES, MessageType, botSettingsSnapshotSchema, localizeBotSettingsForm, resolveBotLocale,
  type BotFormValues, type BotLocale, type BotSettingsSnapshot,
} from '@monky/shared';
import {
  botRequestError, botSettingsDraft, botSettingsSave, canConfigureBot, canManageBot, resetBotSettingsDraft, resolveImageUrl,
  type BotSettingsDraft,
} from '@monky/client-core';
import { botLocaleChoice, botUserSettings, saveBotPreferences } from '../../app/bots';
import { monky } from '../../app/monky';
import { bindSession } from '../../app/serverAdmin';
import { useBus } from '../../app/useBus';
import { BotFields } from '../../components/bots/BotFields';
import { reportError, reportSuccess } from '../../components/feedback';
import { Avatar, Button, Card, ChoiceCards, PillChoices, Section } from '../../components/ui';
import { SUPPORTED_LANGUAGES, getLanguage, t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';

type Scope = 'user' | 'server';

/**
 * One bot's settings, as the desktop's: this person's preferences and the bot's
 * language on this phone, and, for those allowed, how it behaves on the server.
 * Grants and storage are managed on the computer; they stay listed with why.
 */
export function BotSettingsScreen({ navigation, route }: ScreenProps<'BotSettings'>) {
  const { key, botId } = route.params;
  const session = monky.session(key);
  useBus(session?.bus, ['chat.commands_updated', 'server.roles_updated', 'server.updated']);
  const [snapshot, setSnapshot] = useState<BotSettingsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [scope, setScope] = useState<Scope>('user');
  const [drafts, setDrafts] = useState<Partial<Record<Scope, BotSettingsDraft>>>({});
  const [locale, setLocale] = useState<BotLocale | 'auto'>('auto');
  const [invalid, setInvalid] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const shown = useRef<BotSettingsSnapshot | null>(null);

  const accept = useCallback((next: BotSettingsSnapshot) => {
    if (!session) return;
    shown.current = next;
    setSnapshot(next);
    setStale(false);
    setDrafts({
      user: botSettingsDraft(next.definition.user, botUserSettings(session, botId)),
      ...(next.server ? { server: botSettingsDraft(next.definition.server, next.server.values) } : {}),
    });
    setLocale(botLocaleChoice(session, botId));
  }, [session, botId]);

  const load = useCallback(async () => {
    if (!session) return;
    const binding = bindSession(session);
    setLoading(true);
    setFailed(false);
    try {
      const parsed = botSettingsSnapshotSchema.safeParse(await session.client.sendRequest<unknown>(MessageType.BOT_SETTINGS_GET, { botId }));
      if (binding.failure()) return;
      if (!parsed.success || parsed.data.bot.botId !== botId) throw new Error(t('botSettings.invalidResponse'));
      accept(parsed.data);
    } catch (error) {
      if (binding.failure()) return;
      setFailed(true);
      reportError(null, error instanceof Error ? botRequestError(error) : t('botSettings.loadFailed'));
    } finally {
      if (!binding.failure()) setLoading(false);
    }
  }, [session, botId, accept]);

  useEffect(() => {
    if (!session) {
      navigation.goBack();
      return undefined;
    }
    void load();
    // Someone else saved, or the bot changed what it declares: what is shown is marked out of date.
    return session.events.on(`message.${MessageType.BOT_SETTINGS_SNAPSHOT}`, (payload: unknown) => {
      const parsed = botSettingsSnapshotSchema.safeParse(payload);
      const current = shown.current;
      if (!parsed.success || parsed.data.bot.botId !== botId || !current) return;
      if (parsed.data.bot.schemaRevision !== current.bot.schemaRevision
        || (current.server !== undefined && parsed.data.server?.revision !== current.server.revision)) setStale(true);
    });
  }, [session, botId, load, navigation]);

  const bot = snapshot?.bot ?? session?.stores.chat.getCommandBots()?.find(entry => entry.botId === botId);
  useLayoutEffect(() => { navigation.setOptions({ title: bot?.name ?? t('botSettings.title') }); });
  if (!session) return null;
  const { server } = session.stores;
  const canConfigure = !!snapshot && canConfigureBot(snapshot.bot, server);
  const canManage = !!snapshot && canManageBot(snapshot.bot, server);
  const hasServerScope = !!snapshot && snapshot.bot.hasServerSettings && canConfigure && !!snapshot.definition.server && !!snapshot.server;
  const shownScope: Scope = scope === 'server' && hasServerScope ? 'server' : 'user';
  const formLocale = resolveBotLocale(locale === 'auto' ? getLanguage() : locale);
  const form = snapshot ? localizeBotSettingsForm(snapshot.definition, shownScope, formLocale) : undefined;
  const draft = drafts[shownScope];
  const blocked = loading || saving || stale || !snapshot;

  const change = (values: BotFormValues) => {
    if (!draft) return;
    setInvalid(undefined);
    setDrafts(current => ({ ...current, [shownScope]: { ...draft, values } }));
  };

  const restore = () => {
    if (!draft) return;
    const reset = resetBotSettingsDraft(form, draft);
    if (!reset) return reportError(null, t('botSettings.invalidResponse'));
    setDrafts(current => ({ ...current, [shownScope]: reset }));
    if (shownScope === 'user') setLocale('auto');
    reportSuccess(t('botSettings.resetHint'));
  };

  const save = async () => {
    if (!snapshot || !draft || blocked) return;
    const changes = botSettingsSave(form, draft, t('botSettings.invalidResponse'));
    if (!changes.success) {
      setInvalid(changes.field || undefined);
      reportError(null, changes.message);
      return;
    }
    if (shownScope === 'user') {
      try {
        saveBotPreferences(session, botId, changes.overrides, locale);
        setDrafts(current => ({ ...current, user: botSettingsDraft(snapshot.definition.user, botUserSettings(session, botId)) }));
        reportSuccess(t('botSettings.savedUser'));
      } catch {
        reportError(null, t('botSettings.saveFailed'));
      }
      return;
    }
    if (!canConfigure || !snapshot.server) return reportError(null, t('botSettings.permissionDenied'));
    const binding = bindSession(session);
    setSaving(true);
    try {
      const parsed = botSettingsSnapshotSchema.safeParse(await session.client.sendRequest<unknown>(MessageType.BOT_SETTINGS_UPDATE, {
        botId, schemaRevision: snapshot.bot.schemaRevision, expectedRevision: snapshot.server.revision, patch: changes.patch,
      }));
      if (binding.failure()) return;
      if (!parsed.success || parsed.data.bot.botId !== botId) throw new Error(t('botSettings.invalidResponse'));
      accept(parsed.data);
      reportSuccess(t('botSettings.savedServer'));
    } catch (error) {
      if (!binding.failure()) reportError(null, error instanceof Error ? botRequestError(error) : t('botSettings.saveFailed'));
    } finally {
      if (!binding.failure()) setSaving(false);
    }
  };

  const scopes: Array<{ value: Scope; label: string }> = [
    { value: 'user', label: t('botSettings.userTab') },
    ...(hasServerScope ? [{ value: 'server' as const, label: t('botSettings.serverTab') }] : []),
  ];
  const manageOnDesktop = t('desktopOnly.panelNotice', { feature: t('bots.managementFeature') });

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {bot ? (
        <View style={styles.header}>
          <Avatar name={bot.name} uri={resolveImageUrl(bot.avatarUrl, session.client.getHttpBaseUrl())} size={48} />
          <View style={styles.headerText}>
            <Text style={styles.name}>{bot.name}</Text>
            <Text style={styles.state}>{t(bot.online ? 'botSettings.online' : 'botSettings.offline')}</Text>
          </View>
        </View>
      ) : null}
      {loading && !snapshot ? <ActivityIndicator color={colors.accentPrimary} /> : null}
      {failed && !snapshot ? <Button label={t('botSettings.reload')} variant="secondary" icon="refresh" onPress={() => void load()} /> : null}
      {snapshot && !snapshot.bot.online ? <Text style={styles.notice}>{t('botSettings.offlineHint')}</Text> : null}
      {snapshot && canManage && snapshot.bot.permissions?.reviewRequired !== false ? (
        <Text style={styles.notice}>{t('botPermissions.reviewPending')}</Text>
      ) : null}
      {stale ? (
        <View style={styles.stale} accessibilityRole="alert">
          <Text style={styles.staleText}>{t('botSettings.conflict')}</Text>
          <Button label={t('botSettings.reload')} variant="secondary" icon="refresh" onPress={() => void load()} />
        </View>
      ) : null}
      {snapshot ? (
        <>
          {scopes.length > 1 ? <PillChoices label={t('botSettings.title')} value={shownScope} options={scopes} onChange={setScope} /> : null}
          <Text style={styles.description}>{t(shownScope === 'user' ? 'botSettings.userDescription' : 'botSettings.serverDescription')}</Text>
          {shownScope === 'user' ? (
            <Section icon="translate" title={t('botSettings.language')} description={t('botSettings.languageDescription')}>
              <ChoiceCards value={locale} onChange={setLocale} options={[
                { value: 'auto', label: t('botSettings.languageAuto'), description: t('botSettings.languageAutoDescription') },
                ...BOT_LOCALES.map(code => ({ value: code, label: SUPPORTED_LANGUAGES.find(language => language.code === code)?.label ?? code })),
              ]} />
            </Section>
          ) : null}
          {form && draft ? (
            <BotFields session={session} fields={form.fields} values={draft.values} onChange={change} disabled={blocked}
              invalidField={invalid} />
          ) : <Text style={styles.description}>{t('botSettings.noPreferences')}</Text>}
          {shownScope === 'user' && snapshot.bot.capabilities.downloadsSound ? (
            <Card title={t('botSettings.askFileName')} description={t('botChat.downloadDesktopOnly')} />
          ) : null}
          <View style={styles.actions}>
            <Button label={t('botSettings.defaults')} variant="secondary" disabled={blocked || !form} onPress={restore} style={styles.action} />
            <Button label={saving ? t('botSettings.saving') : t('common.save')} busy={saving} disabled={blocked || (!form && shownScope === 'server')}
              onPress={() => void save()} style={styles.action} />
          </View>
          {canManage ? (
            <Section icon="admin-panel-settings" title={t('bots.managementFeature')}>
              <Card title={t('bots.managementFeature')} description={manageOnDesktop} />
            </Section>
          ) : null}
        </>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.lg },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  headerText: { flex: 1, gap: 2 },
  name: { fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary },
  state: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  notice: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  description: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  stale: {
    gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.warning,
    backgroundColor: translucent(colors.warning, 8),
  },
  staleText: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textPrimary },
  actions: { flexDirection: 'row', gap: spacing.sm },
  action: { flex: 1 },
});
