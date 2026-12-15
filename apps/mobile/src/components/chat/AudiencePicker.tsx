import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { AUDIENCE_LIMITS, PUBLIC_AUDIENCE, type NativePoll, type ResourceAudience } from '@monky/shared';
import { matchesSearch, type ServerStore } from '@monky/client-core';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';
import { Card, Icon, Toggle } from '../ui';

/** A resource's shown audience as the picker edits it. */
export function editableAudience(audience: NativePoll['audience']): ResourceAudience {
  return audience.visibility === 'private'
    ? { visibility: 'private', userIds: audience.userIds ?? [], roleIds: audience.roleIds ?? [] }
    : PUBLIC_AUDIENCE;
}

/** A private audience must name someone; a public one always goes. */
export function isAudienceValid(audience: ResourceAudience): boolean {
  return audience.visibility === 'public' || audience.userIds.length + audience.roleIds.length > 0;
}

/** Who can see a poll, event or post: everyone, or only the chosen roles and members, as on the desktop. */
export function AudiencePicker({ server, value, onChange, disabled = false }: {
  server: Pick<ServerStore, 'roles' | 'knownMembers' | 'currentUser'>;
  value: ResourceAudience;
  onChange: (value: ResourceAudience) => void;
  disabled?: boolean;
}) {
  const [query, setQuery] = useState('');
  const isPrivate = value.visibility === 'private';
  const chosen: { userIds: string[]; roleIds: string[] } = isPrivate ? value : { userIds: [], roleIds: [] };

  const toggle = (key: 'userIds' | 'roleIds', id: string) => {
    if (!isPrivate) return;
    const list = value[key];
    if (!list.includes(id) && list.length >= (key === 'userIds' ? AUDIENCE_LIMITS.users : AUDIENCE_LIMITS.roles)) return;
    onChange({ ...value, [key]: list.includes(id) ? list.filter(entry => entry !== id) : [...list, id] });
  };

  const roles = server.roles.filter(role => !role.isDefault && matchesSearch(role.name, query));
  const members = [...server.knownMembers.values()]
    .filter(member => !member.isBot && member.id !== server.currentUser?.id && matchesSearch(member.nickname, query))
    .sort((a, b) => a.nickname.localeCompare(b.nickname))
    .slice(0, 50);
  const count = chosen.userIds.length + chosen.roleIds.length;

  const row = (key: 'userIds' | 'roleIds', id: string, label: string) => {
    const selected = chosen[key].includes(id);
    return (
      <Pressable key={`${key}:${id}`} accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: selected, disabled }}
        disabled={disabled} onPress={() => toggle(key, id)} style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
        <Icon name={key === 'roleIds' ? 'shield' : 'person'} size={18} />
        <Text style={styles.rowText} numberOfLines={1}>{label}</Text>
        <Icon name={selected ? 'check-circle' : 'add-circle-outline'} size={20} color={selected ? colors.accentPrimary : colors.textMuted} />
      </Pressable>
    );
  };

  return (
    <View style={styles.root}>
      <Card title={t('audience.private')} description={t('audience.description')}>
        <Toggle value={isPrivate} disabled={disabled} label={t('audience.private')}
          onChange={on => onChange(on ? { visibility: 'private', userIds: [], roleIds: [] } : PUBLIC_AUDIENCE)} />
      </Card>
      {isPrivate ? (
        <View style={styles.panel}>
          <Text style={styles.heading}>{t('audience.who')} · {t('audience.selected', { count })}</Text>
          <View style={styles.search}>
            <Icon name="search" size={18} color={colors.textMuted} />
            <TextInput style={styles.searchInput} value={query} onChangeText={setQuery} placeholder={t('audience.search')}
              placeholderTextColor={colors.textMuted} selectionColor={colors.accentPrimary} accessibilityLabel={t('audience.search')} />
          </View>
          <Text style={styles.heading}>{t('audience.roles')}</Text>
          {roles.length ? roles.map(role => row('roleIds', role.id, role.name)) : <Text style={styles.empty}>{t('audience.noResults')}</Text>}
          <Text style={styles.heading}>{t('audience.members')}</Text>
          {members.length ? members.map(member => row('userIds', member.id, member.nickname)) : <Text style={styles.empty}>{t('audience.noResults')}</Text>}
          {!count ? <Text style={styles.warning}>{t('audience.empty')}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: spacing.sm },
  panel: { gap: spacing.xs, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard },
  heading: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary, textTransform: 'uppercase', marginTop: spacing.xs },
  search: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgInput,
  },
  searchInput: { flex: 1, minHeight: 40, color: colors.textPrimary, fontFamily: fonts.regular, fontSize: fontSize.lg },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.xs, borderRadius: radius.md },
  rowPressed: { backgroundColor: colors.bgCardHover },
  rowText: { flex: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
  warning: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.warning },
});
