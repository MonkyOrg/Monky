import { useEffect, useLayoutEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { EVERYONE_ROLE_ID, MessageType, Permission, type Role, type RoleUpdatePayload } from '@monky/shared';
import {
  COLOR_PRESETS, canDeleteRole, changeMemberRole, editableRole, isHexColor, isValidRoleName, matchesSearch, memberRoleChangedMessage,
  resolveImageUrl, roleCreateRequest, rolePermissionItems, rolePermissionPayload,
} from '@monky/client-core';
import { monky } from '../../app/monky';
import { confirmAction, useLeave, useSettingsOperations } from '../../app/serverAdmin';
import { useBus } from '../../app/useBus';
import { reportError, reportSuccess } from '../../components/feedback';
import { Avatar, Button, Card, Field, Icon, IconButton, KeyboardScreen, SearchField, Section, Toggle } from '../../components/ui';
import { i18nEvents, t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';
import { PendingNotice, SettingInput } from './settingControls';

/** Members listed at once in the role's lists; the search narrows the rest. */
const MEMBERS_SHOWN = 50;

/**
 * One role, as the desktop's role editor: its name, color and automatic
 * assignment, the permissions it grants on top of Everyone, and who has it.
 * Changes apply at once; a new role is created with what was set.
 */
export function RoleEditScreen({ navigation, route }: ScreenProps<'RoleEdit'>) {
  const { key, roleId } = route.params;
  const session = monky.session(key);
  useBus(session?.bus, ['server.updated', 'server.roles_updated', 'server.members_updated']);
  useBus(session?.events, ['network.status']);
  useBus(i18nEvents, ['language.changed']);
  const operations = useSettingsOperations(session);
  const leave = useLeave(navigation);
  // A new role: what will be created.
  const [name, setName] = useState('');
  const [color, setColor] = useState<string>(COLOR_PRESETS[0]);
  const [isDefault, setIsDefault] = useState(false);
  const [permissions, setPermissions] = useState(0);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const server = session?.stores.server;
  const role = server && roleId ? editableRole(server, roleId) : undefined;
  const allowed = !!server && session?.client.getStatus() === 'CONNECTED' && server.hasPermission(Permission.MANAGE_ROLES);
  // The role deleted elsewhere, the permission or the connection lost: the page closes, as the desktop's editor does.
  useEffect(() => {
    if ((!allowed || (roleId && !role)) && !operations?.pendingCount) leave();
  });
  useLayoutEffect(() => {
    navigation.setOptions({ title: role ? t('roles.editorEditTitle', { name: role.name }) : t('roles.editorNewTitle') });
  });
  if (!session || !server || !operations || !allowed || (roleId && !role)) return null;

  const everyone = roleId === EVERYONE_ROLE_ID;
  const features = server.serverDetails?.protocol?.features;
  const items = rolePermissionItems(features);
  const creating = operations.isPending('role-create');
  const update = (current: Role, patch: (role: Role) => RoleUpdatePayload) => {
    void operations.run(`role:${current.id}`, t('roles.rolesList'), Permission.MANAGE_ROLES, async () => {
      const latest = editableRole(server, current.id);
      if (!latest) throw new Error(t('serverSettings.roleUnavailable'));
      const payload = patch(latest);
      if (payload.name !== undefined && !isValidRoleName(payload.name)) throw new Error(t('serverSettings.roleNameInvalid'));
      await session.client.sendRequest(MessageType.ROLE_UPDATE, payload);
    });
  };
  const create = () => {
    if (creating) return;
    void operations.run('role-create', t('roles.createRole'), Permission.MANAGE_ROLES, async () => {
      if (!isValidRoleName(name)) throw new Error(t('serverSettings.roleNameInvalid'));
      if (!isHexColor(color.trim())) throw new Error(t('serverAdmin.colorHexInvalid'));
      await session.client.sendRequest(...roleCreateRequest({ name, color: color.trim(), isDefault, permissions }, server.roleModel));
    }).then(result => { if (result.ok) leave(); });
  };
  const remove = async (current: Role) => {
    const confirmed = await confirmAction({
      title: t('roles.deleteRole'), message: t('roles.deleteConfirm', { name: current.name }), confirm: t('roles.deleteRole'), destructive: true,
    });
    if (!confirmed) return;
    const result = await operations.run(`role:${current.id}`, t('roles.deleteRole'), Permission.MANAGE_ROLES, async () => {
      const latest = server.getRole(current.id);
      if (!latest) throw new Error(t('serverSettings.roleUnavailable'));
      if (!canDeleteRole(server, latest)) throw new Error(t('protocolError.permissionDenied'));
      await session.client.sendRequest(MessageType.ROLE_DELETE, { roleId: current.id });
    });
    if (result.ok) leave();
  };
  const assign = (userId: string, assignRole: boolean) => {
    if (!role) return;
    const operation = `assignment:${userId}:${role.id}`;
    if (operations.isPending(operation)) return;
    void operations.run(operation, t('roles.assignedColumn'), Permission.MANAGE_ROLES,
      () => changeMemberRole((...message) => session.client.sendRequest(...message), server, userId, role.id, assignRole))
      .then(result => { if (result.ok) reportSuccess(memberRoleChangedMessage(assignRole, result.value)); });
  };

  const currentColor = role ? role.color ?? COLOR_PRESETS[0] : color;
  const currentDefault = role ? role.isDefault : isDefault;
  const currentPermissions = role ? role.permissions : permissions;
  const busy = role ? operations.isPending(`role:${role.id}`) : creating;
  const base = session.client.getHttpBaseUrl();
  const humans = server.getAllMembersInDisplayOrder().filter(member => !member.isBot);
  const holders = role && !everyone ? humans.filter(member => server.getUserRoleIds(member.id).includes(role.id)) : [];
  const candidates = role && !everyone
    ? humans.filter(member => !server.getUserRoleIds(member.id).includes(role.id) && matchesSearch(member.nickname, query)) : [];

  return (
    <KeyboardScreen style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.hint}>{t(everyone ? 'roles.everyoneHint' : 'serverSettings.roleImmediateHint')}</Text>
        <PendingNotice count={operations.pendingCount} />
        {!everyone ? (
          <Section icon="tune" title={t('roles.generalTab')}>
            {role ? (
              <SettingInput label={t('roles.roleName')} persisted={role.name} pending={busy} maxLength={32}
                placeholder={t('roles.roleNamePlaceholder')} onCommit={value => update(role, () => ({ roleId: role.id, name: value.trim() }))} />
            ) : (
              <Field label={t('roles.roleName')} value={name} onChangeText={setName} maxLength={32} placeholder={t('roles.roleNamePlaceholder')} autoFocus />
            )}
            <Text style={styles.label}>{t('roles.roleColor').toUpperCase()}</Text>
            <Text style={styles.hint}>{t('serverAdmin.colorHint')}</Text>
            <View accessibilityRole="radiogroup" accessibilityLabel={t('roles.roleColor')} style={styles.swatches}>
              {COLOR_PRESETS.map(preset => {
                const selected = preset.toLowerCase() === currentColor.toLowerCase();
                return (
                  <Pressable key={preset} accessibilityRole="radio" accessibilityLabel={preset} accessibilityState={{ selected, disabled: busy }} disabled={busy}
                    onPress={() => role ? update(role, () => ({ roleId: role.id, color: preset })) : setColor(preset)}
                    style={[styles.swatch, { backgroundColor: preset }, selected && styles.swatchSelected]}>
                    {selected ? <Icon name="check" size={18} color={colors.textPrimary} /> : null}
                  </Pressable>
                );
              })}
            </View>
            {role ? (
              <SettingInput label={t('serverAdmin.colorHex')} persisted={currentColor} pending={busy} maxLength={7} autoCapitalize="none" autoCorrect={false}
                onCommit={value => {
                  const hex = value.trim();
                  if (isHexColor(hex)) update(role, () => ({ roleId: role.id, color: hex }));
                  else reportError(null, t('serverAdmin.colorHexInvalid'));
                }} />
            ) : (
              <Field label={t('serverAdmin.colorHex')} value={color} onChangeText={setColor} maxLength={7} autoCapitalize="none" autoCorrect={false} />
            )}
            <Card title={t('roles.autoAssign')} description={t('roles.autoAssignEditorHint')}>
              <Toggle value={currentDefault} label={t('roles.autoAssign')} disabled={busy}
                onChange={value => role ? update(role, () => ({ roleId: role.id, isDefault: value })) : setIsDefault(value)} />
            </Card>
          </Section>
        ) : null}

        <Section icon="lock" title={t('roles.permissionsTab')} description={everyone || server.roleModel === 'legacy' ? undefined : t('roles.permissionSwitchesHint')}>
          {items.map(item => (
            <Card key={item.bit} title={t(item.label)} description={t(item.description)}>
              <Toggle value={(currentPermissions & item.bit) !== 0} label={t(item.label)} disabled={busy}
                onChange={enabled => {
                  if (!role) {
                    setPermissions(enabled ? permissions | item.bit : permissions & ~item.bit);
                    return;
                  }
                  update(role, latest => rolePermissionPayload(role.id, latest,
                    enabled ? latest.permissions | item.bit : latest.permissions & ~item.bit, server.roleModel));
                }} />
            </Card>
          ))}
        </Section>

        {role && !everyone ? (
          <Section icon="group" title={t('roles.membersTab')} description={t('roles.membersEditorHint')}>
            {holders.length ? holders.slice(0, MEMBERS_SHOWN).map(member => (
              <Card key={member.id} title={member.nickname} leading={<Avatar name={member.nickname} uri={resolveImageUrl(member.avatarUrl, base)} size={28} />}>
                <IconButton icon="person-remove" label={t('roles.removeMemberLabel', { name: member.nickname })}
                  busy={operations.isPending(`assignment:${member.id}:${role.id}`)} onPress={() => assign(member.id, false)} />
              </Card>
            )) : <Text style={styles.hint}>{t('roles.noAssignedMembers')}</Text>}
            <Button label={t('roles.addMembers')} icon={adding ? 'close' : 'person-add'} variant="secondary" onPress={() => setAdding(!adding)} />
            {adding ? (
              <View style={styles.group}>
                <Text style={styles.hint}>{t('roles.addMembersHint')}</Text>
                <SearchField label={t('roles.searchMembersPlaceholder')} value={query} onChangeText={setQuery} />
                {candidates.length ? candidates.slice(0, MEMBERS_SHOWN).map(member => (
                  <Card key={member.id} title={member.nickname} leading={<Avatar name={member.nickname} uri={resolveImageUrl(member.avatarUrl, base)} size={28} />}>
                    <IconButton icon="person-add" label={t('roles.addMemberLabel', { name: member.nickname })}
                      busy={operations.isPending(`assignment:${member.id}:${role.id}`)} onPress={() => assign(member.id, true)} />
                  </Card>
                )) : <Text style={styles.hint}>{t(query.trim() ? 'roles.noMatchingMembers' : 'roles.noAvailableMembers')}</Text>}
              </View>
            ) : null}
          </Section>
        ) : null}

        {!role ? <Button label={t('roles.createRole')} icon="add" busy={creating} onPress={create} /> : null}
        {role && !everyone ? (
          <Section icon="delete" title={t('roles.deleteRole')} description={t('roles.deleteHint')}>
            <Button label={t('roles.deleteRole')} icon="delete" variant="danger"
              disabled={operations.pendingCount > 0 || !canDeleteRole(server, role)} onPress={() => void remove(role)} />
          </Section>
        ) : null}
      </ScrollView>
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.xl, paddingBottom: spacing.xl * 2 },
  group: { gap: spacing.sm },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  swatch: { width: 40, height: 40, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: 'transparent' },
  swatchSelected: { borderColor: colors.textPrimary },
});
