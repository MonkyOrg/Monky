import { coreTextsPtBR } from './pt-BR';
import { coreTextsEn } from './en';

/**
 * Text the core shows the person: failures of the connection, protocol errors,
 * bot form validation. The strings live here, once; each app spreads the
 * catalogs into its own (`...coreTextsPtBR`) and tells the core which language
 * is in use and how to look a key up, so a key the app overrides still wins.
 */
export type CoreTextKey = keyof typeof coreTextsPtBR;
export type CoreTextMap = Record<CoreTextKey, string>;
export type TextParams = Record<string, string | number>;
/** The languages every Monky client speaks. */
export type CoreLanguage = 'pt-BR' | 'en';

export const CORE_TEXTS: Readonly<Record<CoreLanguage, CoreTextMap>> = { 'pt-BR': coreTextsPtBR, en: coreTextsEn };

export interface CoreTextProvider {
  t(key: CoreTextKey, params?: TextParams): string;
  /** The language in use, also for dates and numbers. */
  language(): CoreLanguage;
}

/** Replaces `{name}` with `params.name`; a placeholder without a value stays as written. */
export function interpolate(template: string, params?: TextParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => params[name] !== undefined ? String(params[name]) : match);
}

let provider: CoreTextProvider = {
  t: (key, params) => interpolate(coreTextsPtBR[key], params),
  language: () => 'pt-BR',
};

/** Called once by each app, before the core shows anything. */
export function setCoreTextProvider(next: CoreTextProvider): void {
  provider = next;
}

export function coreText(key: CoreTextKey, params?: TextParams): string {
  return provider.t(key, params);
}

export function coreLanguage(): CoreLanguage {
  return provider.language();
}
