import {
  LIMITS, MessageType, eventResultSchema, eventSaveSchema, eventTimeInZone,
  type EventSave, type ServerEventPublic,
} from '@monky/shared';
import type { ProtocolClient } from '../connection/ProtocolClient';
import { randomId } from '../errors';
import { coreText as t } from '../i18n/text';
import type { ServerStore } from '../state/ServerStore';

/** The wizard and automation share validation and transport limits. */
export function saveCommunityEvent(
  client: Pick<ProtocolClient, 'sendRequest'>, input: EventSave, requestId: string = randomId(),
): Promise<unknown> {
  const payload = eventSaveSchema.parse(input);
  const envelope = JSON.stringify({ type: MessageType.EVENT_SAVE, requestId, payload });
  if (new TextEncoder().encode(envelope).byteLength > LIMITS.WS_MAX_PAYLOAD_BYTES) {
    return Promise.reject(new Error(t('community.eventImagesTooLarge')));
  }
  return client.sendRequest(MessageType.EVENT_SAVE, payload, requestId);
}

/** Fetches one event from the server, for one the snapshot does not carry. */
export async function fetchCommunityEvent(
  client: Pick<ProtocolClient, 'sendRequest'>, id: string, requestId: string = randomId(),
): Promise<ServerEventPublic> {
  const { event } = eventResultSchema.parse(await client.sendRequest<unknown>(MessageType.EVENT_GET, { id }, requestId));
  if (event.id !== id) throw new Error(t('community.changed'));
  return event;
}

/** Where the event takes place: its channel's name, or the place its organizer wrote. */
export function eventLocationName(server: Pick<ServerStore, 'serverDetails'>, event: Pick<ServerEventPublic, 'location'>): string {
  const { location } = event;
  if (location.kind === 'external') return location.label;
  return server.serverDetails?.channels.find(channel => channel.id === location.channelId)?.name ?? '';
}

/** The event's cover images as the server stores them; older events carry a single one. */
export function eventImagePaths(event: Pick<ServerEventPublic, 'imageUrls' | 'imageUrl'>): string[] {
  return event.imageUrls?.length ? event.imageUrls : event.imageUrl ? [event.imageUrl] : [];
}

export type EventManagementAction = 'start' | 'edit' | 'cancel' | 'end' | 'delete';

/** What whoever manages an event may do with it now: start or cancel one scheduled, end one happening. */
export function eventManagementActions(status: ServerEventPublic['status']): readonly EventManagementAction[] {
  return status === 'scheduled' ? ['start', 'edit', 'cancel', 'delete']
    : status === 'active' ? ['edit', 'end', 'delete'] : ['delete'];
}

/** Why an event's subject or times cannot be saved, with the text the form says it with. */
export type EventScheduleProblem = 'titleRequired' | 'timeZoneInvalid' | 'futureRequired' | 'endRequired' | 'endAfterStart';

/**
 * The start and end an event form describes, in the event's time zone. A new
 * event starts in the future, and every event ends after it starts.
 */
export function eventSchedule(input: {
  title: string; timeZone: string; starts: string; endDate: string; endTime: string; isNew: boolean; now?: number;
}): { ok: true; startsAt: number; endsAt: number } | { ok: false; problem: EventScheduleProblem } {
  if (!input.title.trim()) return { ok: false, problem: 'titleRequired' };
  try {
    new Intl.DateTimeFormat('en', { timeZone: input.timeZone }).format();
  } catch {
    return { ok: false, problem: 'timeZoneInvalid' };
  }
  let startsAt: number;
  try {
    startsAt = eventTimeInZone(input.starts, input.timeZone);
  } catch {
    return { ok: false, problem: 'futureRequired' };
  }
  if (input.isNew && startsAt <= (input.now ?? Date.now())) return { ok: false, problem: 'futureRequired' };
  if (!input.endDate || !input.endTime) return { ok: false, problem: 'endRequired' };
  let endsAt: number;
  try {
    endsAt = eventTimeInZone(`${input.endDate}T${input.endTime}`, input.timeZone);
  } catch {
    return { ok: false, problem: 'endRequired' };
  }
  if (endsAt <= startsAt) return { ok: false, problem: 'endAfterStart' };
  return { ok: true, startsAt, endsAt };
}

/** What the form says about a schedule it cannot save. */
export function eventScheduleProblemText(problem: EventScheduleProblem): string {
  return t(`community.${problem}`);
}

/** A moment as the event form shows it, `YYYY-MM-DDTHH:MM` in the event's time zone. */
export function eventInputTime(timestamp: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(timestamp);
  const part = (type: string) => parts.find(entry => entry.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
}
