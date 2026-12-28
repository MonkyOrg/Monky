import { randomUUID } from 'crypto';
import path from 'path';
import {
  userActivitySchema, type AddCustomGameResult, type CustomGameSummary, type DetectedUserActivity, type UserActivity,
} from '@monky/shared';
import type { GameWindowTarget } from '../gameWindows';
import type { SteamPresence } from '../steamPresence';
import type { GameCatalog } from './catalog';
import { customGameName, type CustomGames } from './customGames';
import { byDepth, findRunningGame, playableWindows, resolveGame, type GameWindow, type ResolvedGame } from './detection';
import { normalizeWindowsPath } from './executables';
import type { MarkedGame } from './markers';
import type { InstalledGame } from './stores';

const POLL_INTERVAL_MS = 10_000;
/** Installing a game is rare; re-reading every launcher's data each poll would not be. */
const STORE_REFRESH_MS = 2 * 60_000;
/** A program offered in "add a game" can be picked for this long. */
const CANDIDATE_TTL_MS = 10 * 60_000;

type SteamSource = Pick<SteamPresence, 'setEnabled' | 'getCurrent' | 'currentGameFolders'>;

export interface GamePresenceDeps {
  createSteam(onChange: () => void): SteamSource;
  listWindows(): readonly GameWindow[];
  loadInstalledGames(): Promise<InstalledGame[]>;
  findMarkedGame(executable: string): MarkedGame | null;
  catalog: Pick<GameCatalog, 'match'>;
  customGames: CustomGames;
  /** Base64 PNG of the executable's icon. */
  readIcon(executable: string): Promise<string | undefined>;
  /** Monky itself and the system: never a game. */
  isExcluded(executable: string): boolean;
  now(): number;
}

/** A program with an open window, offered when adding a game by hand. */
export interface GameCandidateEntry {
  id: string;
  title: string;
  executable: string;
  detectedName?: string;
}

/**
 * What the person is playing (#675): the Steam game Steam says is running,
 * otherwise the first open window that some other source recognises — another
 * store's install data, a game added by hand, or the executable catalogue.
 *
 * Steam always wins: it names the game it launched with certainty, while the
 * windows are an inference. Only the title, the start and the icon ever leave
 * this module; executables and folders stay here.
 */
export class GamePresence {
  private readonly steam: SteamSource;
  private enabled = false;
  private timer?: NodeJS.Timeout;
  private polling = false;
  private repoll = false;
  /** Bumped by anything that makes an in-flight poll's answer stale. */
  private generation = 0;
  private detected: { game: ResolvedGame; activity: DetectedUserActivity } | null = null;
  /** The last poll saw no window of the detected game: one more and it is over. */
  private missedOnce = false;
  private emittedKey = 'none';
  private installed: { at: number; games: InstalledGame[] } | null = null;
  private readonly resolved = new Map<string, ResolvedGame | null>();
  private readonly icons = new Map<string, string | null>();
  private candidates = new Map<string, { executable: string; expiresAt: number }>();

  constructor(private readonly deps: GamePresenceDeps, private readonly onChange: (activity: UserActivity | null) => void) {
    this.steam = deps.createSteam(() => {
      if (this.enabled) this.emitIfChanged();
    });
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public getCurrent(): UserActivity | null {
    return this.enabled ? this.steam.getCurrent() ?? this.detected?.activity ?? null : null;
  }

  public setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.generation += 1;
    if (enabled) {
      this.steam.setEnabled(true);
      void this.poll();
      this.timer = setInterval(() => void this.poll(), POLL_INTERVAL_MS);
      return;
    }
    this.stopTimer();
    this.detected = null;
    this.steam.setEnabled(false);
    // Emitted even when nothing ran: turning the setting off has to clear what
    // everyone else still sees.
    this.emittedKey = 'none';
    this.onChange(null);
  }

  public stop(): void {
    this.enabled = false;
    this.generation += 1;
    this.stopTimer();
    this.steam.setEnabled(false);
  }

  /**
   * The windows that are the running game: by its install folders when Steam, a
   * store or an installer says where it lives; otherwise only the exact program
   * that was recognised.
   */
  public async currentGameTarget(): Promise<GameWindowTarget> {
    if (!this.enabled) return { folders: [], executables: [] };
    if (this.steam.getCurrent()) return { folders: await this.steam.currentGameFolders(), executables: [] };
    const game = this.detected?.game;
    if (!game) return { folders: [], executables: [] };
    return game.folder ? { folders: [game.folder], executables: [] } : { folders: [], executables: [game.executable] };
  }

  public customGameList(): CustomGameSummary[] {
    return this.deps.customGames.list().map(game => ({
      id: game.id, name: game.name, executable: path.win32.basename(game.executable),
    }));
  }

  /**
   * Programs with an open window, each under a one-off id: the renderer picks
   * one by id and never handles a path, so it cannot add an arbitrary file.
   */
  public async listCandidates(): Promise<GameCandidateEntry[]> {
    await this.installedGames();
    const expiresAt = this.deps.now() + CANDIDATE_TTL_MS;
    const candidates = new Map<string, { executable: string; expiresAt: number }>();
    const byExecutable = new Map<string, GameCandidateEntry>();
    for (const window of playableWindows(this.listWindows(), this.deps.isExcluded)) {
      const key = normalizeWindowsPath(window.processPath);
      const existing = byExecutable.get(key);
      if (existing) {
        if (!existing.title && window.title.trim()) existing.title = window.title.trim();
        continue;
      }
      const id = randomUUID();
      candidates.set(id, { executable: window.processPath, expiresAt });
      const detected = this.resolve(window.processPath);
      byExecutable.set(key, {
        id, title: window.title.trim(), executable: window.processPath,
        ...(detected ? { detectedName: detected.name } : {}),
      });
    }
    this.candidates = candidates;
    return [...byExecutable.values()];
  }

  public addCustomGame(candidateId: string, name: string): AddCustomGameResult {
    const title = customGameName(name);
    if (!title) return { ok: false, reason: 'invalid-name' };
    const candidate = this.candidates.get(candidateId);
    if (!candidate || candidate.expiresAt < this.deps.now()) return { ok: false, reason: 'expired' };
    if (!this.deps.customGames.add(title, candidate.executable)) return { ok: false, reason: 'full' };
    this.invalidate();
    return { ok: true, games: this.customGameList() };
  }

  public removeCustomGame(id: string): CustomGameSummary[] {
    if (this.deps.customGames.remove(id)) this.invalidate();
    return this.customGameList();
  }

  /** The game list changed: what was resolved before may be wrong now, so look again at once. */
  private invalidate(): void {
    this.generation += 1;
    this.resolved.clear();
    // A game that is no longer recognised did not swap windows: it goes at once.
    this.missedOnce = true;
    if (!this.enabled) return;
    if (this.polling) this.repoll = true;
    else void this.poll();
  }

  private stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private listWindows(): readonly GameWindow[] {
    try {
      return this.deps.listWindows();
    } catch {
      return [];
    }
  }

  private async installedGames(): Promise<InstalledGame[]> {
    const now = this.deps.now();
    if (this.installed && now - this.installed.at < STORE_REFRESH_MS) return this.installed.games;
    const games = byDepth(await this.deps.loadInstalledGames().catch(() => []));
    this.installed = { at: now, games };
    this.resolved.clear();
    return games;
  }

  private resolve(executable: string): ResolvedGame | null {
    const id = normalizeWindowsPath(executable);
    if (this.resolved.has(id)) return this.resolved.get(id) ?? null;
    const game = resolveGame(executable, {
      custom: this.deps.customGames,
      installed: this.installed?.games ?? [],
      marked: candidate => this.deps.findMarkedGame(candidate),
      catalog: this.deps.catalog,
    });
    this.resolved.set(id, game);
    return game;
  }

  private async poll(): Promise<void> {
    if (this.polling || !this.enabled) return;
    this.polling = true;
    const generation = this.generation;
    try {
      await this.installedGames();
      if (generation !== this.generation) return;
      const windows = playableWindows(this.listWindows(), this.deps.isExcluded);
      const game = findRunningGame(windows, executable => this.resolve(executable), this.detected?.game.key ?? null);
      // Between League of Legends' client and its match no window exists for a moment (#812). A poll landing
      // there must not end the game, or its play time would restart when the next window opens.
      if (!game && this.detected && !this.missedOnce) {
        this.missedOnce = true;
        return;
      }
      const activity = game ? await this.buildActivity(game) : null;
      if (generation !== this.generation) return;
      this.missedOnce = false;
      this.detected = game && activity ? { game, activity } : null;
      this.emitIfChanged();
    } catch {
      // A launcher's data or a window vanishing mid-read is not an error worth surfacing.
    } finally {
      this.polling = false;
      if (this.repoll && this.enabled) {
        this.repoll = false;
        void this.poll();
      }
    }
  }

  private async buildActivity(game: ResolvedGame): Promise<DetectedUserActivity | null> {
    // The same game across polls keeps its stamp, or everyone's counter resets every ten seconds.
    const startedAt = this.detected?.game.key === game.key ? this.detected.activity.startedAt : this.deps.now();
    const iconBase64 = await this.icon(game.executable);
    const activity: DetectedUserActivity = { source: 'detected', name: game.name, startedAt, ...(iconBase64 ? { iconBase64 } : {}) };
    // Checked here rather than by the server: a rejected update would leave the previous game on everyone's card.
    if (userActivitySchema.safeParse(activity).success) return activity;
    const withoutIcon: DetectedUserActivity = { source: 'detected', name: game.name, startedAt };
    return userActivitySchema.safeParse(withoutIcon).success ? withoutIcon : null;
  }

  private async icon(executable: string): Promise<string | undefined> {
    const id = normalizeWindowsPath(executable);
    if (this.icons.has(id)) return this.icons.get(id) ?? undefined;
    const icon = await this.deps.readIcon(executable).catch(() => undefined);
    this.icons.set(id, icon ?? null);
    return icon;
  }

  private emitIfChanged(): void {
    const current = this.getCurrent();
    const key = activityKey(current);
    if (key === this.emittedKey) return;
    this.emittedKey = key;
    this.onChange(current);
  }
}

function activityKey(activity: UserActivity | null): string {
  if (!activity) return 'none';
  const game = activity.source === 'steam' ? `steam:${activity.appId}` : 'detected';
  return `${game}:${activity.name}:${activity.startedAt}:${activity.iconBase64 ? 'icon' : ''}`;
}
