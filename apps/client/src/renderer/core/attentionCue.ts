import { ATTENTION_CUE_MS } from '@monky/client-core';
import { soundEffects } from './SoundEffects';

let lastCueAt = Number.NEGATIVE_INFINITY;

/** The chime of someone calling this person; calls from several people at once ring once. */
export function playAttentionCue(): void {
  const now = performance.now();
  if (now - lastCueAt < ATTENTION_CUE_MS) return;
  lastCueAt = now;
  soundEffects.play('attention');
}