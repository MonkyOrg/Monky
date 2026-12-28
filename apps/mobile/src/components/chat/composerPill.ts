import type { TextStyle, ViewStyle } from 'react-native';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';

/**
 * The web's compact composer, shared by channels and direct messages: the panel under the
 * conversation and one pill holding the attach button, the text, the emoji and the send button.
 */
export const composerPill = {
  composer: { gap: spacing.xs, paddingHorizontal: spacing.sm, paddingTop: 6, backgroundColor: colors.bgPanel },
  row: {
    flexDirection: 'row', alignItems: 'flex-end', gap: 2, padding: 3, borderRadius: radius.sheet,
    backgroundColor: colors.bgInput, borderWidth: 1, borderColor: colors.borderColor,
  },
  input: {
    flex: 1, maxHeight: 140, minHeight: 44, paddingHorizontal: spacing.xs, paddingTop: 11, paddingBottom: 11, color: colors.textPrimary,
    fontFamily: fonts.regular, fontSize: fontSize.title, textAlignVertical: 'center',
  },
  round: { width: 44, height: 44, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  send: { width: 44, height: 44, borderRadius: radius.full, backgroundColor: colors.accentPrimary, alignItems: 'center', justifyContent: 'center' },
} satisfies Record<string, ViewStyle | TextStyle>;
