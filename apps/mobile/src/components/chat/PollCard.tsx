import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import type { NativePoll, NativePollVoter, NativePollVoters } from '@monky/shared';
import { fetchNativePollVoters, isNativePollClosed, resolveImageUrl, type NativePollVoterProfile, type ProtocolClient } from '@monky/client-core';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { reportError } from '../feedback';
import { Sheet } from '../Sheet';
import { Avatar, Icon, type IconName } from '../ui';

const votesText = (count: number) => t(count === 1 ? 'poll.oneVote' : 'poll.voteCount', { count });

/** A native poll in a message, as the desktop draws it: answers with their share, tally, deadline and state. */
export function PollCard({ poll, page = false, canVote, pending, baseUrl, formatTime, onVote, onViewVoters, profile }: {
  poll: NativePoll;
  /** On a page of its own the card takes the whole width, and the page shows the pictures. */
  page?: boolean;
  /** The voters' current names and pictures. */
  profile?: NativePollVoterProfile;
  canVote: boolean;
  /** Answers chosen while the vote is on its way; the card ignores taps until it settles. */
  pending?: readonly string[];
  baseUrl: string;
  formatTime: (value: number) => string;
  onVote: (optionId: string) => void;
  onViewVoters: (optionId?: string) => void;
}) {
  const closed = isNativePollClosed(poll);
  const voterProfile: NativePollVoterProfile = profile ?? (voter => voter);
  const total = Math.max(0, poll.totalVotes);
  const selection = pending ?? poll.myVoteOptionIds ?? [];
  // Older servers omit the flag: they never send voters, so nothing can be listed.
  const publicVotes = poll.anonymousVotes === false;
  const images = poll.imageUrls.map(url => resolveImageUrl(url, baseUrl)).filter((url): url is string => !!url);
  const details = [votesText(total), poll.maxVoters === null ? '' : t('poll.voterLimit', { count: poll.maxVoters }),
    poll.closesAt === null ? '' : t('poll.closesAt', { time: formatTime(poll.closesAt) })].filter(Boolean).join(' · ');
  return (
    <View style={[styles.card, page && styles.cardPage]} accessibilityState={{ busy: pending !== undefined }}>
      {images.length && !page ? (
        <FlatList horizontal data={images} keyExtractor={url => url} showsHorizontalScrollIndicator={false} style={styles.images}
          renderItem={({ item }) => <Image source={{ uri: item }} style={styles.image} accessibilityLabel={poll.question} />} />
      ) : null}
      <View style={styles.header}>
        <Icon name="poll" size={20} color={colors.accentPrimary} />
        <Text style={styles.question} accessibilityRole="header">{poll.question}</Text>
      </View>
      {poll.audience.visibility === 'private' || poll.anonymousVotes || poll.liveAction ? (
        <View style={styles.badges}>
          {poll.audience.visibility === 'private' ? <Badge icon="lock" label={t('audience.privateBadge')} /> : null}
          {poll.anonymousVotes ? <Badge icon="visibility-off" label={t('poll.anonymousBadge')} /> : null}
          {poll.liveAction ? <Badge icon="campaign" label={t('poll.liveAction')} /> : null}
        </View>
      ) : null}
      {poll.allowMultiple ? <Text style={styles.hint}>{t('poll.multipleAllowed')}</Text> : null}
      {poll.options.map(option => {
        const selected = selection.includes(option.id);
        const share = total > 0 ? Math.min(1, option.votes / total) : 0;
        const disabled = closed || !canVote;
        return (
          <View key={option.id} style={styles.answer}>
            <Pressable
              accessibilityRole={poll.allowMultiple ? 'checkbox' : 'radio'}
              accessibilityLabel={`${option.emoji ? `${option.emoji} ` : ''}${option.label}, ${votesText(option.votes)}`}
              accessibilityState={{ checked: selected, disabled }}
              disabled={disabled || pending !== undefined}
              onPress={() => onVote(option.id)}
              style={({ pressed }) => [styles.option, selected && styles.optionSelected, pressed && styles.optionPressed]}
            >
              <View style={[styles.fill, { width: `${share * 100}%` }, selected && styles.fillSelected]} />
              {option.emoji ? <Text style={styles.optionEmoji}>{option.emoji}</Text> : null}
              <Text style={styles.optionLabel}>{option.label}</Text>
              {selected ? <Icon name="check-circle" size={18} color={colors.accentPrimary} /> : null}
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${votesText(option.votes)}. ${t('poll.viewVotesFor', { option: option.label })}`}
              disabled={!publicVotes || option.votes === 0}
              onPress={() => onViewVoters(option.id)}
              style={styles.tally}
            >
              {publicVotes ? (option.voters ?? []).slice(0, 3).map(voter => (
                <Avatar key={voter.userId} size={18}
                  uri={resolveImageUrl(voterProfile(voter).userAvatarUrl, baseUrl)} />
              )) : null}
              <Text style={styles.tallyText}>{option.votes}</Text>
            </Pressable>
          </View>
        );
      })}
      <View style={styles.footer}>
        <Text style={styles.details}>{details}</Text>
        {publicVotes ? (
          <Pressable accessibilityRole="button" accessibilityLabel={t('poll.viewVotes')} onPress={() => onViewVoters()} style={styles.viewVotes}>
            <Icon name="groups" size={16} color={colors.accentPrimary} />
            <Text style={styles.viewVotesText}>{t('poll.viewVotes')}</Text>
          </Pressable>
        ) : null}
        <Text style={[styles.state, closed && styles.stateClosed]}>{closed ? t('poll.closed') : t('poll.open')}</Text>
      </View>
    </View>
  );
}

function Badge({ icon, label }: { icon: IconName; label: string }) {
  return (
    <View style={styles.badge}>
      <Icon name={icon} size={14} color={colors.textSecondary} />
      <Text style={styles.badgeText}>{label}</Text>
    </View>
  );
}

/** Who chose each answer, as far as this member may see; opened on one answer or on all of them. */
export function PollVotersSheet({ client, poll, optionId, profile, baseUrl, onClose }: {
  client: Pick<ProtocolClient, 'sendRequest'>;
  poll: NativePoll | null;
  optionId?: string;
  profile: NativePollVoterProfile;
  baseUrl: string;
  onClose: () => void;
}) {
  const [voters, setVoters] = useState<NativePollVoters | null>(null);
  const pollId = poll?.id ?? null;
  // The sheet closes itself after a failure; a new close callback on each render must not load again.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    setVoters(null);
    if (!pollId) return undefined;
    let current = true;
    fetchNativePollVoters(client, pollId).then(
      result => { if (current) setVoters(result); },
      (error: unknown) => {
        if (!current) return;
        reportError(error, t('poll.votersFailed'));
        close.current();
      },
    );
    return () => { current = false; };
  }, [client, pollId]);

  const options = poll ? poll.options.filter(option => !optionId || option.id === optionId) : [];
  const name = (voter: NativePollVoter) => profile(voter).userNickname || t('poll.unknownVoter');
  return (
    <Sheet visible={!!poll} onClose={onClose} title={t('poll.votesTitle')}>
      {!voters ? <ActivityIndicator style={styles.loading} color={colors.accentPrimary} /> : (
        <FlatList
          data={options}
          keyExtractor={option => option.id}
          contentContainerStyle={styles.voters}
          renderItem={({ item: option }) => {
            const list = voters.options.find(entry => entry.id === option.id)?.voters ?? [];
            return (
              <View style={styles.voterGroup}>
                <Text style={styles.voterHeading}>{option.emoji ? `${option.emoji} ` : ''}{option.label} · {votesText(option.votes)}</Text>
                {list.length ? list.map(voter => (
                  <View key={voter.userId} style={styles.voter}>
                    <Avatar uri={resolveImageUrl(profile(voter).userAvatarUrl, baseUrl)} size={28} />
                    <Text style={styles.voterName}>{name(voter)}</Text>
                  </View>
                )) : <Text style={styles.details}>{t('poll.noVotersForOption')}</Text>}
              </View>
            );
          }}
        />
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.sm, padding: spacing.md, marginTop: spacing.xs, borderRadius: radius.md, borderWidth: 1,
    borderColor: colors.borderColor, backgroundColor: colors.bgCard, maxWidth: 420,
  },
  cardPage: { maxWidth: undefined, marginTop: 0 },
  images: { marginHorizontal: -spacing.xs },
  image: { width: 220, height: 140, borderRadius: radius.md, marginHorizontal: spacing.xs, backgroundColor: colors.bgPanel },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  question: { flex: 1, fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  badge: {
    flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: spacing.sm, paddingVertical: 2,
    borderRadius: radius.full, backgroundColor: colors.bgPanel,
  },
  badgeText: { fontFamily: fonts.medium, fontSize: fontSize.xs, color: colors.textSecondary },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  answer: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  option: {
    flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgInput, overflow: 'hidden',
  },
  optionSelected: { borderColor: colors.accentPrimary },
  optionPressed: { backgroundColor: colors.bgCardHover },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: colors.bgActive },
  fillSelected: { backgroundColor: translucent(colors.accentPrimary, 30) },
  optionEmoji: { fontSize: fontSize.title },
  optionLabel: { flex: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  tally: { minWidth: 32, height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2 },
  tallyText: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textSecondary },
  footer: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  details: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
  viewVotes: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32 },
  viewVotesText: { fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.accentPrimary },
  state: { fontFamily: fonts.bold, fontSize: fontSize.sm, color: colors.success },
  stateClosed: { color: colors.textMuted },
  loading: { margin: spacing.xl },
  voters: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, gap: spacing.lg },
  voterGroup: { gap: spacing.sm },
  voterHeading: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textSecondary },
  voter: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  voterName: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
});
