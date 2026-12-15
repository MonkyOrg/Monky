import {
  Permission, resolveBotSettingsValues,
  type BotForm, type BotFormValues, type BotSettingsPatch, type BotSettingsSummary,
} from '@monky/shared';
import type { ServerStore } from '../state/ServerStore';
import { botInputError, convertBotInputValues, initialBotInputValues } from '../chat/botInputs';

/** A settings page being edited: what it shows, what it started from, and what is kept apart from the defaults. */
export interface BotSettingsDraft {
  values: BotFormValues;
  initial: BotFormValues;
  overrides: BotFormValues;
  /** "Restore defaults" was chosen: saving drops every override instead of pinning today's defaults. */
  reset: boolean;
}

/** Values are scalars or lists of text: a copy of each list is a copy of the whole. */
function copyValues(values: BotFormValues): BotFormValues {
  return Object.fromEntries(Object.entries(values).map(([name, value]) => [name, Array.isArray(value) ? [...value] : value]));
}

/** A page opened on what is saved: the defaults, with the saved overrides on top. */
export function botSettingsDraft(form: BotForm | undefined, overrides: BotFormValues): BotSettingsDraft {
  const resolved = resolveBotSettingsValues(form, overrides);
  const values = resolved.success ? resolved.values : { ...initialBotInputValues(form?.fields ?? []), ...overrides };
  return { values, initial: copyValues(values), overrides, reset: false };
}

/** The same page back on the defaults, applied only when saved. */
export function resetBotSettingsDraft(form: BotForm | undefined, draft: BotSettingsDraft): BotSettingsDraft | null {
  const defaults = resolveBotSettingsValues(form, {});
  return defaults.success ? { ...draft, values: defaults.values, reset: true } : null;
}

function sameValue(a: BotFormValues[string] | undefined, b: BotFormValues[string] | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export type BotSettingsSave =
  | { success: true; patch: BotSettingsPatch; overrides: BotFormValues }
  /** `field` is empty when the bot's own declaration is the problem. */
  | { success: false; field: string; message: string };

/**
 * What saving a settings page changes: the server's patch, and the overrides a
 * person keeps. Untouched defaults stay implicit, and a reset clears overrides.
 */
export function botSettingsSave(form: BotForm | undefined, draft: BotSettingsDraft, invalidDeclaration: string): BotSettingsSave {
  const inputs = convertBotInputValues(form?.fields ?? [], draft.values);
  const resolved = resolveBotSettingsValues(form, inputs);
  if (!resolved.success) {
    return { success: false, field: resolved.field, message: botInputError(form?.fields ?? [], resolved.field, resolved.reason) };
  }
  const defaults = resolveBotSettingsValues(form, {});
  if (!defaults.success) return { success: false, field: '', message: invalidDeclaration };
  const patch: BotSettingsPatch = {};
  const overrides: BotFormValues = draft.reset ? {} : copyValues(draft.overrides);
  for (const field of form?.fields ?? []) {
    const value = inputs[field.name];
    if (!draft.reset && sameValue(value, draft.initial[field.name])) continue;
    const reset = value === undefined || (draft.reset && sameValue(value, defaults.values[field.name]));
    patch[field.name] = reset ? null : value;
    if (reset) delete overrides[field.name];
    else overrides[field.name] = value;
  }
  return { success: true, patch, overrides };
}

type BotAccess = Pick<ServerStore, 'hasPermission'>;

/** Whether this person may change how a bot behaves for the whole server. */
export function canConfigureBot(bot: Pick<BotSettingsSummary, 'canConfigure'>, server: BotAccess): boolean {
  return bot.canConfigure && server.hasPermission(Permission.CONFIGURE_BOTS);
}

/** Whether this person manages a bot: its grants, its storage and its installation. */
export function canManageBot(bot: Pick<BotSettingsSummary, 'canManage'>, server: BotAccess): boolean {
  return bot.canManage === true && server.hasPermission(Permission.MANAGE_BOTS);
}
