import {
  LIMITS, type NativeLiveFormCreate, type NativeLiveFormField, type ResourceAudience,
} from '@monky/shared';
import { coreText as t } from '../i18n/text';
import { durationMinutes, type DurationUnit } from './duration';

/** The kinds of question a person builds a live form with; several become the same protocol field. */
export type NativeFormDraftType =
  | 'short_text'
  | 'long_text'
  | 'integer'
  | 'boolean'
  | 'select'
  | 'multi_select'
  | 'dropdown'
  | 'rating';

export const NATIVE_FORM_DRAFT_TYPES: readonly NativeFormDraftType[] = [
  'short_text', 'long_text', 'integer', 'boolean', 'select', 'multi_select', 'dropdown', 'rating',
];

export function isNativeFormDraftType(value: string | undefined): value is NativeFormDraftType {
  return NATIVE_FORM_DRAFT_TYPES.some(type => type === value);
}

/** A question being built: its choices are kept while it changes type, so switching back loses nothing. */
export interface NativeFormDraftField {
  id: string;
  label: string;
  type: NativeFormDraftType;
  required: boolean;
  choices: string[];
}

/** Whether a question of this kind lists choices. */
export function nativeFormDraftHasChoices(type: NativeFormDraftType): boolean {
  return type === 'select' || type === 'multi_select' || type === 'dropdown';
}

/** A new required short-text question, with two choices ready for when it becomes a choice. */
export function newNativeFormDraftField(number: number): NativeFormDraftField {
  return {
    id: `field_${number}`,
    label: '',
    type: 'short_text',
    required: true,
    choices: [t('liveForm.defaultChoice', { number: 1 }), t('liveForm.defaultChoice', { number: 2 })],
  };
}

/** The questions as the protocol describes them. */
export function nativeFormFields(fields: readonly NativeFormDraftField[]): NativeLiveFormField[] {
  return fields.map((field): NativeLiveFormField => {
    const common = { name: field.id, label: field.label.trim(), required: field.required };
    if (field.type === 'short_text') return { ...common, type: 'text', multiline: false, maxLength: 500 };
    if (field.type === 'long_text') return { ...common, type: 'text', multiline: true, maxLength: 4000 };
    if (field.type === 'integer') return { ...common, type: 'integer' };
    if (field.type === 'boolean') return { ...common, type: 'boolean' };
    if (field.type === 'rating') return { ...common, type: 'rating' };
    const choices = field.choices.map((label, index) => ({ value: `choice_${index + 1}`, label: label.trim() }));
    if (field.type === 'select') return { ...common, type: 'select', presentation: 'buttons', choices };
    if (field.type === 'dropdown') return { ...common, type: 'select', presentation: 'dropdown', choices };
    return { ...common, type: 'multi-select', choices };
  });
}

/** The title, description and duration a live form may be published with. */
export function nativeFormDetailsValid(details: { title: string; description: string; duration: string; unit: DurationUnit }): boolean {
  const minutes = durationMinutes(details.duration, details.unit);
  const title = details.title.trim();
  return title.length >= 1 && title.length <= 100 && details.description.length <= 1000
    && Number.isInteger(minutes) && minutes >= 1 && minutes <= 43_200;
}

/** Every question has a name, and every choice list two to the limit of distinct, named choices. */
export function nativeFormFieldsValid(fields: readonly NativeFormDraftField[]): boolean {
  return fields.length >= 1 && fields.length <= LIMITS.MAX_BOT_FORM_FIELDS
    && fields.every(field => field.label.trim().length >= 1 && field.label.trim().length <= 100
      && (!nativeFormDraftHasChoices(field.type) || (field.choices.length >= 2
        && field.choices.length <= LIMITS.MAX_BOT_FORM_CHOICES
        && field.choices.every(choice => choice.trim().length >= 1 && choice.trim().length <= 80)
        && new Set(field.choices.map(choice => choice.trim().toLocaleLowerCase())).size === field.choices.length)));
}

/** What publishing the form sends. */
export function nativeFormCreatePayload(draft: {
  channelId: string; title: string; description: string; duration: string; unit: DurationUnit;
  anonymous: boolean; fields: readonly NativeFormDraftField[]; audience: ResourceAudience;
}): NativeLiveFormCreate {
  return {
    channelId: draft.channelId,
    durationMinutes: durationMinutes(draft.duration, draft.unit),
    form: {
      title: draft.title.trim(),
      description: draft.description.trim() || undefined,
      fields: nativeFormFields(draft.fields),
      submitLabel: t('liveForm.submit'),
      anonymous: draft.anonymous,
    },
    audience: draft.audience,
  };
}
