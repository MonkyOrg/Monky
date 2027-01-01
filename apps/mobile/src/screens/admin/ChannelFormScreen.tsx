import { useEffect, useLayoutEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  EVERYONE_ROLE_ID, LIMITS, MessageType, Permission, channelOverwrites, channelPermissionTargetKey, channelPrivacy,
  resolveChannelPermissions, withChannelPrivacy,
  type ChannelAccessRules, type ChannelPermissionOverwrite, type ChannelType,
} from '@monky/shared';
import {
  afkChannelIdOf, channelPermissionRows, channelPermissionState, channelSettingsRequest, deleteChannelPrompt, isHexColor,
  isValidChannelName, matchesCategoryRules, matchesSearch, offersVoiceUserLimit, parseVoiceUserLimitInput, withChannelPermissionState,
  type ChannelPermissionState, type ChannelSettingsTarget,
} from '@monky/client-core';
import { monky, type MobileSession } from '../../app/monky';
import { bindSession, confirmAction, useLeave } from '../../app/serverAdmin';
import { useBus } from '../../app/useBus';
import { Dropdown } from '../../components/bots/BotFields';
import { reportError } from '../../components/feedback';
import { Avatar, Button, Card, ChoiceCards, Field, Icon, KeyboardScreen, PillChoices, SearchField, Section, Toggle, type IconName } from '../../components/ui';
import { i18nEvents, t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';

const TYPE_ICONS: Record<ChannelType, IconName> = { TEXT: 'tag', FORUM: 'forum', VOICE: 'volume-up' };
const STATES: readonly ChannelPermissionState[] = ['deny', 'inherit', 'allow'];
const STATE_LABELS = { deny: 'channelPermissions.deny', inherit: 'channelPermissions.inherit', allow: 'channelPermissions.allow' } as const;
/** Candidates listed at once while adding a rule; the search narrows the rest. */
const CANDIDATES_SHOWN = 30;

/** The channel or category being edited, as it is on the server now. */
function currentTarget(session: MobileSession, kind: 'channel' | 'category', id: string | undefined): ChannelSettingsTarget | null {
  if (!id) return null;
  const { server } = session.stores;
  if (kind === 'channel') {
    const channel = server.getChannel(id);
    return channel ? { kind, value: channel } : null;
  }
  const category = server.serverDetails?.categories?.find(item => item.id === id);
  return category ? { kind, value: category } : null;
}

interface Rules {
  overwrites: ChannelPermissionOverwrite[];
  /** The privacy the rules were last read with: a private place keeps reading as private while its view rules stay the same. */
  snapshot: ChannelAccessRules;
}

function readRules(overwrites: ChannelPermissionOverwrite[], previous: ChannelAccessRules): Rules {
  return { overwrites, snapshot: { ...channelPrivacy(overwrites, previous), permissionOverwrites: overwrites.map(rule => ({ ...rule })) } };
}

/**
 * Creating or editing a channel or a category, as the desktop's dialogs do: the
 * same fields, the same permission rules (Everyone, roles and people, each
 * permission denied, inherited or allowed) and the same checks before saving.
 */
export function ChannelFormScreen({ navigation, route }: ScreenProps<'ChannelForm'>) {
  const { key, kind, id } = route.params;
  const session = monky.session(key);
  useBus(session?.bus, ['server.updated', 'server.roles_updated', 'server.members_updated']);
  useBus(session?.events, ['network.status']);
  useBus(i18nEvents, ['language.changed']);
  const editing = !!id;
  const categoryOf = (categoryId: string | null | undefined) => session?.stores.server.serverDetails?.categories?.find(item => item.id === categoryId);
  // What the form was opened on: saving refuses if someone else changed it meanwhile, as on the desktop.
  const [opened] = useState(() => session ? currentTarget(session, kind, id) : null);
  const stateOf = (value: ChannelSettingsTarget | null) => JSON.stringify({
    value: value?.value,
    category: value?.kind === 'channel' && value.value.inheritCategoryPermissions !== false ? categoryOf(value.value.categoryId) : undefined,
  });
  const [initialState] = useState(() => stateOf(opened));
  const [name, setName] = useState(opened?.value.name ?? '');
  const [type, setType] = useState<ChannelType>(route.params.type ?? 'TEXT');
  const [categoryId, setCategoryId] = useState<string | null>(
    opened?.kind === 'channel' ? opened.value.categoryId ?? null : route.params.categoryId ?? null);
  const [inherit, setInherit] = useState(true);
  const [botCommands, setBotCommands] = useState(opened?.kind === 'channel' ? opened.value.botCommandsEnabled : true);
  const [userLimit, setUserLimit] = useState(() => {
    const limit = opened?.kind === 'channel' ? opened.value.maxParticipants ?? LIMITS.VOICE_USER_LIMIT_NONE : LIMITS.VOICE_USER_LIMIT_NONE;
    return limit > LIMITS.VOICE_USER_LIMIT_NONE ? String(limit) : '';
  });
  // Creating: the privacy shortcut and the roles let in.
  const [isPrivate, setIsPrivate] = useState(false);
  const [allowedRoleIds, setAllowedRoleIds] = useState<readonly string[]>([]);
  // Editing: every rule of the place.
  const [rules, setRules] = useState<Rules>(() => {
    if (!opened) return { overwrites: [], snapshot: { isPrivate: false, allowedRoleIds: [] } };
    const initial = opened.kind === 'channel' ? resolveChannelPermissions(opened.value, categoryOf(opened.value.categoryId) ?? null) : opened.value;
    return readRules(channelOverwrites(initial), { ...initial, permissionOverwrites: channelOverwrites(initial) });
  });
  const [selected, setSelected] = useState(EVERYONE_ROLE_ID);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);

  const server = session?.stores.server;
  const target = session ? currentTarget(session, kind, id) : null;
  const gone = !session || session.client.getStatus() !== 'CONNECTED' || !server?.hasPermission(Permission.MANAGE_CHANNELS)
    || (editing && !target);
  const leave = useLeave(navigation);
  // Losing the server, the permission or the place itself closes the form, as on the desktop.
  useEffect(() => {
    if (gone && !busy) leave();
  }, [gone, busy, leave]);

  useLayoutEffect(() => {
    navigation.setOptions({
      title: t(kind === 'category' ? editing ? 'categories.edit' : 'categories.create' : editing ? 'channelModal.editTitle' : 'channelModal.title'),
    });
  });

  if (!session || !server || gone) return null;
  const details = server.serverDetails;
  const categories = details?.categories ?? [];
  const parent = categories.find(item => item.id === categoryId);
  const inherited = editing && opened?.kind === 'channel' && matchesCategoryRules(parent, rules.snapshot.isPrivate, rules.overwrites);
  const roles = server.getVisibleRoles();
  const showsLimit = editing && opened?.kind === 'channel' && offersVoiceUserLimit(details, opened.value);
  const isAfk = editing && kind === 'channel' && id === afkChannelIdOf(details);

  const adoptCategory = (category: typeof parent) => {
    if (!category) return;
    setRules(readRules(channelOverwrites(category), { ...category, permissionOverwrites: channelOverwrites(category) }));
  };
  const chooseCategory = (next: string | null) => {
    // A channel that followed its category follows the new one.
    if (editing && inherited) adoptCategory(categories.find(item => item.id === next));
    setCategoryId(next);
  };
  const setPrivacy = (value: boolean) => {
    const overwrites = withChannelPrivacy(rules.overwrites, value, channelPrivacy(rules.overwrites).allowedRoleIds);
    setRules(readRules(overwrites, { ...rules.snapshot, isPrivate: value }));
  };
  const setRuleState = (bit: Permission, state: ChannelPermissionState) => {
    setRules(readRules(withChannelPermissionState(rules.overwrites, selected, bit, state), rules.snapshot));
  };
  const addTarget = (rule: ChannelPermissionOverwrite) => {
    const ruleKey = channelPermissionTargetKey(rule);
    if (!rules.overwrites.some(entry => channelPermissionTargetKey(entry) === ruleKey)) {
      setRules(readRules([...rules.overwrites, rule], rules.snapshot));
    }
    setSelected(ruleKey);
    setAdding(false);
    setQuery('');
  };
  const removeTarget = () => {
    setRules(readRules(rules.overwrites.filter(entry => channelPermissionTargetKey(entry) !== selected), rules.snapshot));
    setSelected(EVERYONE_ROLE_ID);
  };
  const resync = async () => {
    if (!parent || inherited) return;
    if (await confirmAction({ title: t('categories.inherit'), message: t('channelPermissions.resyncConfirm'), confirm: t('channelPermissions.resync') })) {
      adoptCategory(parent);
    }
  };

  const send = (request: () => Promise<unknown>, failure: string) => {
    const binding = bindSession(session);
    setBusy(true);
    request().then(() => {
      if (!binding.failure()) leave();
    }, (error: unknown) => {
      if (!binding.failure()) reportError(error, failure);
    }).finally(() => setBusy(false));
  };

  const save = () => {
    if (busy) return;
    if (!isValidChannelName(name)) return reportError(null, t('channelPermissions.invalidName'));
    if (!editing) {
      if (kind === 'category') {
        return send(() => session.client.sendRequest(MessageType.CATEGORY_CREATE, {
          name: name.trim(), isPrivate, allowedRoleIds: isPrivate ? [...allowedRoleIds] : [],
        }), t('categories.error'));
      }
      return send(() => session.client.sendRequest(MessageType.CHANNEL_CREATE, {
        name: name.trim(), categoryId, inheritCategoryPermissions: !!categoryId && inherit, type,
        isPrivate, allowedRoleIds: isPrivate ? [...allowedRoleIds] : [], botCommandsEnabled: botCommands,
      }), t('channelModal.error'));
    }
    if (!target || !opened) return;
    if (stateOf(target) !== initialState) return reportError(null, t('channelPermissions.changed'));
    const limit = showsLimit ? parseVoiceUserLimitInput(userLimit) : undefined;
    if (limit === null) return reportError(null, t('channelModal.userLimitInvalid', { max: LIMITS.VOICE_USER_LIMIT_MAX }));
    const request = channelSettingsRequest(opened, {
      name, categoryId, inherited, overwrites: rules.overwrites, isPrivate: rules.snapshot.isPrivate,
      userLimit: limit, botCommandsEnabled: botCommands,
    });
    send(() => session.client.sendRequest(...request), t('channelModal.editError'));
  };

  const remove = async () => {
    if (busy || !target) return;
    if (target.kind === 'channel') {
      const prompt = deleteChannelPrompt(target.value);
      const confirmed = await confirmAction({
        title: t(prompt.title), message: t(prompt.message, { name: target.value.name }), confirm: t('main.delete'), destructive: true,
      });
      if (confirmed) send(() => session.client.sendRequest(MessageType.CHANNEL_DELETE, { channelId: target.value.id }), t('main.deleteChannelFailed'));
      return;
    }
    const confirmed = await confirmAction({
      title: t('categories.delete'), message: t('categories.deleteConfirm'), confirm: t('categories.delete'), destructive: true,
    });
    if (confirmed) send(() => session.client.sendRequest(MessageType.CATEGORY_DELETE, { categoryId: target.value.id }), t('categories.error'));
  };

  const targets = [
    { key: EVERYONE_ROLE_ID, name: t('roles.everyone'), color: null as string | null, member: false },
    ...rules.overwrites.filter(entry => entry.roleId !== null).map(entry => {
      const member = entry.userId !== undefined ? server.knownMembers.get(entry.userId) : undefined;
      const role = entry.roleId != null ? server.getRole(entry.roleId) : undefined;
      return {
        key: channelPermissionTargetKey(entry),
        name: member?.nickname ?? role?.name ?? entry.userId ?? entry.roleId ?? '',
        color: role?.color ?? null,
        member: entry.userId !== undefined,
      };
    }),
  ];
  const current = targets.find(item => item.key === selected) ?? targets[0];
  const selectedRule = rules.overwrites.find(entry => channelPermissionTargetKey(entry) === current.key);
  const rows = channelPermissionRows(kind === 'channel'
    ? { kind: 'channel', type: opened?.kind === 'channel' ? opened.value.type : type } : { kind: 'category' });
  const candidates = [
    ...roles.map(role => ({ rule: { roleId: role.id, allow: 0, deny: 0 } satisfies ChannelPermissionOverwrite, name: role.name, color: role.color, member: false })),
    ...server.getAllMembersInDisplayOrder().filter(member => !member.isBot)
      .map(member => ({ rule: { userId: member.id, allow: 0, deny: 0 } satisfies ChannelPermissionOverwrite, name: member.nickname, color: null, member: true })),
  ].filter(item => !targets.some(existing => existing.key === channelPermissionTargetKey(item.rule)) && matchesSearch(item.name, query));
  // A new channel that follows its category takes the category's rules: there is nothing to set here.
  const showCreatePrivacy = !editing && !(kind === 'channel' && categoryId && inherit);
  const privateLabel = t(kind === 'channel' ? 'channelModal.privateLabel' : 'categories.private');

  return (
    <KeyboardScreen style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {!editing && kind === 'channel' ? (
          <Section title={t('channelModal.typeLabel')}>
            <ChoiceCards value={type} onChange={setType} options={[
              { value: 'TEXT', label: t('channelModal.typeText'), description: t('channelModal.typeTextDesc'), icon: TYPE_ICONS.TEXT },
              { value: 'FORUM', label: t('forum.title'), description: t('forum.description'), icon: TYPE_ICONS.FORUM },
              { value: 'VOICE', label: t('channelModal.typeVoice'), description: t('channelModal.typeVoiceDesc'), icon: TYPE_ICONS.VOICE },
            ]} />
          </Section>
        ) : null}

        <Section title={editing ? t('roles.generalTab') : undefined}>
          <Field label={t(kind === 'category' ? 'categories.name' : 'channelModal.nameLabel')} value={name} onChangeText={setName}
            placeholder={t(kind === 'category' ? 'categories.placeholder' : 'channelModal.namePlaceholder')}
            maxLength={LIMITS.MAX_CHANNEL_NAME_LENGTH} autoFocus={!editing} />
          {showsLimit ? (
            <Field label={t('channelModal.userLimitLabel')} value={userLimit} onChangeText={setUserLimit} keyboardType="number-pad"
              maxLength={2} placeholder={t('channelModal.userLimitPlaceholder')} hint={t('channelModal.userLimitHint')} />
          ) : null}
          {kind === 'channel' ? (
            <View style={styles.group}>
              <Text style={styles.label}>{t('categories.category')}</Text>
              <Dropdown label={t('categories.category')} placeholder={t('categories.uncategorized')} value={categoryId ?? ''} required
                invalid={false} disabled={busy} onValue={value => chooseCategory(value || null)}
                choices={[{ value: '', label: t('categories.uncategorized') }, ...categories.map(item => ({ value: item.id, label: item.name }))]} />
            </View>
          ) : null}
          {!editing && kind === 'channel' && categoryId ? (
            <Card title={t('categories.inherit')} description={t('categories.inheritHint')}>
              <Toggle value={inherit} onChange={setInherit} label={t('categories.inherit')} />
            </Card>
          ) : null}
          {kind === 'channel' ? (
            <Card title={t('channelModal.botCommandsLabel')} description={t('channelModal.botCommandsHint')}>
              <Toggle value={botCommands} onChange={setBotCommands} label={t('channelModal.botCommandsLabel')} />
            </Card>
          ) : null}
        </Section>

        {showCreatePrivacy ? (
          <Section>
            <Card title={privateLabel} description={t(kind === 'category' ? 'categories.privateHint' : 'channelModal.privateHint')}>
              <Toggle value={isPrivate} onChange={setIsPrivate} label={privateLabel} />
            </Card>
            {isPrivate ? (
              <View style={styles.group}>
                <Text style={styles.label}>{t('channelModal.allowedRolesLabel')}</Text>
                {roles.length ? roles.map(role => (
                  <Card key={role.id} title={role.name}
                    leading={<View style={[styles.dot, { backgroundColor: isHexColor(role.color) ? role.color : colors.textMuted }]} />}>
                    <Toggle value={allowedRoleIds.includes(role.id)} label={role.name} onChange={value =>
                      setAllowedRoleIds(value ? [...allowedRoleIds, role.id] : allowedRoleIds.filter(roleId => roleId !== role.id))} />
                  </Card>
                )) : <Text style={styles.hint}>{t('channelModal.noRoles')}</Text>}
                <Text style={styles.hint}>{t('channelModal.allowedRolesHint')}</Text>
              </View>
            ) : null}
          </Section>
        ) : null}

        {editing ? (
          <Section title={t('roles.permissionsTab')} description={t('channelPermissions.explanation')}>
            {parent && opened?.kind === 'channel' ? (
              <View style={styles.sync} accessibilityLiveRegion="polite">
                <Text style={styles.ruleLabel}>{t(inherited ? 'channelPermissions.synced' : 'channelPermissions.unsynced')}</Text>
                {!inherited ? <Button label={t('channelPermissions.resync')} icon="sync" variant="secondary" onPress={() => void resync()} /> : null}
              </View>
            ) : null}
            <Card title={privateLabel} description={t('channelPermissions.privateHint')}>
              <Toggle value={rules.snapshot.isPrivate} onChange={setPrivacy} label={privateLabel} />
            </Card>
            <View accessibilityRole="radiogroup" style={styles.targets}>
              {targets.map(item => {
                const active = item.key === current.key;
                return (
                  <Pressable key={item.key} accessibilityRole="radio" accessibilityLabel={item.name} accessibilityState={{ selected: active }}
                    onPress={() => setSelected(item.key)} style={({ pressed }) => [styles.target, active && styles.targetActive, pressed && styles.pressed]}>
                    {item.member ? <Avatar size={18} />
                      : <View style={[styles.dot, { backgroundColor: isHexColor(item.color) ? item.color : colors.textMuted }]} />}
                    <Text style={[styles.targetText, active && styles.targetTextActive]} numberOfLines={1}>{item.name}</Text>
                  </Pressable>
                );
              })}
              <Pressable accessibilityRole="button" accessibilityLabel={t('channelPermissions.targets')} accessibilityState={{ expanded: adding }}
                onPress={() => setAdding(!adding)} style={({ pressed }) => [styles.target, pressed && styles.pressed]}>
                <Icon name={adding ? 'close' : 'add'} size={18} />
                <Text style={styles.targetText}>{t('channelPermissions.targets')}</Text>
              </Pressable>
            </View>
            {adding ? (
              <View style={styles.group}>
                <SearchField label={t('channelPermissions.targets')} placeholder={t('roles.searchMembersPlaceholder')} value={query} onChangeText={setQuery} />
                {candidates.slice(0, CANDIDATES_SHOWN).map(item => (
                  <Card key={channelPermissionTargetKey(item.rule)} title={item.name} onPress={() => addTarget(item.rule)}
                    leading={item.member ? <Avatar size={24} />
                      : <View style={[styles.dot, { backgroundColor: isHexColor(item.color) ? item.color : colors.textMuted }]} />}>
                    <Icon name="add" />
                  </Card>
                ))}
              </View>
            ) : null}
            <View style={styles.ruleHeading}>
              <Text style={styles.ruleTitle} numberOfLines={1}>{current.name}</Text>
              {current.key !== EVERYONE_ROLE_ID ? <Button label={t('channelPermissions.removeRole')} variant="danger" onPress={removeTarget} /> : null}
            </View>
            {rows.map(row => (
              <View key={row.bit} style={styles.rule}>
                <Text style={styles.ruleLabel}>{t(row.label)}</Text>
                <Text style={styles.hint}>{t(row.description)}</Text>
                <PillChoices label={t(row.label)} value={channelPermissionState(selectedRule, row.bit)} onChange={state => setRuleState(row.bit, state)}
                  options={STATES.map(state => ({ value: state, label: t(STATE_LABELS[state]) }))} />
              </View>
            ))}
          </Section>
        ) : null}

        <Button label={t(editing ? 'channelModal.saveSubmit' : kind === 'category' ? 'categories.create' : 'channelModal.submit')}
          icon={editing ? 'check' : undefined} busy={busy} onPress={save} />
        {editing ? (
          isAfk ? (
            <Card title={t('main.deleteChannel')} description={t('afk.deleteDisabled')}>
              <Icon name="delete" color={colors.textMuted} />
            </Card>
          ) : (
            <Button label={t(kind === 'category' ? 'categories.delete' : 'main.deleteChannel')} icon="delete" variant="danger"
              disabled={busy} onPress={() => void remove()} />
          )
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
  dot: { width: 12, height: 12, borderRadius: radius.full },
  targets: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  target: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: 36, paddingHorizontal: spacing.md,
    borderRadius: radius.full, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  targetActive: { borderColor: colors.accentPrimary, backgroundColor: colors.bgActive },
  targetText: { fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textSecondary, maxWidth: 180 },
  targetTextActive: { color: colors.textPrimary },
  pressed: { backgroundColor: colors.bgCardHover },
  ruleHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  ruleTitle: { flex: 1, fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary },
  sync: { gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor },
  rule: { gap: spacing.xs, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor },
  ruleLabel: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
});
