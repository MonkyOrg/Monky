import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { getCommandPresentation, localizeCommand, type SlashCommand } from '@monky/shared';
import {
  commandDeniedReason, commandsUnavailableReason, filterCommands, groupCommands, optionalParameterLabel, resolveImageUrl,
} from '@monky/client-core';
import { botLocaleFor, commandVoiceProblem } from '../../app/bots';
import { commandDesktopOnlyReason } from '../../app/commandInvocation';
import type { MobileSession } from '../../app/monky';
import { getLanguage, t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { Avatar, Icon } from '../ui';

/**
 * The bots' commands while a message starts with "/": the most used first, then
 * each bot's, filtered by what was typed. Why a command cannot run here shows on
 * its row, and why the list is empty shows in its place.
 */
export function CommandPicker({ session, channelId, query, only, onPick, onConfigureBot }: {
  session: MobileSession;
  channelId: string;
  /** The name typed so far, without the "/". */
  query: string;
  /** Typed text that names several bots' commands: only those are offered. */
  only?: readonly SlashCommand[];
  onPick: (command: SlashCommand) => void;
  onConfigureBot: (botId: string) => void;
}) {
  const { chat, server } = session.stores;
  const baseUrl = session.client.getHttpBaseUrl();
  const denied = commandDeniedReason(server, channelId);
  if (denied) {
    return (
      <View style={styles.panel} accessibilityRole="alert">
        <Text style={styles.empty}>{denied}</Text>
      </View>
    );
  }
  const localeFor = (command: SlashCommand) => botLocaleFor(session, command.botId);
  const all = only ?? chat.getCommands();
  const matches = query && !only ? filterCommands([...all], query, localeFor) : all;
  const groups = groupCommands([...matches], only ? [] : chat.getCommandUsage(), getLanguage(), query.length === 0 && !only, localeFor);
  if (groups.length === 0) {
    const bots = chat.getCommandBots();
    const online = bots?.filter(bot => bot.online) ?? [];
    return (
      <ScrollView style={styles.panel} keyboardShouldPersistTaps="always">
        {query && chat.getCommands().length ? <Text style={styles.empty}>{t('botChat.noMatchingCommands')}</Text>
          : bots === null ? <Text style={styles.empty}>{t('botChat.loadingCommands')}</Text>
            : online.length === 0 ? <Text style={styles.empty}>{t('botChat.noOnlineBots')}</Text>
              : online.map(bot => (
                <View key={bot.botId} style={styles.group}>
                  <Text style={styles.groupTitle}>{bot.name}</Text>
                  <Text style={styles.empty}>{commandsUnavailableReason(bot)}</Text>
                  {bot.canManage ? (
                    <Pressable accessibilityRole="button" accessibilityLabel={t('bots.configure')} onPress={() => onConfigureBot(bot.botId)}
                      style={({ pressed }) => [styles.configure, pressed && styles.pressed]}>
                      <Text style={styles.configureText}>{t('bots.configure')}</Text>
                    </Pressable>
                  ) : null}
                </View>
              ))}
      </ScrollView>
    );
  }
  return (
    <ScrollView style={styles.panel} keyboardShouldPersistTaps="always" accessibilityLabel={t('botChat.commands')}>
      {groups.map(group => (
        <View key={group.id} style={styles.group}>
          <Text style={styles.groupTitle} accessibilityRole="header">{group.kind === 'frequent' ? t('botChat.frequent') : group.botName ?? ''}</Text>
          {group.commands.length === 0 ? <Text style={styles.empty}>{t('botChat.noFrequent')}</Text> : null}
          {group.commands.map(original => {
            const locale = localeFor(original);
            const command = localizeCommand(original, locale);
            const { displayName } = getCommandPresentation(original, locale);
            const reason = commandVoiceProblem(session, original) ?? commandDesktopOnlyReason(original);
            const required = (command.options ?? []).filter(option => option.required);
            const optional = (command.options ?? []).length - required.length;
            return (
              <Pressable key={`${group.id}:${original.botId}:${original.name}`} accessibilityRole="button"
                accessibilityLabel={`/${displayName}, ${command.description}, ${command.botName}${reason ? `, ${reason}` : ''}`}
                onPress={() => onPick(original)} style={({ pressed }) => [styles.row, pressed && styles.pressed, reason && styles.dimmed]}>
                <Avatar name={command.botName} uri={resolveImageUrl(command.botAvatarUrl, baseUrl)} size={28} />
                <View style={styles.rowText}>
                  <View style={styles.titleRow}>
                    <Text style={styles.name}>/{displayName}</Text>
                    {required.map(option => <Text key={option.name} style={styles.chip}>{option.label ?? option.name}</Text>)}
                    {optional ? <Text style={styles.optional}>{optionalParameterLabel(optional)}</Text> : null}
                  </View>
                  <Text style={styles.description} numberOfLines={2}>{command.description}</Text>
                  {reason ? <Text style={styles.reason}>{reason}</Text> : null}
                </View>
                <Text style={styles.bot} numberOfLines={1}>{command.botName}</Text>
              </Pressable>
            );
          })}
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  panel: { maxHeight: 300, borderRadius: radius.md, backgroundColor: colors.bgPanel, borderWidth: 1, borderColor: colors.borderColor },
  group: { paddingVertical: spacing.xs },
  groupTitle: {
    fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textMuted, textTransform: 'uppercase',
    paddingHorizontal: spacing.md, paddingTop: spacing.xs,
  },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 52, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  pressed: { backgroundColor: colors.bgCardHover },
  dimmed: { opacity: 0.6 },
  rowText: { flex: 1, gap: 2 },
  titleRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.xs },
  name: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  chip: {
    fontFamily: fonts.medium, fontSize: fontSize.xs, color: colors.textSecondary, backgroundColor: colors.bgActive,
    borderRadius: radius.sm, paddingHorizontal: 6, paddingVertical: 1, overflow: 'hidden',
  },
  optional: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  description: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  reason: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.dangerText },
  bot: { maxWidth: 90, fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  configure: {
    alignSelf: 'flex-start', marginHorizontal: spacing.md, marginBottom: spacing.xs, paddingHorizontal: spacing.md, minHeight: 36,
    justifyContent: 'center', borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  configureText: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
});

/** The lock that says only this person sees a command's answers, as on the desktop. */
export function PrivateCue() {
  return (
    <View style={cueStyles.cue}>
      <Icon name="lock" size={12} color={colors.textMuted} />
      <Text style={cueStyles.text}>{t('botChat.private')}</Text>
    </View>
  );
}

const cueStyles = StyleSheet.create({
  cue: {
    flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.full,
    backgroundColor: translucent(colors.textMuted, 15),
  },
  text: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
});
