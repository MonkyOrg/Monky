import {
  botSettingsValuesSchema, normalizeBotLocale, type BotFormValues, type BotLocale,
} from '@monky/shared';

/** How many bots, servers and accounts keep their own preferences on a device; the oldest go first. */
export const MAX_BOT_PREFERENCE_SCOPES = 256;

export interface BotPreferenceScope {
  serverUrl: string;
  serverId: string;
  invokerId: string;
  botId: string;
}

/** The key one person's preferences for one bot of one server are kept under; null for an unusable server address. */
export function botPreferenceScope(details: BotPreferenceScope): string | null {
  if (!details.serverId || !details.invokerId || !details.botId) return null;
  try {
    const url = new URL(details.serverUrl);
    if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password) return null;
    const key = JSON.stringify([url.origin, url.pathname, details.serverId, details.invokerId, details.botId]);
    return key.length <= 2048 ? key : null;
  } catch {
    return null;
  }
}

function own(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** A person's saved settings for one bot, or none. */
export function botUserPreference(preferences: BotPreferences, key: string): BotFormValues {
  return own(preferences.user, key) ? { ...preferences.user[key] } : {};
}

/** A person's language for one bot, or `auto` to follow the app. */
export function botLocalePreference(preferences: BotPreferences, key: string): BotLocale | 'auto' {
  return own(preferences.locales, key) ? preferences.locales[key] : 'auto';
}

function validScope(key: string): boolean {
  return !!key && key.length <= 2048;
}

/** Saved language choices per bot; null when what was stored is unreadable and must be discarded. */
export function restoreBotLocalePreferences(value: unknown): Record<string, BotLocale> | null {
  if (value === undefined) return {};
  const entries = value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : null;
  if (!entries || entries.length > MAX_BOT_PREFERENCE_SCOPES) return null;
  const locales = new Map<string, BotLocale>();
  for (const [key, raw] of entries) {
    const locale = normalizeBotLocale(raw);
    if (!validScope(key) || !locale) return null;
    locales.set(key, locale);
  }
  return Object.fromEntries(locales);
}

/** Saved personal settings per bot; null when what was stored is unreadable and must be discarded. */
export function restoreBotUserPreferences(value: unknown): Record<string, BotFormValues> | null {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > MAX_BOT_PREFERENCE_SCOPES) return null;
  const preferences: Record<string, BotFormValues> = {};
  for (const [key, values] of entries) {
    const parsed = botSettingsValuesSchema.safeParse(values);
    if (!validScope(key) || !parsed.success) return null;
    preferences[key] = parsed.data;
  }
  return preferences;
}

export interface BotPreferences {
  user: Record<string, BotFormValues>;
  locales: Record<string, BotLocale>;
}

/**
 * One bot's personal settings and language saved over the rest, keeping at most
 * `MAX_BOT_PREFERENCE_SCOPES` of each. Throws on values a bot would refuse.
 */
export function updateBotPreferences(
  current: BotPreferences, key: string, values: BotFormValues, locale?: BotLocale | 'auto',
): BotPreferences & { customChanged: boolean } {
  if (!validScope(key)) throw new Error('Invalid individual bot preference scope.');
  const parsed = botSettingsValuesSchema.safeParse(values);
  if (!parsed.success) throw new Error('Invalid individual bot preferences.');
  const previousLocale = own(current.locales, key) ? current.locales[key] : 'auto';
  const nextLocale = locale === undefined ? previousLocale : locale === 'auto' ? 'auto' : normalizeBotLocale(locale);
  if (!nextLocale) throw new Error('Invalid individual bot language preference.');
  const previousValues = own(current.user, key) ? current.user[key] : {};
  const entries = Object.entries(current.user).filter(([scope]) => scope !== key);
  // Parsing already made a copy of its own: later changes to `values` do not reach it.
  if (Object.keys(parsed.data).length) entries.push([key, parsed.data]);
  const locales = Object.entries(current.locales).filter(([scope]) => scope !== key);
  if (nextLocale !== 'auto') locales.push([key, nextLocale]);
  return {
    user: Object.fromEntries(entries.slice(-MAX_BOT_PREFERENCE_SCOPES)),
    locales: locale === undefined ? current.locales : Object.fromEntries(locales.slice(-MAX_BOT_PREFERENCE_SCOPES)),
    customChanged: previousLocale !== nextLocale || JSON.stringify(previousValues) !== JSON.stringify(parsed.data),
  };
}
