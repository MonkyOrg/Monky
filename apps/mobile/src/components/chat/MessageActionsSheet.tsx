import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { recentEmojis } from '../../app/recentEmojis';
import { t } from '../../i18n';
import { colors, fontSize, radius, spacing } from '../../theme';
import { Sheet, SheetAction } from '../Sheet';
import { Icon, type IconName } from '../ui';

export interface MessageAction {
  key: string;
  icon: IconName;
  label: string;
  onPress: () => void;
  danger?: boolean;
  /** The action exists here but cannot be used now: it stays listed with the reason. */
  disabledReason?: string;
}

/**
 * What holding a message offers, as the desktop's toolbar and menu: the reactions one tap away, the full
 * picker, then each action.
 */
export function MessageActionsSheet({ visible, title, onClose, onReact, onMoreReactions, actions }: {
  visible: boolean;
  title: string;
  onClose: () => void;
  /** Null when this person cannot react here. */
  onReact: ((emoji: string) => void) | null;
  onMoreReactions: () => void;
  actions: MessageAction[];
}) {
  return (
    <Sheet visible={visible} onClose={onClose} title={title}>
      <ScrollView>
        {onReact ? (
          <View style={styles.reactions}>
            {recentEmojis.quick().map(emoji => (
              <Pressable key={emoji} accessibilityRole="button" accessibilityLabel={`${t('chat.addReaction')} ${emoji}`}
                onPress={() => onReact(emoji)} style={({ pressed }) => [styles.reaction, pressed && styles.pressed]}>
                <Text style={styles.emoji}>{emoji}</Text>
              </Pressable>
            ))}
            <Pressable accessibilityRole="button" accessibilityLabel={t('chat.addReaction')} onPress={onMoreReactions}
              style={({ pressed }) => [styles.reaction, pressed && styles.pressed]}>
              <Icon name="add-reaction" size={22} />
            </Pressable>
          </View>
        ) : null}
        {actions.map(action => (
          <SheetAction key={action.key} icon={action.icon} label={action.label} danger={action.danger}
            disabledReason={action.disabledReason} onPress={action.onPress} />
        ))}
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  reactions: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  reaction: { width: 44, height: 44, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bgCard },
  pressed: { backgroundColor: colors.bgCardHover },
  emoji: { fontSize: fontSize.display + 2 },
});
