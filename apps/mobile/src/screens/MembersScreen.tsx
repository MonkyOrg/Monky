import { SectionList, StyleSheet, Text, View } from 'react-native';
import type { UserSummary } from '@monky/shared';
import { monky } from '../app/monky';
import { useBus } from '../app/useBus';
import { Avatar, StatusDot } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, spacing } from '../theme';

export function MembersScreen({ route }: ScreenProps<'Members'>) {
  const session = monky.session(route.params.key);
  useBus(session?.bus, ['server.members_updated', 'server.updated', 'server.roles_updated', 'user.updated']);
  useBus(i18nEvents, ['language.changed']);
  if (!session) return null;

  const { server } = session.stores;
  const all = server.getAllMembersInDisplayOrder();
  const online = all.filter(member => member.status !== 'DISCONNECTED');
  const offline = all.filter(member => member.status === 'DISCONNECTED');
  const sections: Array<{ key: string; title: string; data: UserSummary[] }> = [
    { key: 'online', title: t('members.online', { count: online.length }), data: online },
    { key: 'offline', title: t('members.offline', { count: offline.length }), data: offline },
  ].filter(section => section.data.length > 0);

  return (
    <SectionList
      style={styles.screen}
      sections={sections}
      keyExtractor={member => member.id}
      stickySectionHeadersEnabled={false}
      contentContainerStyle={styles.list}
      renderSectionHeader={({ section }) => <Text style={styles.header}>{section.title.toUpperCase()}</Text>}
      renderItem={({ item: member }) => {
        const me = member.id === server.currentUser?.id;
        const status = member.customStatus?.text;
        return (
          <View style={[styles.member, member.status === 'DISCONNECTED' && styles.offline]}>
            <View>
              <Avatar name={member.nickname} />
              <View style={styles.dot}><StatusDot tone={member.status === 'DISCONNECTED' ? 'offline' : member.brb ? 'pending' : 'online'} /></View>
            </View>
            <View style={styles.text}>
              <Text style={styles.name} numberOfLines={1}>
                {member.nickname}{me ? <Text style={styles.you}> ({t('members.you')})</Text> : null}
              </Text>
              {status ? <Text style={styles.status} numberOfLines={1}>{status}</Text> : null}
            </View>
          </View>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  list: { padding: spacing.md },
  header: { fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textMuted, letterSpacing: 0.5, paddingTop: spacing.lg, paddingBottom: spacing.sm },
  member: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm },
  offline: { opacity: 0.5 },
  dot: { position: 'absolute', right: -2, bottom: -2, padding: 2, borderRadius: 8, backgroundColor: colors.bgApp },
  text: { flex: 1 },
  name: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  you: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
  status: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
});
