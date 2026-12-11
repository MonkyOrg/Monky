import {
  resolveBotLocale, type BotFormValues, type BotLocale, type SlashCommand,
} from '@monky/shared';
import {
  EventBus, botLocalePreference, botPreferenceScope, botUserPreference, commandVoiceContextKey, commandVoiceError,
  restoreBotLocalePreferences, restoreBotUserPreferences, translateProtocolError, updateBotPreferences,
  type BotPreferences, type BotVoiceContext,
} from '@monky/client-core';
import { getLanguage } from '../i18n';
import { mobileLog } from '../platform/log';
import { readJson, writeJson } from '../platform/storage';
import { monky, type MobileSession } from './monky';

const BOT_PREFERENCES_KEY = 'monky_bot_preferences';

/** A person's bot settings or language changed on this phone; `scope` names the bot of the server. */
export const botPreferenceEvents = new EventBus<{ changed: { scope: string; customChanged: boolean } }>();

let cached: BotPreferences | null = null;

function stored(): BotPreferences {
  if (cached) return cached;
  const value = readJson(BOT_PREFERENCES_KEY);
  const record = typeof value === 'object' && value !== null ? value : {};
  const user = restoreBotUserPreferences('user' in record ? record.user : undefined);
  const locales = restoreBotLocalePreferences('locales' in record ? record.locales : undefined);
  if (!user || !locales) mobileLog.warn('STORE', 'Unreadable bot preferences were discarded.');
  cached = { user: user ?? {}, locales: locales ?? {} };
  return cached;
}

/** The key this person's preferences for one bot of this server are kept under; null while signed out. */
export function botScope(session: MobileSession, botId: string): string | null {
  const server = session.stores.server;
  const serverId = server.serverDetails?.id;
  const invokerId = server.currentUser?.id;
  if (!serverId || !invokerId) return null;
  return botPreferenceScope({ serverUrl: session.client.getCurrentServerUrl(), serverId, invokerId, botId });
}

/** The language a bot answers this person in: their choice for it, else the app's. */
export function botLocaleFor(session: MobileSession, botId: string): BotLocale {
  const scope = botScope(session, botId);
  const preference = scope ? botLocalePreference(stored(), scope) : 'auto';
  return resolveBotLocale(preference === 'auto' ? getLanguage() : preference);
}

export function botLocaleChoice(session: MobileSession, botId: string): BotLocale | 'auto' {
  const scope = botScope(session, botId);
  return scope ? botLocalePreference(stored(), scope) : 'auto';
}

export function botUserSettings(session: MobileSession, botId: string): BotFormValues {
  const scope = botScope(session, botId);
  return scope ? botUserPreference(stored(), scope) : {};
}

/** What a command or a choice carries of this person's own settings for the bot, when there are any. */
export function userSettingsPayload(session: MobileSession, botId: string): { userSettings?: BotFormValues } {
  const values = botUserSettings(session, botId);
  return Object.keys(values).length ? { userSettings: values } : {};
}

/** Saves one bot's personal settings and language; throws when the session changed or a value is refused. */
export function saveBotPreferences(session: MobileSession, botId: string, values: BotFormValues, locale: BotLocale | 'auto'): void {
  const scope = botScope(session, botId);
  if (!scope) throw new Error('No session for these bot preferences.');
  const next = updateBotPreferences(stored(), scope, values, locale);
  cached = { user: next.user, locales: next.locales };
  writeJson(BOT_PREFERENCES_KEY, cached);
  botPreferenceEvents.emit('changed', { scope, customChanged: next.customChanged });
}

/** This phone's call, as the commands of this server read it: null when it is on another server, or there is none. */
export function botVoiceContext(session: MobileSession): BotVoiceContext | null {
  const call = monky.call;
  const sessionId = session.stores.server.currentUser?.sessionId;
  if (!call || call.isEnded || call.session !== session || !sessionId || session.client.getStatus() !== 'CONNECTED') return null;
  if (session.stores.participants.get(sessionId)?.voiceState?.channelId !== call.channelId) return null;
  return { channelId: call.channelId, sessionId };
}

/** Why a command that needs a call cannot run from this phone now, if it cannot. */
export function commandVoiceProblem(session: MobileSession, command: Pick<SlashCommand, 'botId' | 'voiceRequirement'>): string | undefined {
  const error = commandVoiceError(command, botVoiceContext(session), session.stores.participants);
  return error ? translateProtocolError(error) : undefined;
}

export function commandVoiceKey(session: MobileSession, command: Pick<SlashCommand, 'botId' | 'voiceRequirement'>): string {
  return commandVoiceContextKey(command, botVoiceContext(session), session.stores.participants,
    { sessionKey: session.client.sessionKey, connectionId: session.client.getConnectionId() });
}
