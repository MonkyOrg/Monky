import { useState, type ReactNode } from 'react';
import { Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { LIMITS, type BotFormValues, type UserSummary } from '@monky/shared';
import { botInputLimits, resolveImageUrl, type BotInputField } from '@monky/client-core';
import { stageCommunityImage, stagedImagePreview } from '../../app/communityImages';
import { haptic } from '../../app/haptics';
import type { MobileSession } from '../../app/monky';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { reportError } from '../feedback';
import { Avatar, Icon, SearchField, Toggle, type IconName } from '../ui';

type Value = BotFormValues[string] | undefined;

export interface BotFieldsProps {
  session: MobileSession;
  fields: readonly BotInputField[];
  values: BotFormValues;
  onChange: (values: BotFormValues) => void;
  disabled?: boolean;
  /** The channel images are staged for; image fields stay visible but cannot add without one. */
  imageChannelId?: string;
  /** The field the last attempt refused; it is marked until it changes. */
  invalidField?: string;
  /** A search field of a command: drawn by its composer, which runs the search. */
  renderAutocomplete?: (field: BotInputField) => ReactNode;
  /** The questions of a page of their own, instead of the parameters inside a message or a composer. */
  page?: boolean;
  /** What a field shows next to its name, such as the composer's "remove parameter". */
  renderAccessory?: (field: BotInputField) => ReactNode;
  /** A line under a field, such as the composer's validation of a parameter. */
  fieldError?: (field: BotInputField) => string | undefined;
}

/**
 * The questions bots and native forms ask, as the desktop's bot fields draw
 * them: text, numbers, switches, choices, members, lists, images, several
 * choices and ratings. Values stay as typed; converting them is the caller's.
 */
export function BotFields(props: BotFieldsProps) {
  const set = (name: string, value: Value) => {
    const next: BotFormValues = { ...props.values };
    if (value === undefined) delete next[name];
    else next[name] = value;
    props.onChange(next);
  };
  return (
    <View style={[styles.fields, props.page && styles.fieldsPage]}>
      {props.fields.map(field => {
        const limits = botInputLimits(field);
        const clearable = !field.required && !props.disabled && props.values[field.name] !== undefined;
        const error = props.fieldError?.(field);
        const invalid = props.invalidField === field.name || !!error;
        return (
          <View key={field.name} style={[styles.field, props.page && styles.fieldPage]}>
            <View style={styles.heading}>
              <Text style={[styles.label, props.page && styles.labelPage]}>
                {field.label}{field.required ? <Text style={styles.required}> *</Text> : null}
              </Text>
              {props.page && clearable ? (
                <Pressable accessibilityRole="button" accessibilityLabel={`${t('common.clear')}: ${field.label}`} hitSlop={12}
                  onPress={() => set(field.name, undefined)}>
                  <Text style={styles.clear}>{t('common.clear')}</Text>
                </Pressable>
              ) : null}
              {props.renderAccessory?.(field)}
            </View>
            {field.description ? <Text style={styles.description}>{field.description}</Text> : null}
            <FieldControl {...props} field={field} value={props.values[field.name]} invalid={invalid}
              onValue={value => set(field.name, value)} />
            {limits ? <Text style={styles.limits}>{limits}</Text> : null}
            {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
          </View>
        );
      })}
    </View>
  );
}

function FieldControl(props: BotFieldsProps & { field: BotInputField; value: Value; invalid: boolean; onValue: (value: Value) => void }) {
  const { field, value, disabled = false, invalid, onValue } = props;
  switch (field.type) {
    case 'text':
    case 'integer':
      return (
        <TextInput
          style={[styles.input, field.type === 'text' && field.multiline && styles.multiline, invalid && styles.invalid]}
          value={typeof value === 'string' || typeof value === 'number' ? String(value) : ''}
          onChangeText={text => onValue(text === '' ? undefined : text)}
          placeholder={field.placeholder ?? t(field.type === 'integer' ? 'botChat.integerPlaceholder' : 'botChat.textPlaceholder')}
          placeholderTextColor={colors.textMuted}
          selectionColor={colors.accentPrimary}
          keyboardType={field.type === 'integer' ? 'numbers-and-punctuation' : 'default'}
          multiline={field.type === 'text' && field.multiline === true}
          maxLength={field.type === 'integer' ? 30 : field.maxLength ?? LIMITS.MAX_MESSAGE_LENGTH}
          editable={!disabled}
          accessibilityLabel={field.label}
        />
      );
    case 'boolean':
      return (
        <View style={styles.switchRow}>
          <Text style={styles.switchText}>{t(typeof value === 'boolean' ? value ? 'botChat.switchOn' : 'botChat.switchOff' : 'botChat.skipped')}</Text>
          <Toggle value={value === true} onChange={onValue} label={field.label} disabled={disabled} />
        </View>
      );
    case 'select':
      return field.presentation === 'buttons' ? (
        <View style={[styles.choices, invalid && styles.invalid]} accessibilityRole="radiogroup" accessibilityLabel={field.label}>
          {field.choices.map((choice, index) => (
            <Choice key={choice.value} label={choice.label} selected={value === choice.value} disabled={disabled} first={index === 0}
              onPress={() => onValue(!field.required && value === choice.value ? undefined : choice.value)} />
          ))}
        </View>
      ) : (
        <Dropdown label={field.label} disabled={disabled} invalid={invalid} required={!!field.required}
          placeholder={field.placeholder ?? t('botChat.choose')} value={typeof value === 'string' ? value : undefined}
          choices={field.choices.map(choice => ({ value: choice.value, label: choice.label, description: choice.description }))}
          onValue={onValue} />
      );
    case 'user': {
      const members = props.session.stores.server.getHumanMembersInDisplayOrder();
      return (
        <Dropdown label={field.label} disabled={disabled} invalid={invalid} required={!!field.required}
          placeholder={field.placeholder ?? t('botChat.chooseMember')} value={typeof value === 'string' ? value : undefined}
          choices={members.map(member => ({ value: member.id, label: member.nickname, member }))}
          baseUrl={props.session.client.getHttpBaseUrl()} onValue={onValue} />
      );
    }
    case 'autocomplete':
      return <>{props.renderAutocomplete?.(field)}</>;
    case 'string-list':
      return <ListField field={field} value={value} disabled={disabled} invalid={invalid} onValue={onValue} />;
    case 'image-list':
      return <ImageField session={props.session} field={field} value={value} disabled={disabled} imageChannelId={props.imageChannelId} onValue={onValue} />;
    case 'multi-select': {
      const chosen = Array.isArray(value) ? value : [];
      return (
        <View style={[styles.choices, invalid && styles.invalid]}>
          {field.choices.map((choice, index) => {
            const on = chosen.includes(choice.value);
            return (
              <Choice key={choice.value} label={choice.label} selected={on} disabled={disabled} first={index === 0} multiple
                onPress={() => {
                  const next = on ? chosen.filter(entry => entry !== choice.value) : [...chosen, choice.value];
                  onValue(next.length ? next : undefined);
                }} />
            );
          })}
        </View>
      );
    }
    case 'rating':
      return (
        <View style={styles.stars} accessibilityRole="radiogroup" accessibilityLabel={field.label}>
          {[1, 2, 3, 4, 5].map(star => {
            const filled = typeof value === 'number' && value >= star;
            return (
              <Pressable key={star} accessibilityRole="radio" accessibilityLabel={t('liveForm.ratingValue', { value: star })}
                accessibilityState={{ selected: value === star, disabled }} disabled={disabled} hitSlop={4}
                onPress={() => { haptic('selection'); onValue(!field.required && value === star ? undefined : star); }}>
                <Icon name={filled ? 'star' : 'star-outline'} size={32} color={filled ? colors.warning : colors.textMuted} />
              </Pressable>
            );
          })}
        </View>
      );
  }
}

/** One answer of a list: a round mark when only one can be chosen, a square one when several can. */
function Choice({ label, selected, disabled, onPress, first, multiple = false }: {
  label: string; selected: boolean; disabled: boolean; onPress: () => void; first: boolean; multiple?: boolean;
}) {
  const mark: IconName = multiple ? selected ? 'check-box' : 'check-box-outline-blank'
    : selected ? 'radio-button-checked' : 'radio-button-unchecked';
  return (
    <Pressable accessibilityRole={multiple ? 'switch' : 'radio'} accessibilityLabel={label}
      accessibilityState={multiple ? { checked: selected, disabled } : { selected, disabled }} disabled={disabled}
      onPress={() => { haptic('selection'); onPress(); }}
      style={({ pressed }) => [
        styles.choice, !first && styles.choiceDivider, selected && styles.choiceSelected, pressed && styles.pressed, disabled && styles.disabled,
      ]}>
      <Icon name={mark} size={20} color={selected ? colors.accentPrimary : colors.textMuted} />
      <Text style={styles.choiceText}>{label}</Text>
    </Pressable>
  );
}

interface DropdownChoice { value: string; label: string; description?: string; member?: UserSummary }

/** A choice among many that opens below its button, never as a second sheet; long lists can be searched. */
export function Dropdown({ label, placeholder, value, choices, onValue, disabled, invalid, required, baseUrl }: {
  label: string; placeholder: string; value: string | undefined; choices: readonly DropdownChoice[];
  onValue: (value: string | undefined) => void; disabled: boolean; invalid: boolean; required: boolean; baseUrl?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const selected = choices.find(choice => choice.value === value);
  const search = query.trim().toLocaleLowerCase();
  const shown = search ? choices.filter(choice => choice.label.toLocaleLowerCase().includes(search)) : choices;
  return (
    <View>
      <Pressable accessibilityRole="combobox" accessibilityLabel={label} accessibilityState={{ expanded: open, disabled }}
        accessibilityValue={{ text: selected?.label ?? placeholder }} disabled={disabled} onPress={() => setOpen(current => !current)}
        style={({ pressed }) => [styles.input, styles.dropdown, invalid && styles.invalid, pressed && styles.pressed, disabled && styles.disabled]}>
        {selected?.member ? <Avatar size={22} uri={resolveImageUrl(selected.member.avatarUrl, baseUrl ?? '')} /> : null}
        <Text style={[styles.dropdownText, !selected && styles.placeholder]} numberOfLines={1}>{selected?.label ?? placeholder}</Text>
        <Icon name={open ? 'expand-less' : 'expand-more'} size={20} />
      </Pressable>
      {open ? (
        <View style={styles.menu}>
          {choices.length > 8 ? (
            <SearchField label={t('common.search')} value={query} onChangeText={setQuery} style={styles.menuSearch} />
          ) : null}
          {!required && value !== undefined ? (
            <MenuRow label={t('botChat.clear')} icon="backspace" onPress={() => { onValue(undefined); setOpen(false); }} />
          ) : null}
          {shown.map(choice => (
            <MenuRow key={choice.value} label={choice.label} description={choice.description} selected={choice.value === value}
              member={choice.member} baseUrl={baseUrl} onPress={() => { haptic('selection'); onValue(choice.value); setOpen(false); }} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function MenuRow({ label, description, selected = false, icon, member, baseUrl, onPress }: {
  label: string; description?: string; selected?: boolean; icon?: 'backspace'; member?: UserSummary; baseUrl?: string; onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="menuitem" accessibilityLabel={label} accessibilityState={{ selected }} onPress={onPress}
      style={({ pressed }) => [styles.menuRow, selected && styles.menuRowSelected, pressed && styles.pressed]}>
      {member ? <Avatar size={24} uri={resolveImageUrl(member.avatarUrl, baseUrl ?? '')} /> : null}
      {icon ? <Icon name={icon} size={18} /> : null}
      <View style={styles.menuText}>
        <Text style={styles.menuLabel} numberOfLines={1}>{label}</Text>
        {description ? <Text style={styles.description} numberOfLines={2}>{description}</Text> : null}
      </View>
      {selected ? <Icon name="check" size={18} color={colors.accentPrimary} /> : null}
    </Pressable>
  );
}

function ListField({ field, value, disabled, invalid, onValue }: {
  field: Extract<BotInputField, { type: 'string-list' }>; value: Value; disabled: boolean; invalid: boolean; onValue: (value: Value) => void;
}) {
  const items = Array.isArray(value) ? value : [];
  const shown = items.length ? items : [''];
  const max = field.maxItems ?? LIMITS.MAX_BOT_FORM_LIST_ITEMS;
  const update = (next: string[]) => onValue(next.length === 1 && next[0] === '' ? undefined : next);
  return (
    <View style={styles.list}>
      {shown.map((item, index) => (
        <View key={index} style={styles.listRow}>
          <TextInput style={[styles.input, styles.listInput, invalid && styles.invalid]} value={item}
            onChangeText={text => update(shown.map((entry, at) => at === index ? text : entry))}
            placeholder={field.placeholder ?? t('botChat.listPlaceholder')} placeholderTextColor={colors.textMuted}
            selectionColor={colors.accentPrimary} maxLength={field.maxLength ?? LIMITS.MAX_MESSAGE_LENGTH} editable={!disabled}
            accessibilityLabel={`${field.label} ${index + 1}`} />
          <Pressable accessibilityRole="button" accessibilityLabel={t('botChat.removeItem', { index: index + 1 })} hitSlop={8}
            disabled={disabled || shown.length === 1} onPress={() => update(shown.filter((_, at) => at !== index))}
            style={[styles.iconButton, (disabled || shown.length === 1) && styles.disabled]}>
            <Icon name="close" size={18} />
          </Pressable>
        </View>
      ))}
      <Pressable accessibilityRole="button" accessibilityLabel={t('botChat.addItem')} disabled={disabled || shown.length >= max}
        onPress={() => onValue([...shown, ''])}
        style={({ pressed }) => [styles.addRow, pressed && styles.pressed, (disabled || shown.length >= max) && styles.disabled]}>
        <Icon name="add" size={18} color={colors.accentPrimary} />
        <Text style={styles.addText}>{t('botChat.addItem')}</Text>
      </Pressable>
    </View>
  );
}

function ImageField({ session, field, value, disabled, imageChannelId, onValue }: {
  session: MobileSession; field: Extract<BotInputField, { type: 'image-list' }>; value: Value; disabled: boolean;
  imageChannelId?: string; onValue: (value: Value) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const images = Array.isArray(value) ? value : [];
  const max = field.maxItems ?? LIMITS.MAX_LIVE_ACTION_IMAGES;
  const add = async () => {
    if (!imageChannelId || uploading) return;
    setUploading(true);
    try {
      const staged = await stageCommunityImage(session, imageChannelId);
      if (staged) onValue([...images, staged.ref]);
    } catch (error) {
      reportError(error, t('poll.imageUploadFailed'));
    } finally {
      setUploading(false);
    }
  };
  const blocked = disabled || uploading || images.length >= max || !imageChannelId;
  return (
    <View style={styles.images}>
      {images.length === 0 ? <Text style={styles.description}>{t('botChat.noImages')}</Text> : null}
      {images.map((ref, index) => (
        <View key={ref} style={styles.imageTile}>
          <Image source={{ uri: stagedImagePreview(ref) }} style={styles.image} accessibilityIgnoresInvertColors
            accessibilityLabel={t('botChat.imagePosition', { current: index + 1, total: images.length })} />
          <Pressable accessibilityRole="button" accessibilityLabel={t('botChat.removeImage')} disabled={disabled}
            onPress={() => { const next = images.filter(entry => entry !== ref); onValue(next.length ? next : undefined); }}
            style={styles.imageRemove}>
            <Icon name="close" size={16} color={colors.textPrimary} />
          </Pressable>
        </View>
      ))}
      <Pressable accessibilityRole="button" accessibilityLabel={t('botChat.addImage')} accessibilityState={{ disabled: blocked, busy: uploading }}
        disabled={blocked} onPress={() => void add()}
        style={({ pressed }) => [styles.imageAdd, pressed && styles.pressed, blocked && styles.disabled]}>
        <Icon name="add-photo-alternate" size={24} color={colors.accentPrimary} />
        <Text style={styles.addText}>{uploading ? t('poll.uploadingImage') : t('botChat.addImage')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  fields: { gap: spacing.md },
  fieldsPage: { gap: spacing.xl },
  field: { gap: spacing.xs },
  fieldPage: { gap: spacing.sm },
  heading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  label: { flex: 1, fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  labelPage: { fontSize: fontSize.lg },
  clear: { fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.accentPrimary },
  limits: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  required: { color: colors.dangerText },
  description: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  error: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.dangerText },
  input: {
    minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor,
    backgroundColor: colors.bgInput, color: colors.textPrimary, fontFamily: fonts.regular, fontSize: fontSize.lg,
  },
  multiline: { minHeight: 64, maxHeight: 140, paddingVertical: spacing.sm, textAlignVertical: 'top' },
  invalid: { borderColor: colors.danger },
  switchRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, minHeight: 48,
    paddingHorizontal: spacing.row, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  switchText: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textPrimary },
  choices: {
    overflow: 'hidden', borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  choice: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 48, paddingHorizontal: spacing.row, paddingVertical: spacing.sm,
  },
  choiceDivider: { borderTopWidth: 1, borderTopColor: colors.borderColor },
  choiceSelected: { backgroundColor: translucent(colors.accentPrimary, 15) },
  choiceText: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textPrimary },
  pressed: { backgroundColor: colors.bgCardHover },
  disabled: { opacity: 0.5 },
  dropdown: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dropdownText: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textPrimary },
  placeholder: { color: colors.textMuted },
  menu: {
    marginTop: spacing.xs, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor,
    backgroundColor: colors.bgPanel, paddingVertical: spacing.xs,
  },
  menuSearch: { marginHorizontal: spacing.sm, marginBottom: spacing.xs },
  menuRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.md },
  menuRowSelected: { backgroundColor: translucent(colors.accentPrimary, 15) },
  menuText: { flex: 1 },
  menuLabel: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  list: { gap: spacing.xs },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  listInput: { flex: 1 },
  iconButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: radius.full },
  addRow: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: 36, alignSelf: 'flex-start',
    paddingHorizontal: spacing.sm, borderRadius: radius.md,
  },
  addText: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.accentPrimary },
  stars: { flexDirection: 'row', gap: spacing.xs },
  images: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center' },
  imageTile: { width: 88, height: 88, borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.bgCard },
  image: { width: '100%', height: '100%' },
  imageRemove: {
    position: 'absolute', top: 4, right: 4, width: 24, height: 24, borderRadius: radius.full,
    alignItems: 'center', justifyContent: 'center', backgroundColor: translucent(colors.bgApp, 80),
  },
  imageAdd: {
    width: 88, height: 88, borderRadius: radius.md, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.borderColor,
    alignItems: 'center', justifyContent: 'center', gap: 2, padding: spacing.xs,
  },
});
