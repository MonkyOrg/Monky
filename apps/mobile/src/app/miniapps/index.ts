import { AppState } from 'react-native';
import { ProtocolErrorCode } from '@monky/shared';
import { ProtocolRequestError, botRequestError, botScreenPlatformReason } from '@monky/client-core';
import { reportError, reportNotice } from '../../components/feedback';
import { getLanguage, i18nEvents, t } from '../../i18n';
import { mobileLog } from '../../platform/log';
import { botVoiceContext } from '../bots';
import { NORMAL_VOLUME, volumeOf } from '../call/volumes';
import { monky, type MobileSession } from '../monky';
import { preferenceEvents, preferences } from '../preferences';
import { playCue } from '../sounds';
import { MINIAPP_BRIDGE } from './bridge.generated';
import { watchMiniappBrowser } from './browserWatch';
import { Miniapps } from './Miniapps';
import { botStorage, onBotStorageChanged, openMiniappStorage } from './storage';

const callSession = (): MobileSession | null => monky.call && !monky.call.isEnded ? monky.call.session : null;

function failure(problem: 'action' | 'open' | 'permission' | 'broadcast' | 'limit', error: unknown): string {
  switch (problem) {
    case 'action': return botRequestError(error);
    case 'open': return t('botScreen.openError');
    case 'permission': return t('botChat.commandsPermissionDenied');
    case 'limit': return t('botScreen.limit');
    case 'broadcast': return error instanceof ProtocolRequestError && error.code === ProtocolErrorCode.PERMISSION_DENIED
      ? t('botScreen.broadcastDenied') : t('botScreen.broadcastFailed');
  }
}

/** The miniapps of this phone's call. */
export const miniapps: Miniapps = new Miniapps({
  bridge: MINIAPP_BRIDGE,
  session: callSession,
  room: () => {
    const session = callSession();
    const context = session && botVoiceContext(session);
    return context ? { session, ...context } : null;
  },
  media: () => {
    const session = callSession();
    if (!session || monky.call?.reconnecting) return null;
    return session.stores.server.serverDetails?.voiceMode === 'sfu' ? 'sfu' : 'p2p';
  },
  locale: getLanguage,
  volume: botId => volumeOf(preferences().miniappVolumes, botId) / NORMAL_VOLUME,
  storageEntry: scope => botStorage().entry(scope),
  openStorage: openMiniappStorage,
  onStorageChanged: onBotStorageChanged,
  watch: watchMiniappBrowser,
  appeared: screen => {
    playCue('screen_share_start');
    if (AppState.currentState !== 'active') return;
    const unavailable = botScreenPlatformReason(screen, 'mobile');
    reportNotice({
      message: [t('botScreen.invitation', { title: screen.title }), unavailable].filter(Boolean).join(' '), icon: 'web',
      ...(unavailable ? {} : { action: { label: t('botScreen.watch'), run: () => void miniapps.open(screen) } }),
    });
  },
  disappeared: () => playCue('screen_share_stop'),
  failed: (problem, error) => reportError(null, failure(problem, error)),
  ended: title => reportNotice({ message: t('botScreen.endedNotice', { title }), icon: 'web' }),
  warn: (message, error) => mobileLog.warn('UI', message, { error: error instanceof Error ? error.message : String(error) }),
});

/** Ties the miniapps to the call, for as long as the app runs. */
export function bindMiniapps(): () => void {
  const stops = [
    monky.bus.on('call.changed', () => miniapps.sync()),
    monky.bus.on('call.ended', () => miniapps.sync()),
    preferenceEvents.on('changed', () => miniapps.applyVolumes()),
    i18nEvents.on('language.changed', () => miniapps.applyLocale()),
  ];
  const state = AppState.addEventListener('change', next => miniapps.setForeground(next === 'active'));
  miniapps.sync();
  return () => {
    stops.forEach(stop => stop());
    state.remove();
  };
}
