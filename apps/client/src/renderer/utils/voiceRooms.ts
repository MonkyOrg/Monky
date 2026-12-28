import { t } from '../i18n';
import { escapeHtml } from './html';

// The AFK room and the voice user limit follow the same rules on every Monky client.
export { afkChannelIdOf, parseVoiceUserLimitInput, voiceUserLimitOf } from '@monky/client-core';

/**
 * The "00 | 06" badge beside a limited voice room. Above the limit, the count
 * turns red. It has no tooltip: hovering the row trades it for the row's buttons.
 */
export function renderVoiceUserLimitBadge(count: number, limit: number): string {
  const over = count > limit;
  const label = escapeHtml(t(over ? 'main.voiceUserLimitExceeded' : 'main.voiceUserLimit', { count, limit }));
  const digits = (value: number) => String(value).padStart(2, '0');
  return `<span class="voice-user-limit${over ? ' voice-user-limit--over' : ''}" role="img" aria-label="${label}">`
    + `<span class="voice-user-limit-count" aria-hidden="true">${digits(count)}</span>`
    + `<span class="voice-user-limit-max" aria-hidden="true">${digits(limit)}</span></span>`;
}

export interface IdleSnapshot {
  /** Seconds since the last keyboard or mouse input anywhere in the system. */
  idleSeconds: number;
  /** Milliseconds since this member last spoke, or since they entered the room. */
  msSinceSpeech: number;
  timeoutSeconds: number;
  /** Sharing a screen or with the camera on. */
  broadcasting: boolean;
  /** Watching someone's screen share. */
  watching: boolean;
}

/**
 * Inactive means neither touching the keyboard or mouse nor speaking for the
 * whole timeout. Broadcasting or watching a stream counts as being present:
 * moving such a member would end what they are sharing or watching.
 */
export function isIdleInCall(snapshot: IdleSnapshot): boolean {
  const timeoutMs = snapshot.timeoutSeconds * 1000;
  return !snapshot.broadcasting && !snapshot.watching
    && snapshot.idleSeconds * 1000 >= timeoutMs && snapshot.msSinceSpeech >= timeoutMs;
}
