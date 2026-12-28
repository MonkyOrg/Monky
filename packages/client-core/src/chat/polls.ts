import {
  MessageType, nativePollSchema, nativePollVotersSchema, planNativePollEdit,
  type NativePoll, type NativePollCreate, type NativePollVoter, type NativePollVoters,
} from '@monky/shared';
import type { ProtocolClient } from '../connection/ProtocolClient';
import { coreText } from '../i18n/text';

type PollClient = Pick<ProtocolClient, 'sendRequest'>;

/** Resolves a voter's current name and picture; the payload keeps them as of the last poll update. */
export type NativePollVoterProfile = (voter: NativePollVoter) => NativePollVoter;

export function nativePollVoterProfile(
  members: ReadonlyMap<string, { nickname: string; avatarUrl?: string | null }>,
): NativePollVoterProfile {
  return voter => {
    const member = members.get(voter.userId);
    return member ? { ...voter, userNickname: member.nickname, userAvatarUrl: member.avatarUrl ?? null } : voter;
  };
}

export function isNativePollClosed(poll: Pick<NativePoll, 'closedAt' | 'closesAt'>, now = Date.now()): boolean {
  return poll.closedAt !== null || (poll.closesAt !== null && poll.closesAt <= now);
}

/**
 * The member's complete answer set after choosing `optionId`: choosing an answer again withdraws it, and
 * single-answer polls swap to the newly chosen answer.
 */
export function nextNativePollSelection(poll: NativePoll, optionId: string): string[] {
  const current = poll.myVoteOptionIds ?? [];
  if (current.includes(optionId)) return current.filter(id => id !== optionId);
  return poll.allowMultiple ? [...current, optionId] : [optionId];
}

/** Why this answer set cannot be sent, or null: withdrawing every answer needs a server that supports it. */
export function nativePollSelectionBlocker(optionIds: readonly string[], features: readonly string[] | undefined): string | null {
  return optionIds.length === 0 && !features?.includes('poll-voters') ? coreText('poll.withdrawRequiresUpdate') : null;
}

/** The poll as its editor holds it while changing it. */
export interface NativePollEditDraft {
  question: string;
  allowMultiple: boolean;
  anonymousVotes: boolean;
  options: Array<NativePollCreate['options'][number] & { id?: string }>;
  /** As typed; empty when there is no limit. */
  maxVoters: string;
}

/**
 * What saving this edit discards, for one part of the form (`question`, `anonymity`, `single`, `limit` or
 * `option-<index>`), as the editor must be told before it happens; null when nothing is lost there.
 */
export function nativePollEditWarning(edit: NativePoll, draft: NativePollEditDraft, key: string): string | null {
  const plan = planNativePollEdit(edit, draft);
  const hasVotes = edit.totalVotes > 0;
  if (key === 'question') return plan.resetAll === 'question' && hasVotes ? coreText('poll.editWarnQuestion') : null;
  if (key === 'anonymity') return plan.resetAll === 'anonymity' && hasVotes ? coreText('poll.editWarnAnonymity') : null;
  if (key === 'single') return plan.resetAll === null && plan.singleAnswer && hasVotes ? coreText('poll.editWarnSingle') : null;
  if (key === 'limit') {
    const voters = plan.resetAll ? 0 : edit.totalVotes;
    return draft.maxVoters.trim() && Number(draft.maxVoters) <= voters ? coreText('poll.editWarnLimit', { count: voters }) : null;
  }
  const option = key.startsWith('option-') ? draft.options[Number(key.slice('option-'.length))] : undefined;
  const original = option?.id ? edit.options.find(entry => entry.id === option.id) : undefined;
  return original && original.votes > 0 && plan.resetAll === null && plan.relabeledOptionIds.includes(original.id)
    ? coreText(original.votes === 1 ? 'poll.editWarnOptionOne' : 'poll.editWarnOption', { count: original.votes }) : null;
}

/** Every vote saving this edit discards, one line each, to confirm before saving. */
export function nativePollEditLosses(edit: NativePoll, draft: NativePollEditDraft): string[] {
  const plan = planNativePollEdit(edit, draft);
  const losses = [nativePollEditWarning(edit, draft, 'question'), nativePollEditWarning(edit, draft, 'anonymity')];
  if (plan.resetAll === null) {
    for (const option of edit.options) {
      if (option.votes === 0) continue;
      if (plan.relabeledOptionIds.includes(option.id)) {
        losses.push(coreText('poll.editLossChanged', { option: option.label, count: option.votes }));
      } else if (plan.removedOptionIds.includes(option.id)) {
        losses.push(coreText('poll.editLossRemoved', { option: option.label, count: option.votes }));
      }
    }
    losses.push(nativePollEditWarning(edit, draft, 'single'));
  }
  losses.push(nativePollEditWarning(edit, draft, 'limit'));
  return losses.filter((loss): loss is string => loss !== null);
}

export async function submitNativePollVote(client: PollClient, pollId: string, optionIds: string[], requestId?: string): Promise<NativePoll> {
  const result: unknown = await client.sendRequest(MessageType.POLL_VOTE, { id: pollId, optionIds }, requestId);
  return nativePollSchema.parse(result);
}

/** The requester's current view of a poll, including the audience they are allowed to see. */
export async function fetchNativePoll(client: PollClient, pollId: string, requestId?: string): Promise<NativePoll> {
  const result: unknown = await client.sendRequest(MessageType.POLL_GET, { id: pollId }, requestId);
  return nativePollSchema.parse(result);
}

/** Who voted for each answer, as far as the requester may see. */
export async function fetchNativePollVoters(client: PollClient, pollId: string): Promise<NativePollVoters> {
  const result: unknown = await client.sendRequest(MessageType.POLL_VOTERS, { id: pollId });
  return nativePollVotersSchema.parse(result);
}
