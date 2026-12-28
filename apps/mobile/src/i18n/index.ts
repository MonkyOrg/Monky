import { getLocales } from 'expo-localization';
import { EventBus, interpolate, setCoreTextProvider, type CoreLanguage } from '@monky/client-core';
import { keyValueStorage } from '../platform/storage';
import { ptBR } from './pt-BR';
import { en } from './en';

export type TranslationKey = keyof typeof ptBR;
export type TranslationMap = Record<TranslationKey, string>;
export type SupportedLanguage = CoreLanguage;

export const SUPPORTED_LANGUAGES: ReadonlyArray<{ code: SupportedLanguage; label: string }> = [
  { code: 'pt-BR', label: 'Português (Brasil)' },
  { code: 'en', label: 'English' },
];

const CATALOGS: Record<SupportedLanguage, TranslationMap> = { 'pt-BR': ptBR, en };
const STORAGE_KEY = 'monky_language';

function isSupported(value: unknown): value is SupportedLanguage {
  return SUPPORTED_LANGUAGES.some(language => language.code === value);
}

/** The system's language when the person never chose one; Portuguese otherwise. */
function systemLanguage(): SupportedLanguage {
  for (const locale of getLocales()) {
    const match = SUPPORTED_LANGUAGES.find(language => language.code.split('-')[0] === locale.languageCode);
    if (match) return match.code;
  }
  return 'pt-BR';
}

const stored = keyValueStorage.getItem(STORAGE_KEY);
let current: SupportedLanguage = isSupported(stored) ? stored : systemLanguage();

export const i18nEvents = new EventBus<{ 'language.changed': SupportedLanguage }>();

export function getLanguage(): SupportedLanguage {
  return current;
}

export function setLanguage(language: SupportedLanguage): void {
  if (language === current) return;
  current = language;
  keyValueStorage.setItem(STORAGE_KEY, language);
  i18nEvents.emit('language.changed', language);
}

/** Translates `key`, replacing `{placeholders}`; a key missing in English falls back to Portuguese. */
export function t(key: TranslationKey, params?: Record<string, string | number>): string {
  return interpolate(CATALOGS[current][key] ?? ptBR[key] ?? key, params);
}

setCoreTextProvider({ t, language: getLanguage });
