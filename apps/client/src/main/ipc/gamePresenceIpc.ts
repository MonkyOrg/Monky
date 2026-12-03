import type { GameCandidate } from '@monky/shared';
import path from 'path';
import type { GamePresence } from '../gamePresence/GamePresence';
import type { IpcRegistry } from './registry';

export interface GamePresenceIpcDeps {
  presence: Pick<GamePresence, 'setEnabled' | 'getCurrent' | 'customGameList' | 'listCandidates' | 'addCustomGame' | 'removeCustomGame'>;
  /** The executable's icon as a data URL, for the list of programs. */
  iconDataUrl(executable: string): Promise<string | undefined>;
}

/** Game presence (#675): turning detection on and off, and the games the person added by hand. */
export function registerGamePresenceIpc(registry: IpcRegistry, { presence, iconDataUrl }: GamePresenceIpcDeps): void {
  registry.handle('game-presence:set-enabled', 'main', (_event, enabled) => {
    presence.setEnabled(enabled === true);
  });
  registry.handle('game-presence:get-current', 'main', () => presence.getCurrent());

  registry.handle('game-presence:list-custom', 'main', () => presence.customGameList());
  registry.handle('game-presence:list-candidates', 'main', async (): Promise<GameCandidate[]> => {
    const candidates = await presence.listCandidates();
    return Promise.all(candidates.map(async ({ executable, ...candidate }) => {
      const icon = await iconDataUrl(executable).catch(() => undefined);
      return { ...candidate, executable: path.win32.basename(executable), ...(icon ? { iconDataUrl: icon } : {}) };
    }));
  });
  registry.handle('game-presence:add-custom', 'main', (_event, candidateId, name) => {
    if (typeof candidateId !== 'string' || typeof name !== 'string') return { ok: false, reason: 'expired' };
    return presence.addCustomGame(candidateId, name);
  });
  registry.handle('game-presence:remove-custom', 'main', (_event, id) =>
    typeof id === 'string' ? presence.removeCustomGame(id) : presence.customGameList());
}
