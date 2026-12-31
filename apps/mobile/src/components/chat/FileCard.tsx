import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { fileIconName } from '@monky/client-core';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';
import { Icon, type IconName } from '../ui';

/** The icon of a file by its type: the desktop's, with this font's name for a plain file. */
export function fileIcon(kind: Parameters<typeof fileIconName>[0], mime: string, name: string): IconName {
  const icon = fileIconName(kind, mime, name).replaceAll('_', '-');
  return icon === 'draft' ? 'insert-drive-file' : icon as IconName;
}

/** A file of a message, in channels and direct messages: what it is, its name and size, and what a tap does. */
export function FileCard({ icon, name, detail, label, action, busy = false, disabled = false, onPress, onLongPress }: {
  icon: IconName;
  name: string;
  detail: string;
  label: string;
  /** What a tap does, drawn at the end of the card. */
  action?: IconName;
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
}) {
  const inert = disabled || busy;
  // A card that cannot be opened still answers to a long press, which opens the message's actions.
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: inert, busy }}
      onPress={inert ? undefined : onPress} onLongPress={onLongPress}
      style={({ pressed }) => [fileCardStyles.card, pressed && !inert && styles.pressed]}>
      <Icon name={icon} size={24} color={colors.accentPrimary} />
      <View style={fileCardStyles.text}>
        <Text style={fileCardStyles.name} numberOfLines={1}>{name}</Text>
        <Text style={fileCardStyles.detail}>{detail}</Text>
      </View>
      {busy ? <ActivityIndicator size="small" color={colors.textMuted} />
        : action ? <Icon name={action} size={20} color={colors.textMuted} /> : null}
    </Pressable>
  );
}

/** The box of a file, also worn by an audio player and by the notice of a removed file. */
export const fileCardStyles = StyleSheet.create({
  card: {
    flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: spacing.sm, paddingHorizontal: spacing.md, borderRadius: radius.md,
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor, width: 280, maxWidth: '100%',
  },
  text: { flex: 1, gap: 2 },
  name: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  detail: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
});

const styles = StyleSheet.create({ pressed: { backgroundColor: colors.bgCardHover } });
