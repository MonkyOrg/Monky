import { ParticipantManager as CoreParticipantManager } from '@monky/client-core';
import { appEvents, type AppEventBus } from './EventBus';
import { createActiveProxy } from './activeProxy';

export type { ParticipantViewModel } from '@monky/client-core';

/** The core's call roster, on the app bus (background servers swap in the silent one, #400). */
export class ParticipantManager extends CoreParticipantManager {
  declare public bus: AppEventBus;

  constructor() {
    super(appEvents);
  }
}

export function createParticipantManager(): ParticipantManager {
  return new ParticipantManager();
}

let activeParticipantManager = createParticipantManager();

export function setActiveParticipantManager(manager: ParticipantManager): void {
  activeParticipantManager = manager;
}

export const participantManager = createActiveProxy<ParticipantManager>(() => activeParticipantManager);
