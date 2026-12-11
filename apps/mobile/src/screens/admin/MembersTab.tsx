import { useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { canManageIdentityBans, matchesSearch, resolveImageUrl, type ServerSettingsOperations } from '@monky/client-core';
import type { MobileSession } from '../../app/monky';
import { MemberSheet, RoleTags } from '../../components/MemberSheet';
import { Avatar, Card, Field, Icon } from '../../components/ui';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';

/** Role tags shown beside a name before the rest collapse into "+N", as in the desktop's table. */
const VISIBLE_ROLE_TAGS = 2;

/**
 * The server's members, the desktop's Members tab: everyone registered, with
 * their roles; each opens the member card, whose moderation is the same.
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
            {canManageIdentityBans(server) ? (
              <Card title={t('identity.bansButton')} onPress={onBans}>
                <Icon name="gavel" />
                <Icon name="chevron-right" />
              </Card>
            ) : null}
            <Text style={styles.hint}>{t('roles.membersTableHint')}</Text>
            <Field label={t('roles.membersList')} value={query} onChangeText={setQuery} placeholder={t('roles.searchMembersPlaceholder')}
              autoCorrect={false} />
            {query ? <Text style={styles.hint} accessibilityLiveRegion="polite">{t('roles.membersShown', { shown: shown.length, total: all.length })}</Text> : null}
          </View>
        )}
        ListEmptyComponent={query ? <Text style={styles.hint}>{t('roles.noMatchingMembers')}</Text> : undefined}
        renderItem={({ item: member }) => {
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
              onPress={() => setSelected(member.id)} style={({ pressed }) => [styles.member, pressed && styles.pressed]}>
              <Avatar name={member.nickname} uri={resolveImageUrl(member.avatarUrl, base)} size={40} />
              <View style={styles.text}>
                <View style={styles.nameRow}>
                  <Text style={styles.name} numberOfLines={1}>{member.nickname}</Text>
                  {badges.map(badge => <Text key={badge} style={styles.badge}>{badge}</Text>)}
                </View>
                {roles.length ? <RoleTags roles={roles} max={VISIBLE_ROLE_TAGS} /> : <Text style={styles.hint}>{t('roles.noExtraRoles')}</Text>}
              </View>
              <Icon name="more-vert" />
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
  content: { padding: spacing.lg, gap: spacing.xs, paddingBottom: spacing.xl * 2 },
  header: { gap: spacing.md, paddingBottom: spacing.md },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  member: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.sm, borderRadius: radius.md },
  pressed: { backgroundColor: colors.bgCardHover },
  text: { flex: 1, gap: 4 },
  nameRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.xs },
  name: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  badge: {
    fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textSecondary, backgroundColor: colors.bgActive,
    borderRadius: radius.sm, paddingHorizontal: 4, overflow: 'hidden',
  },
});
