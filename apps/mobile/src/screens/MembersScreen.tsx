import { useState } from 'react';
import { Pressable, SectionList, StyleSheet, Text, View } from 'react-native';
import type { UserSummary } from '@monky/shared';
import { resolveImageUrl } from '@monky/client-core';
import { monky } from '../app/monky';
import { useBus } from '../app/useBus';
import { useDirectMessages } from '../app/useDirectMessages';
import { identityOf, MemberSheet, RoleTags } from '../components/MemberSheet';
import { memberPresence, PresenceDot, PresenceTag } from '../components/MemberPresence';
import { Avatar, Icon } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../theme';

/** Role tags beside a name before the rest collapse into "+N", as in the desktop's member list. */
const SIDEBAR_ROLE_TAGS = 2;

export function MembersScreen({ navigation, route }: ScreenProps<'Members'>) {
  const session = monky.session(route.params.key);
  const dms = useDirectMessages(['changed']);
  const [selected, setSelected] = useState<string | null>(null);
  useBus(session?.bus, ['server.members_updated', 'server.updated', 'server.roles_updated', 'user.updated', 'participants.updated']);
  useBus(i18nEvents, ['language.changed']);
  if (!session) return null;

  const { server } = session.stores;
  const baseUrl = session.client.getHttpBaseUrl();
  const all = server.getAllMembersInDisplayOrder();
  // Someone in a room this person cannot see is listed as offline too (#401).
  const shownOffline = new Set(all.filter(member => memberPresence(session, member).offline).map(member => member.id));
  const online = all.filter(member => !shownOffline.has(member.id));
  const offline = all.filter(member => shownOffline.has(member.id));
  const sections: Array<{ key: string; title: string; data: UserSummary[] }> = [
    { key: 'online', title: t('members.online', { count: online.length }), data: online },
    { key: 'offline', title: t('members.offline', { count: offline.length }), data: offline },
  ].filter(section => section.data.length > 0);
  const chosen = selected ? all.find(member => member.id === selected) ?? null : null;
  const badgeRoles = server.badgeRoles();

  return (
    <>
      <SectionList
        style={styles.screen}
        sections={sections}
        keyExtractor={member => member.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={styles.list}
        renderSectionHeader={({ section }) => <Text style={styles.header}>{section.title.toUpperCase()}</Text>}
        renderItem={({ item: member }) => {
          const me = member.id === server.currentUser?.id;
          const presence = memberPresence(session, member);
          const roles = badgeRoles(member.id);
          const identity = me ? null : identityOf(member);
          const relation = identity ? dms?.peer(identity) : undefined;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={[member.nickname, me && t('common.you'), member.id === server.ownerId && t('roles.ownerBadge'), member.isBot && 'Bot', presence.text].filter(Boolean).join(', ')}
              accessibilityHint={t('members.actionsHint')}
              onPress={() => setSelected(member.id)}
              style={({ pressed }) => [styles.member, presence.offline && styles.offline, pressed && styles.pressed]}
            >
              <View>
                <Avatar name={member.nickname} uri={resolveImageUrl(member.avatarUrl, baseUrl)} />
                <View style={styles.dot}><PresenceDot presence={presence} /></View>
              </View>
              <View style={styles.text}>
                <View style={styles.nameRow}>
                  <Text style={styles.name} numberOfLines={1}>{member.nickname}</Text>
                  <PresenceTag member={member} presence={presence} />
                  {me ? <Text style={styles.badge}>{t('common.you')}</Text> : null}
                  {member.id === server.ownerId ? <Text style={styles.badge}>{t('roles.ownerBadge')}</Text> : null}
                  {member.isBot ? <Text style={styles.badge}>BOT</Text> : null}
                </View>
                {roles.length > 0 ? <RoleTags roles={roles} max={SIDEBAR_ROLE_TAGS} /> : null}
                <Text style={styles.status} numberOfLines={1}>{presence.text}</Text>
              </View>
              {member.activity ? <Icon name="sports-esports" size={18} color={colors.textMuted} /> : null}
              {relation?.relation === 'friend' && !relation.blocked ? <Icon name="people" size={18} color={colors.textMuted} /> : null}
            </Pressable>
          );
        }}
      />
      <MemberSheet
        session={session}
        member={chosen}
        onClose={() => setSelected(null)}
        onMessage={peer => navigation.navigate('Dm', { peer })}
        onEditProfile={() => navigation.navigate('Profile')}
        onBotSettings={botId => navigation.navigate('BotSettings', { key: route.params.key, botId })}
      />
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  list: { padding: spacing.md },
  header: { fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textMuted, letterSpacing: 0.5, paddingTop: spacing.lg, paddingBottom: spacing.sm },
  member: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm, paddingHorizontal: spacing.xs, borderRadius: radius.md },
  offline: { opacity: 0.5 },
  pressed: { backgroundColor: colors.bgCardHover },
  dot: { position: 'absolute', right: -2, bottom: -2, padding: 2, borderRadius: 8, backgroundColor: colors.bgApp },
  text: { flex: 1, gap: 2 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  name: { flexShrink: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  badge: {
    fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textSecondary, backgroundColor: colors.bgActive,
    borderRadius: radius.sm, paddingHorizontal: 4, overflow: 'hidden',
  },
  status: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
});
