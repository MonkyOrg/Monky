import { MaterialIcons } from '@expo/vector-icons';
import { useHeaderHeight } from '@react-navigation/elements';
import { useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import {
  ActivityIndicator, Image, Keyboard, KeyboardAvoidingView, Pressable, StyleSheet, Switch, Text, TextInput, View,
  type StyleProp, type TextInputProps, type ViewStyle,
} from 'react-native';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';
import { haptic } from '../app/haptics';
import { preferenceEvents, preferences } from '../app/preferences';
import { keyboardOffset } from '../app/keyboardOffset';
import { useBus } from '../app/useBus';
import { t } from '../i18n';

export type IconName = ComponentProps<typeof MaterialIcons>['name'];

/** Whether the keyboard is up: the bottom of the screen then sits on it, not on the gesture bar. */
export function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(Keyboard.isVisible());
  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', () => setVisible(true));
    const hidden = Keyboard.addListener('keyboardDidHide', () => setVisible(false));
    return () => { shown.remove(); hidden.remove(); };
  }, []);
  return visible;
}

/**
 * A screen whose bottom rises above the keyboard. Android draws edge to edge, so the
 * window no longer shrinks for the keyboard there either: both platforms pad the screen.
 * The screen may already be laid out under the header, and the header is counted only once.
 */
export function KeyboardScreen({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const header = useHeaderHeight();
  const [top, setTop] = useState(0);
  return (
    <KeyboardAvoidingView style={style} behavior="padding" keyboardVerticalOffset={keyboardOffset(header, top)}
      onLayout={event => setTop(event.nativeEvent.layout.y)}>
      {children}
    </KeyboardAvoidingView>
  );
}

export function Icon({ name, size = 20, color = colors.textSecondary }: { name: IconName; size?: number; color?: string }) {
  return <MaterialIcons name={name} size={size} color={color} />;
}

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';

/** The desktop's `.btn`: same variants, same radius, a pressed state instead of hover. */
export function Button({ label, accessibilityLabel = label, onPress, variant = 'primary', icon, busy = false, disabled = false, style }: {
  label: string;
  /** What a screen reader says when the text alone doesn't tell which item the button acts on. */
  accessibilityLabel?: string;
  onPress: () => void;
  variant?: ButtonVariant;
  icon?: IconName;
  busy?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const inactive = disabled || busy;
  const tone = BUTTON_TONES[variant];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: inactive, busy }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [styles.button, { backgroundColor: pressed ? tone.pressed : tone.background, borderColor: tone.border },
        inactive && styles.disabled, style]}
    >
      {busy ? <ActivityIndicator size="small" color={tone.text} /> : icon ? <Icon name={icon} size={18} color={tone.text} /> : null}
      <Text style={[styles.buttonText, { color: tone.text }]}>{label}</Text>
    </Pressable>
  );
}

const BUTTON_TONES: Record<ButtonVariant, { background: string; pressed: string; border: string; text: string }> = {
  primary: { background: colors.accentPrimary, pressed: colors.accentActive, border: colors.accentPrimary, text: colors.textPrimary },
  secondary: { background: colors.bgCard, pressed: colors.bgCardHover, border: colors.borderColor, text: colors.textPrimary },
  danger: { background: translucent(colors.danger, 15), pressed: translucent(colors.danger, 25), border: colors.danger, text: colors.dangerText },
  ghost: { background: 'transparent', pressed: colors.bgCardHover, border: 'transparent', text: colors.textSecondary },
};

/** A labelled field as the desktop's `.form-group`: label, input, hint below. */
export function Field({ label, hint, invalid = false, ...input }: TextInputProps & { label: string; hint?: string; invalid?: boolean }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        placeholderTextColor={colors.textMuted}
        selectionColor={colors.accentPrimary}
        accessibilityLabel={label}
        {...input}
        style={[styles.input, invalid && styles.inputInvalid, input.multiline && styles.inputMultiline, input.style]}
      />
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

/**
 * A search box, as the desktop's: the magnifier, the text and, once something is typed, an "x" that clears it.
 * Every search that narrows a list on the phone is this one, so they all look and behave alike.
 */
export function SearchField({ value, onChangeText, label, placeholder, style, editable = true, ...input }:
  Omit<TextInputProps, 'value' | 'onChangeText' | 'style' | 'accessibilityLabel'> & {
    value: string;
    onChangeText: (value: string) => void;
    /** What the screen reader calls the field; also the placeholder when there is none. */
    label: string;
    style?: StyleProp<ViewStyle>;
  }) {
  return (
    <View style={[styles.search, !editable && styles.disabled, style]}>
      <Icon name="search" size={20} color={colors.textMuted} />
      <TextInput
        placeholderTextColor={colors.textMuted}
        selectionColor={colors.accentPrimary}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        {...input}
        value={value}
        onChangeText={onChangeText}
        editable={editable}
        placeholder={placeholder ?? label}
        accessibilityLabel={label}
        style={styles.searchInput}
      />
      {value ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t('common.clearSearch')} accessibilityState={{ disabled: !editable }}
          disabled={!editable} hitSlop={8} onPress={() => onChangeText('')} style={({ pressed }) => [styles.searchClear, pressed && styles.cardPressed]}>
          <Icon name="close" size={18} color={colors.textMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** What an empty list shows: an icon, and why it is empty or what to do about it. */
export function EmptyState({ icon, title, text }: { icon: IconName; title?: string; text: string }) {
  return (
    <View style={styles.empty}>
      <Icon name={icon} size={32} color={colors.textMuted} />
      {title ? <Text style={styles.emptyTitle}>{title}</Text> : null}
      <Text style={styles.emptyText}>{text}</Text>
    </View>
  );
}

/** A short tag beside a name ("You", "Owner", a ban's state); `danger` marks one in force against someone. */
export function Badge({ label, tone = 'neutral' }: { label: string; tone?: 'neutral' | 'danger' }) {
  return <Text style={[styles.badge, tone === 'danger' && styles.badgeDanger]}>{label}</Text>;
}

/** A settings section: icon, title and description, then its cards. */
export function Section({ icon, title, description, children }: { icon: IconName; title: string; description?: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Icon name={icon} size={18} color={colors.accentPrimary} />
        <Text style={styles.sectionTitle}>{title}</Text>
      </View>
      {description ? <Text style={styles.sectionDescription}>{description}</Text> : null}
      <View style={styles.sectionBody}>{children}</View>
    </View>
  );
}

/** One option of a settings section: title and description, the control on the right; `leading` (a picture, a colour) on the left. */
export function Card({ title, description, children, onPress, leading }: {
  title: string; description?: string; children?: ReactNode; onPress?: () => void; leading?: ReactNode;
}) {
  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={description ? `${title}, ${description}` : title}
      style={({ pressed }) => [styles.card, pressed && onPress ? styles.cardPressed : null]}
    >
      {leading}
      <View style={styles.cardText}>
        <Text style={styles.cardTitle}>{title}</Text>
        {description ? <Text style={styles.cardDescription}>{description}</Text> : null}
      </View>
      {children}
    </Pressable>
  );
}

/** A switch in the app's colors, for one option of a card; never a checkbox. */
export function Toggle({ value, onChange, label, disabled = false }: { value: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <Switch
      value={value}
      onValueChange={next => { haptic('selection'); onChange(next); }}
      disabled={disabled}
      accessibilityLabel={label}
      trackColor={{ false: colors.bgActive, true: translucent(colors.accentPrimary, 60) }}
      thumbColor={value ? colors.accentPrimary : colors.textSecondary}
    />
  );
}

/** Mutually exclusive options as selectable cards, never radio buttons. */
export function ChoiceCards<T extends string>({ value, options, onChange }: {
  value: T;
  /** `disabled`: the choice exists but cannot be made here; its description says why. */
  options: ReadonlyArray<{
    value: T; label: string; description?: string; icon?: IconName; disabled?: boolean;
    /** A server or a person, drawn with their picture instead of an icon. */
    avatar?: { name: string; uri: string | null };
  }>;
  onChange: (value: T) => void;
}) {
  return (
    <View accessibilityRole="radiogroup" style={styles.choices}>
      {options.map(option => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ selected, disabled: option.disabled }}
            accessibilityHint={option.disabled ? option.description : undefined}
            disabled={option.disabled}
            onPress={() => { haptic('selection'); onChange(option.value); }}
            style={[styles.choice, selected && styles.choiceSelected, option.disabled && styles.disabled]}
          >
            {option.avatar ? <Avatar name={option.avatar.name} uri={option.avatar.uri} size={28} />
              : option.icon ? <Icon name={option.icon} size={20} color={selected ? colors.accentPrimary : colors.textSecondary} /> : null}
            <View style={styles.choiceBody}>
              <Text style={[styles.choiceText, selected && styles.choiceTextSelected]}>{option.label}</Text>
              {option.description ? <Text style={styles.choiceDescription}>{option.description}</Text> : null}
            </View>
            {selected ? <Icon name="check-circle" size={18} color={colors.accentPrimary} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/** A number set in steps a finger hits (− value +), read and set as one adjustable control. */
export function Stepper({ value, min, max, step = 1, text, label, lessLabel, moreLabel, disabled = false, onChange }: {
  value: number; min: number; max: number; step?: number; text: string; label: string; lessLabel: string; moreLabel: string;
  disabled?: boolean; onChange: (value: number) => void;
}) {
  const set = (next: number) => onChange(Math.max(min, Math.min(max, next)));
  return (
    <View style={styles.stepper} accessible accessibilityRole="adjustable" accessibilityLabel={label} accessibilityState={{ disabled }}
      accessibilityValue={{ min, max, now: value, text }}
      accessibilityActions={disabled ? [] : [{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={event => set(value + (event.nativeEvent.actionName === 'increment' ? step : -step))}>
      <IconButton icon="remove" label={lessLabel} disabled={disabled || value <= min} onPress={() => set(value - step)} />
      <Text style={[styles.stepperValue, disabled && styles.disabled]}>{text}</Text>
      <IconButton icon="add" label={moreLabel} disabled={disabled || value >= max} onPress={() => set(value + step)} />
    </View>
  );
}

/** A round button with only an icon, named for screen readers; `busy` shows it working. */
export function IconButton({ icon, label, onPress, disabled = false, busy = false, active = false }: {
  icon: IconName; label: string; onPress: () => void; disabled?: boolean; busy?: boolean; active?: boolean;
}) {
  const inactive = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: inactive, busy, selected: active }}
      disabled={inactive}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [styles.iconButton, active && styles.choiceSelected, pressed && styles.cardPressed, inactive && styles.disabled]}
    >
      {busy ? <ActivityIndicator size="small" color={colors.textPrimary} /> : <Icon name={icon} size={18} color={active ? colors.accentPrimary : colors.textPrimary} />}
    </Pressable>
  );
}

/** A short exclusive choice as selectable pills in a row (order, a filter's mode); never radio buttons. */
export function PillChoices<T extends string>({ value, options, onChange, label, disabled = false }: {
  value: T; options: ReadonlyArray<{ value: T; label: string }>; onChange: (value: T) => void; label: string; disabled?: boolean;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.pills}>
      {options.map(option => {
        const selected = option.value === value;
        return (
          <Pressable key={option.value} accessibilityRole="radio" accessibilityLabel={option.label} accessibilityState={{ selected, disabled }}
            disabled={disabled} onPress={() => { haptic('selection'); onChange(option.value); }}
            style={({ pressed }) => [styles.pill, selected && styles.choiceSelected, pressed && styles.cardPressed, disabled && styles.disabled]}>
            <Text style={[styles.pillText, selected && styles.choiceTextSelected]}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * The person's picture, or the first letter of their name on the accent tone when there is none, it fails
 * to load, or it is an SVG placeholder (which the phone does not draw).
 */
export function Avatar({ name, size = 36, uri }: { name: string; size?: number; uri?: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  const letter = Array.from(name.trim())[0]?.toUpperCase() ?? '?';
  if (uri && failed !== uri && !uri.startsWith('data:image/svg')) {
    return (
      <Image source={{ uri }} onError={() => setFailed(uri)} accessibilityIgnoresInvertColors
        style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]} />
    );
  }
  return (
    <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]}>
      <Text style={[styles.avatarText, { fontSize: size * 0.42 }]}>{letter}</Text>
    </View>
  );
}

/** The shape a status takes with "Status shapes" on (Accessibility), so it is told apart without colors. */
export type DotShape = 'circle' | 'square' | 'diamond' | 'ring';

export function StatusDot({ tone, color, shape }: { tone: 'online' | 'pending' | 'offline'; color?: string; shape?: DotShape }) {
  useBus(preferenceEvents, ['changed']);
  const fill = color ?? (tone === 'online' ? colors.success : tone === 'pending' ? colors.warning : colors.textDim);
  const drawn = preferences().accessibility.statusShapes ? shape ?? (tone === 'offline' ? 'ring' : 'circle') : 'circle';
  return (
    <View style={[
      styles.dot,
      drawn === 'ring' ? styles.dotRing : { backgroundColor: fill },
      drawn === 'square' && styles.dotSquare,
      drawn === 'diamond' && styles.dotDiamond,
    ]} />
  );
}

export const styles = StyleSheet.create({
  button: {
    minHeight: 44, paddingHorizontal: spacing.lg, borderRadius: radius.md, borderWidth: 1,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm,
  },
  buttonText: { fontFamily: fonts.semibold, fontSize: fontSize.lg },
  disabled: { opacity: 0.5 },
  field: { gap: spacing.xs },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary, textTransform: 'uppercase' },
  input: {
    minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor,
    backgroundColor: colors.bgInput, color: colors.textPrimary, fontFamily: fonts.regular, fontSize: fontSize.lg,
  },
  inputMultiline: { minHeight: 96, paddingVertical: spacing.sm, textAlignVertical: 'top' },
  inputInvalid: { borderColor: colors.danger },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  search: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgInput,
  },
  searchInput: { flex: 1, minHeight: 44, paddingVertical: 0, color: colors.textPrimary, fontFamily: fonts.regular, fontSize: fontSize.lg },
  searchClear: { width: 28, height: 28, marginRight: -spacing.xs, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  empty: { alignItems: 'center', gap: spacing.sm, padding: spacing.xl },
  emptyTitle: { fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary, textAlign: 'center' },
  emptyText: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary, textAlign: 'center' },
  badge: {
    fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textSecondary, backgroundColor: colors.bgActive,
    borderRadius: radius.sm, paddingHorizontal: 6, paddingVertical: 1, overflow: 'hidden',
  },
  badgeDanger: { color: colors.dangerText, backgroundColor: translucent(colors.danger, 15) },
  section: { gap: spacing.sm },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  sectionTitle: { fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary },
  sectionDescription: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  sectionBody: { gap: spacing.sm },
  card: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radius.md,
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  cardPressed: { backgroundColor: colors.bgCardHover },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  stepperValue: { minWidth: 44, textAlign: 'center', fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  cardText: { flex: 1, gap: 2 },
  cardTitle: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  cardDescription: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  choices: { gap: spacing.sm },
  choice: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  choiceSelected: { borderColor: colors.accentPrimary, backgroundColor: translucent(colors.accentPrimary, 15) },
  choiceText: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textSecondary },
  choiceTextSelected: { color: colors.textPrimary },
  choiceBody: { flex: 1, gap: 2 },
  choiceDescription: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  iconButton: {
    width: 36, height: 36, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  pill: {
    minHeight: 36, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.full,
    borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  pillText: { fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textSecondary },
  avatar: { backgroundColor: colors.accentPrimary, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontFamily: fonts.semibold, color: colors.textPrimary },
  dot: { width: 8, height: 8, borderRadius: radius.full },
  dotRing: { borderWidth: 2, borderColor: colors.textDim },
  dotSquare: { borderRadius: 2 },
  dotDiamond: { borderRadius: 1, transform: [{ rotate: '45deg' }, { scale: 0.9 }] },
});
