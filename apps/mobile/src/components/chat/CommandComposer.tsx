import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { getCommandPresentation, localizeCommand, type CommandAutocompleteChoice } from '@monky/shared';
import {
  AUTOCOMPLETE_MAX_QUERY, CommandAutocomplete, commandParameterError, commandParameterHint, commandParameterLabel,
  commandValuesFromInputs, optionalParameterLabel, resolveImageUrl, visibleCommandFields, visibleCommandValues,
  type AutocompleteState, type BotInputField,
} from '@monky/client-core';
import { botLocaleFor, botPreferenceEvents, commandVoiceProblem } from '../../app/bots';
import { commandDesktopOnlyReason, invokeCommand, prepareCommandSearch } from '../../app/commandInvocation';
import { monky, type MobileSession } from '../../app/monky';
import { useBus } from '../../app/useBus';
import { i18nEvents, t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { BotFields } from '../bots/BotFields';
import { Avatar, Icon } from '../ui';
import { PrivateCue } from './CommandPicker';

/**
 * The command being filled in, in place of the message box: the command and its
 * bot, each parameter with what it asks for, the optional ones to add, and why it
 * cannot run when it cannot. Searches go to the bot as the desktop's do.
 */
export function CommandComposer({ session, channelId, bottomInset }: { session: MobileSession; channelId: string; bottomInset: number }) {
  const { client, stores: { server, chat } } = session;
  useBus(session.bus, ['chat.command_draft_updated', 'chat.commands_updated', 'server.updated', 'server.roles_updated',
    'server.members_updated', 'participants.updated']);
  useBus(session.events, ['network.status']);
  useBus(monky.bus, ['call.changed']);
  useBus(botPreferenceEvents, ['changed']);
  useBus(i18nEvents, ['language.changed']);
  const [, setVersion] = useState(0);
  const bump = () => setVersion(value => value + 1);
  const [addingOptional, setAddingOptional] = useState(false);
  const [search, setSearch] = useState<{ field: string; state: AutocompleteState } | null>(null);
  const searchField = useRef<string | null>(null);
  const autocomplete = useRef<CommandAutocomplete | null>(null);

  useEffect(() => {
    const instance = new CommandAutocomplete(client,
      async (query, signal, page, cursor) => {
        const field = searchField.current;
        if (!field) throw new Error('Search closed.');
        return prepareCommandSearch(session, channelId, field, query, signal, page, cursor);
      },
      state => { const field = searchField.current; if (field) setSearch({ field, state }); });
    autocomplete.current = instance;
    return () => {
      instance.close();
      autocomplete.current = null;
    };
  }, [client, session, channelId]);

  const draft = chat.getCommandDraft(channelId);
  // A new command, or none, starts its searches and optional list again.
  const draftCommand = draft ? `${draft.command.botId}/${draft.command.name}` : '';
  useEffect(() => {
    searchField.current = null;
    autocomplete.current?.close();
    setSearch(null);
    setAddingOptional(false);
  }, [draftCommand]);
  if (!draft) return null;

  const locale = botLocaleFor(session, draft.command.botId);
  const command = localizeCommand(draft.command, locale);
  const { displayName } = getCommandPresentation(draft.command, locale);
  const fields = visibleCommandFields(command, draft.visibleOptionalNames);
  const optional = (command.options ?? []).filter(option => !option.required && !draft.visibleOptionalNames.includes(option.name));
  const members = server.getHumanMembersInDisplayOrder();
  const connected = client.getStatus() === 'CONNECTED';
  const blocked = (connected ? undefined : t('server.offline')) ?? commandVoiceProblem(session, draft.command)
    ?? commandDesktopOnlyReason(draft.command)
    ?? (chat.isCommandAvailable(draft.command) ? undefined : t('botChat.commandUnavailable'));
  const canExecute = commandValuesFromInputs(command, visibleCommandValues(command, draft.values, draft.visibleOptionalNames),
    members, draft.autocomplete, draft.visibleOptionalNames).success;
  const disabled = draft.pending || !connected;
  // Each parameter says what it asks for, its limits and whether it may be skipped, as the desktop's hint line.
  const described = fields.map(field => ({ ...field, description: commandParameterHint(field) }));

  const setValues = (values: typeof draft.values) => {
    for (const name of Object.keys(values)) {
      if (values[name] !== draft.values[name]) chat.touchCommandField(channelId, name);
    }
    chat.setCommandValues(channelId, values);
    bump();
  };

  const typeQuery = (field: string, query: string) => {
    chat.setCommandQuery(channelId, field, query);
    chat.touchCommandField(channelId, field);
    searchField.current = field;
    autocomplete.current?.setQuery(query);
    if (query.trim().length === 0) setSearch({ field, state: { status: 'idle', query, choices: [] } });
    bump();
  };

  const choose = (field: string, choice: CommandAutocompleteChoice) => {
    chat.selectCommandChoice(channelId, field, choice);
    searchField.current = null;
    autocomplete.current?.close();
    setSearch(null);
    bump();
  };

  const renderAutocomplete = (field: BotInputField) => {
    const input = draft.autocomplete[field.name];
    const state = search?.field === field.name ? search.state : null;
    return (
      <View style={styles.search}>
        <TextInput
          style={styles.searchInput}
          value={input?.query ?? ''}
          onChangeText={text => typeQuery(field.name, text)}
          onFocus={() => { searchField.current = field.name; }}
          placeholder={(field.type === 'autocomplete' ? field.placeholder : undefined) ?? t('botChat.autocompleteHint')}
          placeholderTextColor={colors.textMuted}
          selectionColor={colors.accentPrimary}
          maxLength={AUTOCOMPLETE_MAX_QUERY}
          editable={!disabled && !blocked}
          accessibilityLabel={commandParameterLabel(command, field.name)}
        />
        {input?.selected ? (
          <View style={styles.selected}>
            <Icon name="check-circle" size={16} color={colors.success} />
            <Text style={styles.selectedText} numberOfLines={1}>{input.selected.label}</Text>
          </View>
        ) : null}
        {state && state.status !== 'idle' ? (
          <View style={styles.results}>
            {state.status === 'loading' || state.status === 'preparing' ? (
              <View style={styles.status}><ActivityIndicator size="small" color={colors.accentPrimary} />
                <Text style={styles.statusText}>{t('botChat.autocompleteLoading')}</Text></View>
            ) : state.status === 'empty' ? <Text style={styles.statusText}>{t('botChat.autocompleteEmpty')}</Text>
              : state.status === 'failed' ? <Text style={[styles.statusText, styles.error]}>{state.error ?? t('botChat.autocompleteError')}</Text>
                : null}
            {state.choices.map(choice => (
              <Pressable key={choice.value} accessibilityRole="menuitem" accessibilityLabel={choice.label}
                onPress={() => choose(field.name, choice)} style={({ pressed }) => [styles.result, pressed && styles.pressed]}>
                <Text style={styles.resultLabel} numberOfLines={1}>{choice.label}</Text>
                {choice.description ? <Text style={styles.resultDescription} numberOfLines={2}>{choice.description}</Text> : null}
              </Pressable>
            ))}
            {state.hasMore ? (
              <Pressable accessibilityRole="button" accessibilityLabel={t('botChat.autocompleteLoadMore')}
                disabled={state.loadingMore} onPress={() => autocomplete.current?.loadMore()} style={({ pressed }) => [styles.result, pressed && styles.pressed]}>
                <Text style={styles.more}>{state.loadingMore ? t('botChat.autocompleteLoadingMore')
                  : state.loadMoreFailed ? t('botChat.autocompleteRetry') : t('botChat.autocompleteLoadMore')}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <View style={[styles.composer, { paddingBottom: bottomInset }]}>
      <View style={styles.header}>
        <Avatar name={command.botName} uri={resolveImageUrl(command.botAvatarUrl, client.getHttpBaseUrl())} size={28} />
        <View style={styles.headerText}>
          <Text style={styles.name} numberOfLines={1}>/{displayName}</Text>
          <Text style={styles.bot} numberOfLines={1}>{t('botChat.commandFrom', { bot: command.botName })}</Text>
        </View>
        <PrivateCue />
        <Pressable accessibilityRole="button" accessibilityLabel={t('botChat.cancelCommand')} disabled={draft.pending} hitSlop={8}
          onPress={() => chat.clearCommand(channelId, draft)} style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
          <Icon name="close" size={20} />
        </Pressable>
      </View>
      {fields.length ? null : <Text style={styles.hint}>{t('botChat.noParameters')}</Text>}
      <ScrollView style={styles.fields} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
        <BotFields
          session={session}
          fields={described}
          values={draft.values}
          onChange={setValues}
          disabled={disabled}
          renderAutocomplete={renderAutocomplete}
          fieldError={field => commandParameterError(draft, field, members)}
          renderAccessory={field => field.required ? null : (
            <Pressable accessibilityRole="button" hitSlop={8} disabled={disabled}
              accessibilityLabel={t('botChat.removeParameter', { name: commandParameterLabel(command, field.name) })}
              onPress={() => { chat.setCommandOptionVisible(channelId, field.name, false); }}>
              <Icon name="close" size={18} />
            </Pressable>
          )}
        />
        {optional.length ? (
          <View style={styles.optional}>
            <Pressable accessibilityRole="button" accessibilityLabel={t('botChat.addParameters')} accessibilityState={{ expanded: addingOptional }}
              disabled={disabled} onPress={() => setAddingOptional(open => !open)} style={({ pressed }) => [styles.addOptional, pressed && styles.pressed]}>
              <Icon name="add" size={18} color={colors.accentPrimary} />
              <Text style={styles.addText}>{optionalParameterLabel(optional.length)}</Text>
            </Pressable>
            {addingOptional ? optional.map(option => (
              <Pressable key={option.name} accessibilityRole="button" accessibilityLabel={option.label ?? option.name}
                onPress={() => { chat.setCommandOptionVisible(channelId, option.name, true); setAddingOptional(false); }}
                style={({ pressed }) => [styles.result, pressed && styles.pressed]}>
                <Text style={styles.resultLabel}>{option.label ?? option.name}</Text>
                <Text style={styles.resultDescription}>{option.description}</Text>
              </Pressable>
            )) : null}
          </View>
        ) : null}
      </ScrollView>
      {blocked ? <Text style={[styles.hint, styles.error]} accessibilityRole="alert">{blocked}</Text> : null}
      <Pressable accessibilityRole="button" accessibilityLabel={draft.pending ? t('botChat.invoking') : t('botChat.execute')}
        accessibilityState={{ disabled: disabled || !!blocked || !canExecute, busy: draft.pending }}
        disabled={disabled || !!blocked || !canExecute} onPress={() => invokeCommand(session, channelId)}
        style={({ pressed }) => [styles.run, pressed && styles.runPressed, (disabled || !!blocked || !canExecute) && styles.disabled]}>
        {draft.pending ? <ActivityIndicator color={colors.textPrimary} /> : <Icon name="send" size={18} color={colors.textPrimary} />}
        <Text style={styles.runText}>{draft.pending ? t('botChat.invoking') : t('botChat.execute')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  composer: {
    gap: spacing.sm, paddingHorizontal: spacing.md, paddingTop: spacing.sm,
    backgroundColor: colors.bgSidebar, borderTopWidth: 1, borderTopColor: colors.borderColor,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  headerText: { flex: 1 },
  name: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  bot: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  close: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: radius.full },
  pressed: { backgroundColor: colors.bgCardHover },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  error: { color: colors.dangerText },
  fields: { maxHeight: 280 },
  search: { gap: spacing.xs },
  searchInput: {
    minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor,
    backgroundColor: colors.bgInput, color: colors.textPrimary, fontFamily: fonts.regular, fontSize: fontSize.lg,
  },
  selected: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  selectedText: { flexShrink: 1, fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.textSecondary },
  results: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgPanel, paddingVertical: spacing.xs },
  status: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  statusText: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  result: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  resultLabel: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  resultDescription: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  more: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.accentPrimary },
  optional: { marginTop: spacing.sm, gap: spacing.xs },
  addOptional: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.xs, alignSelf: 'flex-start', minHeight: 36, paddingHorizontal: spacing.sm,
    borderRadius: radius.full, borderWidth: 1, borderColor: translucent(colors.accentPrimary, 60),
  },
  addText: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.accentPrimary },
  run: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, minHeight: 44,
    borderRadius: radius.md, backgroundColor: colors.accentPrimary,
  },
  runPressed: { backgroundColor: colors.accentActive },
  runText: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  disabled: { opacity: 0.45 },
});
