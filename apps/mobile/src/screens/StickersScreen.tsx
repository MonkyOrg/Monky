import { StyleSheet, View } from 'react-native';
import { useBus } from '../app/useBus';
import { StickerGrid } from '../components/StickerGrid';
import { i18nEvents } from '../i18n';
import { colors, spacing } from '../theme';

/** The stickers kept on this phone, to add and remove; sending one is up to the chat. */
export function StickersScreen() {
  useBus(i18nEvents, ['language.changed']);
  return <View style={styles.screen}><StickerGrid /></View>;
}

const styles = StyleSheet.create({ screen: { flex: 1, paddingTop: spacing.sm, backgroundColor: colors.bgApp } });
