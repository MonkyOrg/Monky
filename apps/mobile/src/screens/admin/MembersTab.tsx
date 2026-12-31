import { useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { Permission } from '@monky/shared';
import { canManageIdentityBans, matchesSearch, resolveImageUrl, type ServerSettingsOperations } from '@monky/client-core';
import type { MobileSession } from '../../app/monky';
import { MemberSheet, RoleTags } from '../../components/MemberSheet';
import { Avatar, Badge, Card, EmptyState, Icon, SearchField, Section } from '../../components/ui';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';

/** Role tags shown beside a name before the rest collapse into "+N", as in the desktop's table. */
const VISIBLE_ROLE_TAGS = 2;

/**
 * The server's members, the desktop's Members tab: everyone registered, with
 * their roles, drawn as the member list draws them; each opens the member
 * card, whose roles and moderation are the same.
 */
export function MembersTab({ session, onBans, onMessage, onEditProfile }: {
  session: MobileSession;
  operations: ServerSettingsOperations;
  canManage: boolean;
  onBans: () => void;
  onMessage: (peer: string) => void;
  onEditProfile: () => void;
}) {
  const { server } = session.stores;
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const adminRole = server.getAdminRole();
  const all = server.getHumanMembersInDisplayOrder().sort((a, b) => a.nickname.localeCompare(b.nickname));
  const shown = all.filter(member => matchesSearch(member.nickname, query));
  const chosen = selected ? all.find(member => member.id === selected) ?? null : null;
  const base = session.client.getHttpBaseUrl();
  // The bans stay listed for whoever cannot open them, saying why.
  const bansBlocked = !server.hasPermission(Permission.MANAGE_SERVER) ? t('serverAdmin.bansReadOnly')
    : !canManageIdentityBans(server) ? t('chat.featureUpdateRequired') : null;

  return (
    <>
      <FlatList
        style={styles.screen}
        contentContainerStyle={styles.content}
        data={shown}
        keyExtractor={member => member.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={(
          <View style={styles.header}>
            <Section>
              <Card title={t('identity.bansTitle')} description={bansBlocked ?? t('identity.bansDescription')} onPress={bansBlocked ? undefined : onBans}>
                {bansBlocked ? <Icon name="lock" color={colors.textMuted} /> : <Icon name="chevron-right" color={colors.textMuted} />}
              </Card>
            </Section>
            <Section title={t('roles.membersList')} description={t('serverAdmin.membersHint')}>
              <SearchField label={t('roles.searchMembersPlaceholder')} value={query} onChangeText={setQuery} />
              {query ? <Text style={styles.count} accessibilityLiveRegion="polite">{t('roles.membersShown', { shown: shown.length, total: all.length })}</Text> : null}
            </Section>
          </View>
        )}
        ListEmptyComponent={<EmptyState icon="search-off" text={t('roles.noMatchingMembers')} />}
        renderItem={({ item: member, index }) => {
          const roles = server.getUserRoles(member.id).filter(role => !role.isDefault && !server.isAdminRole(role));
          const isAdmin = !!adminRole && server.getUserRoleIds(member.id).includes(adminRole.id);
          const badges = [
            member.id === server.currentUser?.id && t('common.you'),
            member.id === server.ownerId && t('roles.ownerBadge'),
            member.status === 'DISCONNECTED' && t('roles.offlineBadge'),
            isAdmin && t('roles.adminBadge'),
          ].filter((badge): badge is string => !!badge);
          return (
            <Pressable accessibilityRole="button" accessibilityLabel={[member.nickname, ...badges].join(', ')}
              accessibilityHint={t('serverAdmin.memberActionsHint')}
              onPress={() => setSelected(member.id)} style={({ pressed }) => [
                styles.member, index === 0 ? styles.first : styles.divided, index === shown.length - 1 && styles.last, pressed && styles.pressed,
              ]}>
              <Avatar uri={resolveImageUrl(member.avatarUrl, base)} />
              <View style={styles.text}>
                <View style={styles.nameRow}>
                  <Text style={styles.name} numberOfLines={1}>{member.nickname}</Text>
                  {badges.map(badge => <Badge key={badge} label={badge} />)}
                </View>
                {roles.length ? <RoleTags roles={roles} max={VISIBLE_ROLE_TAGS} /> : <Text style={styles.status}>{t('roles.noExtraRoles')}</Text>}
              </View>
            </Pressable>
          );
        }}
      />
      <MemberSheet session={session} member={chosen} onClose={() => setSelected(null)} onMessage={onMessage} onEditProfile={onEditProfile} />
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, paddingBottom: spacing.xl * 2 },
  header: { gap: spacing.xl, paddingBottom: spacing.sm },
  count: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  // One block, as a section's rows are; drawn row by row because the list may be long.
  member: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md, paddingHorizontal: spacing.row, backgroundColor: colors.bgPanel,
  },
  first: { borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl },
  last: { borderBottomLeftRadius: radius.xl, borderBottomRightRadius: radius.xl },
  divided: { borderTopWidth: 1, borderTopColor: colors.borderColor },
  pressed: { backgroundColor: colors.bgCardHover },
  text: { flex: 1, gap: 2 },
  nameRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.xs },
  name: { flexShrink: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  status: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
});
