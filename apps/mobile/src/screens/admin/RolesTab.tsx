import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { EVERYONE_ROLE_ID, Permission } from '@monky/shared';
import { describeRolePermissions, isHexColor, roleOrderRequests, type ServerSettingsOperations } from '@monky/client-core';
import type { MobileSession } from '../../app/monky';
import { applySettings } from '../../app/serverAdmin';
import { Badge, Button, Card, GroupRow, Icon, IconButton, Section, Toggle, groupedRow } from '../../components/ui';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';
import { PendingNotice, ReadOnlyNotice } from './settingControls';

/** A role of the list: its color, name and what it allows, then the arrows that move it. */
const RoleRow = groupedRow(function RoleRow({ color, name, automatic, summary, label, onPress, onUp, onDown }: {
  color: string; name: string; automatic: boolean; summary: string; label: string;
  onPress?: () => void; onUp?: () => void; onDown?: () => void;
}) {
  return (
    <GroupRow style={styles.role}>
      <Pressable disabled={!onPress} accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={label}
        onPress={onPress} style={({ pressed }) => [styles.roleBody, pressed && styles.pressed]}>
        <View style={styles.mark}><View style={[styles.dot, { backgroundColor: color }]} /></View>
        <View style={styles.roleText}>
          <View style={styles.nameRow}>
            <Text style={styles.name} numberOfLines={1}>{name}</Text>
            {automatic ? <Badge label={t('roles.autoBadge')} /> : null}
          </View>
          <Text style={styles.hint} numberOfLines={2}>{summary}</Text>
        </View>
      </Pressable>
      <IconButton icon="arrow-upward" label={t('categories.moveUp')} disabled={!onUp} onPress={() => onUp?.()} />
      <IconButton icon="arrow-downward" label={t('categories.moveDown')} disabled={!onDown} onPress={() => onDown?.()} />
    </GroupRow>
  );
});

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
      <Section title={t('roles.badgesSection')}>
        <Card title={t('roles.badgeVisibility')} description={t('roles.badgeVisibilityDesc')}>
          <Toggle value={server.serverDetails?.showRoleBadgesToEveryone !== false} label={t('roles.badgeVisibility')}
            disabled={!canManage || operations.isPending('roleBadges')}
            onChange={showRoleBadgesToEveryone => void applySettings(session, operations, 'roleBadges', t('roles.badgeVisibility'), { showRoleBadgesToEveryone })} />
        </Card>
      </Section>
      <Section title={t('roles.rolesList')} description={t('serverAdmin.roleOrderHint')}>
        {!canManageRoles ? <ReadOnlyNotice text={t('serverAdmin.rolesReadOnly')} /> : null}
        <Card title={t('roles.everyone')} description={t('roles.everyoneSummary')} onPress={canManageRoles ? () => onEdit(EVERYONE_ROLE_ID) : undefined}
          leading={<View style={styles.mark}><Icon name="groups" /></View>}>
          {canManageRoles ? <Icon name="chevron-right" color={colors.textMuted} /> : null}
        </Card>
        {roles.map((role, index) => {
          const count = members.filter(member => server.getUserRoleIds(member.id).includes(role.id)).length;
          const summary = `${describeRolePermissions(role, features)} · ${t('serverSettings.membersCount', { count })}`;
          return (
            <RoleRow key={role.id} color={isHexColor(role.color) ? role.color : colors.textMuted} name={role.name} automatic={role.isDefault}
              summary={summary} label={`${role.name}, ${summary}`} onPress={canManageRoles ? () => onEdit(role.id) : undefined}
              onUp={!canManageRoles || index === 0 || ordering ? undefined : () => move(index, -1)}
              onDown={!canManageRoles || index === roles.length - 1 || ordering ? undefined : () => move(index, 1)} />
          );
        })}
        <Button label={t('roles.createRole')} icon="add" disabled={!canManageRoles} onPress={() => onEdit()} />
      </Section>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.xl, paddingBottom: spacing.xl * 2 },
  role: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  roleBody: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  mark: { width: 22, alignItems: 'center' },
  roleText: { flex: 1, gap: 2 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  name: { flexShrink: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, lineHeight: 17, color: colors.textSecondary },
  dot: { width: 12, height: 12, borderRadius: radius.full },
  pressed: { opacity: 0.7 },
});
