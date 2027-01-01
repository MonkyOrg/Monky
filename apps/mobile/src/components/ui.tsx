import { MaterialIcons, createIconSet } from '@expo/vector-icons';
import { MaterialSymbols_400Regular } from '@expo-google-fonts/material-symbols/400Regular';
import { useHeaderHeight } from '@react-navigation/elements';
import {
  Children, Fragment, cloneElement, createContext, isValidElement, useContext, useEffect, useRef, useState,
  type ComponentProps, type ReactElement, type ReactNode,
} from 'react';
import {
  ActivityIndicator, Animated, Image, Keyboard, KeyboardAvoidingView, Pressable, StyleSheet, Text, TextInput, View,
  type StyleProp, type TextInputProps, type ViewStyle,
} from 'react-native';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';
import { haptic } from '../app/haptics';
import { preferenceEvents, preferences } from '../app/preferences';
import { keyboardOffset } from '../app/keyboardOffset';
import { useReducedMotion } from '../app/motion';
import { useBus } from '../app/useBus';
import { t } from '../i18n';

export type IconName = ComponentProps<typeof MaterialIcons>['name'];

/** The desktop's outlined icons. Material Symbols keeps Material Icons' code points, so the names stay the same. */
export const OUTLINED_ICONS = 'MaterialSymbols_400Regular';
const OutlinedIcons = createIconSet(MaterialIcons.getRawGlyphMap(), OUTLINED_ICONS, MaterialSymbols_400Regular);
/** Always solid: a star tells favorite from not by its fill, a presence dot is a dot, and the outlined font has no Discord. */
const SOLID_ICONS: ReadonlySet<IconName> = new Set<IconName>(['star', 'circle', 'discord']);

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

export function Icon({ name, size = 20, color = colors.textSecondary, filled = false }: {
  name: IconName; size?: number; color?: string;
  /** Solid instead of outlined, for the few icons the desktop draws filled. */
  filled?: boolean;
}) {
  const Glyphs = filled || SOLID_ICONS.has(name) ? MaterialIcons : OutlinedIcons;
  return <Glyphs name={name} size={size} color={color} />;
}

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'destructive' | 'ghost' | 'support';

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

/** The desktop's `--btn-tonal-bg`: a light veil, so a button shows on the page, on a block and in a sheet alike. */
const TONAL = translucent(colors.white, 8);
const TONAL_PRESSED = translucent(colors.white, 12);

const BUTTON_TONES: Record<ButtonVariant, { background: string; pressed: string; border: string; text: string }> = {
  primary: { background: colors.accentPrimary, pressed: colors.accentActive, border: colors.accentPrimary, text: colors.textPrimary },
  secondary: { background: TONAL, pressed: TONAL_PRESSED, border: 'transparent', text: colors.textPrimary },
  danger: { background: translucent(colors.danger, 15), pressed: translucent(colors.danger, 25), border: colors.danger, text: colors.dangerText },
  destructive: { background: colors.danger, pressed: colors.dangerHover, border: colors.danger, text: colors.white },
  ghost: { background: 'transparent', pressed: colors.bgCardHover, border: 'transparent', text: colors.textSecondary },
  support: { background: translucent(colors.warning, 8), pressed: translucent(colors.warning, 16), border: translucent(colors.warning, 40), text: colors.warning },
};

/** A labelled field as the desktop's `.form-group`: label, input, hint below. */
/** A field's name above it, with the red asterisk of the ones that must be filled. */
export function FieldLabel({ text, required = false }: { text: string; required?: boolean }) {
  return <Text style={styles.label}>{text}{required ? <Text style={styles.required}> *</Text> : null}</Text>;
}

export function Field({ label, hint, required, invalid = false, ...input }:
  TextInputProps & { label: string; hint?: string; required?: boolean; invalid?: boolean }) {
  return (
    <View style={styles.field}>
      <FieldLabel text={label} required={required} />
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

/** Set by the surfaces already on the panel tone (a sheet), where a block needs the next tone to show. */
export const OnPanel = createContext(false);
const InGroup = createContext(false);

/** A rounded block of rows with a hairline between them, the web's `.settings-group` on a phone. */
export function Group({ children }: { children: ReactNode }) {
  const raised = useContext(OnPanel);
  return (
    <InGroup.Provider value>
      <View style={[styles.group, raised && styles.groupRaised]}>
        {/* Every row draws the line above it; the first one's stays out of the block. */}
        <View style={styles.groupRows}>{children}</View>
      </View>
    </InGroup.Provider>
  );
}

/** Children that already sit in a block stay in it; one alone makes its own. */
function InBlock({ children }: { children: ReactNode }) {
  return useContext(InGroup) ? children : <Group>{children}</Group>;
}

function Divider({ inset = spacing.row }: { inset?: number }) {
  return <View pointerEvents="none" style={[styles.divider, { left: inset }]} />;
}

/** A row of a block with its own content, such as a slider under its name. */
export function GroupRow({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <InBlock><View style={[styles.groupRow, style]}><Divider />{children}</View></InBlock>;
}

/** The components a section joins in one block when they come one after the other. */
const ROWS = new Set<unknown>();

/** Marks a component that draws rows, so a section joins it with its neighbors. */
export function groupedRow<T>(component: T): T {
  ROWS.add(component);
  return component;
}

type KeyedElement = ReactElement<{ children?: ReactNode }>;

/** What a section holds, one by one: fragments opened, keys kept unique, nothing for what isn't drawn. */
function flatten(children: ReactNode, prefix = ''): ReactNode[] {
  return Children.toArray(children).flatMap(child => {
    if (!isValidElement(child)) return [child];
    const key = `${prefix}${child.key ?? ''}`;
    const element = child as KeyedElement;
    return element.type === Fragment ? flatten(element.props.children, `${key}/`) : [cloneElement(element, { key })];
  });
}

/** Rows in a row become one block, and buttons in a row share a line, as in the web's settings. */
function arrange(children: ReactNode): ReactNode[] {
  const parts: { kind: 'rows' | 'buttons' | 'other'; items: ReactNode[] }[] = [];
  for (const child of flatten(children)) {
    const type = isValidElement(child) ? child.type : null;
    const kind = ROWS.has(type) ? 'rows' : type === Button ? 'buttons' : 'other';
    const last = parts.at(-1);
    if (last && last.kind === kind && kind !== 'other') last.items.push(child);
    else parts.push({ kind, items: [child] });
  }
  return parts.map(({ kind, items }, index) => (
    kind === 'rows' ? <Group key={`rows-${index}`}>{items}</Group>
      : kind === 'buttons' ? <View key={`buttons-${index}`} style={styles.buttons}>{items}</View>
        : items[0]
  ));
}

/** A settings section, as the web's on a phone: a quiet title, what it is about, then its rows in one block. */
export function Section({ title, description, children }: { title?: string; description?: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      {title ? <Text style={styles.sectionTitle} accessibilityRole="header">{title}</Text> : null}
      {description ? <Text style={styles.sectionDescription}>{description}</Text> : null}
      {arrange(children)}
    </View>
  );
}

/** One option of a settings section: title and description, the control on the right; `leading` (a picture, a colour) on the left. */
export const Card = groupedRow(function Card({ title, description, children, onPress, leading }: {
  title: string; description?: string; children?: ReactNode; onPress?: () => void; leading?: ReactNode;
}) {
  return (
    <InBlock>
      <Pressable
        disabled={!onPress}
        onPress={onPress}
        accessibilityRole={onPress ? 'button' : undefined}
        accessibilityLabel={description ? `${title}, ${description}` : title}
        style={({ pressed }) => [styles.card, pressed && onPress ? styles.cardPressed : null]}
      >
        <Divider />
        {leading}
        <View style={styles.cardText}>
          <Text style={styles.cardTitle}>{title}</Text>
          {description ? <Text style={styles.cardDescription}>{description}</Text> : null}
        </View>
        {children}
      </Pressable>
    </InBlock>
  );
});

/** Where the text of a row with an icon starts, and the line above it. */
const ICON_ROW_INSET = 50;

/** A row that opens a page, as the settings' index has: icon, name, the current value and an arrow; a lock when it is not for the phone. */
export const LinkRow = groupedRow(function LinkRow({ icon, title, description, value, onPress, danger = false, locked = false }: {
  icon: IconName; title: string; description?: string; value?: string; onPress: () => void;
  /** An action that ends something, such as signing out: red, without an arrow. */
  danger?: boolean;
  /** Not usable here. It still opens, to say why. */
  locked?: boolean;
}) {
  return (
    <InBlock>
      <Pressable accessibilityRole="button" accessibilityLabel={[title, value, description].filter(Boolean).join(', ')} onPress={onPress}
        style={({ pressed }) => [styles.link, pressed && styles.cardPressed]}>
        <Divider inset={ICON_ROW_INSET} />
        <View style={[styles.linkIcon, locked && styles.locked]}><Icon name={icon} color={danger ? colors.dangerText : colors.textSecondary} /></View>
        <View style={[styles.cardText, locked && styles.locked]}>
          <Text style={[styles.cardTitle, danger && styles.linkDanger]}>{title}</Text>
          {description ? <Text style={styles.cardDescription}>{description}</Text> : null}
        </View>
        {value ? <Text style={styles.linkValue} numberOfLines={1}>{value}</Text> : null}
        {danger ? null : <Icon name={locked ? 'lock' : 'chevron-right'} color={colors.textMuted} />}
      </Pressable>
    </InBlock>
  );
});

const SWITCH_TRAVEL = 16;

/** The web's switch (`.toggle-switch`), for one option of a card; never a checkbox. The system's own looks different on each phone. */
export function Toggle({ value, onChange, label, disabled = false }: { value: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean }) {
  const reduced = useReducedMotion();
  const position = useRef(new Animated.Value(value ? 1 : 0)).current;
  useEffect(() => {
    const move = Animated.timing(position, { toValue: value ? 1 : 0, duration: reduced ? 0 : 200, useNativeDriver: true });
    move.start();
    return () => move.stop();
  }, [position, reduced, value]);
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
      onPress={() => { haptic('selection'); onChange(!value); }}
      style={[styles.switch, disabled && styles.switchDisabled]}
    >
      <Animated.View style={[styles.switchOn, { opacity: position }]} />
      <Animated.View style={[styles.switchThumb, value && styles.switchThumbOn,
        { transform: [{ translateX: position.interpolate({ inputRange: [0, 1], outputRange: [0, SWITCH_TRAVEL] }) }] }]} />
    </Pressable>
  );
}

/** Mutually exclusive options as rows of a block, the chosen one with a check; never radio buttons. */
export const ChoiceCards = groupedRow(function ChoiceCards<T extends string>({ value, options, onChange }: {
  /** Nothing is chosen while it is null. */
  value: T | null;
  /** `disabled`: the choice exists but cannot be made here; its description says why. */
  options: ReadonlyArray<{
    value: T; label: string; description?: string; icon?: IconName; disabled?: boolean;
    /** A server or a person, drawn with their picture instead of an icon. */
    avatar?: { name: string; uri: string | null };
    /** What can be changed about the option itself, as a button after it. */
    action?: { icon: IconName; label: string; onPress: () => void };
  }>;
  onChange: (value: T) => void;
}) {
  return (
    <InBlock>
      <View accessibilityRole="radiogroup">
        {options.map(option => {
          const selected = option.value === value;
          return (
            <View key={option.value} style={styles.choiceRow}>
              <Divider />
              <Pressable
                accessibilityRole="radio"
                accessibilityLabel={option.label}
                accessibilityState={{ selected, disabled: option.disabled }}
                accessibilityHint={option.disabled ? option.description : undefined}
                disabled={option.disabled}
                onPress={() => { haptic('selection'); onChange(option.value); }}
                style={({ pressed }) => [styles.card, styles.choice, pressed && styles.cardPressed]}
              >
                {option.avatar ? <Avatar uri={option.avatar.uri} size={28} />
                  : option.icon ? <View style={option.disabled && styles.locked}><Icon name={option.icon} /></View> : null}
                <View style={styles.cardText}>
                  <Text style={[styles.cardTitle, option.disabled && styles.locked]}>{option.label}</Text>
                  {option.description ? <Text style={styles.cardDescription}>{option.description}</Text> : null}
                </View>
                {/* The check keeps its place on every row, so choosing never rewraps the text. */}
                <View style={styles.check}>{selected ? <Icon name="check" color={colors.accentPrimary} /> : null}</View>
              </Pressable>
              {option.action ? (
                <View style={styles.choiceAction}>
                  <IconButton icon={option.action.icon} label={option.action.label} onPress={option.action.onPress} />
                </View>
              ) : null}
            </View>
          );
        })}
      </View>
    </InBlock>
  );
});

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

/** Someone's picture, or the same silhouette the web shows for whoever has none. */
export function Avatar({ size = 36, uri }: { size?: number; uri?: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (uri && failed !== uri && !uri.startsWith('data:image/svg')) {
    return (
      <Image source={{ uri }} onError={() => setFailed(uri)} accessibilityIgnoresInvertColors
        style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]} />
    );
  }
  return (
    <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]}>
      <View style={[styles.silhouette, { width: size / 3, height: size / 3, borderRadius: size / 6, top: size / 6, left: size / 3 }]} />
      <View style={[styles.silhouette, {
        width: size * 2 / 3, height: size / 3, top: size / 2, left: size / 6, borderTopLeftRadius: size / 3, borderTopRightRadius: size / 3,
      }]} />
    </View>
  );
}

/** A server's picture, square with soft corners as the web draws it, or Monky's when it has none. */
export function ServerIcon({ size, uri, round = radius.sm }: { size: number; uri?: string | null; round?: number }) {
  const [failed, setFailed] = useState<string | null>(null);
  const own = uri && failed !== uri;
  return (
    <Image source={own ? { uri } : require('../../assets/icon.png')} onError={() => { if (uri) setFailed(uri); }} accessibilityIgnoresInvertColors
      style={{ width: size, height: size, borderRadius: round }} />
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
  buttonText: { fontFamily: fonts.semibold, fontSize: fontSize.md },
  disabled: { opacity: 0.5 },
  switch: { width: 36, height: 20, borderRadius: radius.full, backgroundColor: colors.bgCardHover, overflow: 'hidden' },
  switchDisabled: { opacity: 0.45 },
  switchOn: { ...StyleSheet.absoluteFill, backgroundColor: colors.accentPrimary },
  switchThumb: { position: 'absolute', left: 3, top: 3, width: 14, height: 14, borderRadius: radius.full, backgroundColor: colors.textMuted },
  switchThumbOn: { backgroundColor: colors.white },
  choiceRow: { flexDirection: 'row', alignItems: 'center' },
  choice: { flex: 1 },
  choiceAction: { paddingRight: spacing.sm },
  field: { gap: spacing.xs },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
  required: { color: colors.danger },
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
  sectionTitle: { paddingHorizontal: spacing.xs, fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
  sectionDescription: { paddingHorizontal: spacing.xs, fontFamily: fonts.regular, fontSize: fontSize.sm, lineHeight: 17, color: colors.textSecondary },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  group: { overflow: 'hidden', borderRadius: radius.xl, backgroundColor: colors.bgPanel },
  groupRaised: { backgroundColor: colors.bgCard },
  groupRows: { marginTop: -1 },
  groupRow: { gap: spacing.sm, paddingHorizontal: spacing.row, paddingVertical: spacing.md },
  divider: { position: 'absolute', top: 0, right: 0, height: 1, backgroundColor: colors.borderColor },
  card: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 50, paddingHorizontal: spacing.row, paddingVertical: spacing.md,
  },
  cardPressed: { backgroundColor: colors.bgCardHover },
  link: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.row, minHeight: 50, paddingHorizontal: spacing.row, paddingVertical: spacing.sm,
  },
  linkIcon: { width: 22, alignItems: 'center' },
  linkValue: { flexShrink: 1, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  linkDanger: { color: colors.dangerText },
  locked: { opacity: 0.55 },
  check: { width: 20 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  stepperValue: { minWidth: 44, textAlign: 'center', fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  cardText: { flex: 1, gap: 2 },
  cardTitle: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  cardDescription: { fontFamily: fonts.regular, fontSize: fontSize.sm, lineHeight: 17, color: colors.textSecondary },
  choiceSelected: { borderColor: colors.accentPrimary, backgroundColor: translucent(colors.accentPrimary, 15) },
  choiceTextSelected: { color: colors.textPrimary },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  iconButton: {
    width: 36, height: 36, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center',
    backgroundColor: TONAL, borderWidth: 1, borderColor: 'transparent',
  },
  pill: {
    minHeight: 36, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.full,
    borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  pillText: { fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textSecondary },
  avatar: { backgroundColor: colors.bgCard, overflow: 'hidden' },
  silhouette: { position: 'absolute', backgroundColor: colors.textSecondary },
  dot: { width: 8, height: 8, borderRadius: radius.full },
  dotRing: { borderWidth: 2, borderColor: colors.textDim },
  dotSquare: { borderRadius: 2 },
  dotDiamond: { borderRadius: 1, transform: [{ rotate: '45deg' }, { scale: 0.9 }] },
});
