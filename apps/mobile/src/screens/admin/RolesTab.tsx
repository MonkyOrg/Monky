import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { EVERYONE_ROLE_ID, Permission } from '@monky/shared';
import { describeRolePermissions, isHexColor, roleOrderRequests, type ServerSettingsOperations } from '@monky/client-core';
import type { MobileSession } from '../../app/monky';
import { applySettings } from '../../app/serverAdmin';
import { Button, Card, Icon, Section, Toggle } from '../../components/ui';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';
import { PendingNotice, ReadOnlyNotice } from './settingControls';

/**
 * The server's roles, the desktop's Roles tab: Everyone first, then each role
 * from the highest; the arrows change the order, a tap opens the role.
 */
export function RolesTab({ session, operations, canManage, onEdit }: {
  session: MobileSession;
  operations: ServerSettingsOperations;
  canManage: boolean;
  /** Opens a role, Everyone included; without one, a new role. */
  onEdit: (roleId?: string) => void;
}) {
  const { server } = session.stores;
  const canManageRoles = server.hasPermission(Permission.MANAGE_ROLES);
  const features = server.serverDetails?.protocol?.features;
  const roles = server.getVisibleRoles().sort((a, b) => b.position - a.position);
  const members = server.getAllMembersInDisplayOrder().filter(member => !member.isBot);
  const ordering = operations.isPending('role-order');
  const move = (index: number, delta: number) => {
    const ordered = roles.map(role => role.id);
    const [moved] = ordered.splice(index, 1);
    ordered.splice(index + delta, 0, moved);
    void operations.run('role-order', t('serverAdmin.roleOrder'), Permission.MANAGE_ROLES, async () => {
      for (const request of roleOrderRequests(ordered)) await session.client.sendRequest(...request);
    });
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <PendingNotice count={operations.pendingCount} />
      <Section icon="visibility" title={t('roles.badgeVisibility')}>
        <Card title={t('roles.badgeVisibility')} description={t('roles.badgeVisibilityDesc')}>
          <Toggle value={server.serverDetails?.showRoleBadgesToEveryone !== false} label={t('roles.badgeVisibility')}
            disabled={!canManage || operations.isPending('roleBadges')}
            onChange={showRoleBadgesToEveryone => void applySettings(session, operations, 'roleBadges', t('roles.badgeVisibility'), { showRoleBadgesToEveryone })} />
        </Card>
      </Section>
      <Section icon="admin-panel-settings" title={t('roles.rolesList')} description={t('serverAdmin.roleOrderHint')}>
        {!canManageRoles ? <ReadOnlyNotice text={t('serverAdmin.rolesReadOnly')} /> : (
          <Button label={t('roles.createRole')} icon="add" onPress={() => onEdit()} />
        )}
        <Card title={t('roles.everyone')} description={t('roles.everyoneSummary')} onPress={canManageRoles ? () => onEdit(EVERYONE_ROLE_ID) : undefined}>
          <Icon name="groups" />
          {canManageRoles ? <Icon name="chevron-right" /> : null}
        </Card>
        {roles.map((role, index) => {
          const count = members.filter(member => server.getUserRoleIds(member.id).includes(role.id)).length;
          return (
            <View key={role.id} style={styles.role}>
              <Pressable disabled={!canManageRoles} accessibilityRole={canManageRoles ? 'button' : undefined}
                accessibilityLabel={`${role.name}, ${t('roles.membersShown', { shown: count, total: members.length })}`}
                onPress={() => onEdit(role.id)} style={({ pressed }) => [styles.roleBody, pressed && styles.pressed]}>
                <View style={[styles.dot, { backgroundColor: isHexColor(role.color) ? role.color : colors.textMuted }]} />
                <View style={styles.roleText}>
                  <View style={styles.nameRow}>
                    <Text style={styles.name} numberOfLines={1}>{role.name}</Text>
                    {role.isDefault ? <Text style={styles.badge}>{t('roles.autoBadge')}</Text> : null}
                  </View>
                  <Text style={styles.hint} numberOfLines={2}>{describeRolePermissions(role, features)}</Text>
                  <Text style={styles.hint}>{t('roles.membersColumn')}: {count}</Text>
                </View>
              </Pressable>
              {canManageRoles ? (
                <View style={styles.arrows}>
                  <Pressable accessibilityRole="button" accessibilityLabel={t('categories.moveUp')} disabled={index === 0 || ordering} hitSlop={6}
                    onPress={() => move(index, -1)} style={({ pressed }) => [styles.arrow, (index === 0 || ordering) && styles.disabled, pressed && styles.pressed]}>
                    <Icon name="arrow-upward" size={18} />
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel={t('categories.moveDown')} disabled={index === roles.length - 1 || ordering} hitSlop={6}
                    onPress={() => move(index, 1)} style={({ pressed }) => [styles.arrow, (index === roles.length - 1 || ordering) && styles.disabled, pressed && styles.pressed]}>
                    <Icon name="arrow-downward" size={18} />
                  </Pressable>
                </View>
              ) : null}
            </View>
          );
        })}
      </Section>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.xl, paddingBottom: spacing.xl * 2 },
  role: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderRadius: radius.md, borderWidth: 1,
    borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  roleBody: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radius.md },
  roleText: { flex: 1, gap: 2 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  name: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  badge: {
    fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textSecondary, backgroundColor: colors.bgActive,
    borderRadius: radius.sm, paddingHorizontal: 4, overflow: 'hidden',
  },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  dot: { width: 12, height: 12, borderRadius: radius.full },
  arrows: { paddingRight: spacing.sm, gap: spacing.xs },
  arrow: { width: 36, height: 36, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  pressed: { backgroundColor: colors.bgCardHover },
  disabled: { opacity: 0.4 },
});
