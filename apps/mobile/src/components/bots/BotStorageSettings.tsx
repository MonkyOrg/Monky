import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text } from 'react-native';
import {
  BOT_STORAGE_LIMITS, MessageType, botStorageInfoSchema, botStorageLevelEventSchema,
  type BotDeviceStorageEntry, type BotStorageInfo, type BotStorageUsage,
} from '@monky/shared';
import {
  BOT_STORAGE_LIMIT_MB, botDeviceStorageScope, botRequestError, botStorageDecisions, botStorageLimitBytes, botStorageNote,
  botStorageUsedPercent, formatBytes,
} from '@monky/client-core';
import { botStorage, onBotStorageChanged } from '../../app/miniapps/storage';
import type { MobileSession } from '../../app/monky';
import { bindSession, confirmAction } from '../../app/serverAdmin';
import { mobileLog } from '../../platform/log';
import { t } from '../../i18n';
import { SettingInput } from '../../screens/admin/settingControls';
import { colors, fontSize, fonts } from '../../theme';
import { reportError, reportSuccess } from '../feedback';
import { UsageBar } from '../UsageBar';
import { Button, ChoiceCards, Section } from '../ui';

const LEVEL_TONES = { ok: colors.accentPrimary, near_full: colors.warning, full: colors.danger } as const;

/** What a bot keeps in one place: how much of its space, how many items, and a warning when it is running out. */
export function BotStorageUsageView({ usage }: { usage: BotStorageUsage }) {
  return (
    <>
      <UsageBar label={t('botStorage.used', { used: formatBytes(usage.usedBytes), total: formatBytes(usage.maxBytes) })}
        percent={botStorageUsedPercent(usage)} tone={LEVEL_TONES[usage.level]} />
      <Text style={styles.text}>{t('botStorage.objects', { count: usage.objectCount, max: usage.maxObjects })}</Text>
      {usage.level !== 'ok' ? (
        <Text style={[styles.text, { color: LEVEL_TONES[usage.level] }]} accessibilityRole="alert">
          {t(usage.level === 'full' ? 'botStorage.full' : 'botStorage.nearFull')}
        </Text>
      ) : null}
    </>
  );
}

/**
 * A bot's space on this server and on this phone, as the desktop's Storage tab.
 * Only people who manage bots receive the server part; everyone else sees just
 * their own phone.
 */
export function BotStorageSettings({ session, botId, botName, canManage }: {
  session: MobileSession;
  botId: string;
  botName: string;
  canManage: boolean;
}) {
  const [info, setInfo] = useState<BotStorageInfo | null>(null);
  const [device, setDevice] = useState<BotDeviceStorageEntry | null>(null);
  const [deviceFailed, setDeviceFailed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The reading in progress: only the last one tells what is shown, and none does after the page closed. */
  const reading = useRef(0);
  const working = useRef(false);
  const deviceId = useRef<string | null>(null);

  const deviceEntry = useCallback((): Promise<BotDeviceStorageEntry> => {
    const scope = botDeviceStorageScope(session.stores.server, session.client.getCurrentServerUrl(), botId, botName);
    return scope ? botStorage().entry(scope) : Promise.reject(new Error('Incomplete storage scope.'));
  }, [session, botId, botName]);

  const loadDevice = useCallback(async () => {
    const request = reading.current;
    try {
      const entry = await deviceEntry();
      if (request !== reading.current) return;
      deviceId.current = entry.id;
      setDevice(entry);
      setDeviceFailed(false);
    } catch (error) {
      mobileLog.warn('STORE', 'Could not read what a bot stored on this phone', { error: String(error) });
      if (request === reading.current) setDeviceFailed(true);
    }
  }, [deviceEntry]);

  const answered = useCallback(async (response: Promise<unknown>): Promise<BotStorageInfo> => {
    const parsed = botStorageInfoSchema.safeParse(await response);
    if (!parsed.success || parsed.data.botId !== botId) throw new Error(t('botSettings.invalidResponse'));
    return parsed.data;
  }, [botId]);

  const load = useCallback(async () => {
    const current = ++reading.current;
    const binding = bindSession(session);
    setFailed(false);
    try {
      const next = await answered(session.client.sendRequest(MessageType.BOT_STORAGE_INFO_GET, { botId }));
      if (current !== reading.current || binding.failure()) return;
      setInfo(next);
      await loadDevice();
    } catch (error) {
      if (current !== reading.current || binding.failure()) return;
      setFailed(true);
      reportError(null, error instanceof Error && error.message ? botRequestError(error) : t('botStorage.loadFailed'));
    }
  }, [session, botId, answered, loadDevice]);

  useEffect(() => {
    void load();
    const off = [
      session.events.on(`message.${MessageType.BOT_STORAGE_LEVEL}`, (payload: unknown) => {
        const parsed = botStorageLevelEventSchema.safeParse(payload);
        if (!parsed.success || parsed.data.botId !== botId) return;
        setInfo(current => current?.server ? { ...current, server: { ...current.server, usage: parsed.data.usage } } : current);
      }),
      // The server part exists only for people who manage bots, so a role change asks again.
      session.bus.on('server.roles_updated', () => { if (!working.current) void load(); }),
      onBotStorageChanged(scopeId => { if (scopeId === deviceId.current && !working.current) void loadDevice(); }),
    ];
    return () => {
      reading.current++;
      for (const remove of off) remove();
    };
  }, [session, botId, load, loadDevice]);

  const run = async (place: 'server' | 'device', success: string, action: () => Promise<void>) => {
    if (working.current) return;
    const binding = bindSession(session);
    working.current = true;
    setBusy(true);
    try {
      await action();
      if (!binding.failure()) reportSuccess(success);
    } catch (error) {
      if (!binding.failure()) {
        reportError(null, place === 'server' && error instanceof Error && error.message ? botRequestError(error) : t('botStorage.saveFailed'));
      }
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const saveLimit = (place: 'server' | 'device', typed: string) => {
    const maxBytes = botStorageLimitBytes(typed);
    if (maxBytes === null) return reportError(null, t('botStorage.limitInvalid', BOT_STORAGE_LIMIT_MB));
    void run(place, t('botStorage.limitSaved'), async () => {
      if (place === 'server') setInfo(await answered(session.client.sendRequest(MessageType.BOT_STORAGE_LIMIT_UPDATE, { botId, maxBytes })));
      else setDevice(await botStorage().setQuota((await deviceEntry()).scope, maxBytes));
    });
  };

  const clear = async (place: 'server' | 'device', usage: BotStorageUsage) => {
    const binding = bindSession(session);
    const agreed = await confirmAction({
      title: t(place === 'server' ? 'botStorage.clearServerTitle' : 'botStorage.clearDeviceTitle'),
      message: t(place === 'server' ? 'botStorage.clearServerConfirm' : 'botStorage.clearDeviceConfirm', {
        bot: botName, size: formatBytes(usage.usedBytes),
      }),
      confirm: t('botStorage.clear'), destructive: true,
    });
    if (!agreed || binding.failure()) return;
    await run(place, t(place === 'server' ? 'botStorage.serverCleared' : 'botStorage.deviceCleared'), async () => {
      if (place === 'server') return setInfo(await answered(session.client.sendRequest(MessageType.BOT_STORAGE_CLEAR, { botId })));
      await botStorage().clear((await deviceEntry()).id);
      setDevice(await deviceEntry());
    });
  };

  if (!info) {
    return failed
      ? <Button label={t('botSettings.reload')} variant="secondary" icon="refresh" onPress={() => void load()} />
      : <ActivityIndicator color={colors.accentPrimary} accessibilityLabel={t('botStorage.loading')} />;
  }
  const limit = (place: 'server' | 'device', usage: BotStorageUsage) => (
    <SettingInput label={t('botStorage.limit')} keyboardType="number-pad" pending={busy}
      hint={t('botStorage.limitHint', {
        min: formatBytes(BOT_STORAGE_LIMITS.minQuotaBytes), max: formatBytes(BOT_STORAGE_LIMITS.maxQuotaBytes),
        object: formatBytes(BOT_STORAGE_LIMITS.objectBytes),
      })}
      persisted={String(Math.round(usage.maxBytes / (1024 * 1024)))} onCommit={value => saveLimit(place, value)} />
  );
  const serverNote = info.server ? botStorageNote('server', info.server) : null;
  const deviceNote = botStorageNote('device', info.device);
  return (
    <>
      {info.server ? (
        <Section icon="dns" title={t('botStorage.serverTitle')} description={t('botStorage.serverDescription')}>
          {serverNote ? <Text style={styles.text}>{serverNote}</Text> : null}
          <BotStorageUsageView usage={info.server.usage} />
          {canManage ? (
            <>
              {limit('server', info.server.usage)}
              <Button label={t('botStorage.clearServer')} icon="delete" variant="danger" disabled={busy || !info.server.usage.objectCount}
                onPress={() => { if (info.server) void clear('server', info.server.usage); }} />
            </>
          ) : null}
        </Section>
      ) : null}
      <Section icon="smartphone" title={t('botStorage.deviceTitle')} description={t('botStorage.deviceDescription')}>
        {deviceNote ? <Text style={styles.text}>{deviceNote}</Text> : null}
        {deviceFailed ? <Text style={styles.text}>{t('botStorage.deviceUnavailable')}</Text> : null}
        {device && !deviceFailed ? (
          <>
            <BotStorageUsageView usage={device.usage} />
            <Text style={styles.label}>{t('botStorage.decision')}</Text>
            <ChoiceCards value={device.decision} options={botStorageDecisions().map(choice => ({ ...choice, disabled: busy }))}
              onChange={decision => {
                if (decision !== device.decision) {
                  void run('device', t('botStorage.decisionSaved'), async () => setDevice(await botStorage().setDecision(device.scope, decision)));
                }
              }} />
            {limit('device', device.usage)}
            <Button label={t('botStorage.clearDevice')} icon="delete" variant="danger" disabled={busy || !device.usage.objectCount}
              onPress={() => void clear('device', device.usage)} />
          </>
        ) : null}
      </Section>
    </>
  );
}

const styles = StyleSheet.create({
  text: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
});
