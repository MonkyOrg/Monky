import { app, BrowserWindow, net, shell } from 'electron';
import path from 'path';
import type { CancellationToken } from 'electron-updater';
import { UpdateOutcome, ReleaseNotesResult, ReleaseHistoryResult, UPDATER_IPC, fetchReleaseCompatibility, isReleaseVersion,
  fetchReleaseHistory, fetchVersionReleaseNotes,
  type HostedBotUpdateWarning, type HostedUpdateServer, type IpcEventChannel, type IpcEvents, type UpdatePreflightResult,
  type UpdateCheckResult } from '@monky/shared';
import type { IpcRegistry } from './ipc/registry';
import { downloadToFile } from './updateDownload';
import { requestUpdateMetadata } from './updateMetadataRequest';
import { mt } from './i18n';
import { beginUpdateInstall, consumeUpdateOutcome } from './updateInstall';
import { updateLog } from './updateLog';
import {
  cleanVer,
  feedUrlForTag,
  GithubRelease,
  isNewer,
  pickBestRelease,
} from './updateVersions';

const GITHUB_REPO = 'MonkyOrg/Monky';

type CheckResult = UpdateCheckResult;

// electron-updater is loaded lazily (only on Windows/Linux) so that a missing
// or broken package never prevents the app itself from starting. It also loads
// only when a download or install needs it: its ~150 files used to be read
// before the main window could start loading its page (#490).
interface UpdaterLogger {
  info: (message: unknown) => void;
  warn: (message: unknown) => void;
  error: (message: unknown) => void;
  debug?: (message: unknown) => void;
}

type AutoUpdater = {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  logger: UpdaterLogger | null;
  on: (event: string, cb: (arg: unknown) => void) => void;
  setFeedURL: (options: { provider: 'generic'; url: string }) => void;
  checkForUpdates: () => Promise<{ updateInfo?: { version: string } } | null>;
  downloadUpdate: (token: CancellationToken) => Promise<unknown>;
  quitAndInstall: (isSilent?: boolean, isForceRunAfter?: boolean) => void;
};

let autoUpdater: AutoUpdater | null = null;
/** Settings and listeners registerUpdaterIpc applies to electron-updater once it loads. */
let configureAutoUpdater: ((updater: AutoUpdater) => void) | null = null;

/**
 * The window updates are reported to. A download outlives the window that asked
 * for it: after the crash recovery screen replaces it (#454) there is no window
 * at all, and a recreated window registers itself here again.
 */
let reporting: { registry: IpcRegistry; window: BrowserWindow } | null = null;

type UpdaterEvent = Extract<IpcEventChannel, `updater:${string}`>;

function notify<E extends UpdaterEvent>(channel: E, ...args: IpcEvents[E]): void {
  reporting?.registry.send('main', channel, ...args);
}

/** The window the install splash hides, while it exists. */
function reportingWindow(): BrowserWindow | undefined {
  const window = reporting?.window;
  return window && !window.isDestroyed() ? window : undefined;
}

interface UpdateOperation {
  id: string;
  controller: AbortController;
  phase: 'checking' | 'preflight' | 'downloading' | 'installing';
  token?: CancellationToken;
}

let checking: UpdateOperation | null = null;
let downloading: UpdateOperation | null = null;
let installing = false;
const cancelledRequests = new Set<string>();

function rememberCancellation(id: string): void {
  cancelledRequests.add(id);
  if (cancelledRequests.size > 100) {
    const oldest = cancelledRequests.values().next().value;
    if (oldest) cancelledRequests.delete(oldest);
  }
}

function validRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
}

function operation(id: string, phase: UpdateOperation['phase']): UpdateOperation {
  return { id, phase, controller: new AbortController() };
}

// Whether the user opted into the beta channel (set from the renderer via the
// `update-set-channel` IPC). When true, update detection also considers GitHub
// pre-releases and electron-updater is allowed to download them.
let betaChannel = false;

function loadAutoUpdater(): AutoUpdater | null {
  if (autoUpdater) return autoUpdater;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const updater = require('electron-updater').autoUpdater as AutoUpdater;
    configureAutoUpdater?.(updater);
    autoUpdater = updater;
    return autoUpdater;
  } catch (e) {
    console.error('electron-updater indisponível:', msg(e));
    return null;
  }
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// How long the "installing…" splash lingers before `quitAndInstall` tears the
// app down. It needs to be readable, because right after this the app quits so
// the .exe can be replaced. The NSIS installer (oneClick, non-silent) then
// shows its own progress window during the install, and this splash is the
// user's heads-up right before that hand-off (#498, #543).
const SPLASH_LINGER_MS = 2500;

/**
 * TEST-ONLY: `MONKY_SIM_UPDATE=relaunch` plays a finished download in a
 * development build: the renderer is told the update is ready, the installing
 * splash shows, and the app quits and opens again as `quitAndInstall` would,
 * minus the installer. It lets what the app does around an update (returning
 * to the call, the post-update banner) be checked locally.
 */
function simulateDownloadedUpdate(): CheckResult {
  installing = true;
  updateLog('SIM(relaunch): update downloaded');
  notify('updater:progress', 100);
  notify('updater:downloaded', { manual: false });
  setTimeout(() => {
    beginUpdateInstall(app.getVersion(), reportingWindow())
      .then(() => delay(SPLASH_LINGER_MS))
      .then(() => {
        updateLog('SIM(relaunch): relaunching');
        app.relaunch();
        app.quit();
      })
      .catch((e) => {
        installing = false;
        notify('updater:error', msg(e));
      });
  }, 1500);
  return { ok: true };
}

// ── Update detection via GitHub API (reliable on all platforms) ──────────────

interface MacAsset {
  version: string;
  name: string;
  url: string;
}

let pendingMacAsset: MacAsset | null = null;
let downloadedMacPath: string | null = null;

/**
 * Grace period between opening the .dmg and quitting on macOS. Finder needs a
 * moment to mount the image and bring its window to the front; quitting in the
 * same tick would make the app vanish before the user sees where the new
 * version is. The mount itself belongs to Finder, so it survives our exit.
 */
const MAC_QUIT_DELAY_MS = 5000;

/**
 * Quits so Finder can replace the app bundle (#377).
 *
 * macOS refuses to overwrite a bundle whose app is running, so the manual
 * update flow used to dead-end: the .dmg opened, the user dragged Monky into
 * Applications, and the replace failed with "Monky is in use" — with no obvious
 * way out other than hunting for the app in the Dock. Closing on our own is the
 * same thing the Windows flow already does after downloading.
 */
function quitForMacInstall(delayMs: number): void {
  setTimeout(() => {
    app.quit();
    // `app.quit()` can be vetoed by a window that refuses to close, which would
    // strand the user in the exact dead-end this is meant to solve. By this
    // point `before-quit` has already run its cleanup, so exiting for real is
    // safe.
    setTimeout(() => app.exit(0), 4000);
  }, delayMs);
}

/**
 * Version electron-updater finished downloading, so the install step can name
 * it on the progress window even when the user triggers it later by hand.
 */
let downloadedVersion = '';

/**
 * Tag of the release `checkViaGitHub` decided the user should get. The download
 * step points electron-updater straight at it instead of letting the library
 * find a release on its own — see `feedUrlForTag`.
 */
let pendingTag: string | null = null;

/**
 * Fetches the release the user should be offered. Stable users get GitHub's
 * "latest release" (which excludes pre-releases). Beta users list all recent
 * releases (including pre-releases) and pick the one with the highest SemVer —
 * so a newer beta, or the final stable that supersedes it, is always chosen.
 *
 * The page is asked at its maximum size because the repository already has well
 * over a hundred releases, and a short window could cut off the very release
 * being looked for.
 */
async function fetchTargetRelease(signal: AbortSignal): Promise<GithubRelease | null | { error: string }> {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'Monky-App' };

  if (betaChannel) {
    const res = await net.fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=100`, {
      headers, signal,
    });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    return pickBestRelease(await res.json());
  }

  const res = await net.fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, { headers, signal });
  if (!res.ok) return { error: `HTTP ${res.status}` };
  return (await res.json()) as GithubRelease;
}

/**
 * Detects updates by querying the GitHub releases API on all platforms and
 * comparing with the running app version. This is more reliable than
 * electron-updater's own check (which can return null when a check is cached or
 * already in progress). It also records what to download: the matching .dmg on
 * macOS, the release tag everywhere else.
 */
async function checkViaGitHub(signal: AbortSignal): Promise<CheckResult> {
  try {
    const rel = await fetchTargetRelease(AbortSignal.any([signal, AbortSignal.timeout(15000)]));
    signal.throwIfAborted();
    if (rel && 'error' in rel) return { ok: false, error: rel.error };
    if (!rel) {
      pendingTag = null;
      pendingMacAsset = null;
      return { ok: true, available: false };
    }

    const version = (rel.tag_name ?? '').replace(/^v/i, '');
    if (!version || !isNewer(version, app.getVersion())) {
      pendingTag = null;
      pendingMacAsset = null;
      updateLog('checkViaGitHub: no newer release', {
        candidate: version,
        current: app.getVersion(),
        beta: betaChannel,
      });
      return { ok: true, available: false, version };
    }

    pendingTag = rel.tag_name ?? null;
    pendingMacAsset = null;
    updateLog('checkViaGitHub: update available', {
      version,
      tag: pendingTag,
      current: app.getVersion(),
      beta: betaChannel,
    });

    // On macOS, record the .dmg matching the current CPU architecture so the
    // download step can fetch it directly.
    if (process.platform === 'darwin') {
      const wantArm = process.arch === 'arm64';
      const dmgs = (rel.assets ?? []).filter((a) => a.name.endsWith('.dmg'));
      const asset =
        dmgs.find((a) => (wantArm ? /arm64/i.test(a.name) : !/arm64/i.test(a.name))) ?? dmgs[0];
      if (asset && path.basename(asset.name) === asset.name && !asset.name.includes('\\')) {
        pendingMacAsset = { version, name: asset.name, url: asset.browser_download_url };
      }
    }

    return { ok: true, available: true, version };
  } catch (e) {
    if (signal.aborted) return { ok: false, cancelled: true };
    return { ok: false, error: msg(e) };
  }
}

async function downloadMacDmg(task: UpdateOperation): Promise<CheckResult> {
  if (!pendingMacAsset) {
    return { ok: false, error: mt('error.noPendingUpdate') };
  }
  try {
    const destPath = path.join(app.getPath('temp'), pendingMacAsset.name);
    await downloadToFile(pendingMacAsset.url, destPath, task.controller.signal, (pct) => {
      notify('updater:progress', pct);
    });
    task.controller.signal.throwIfAborted();
    downloadedMacPath = destPath;
    task.phase = 'installing';
    installing = true;
    notify('updater:downloaded', { manual: true });

    // Open the .dmg so the user can drag the app into Applications. A failure
    // here means there is nothing on screen to install from, so the app must
    // not go ahead and close.
    const openError = await shell.openPath(destPath);
    if (openError) {
      installing = false;
      notify('updater:error', openError);
      return { ok: false, error: openError };
    }

    quitForMacInstall(MAC_QUIT_DELAY_MS);
    return { ok: true };
  } catch (e) {
    if (task.controller.signal.aborted) return { ok: false, cancelled: true };
    installing = false;
    notify('updater:error', msg(e));
    return { ok: false, error: msg(e) };
  }
}

/**
 * Fetches the GitHub release notes for a version so the renderer can show an
 * in-app changelog after an update and on demand from Settings (#547).
 *
 * Defaults to the running version, which — right after a successful update and
 * relaunch — is already the version the user just moved to. Done in the main
 * process to reuse the same User-Agent the rest of the updater uses and to keep
 * the GitHub call off the renderer.
 */
async function fetchReleaseNotes(tag?: string): Promise<ReleaseNotesResult> {
  const result = await fetchVersionReleaseNotes(app.getVersion(), tag, net.fetch);
  if (!result.ok) {
    updateLog('fetchReleaseNotes FAILED', { tag: result.version ?? tag, error: result.error });
  }
  return result;
}

// ── Wiring ───────────────────────────────────────────────────────────────

export interface UpdaterIpcDeps {
  window: BrowserWindow;
  /** Hosted servers and their bots, to warn before an update leaves a bot incompatible. */
  getInventory: (signal: AbortSignal) => Promise<HostedUpdateServer[]>;
}

export function registerUpdaterIpc(registry: IpcRegistry, { window, getInventory }: UpdaterIpcDeps): void {
  const isMac = process.platform === 'darwin';
  const reporter = { registry, window };
  reporting = reporter;
  registry.onDispose(() => { if (reporting === reporter) reporting = null; });

  if (!isMac) {
    configureAutoUpdater = (updater) => {
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
      // Route electron-updater's own internal logging into update-flow.log. Its
      // NSIS install step and any spawn/relaunch failure are reported here — the
      // most likely place to catch why a real update silently fails to apply
      // (#498's "had to close, wait, reopen" report). `debug` is left off so the
      // per-chunk download noise stays out of the file.
      updater.logger = {
        info: (m) => updateLog('eu:info', { m: String(m) }),
        warn: (m) => updateLog('eu:warn', { m: String(m) }),
        error: (m) => updateLog('eu:error', { m: String(m) }),
      };
      updateLog('setupUpdater: electron-updater ready', {
        autoDownload: updater.autoDownload,
        autoInstallOnAppQuit: updater.autoInstallOnAppQuit,
      });

      // Throttled speed log: lets a slow download be told apart (network/CDN vs
      // app) from the log alone, since electron-updater logs nothing per chunk.
      let lastProgressLogAt = 0;
      updater.on('download-progress', (p) => {
        if (!downloading || downloading.controller.signal.aborted || downloading.phase === 'installing') return;
        const info = p as { percent?: number; transferred?: number; total?: number; bytesPerSecond?: number };
        const percent = info.percent ?? 0;
        const now = Date.now();
        if (now - lastProgressLogAt >= 10_000) {
          lastProgressLogAt = now;
          updateLog('download-progress', {
            percent: Math.round(percent),
            transferredMB: Math.round((info.transferred ?? 0) / 1048576),
            totalMB: Math.round((info.total ?? 0) / 1048576),
            KBps: Math.round((info.bytesPerSecond ?? 0) / 1024),
          });
        }
        notify('updater:progress', Math.round(percent));
      });
      updater.on('update-downloaded', (info) => {
        if (!downloading || downloading.controller.signal.aborted || installing) return;
        downloading.phase = 'installing';
        installing = true;
        downloadedVersion = cleanVer((info as { version?: string })?.version ?? '');
        updateLog('update-downloaded', { version: downloadedVersion });
        notify('updater:downloaded', { manual: false });
        // Run the installer non-silently and relaunch automatically — still no
        // wizard (oneClick), but now the installer's own progress window covers
        // the screen during the file replacement instead of leaving it blank,
        // so there is always something on screen through the update (#498, #543).
        // The app-side splash takes over first so the user knows why the app is
        // about to disappear, and knows not to reopen it. `quitAndInstall` waits
        // until that splash is actually on screen, since firing it in the same
        // tick killed the window before it ever painted.
        setTimeout(() => {
          beginUpdateInstall(downloadedVersion, reportingWindow())
            .then(() => delay(SPLASH_LINGER_MS))
            .then(() => {
              updateLog('calling quitAndInstall', {
                version: downloadedVersion,
                isSilent: false,
                isForceRunAfter: true,
              });
              updater.quitAndInstall(false, true);
            })
            .catch((e) => {
              installing = false;
              updateLog('quitAndInstall chain FAILED', { error: msg(e) });
              notify('updater:error', msg(e));
            });
        }, 1500);
      });
      updater.on('error', (err) => {
        if ((!downloading && !installing) || downloading?.controller.signal.aborted) return;
        installing = false;
        updateLog('electron-updater error event', { error: msg(err) });
        notify('updater:error', msg(err));
      });
    };
  }

  registry.handle(UPDATER_IPC.setChannel, 'main', async (_e, allowBeta): Promise<CheckResult> => {
    if (downloading || installing || checking?.phase === 'preflight') return { ok: false, error: mt('error.updateBusy') };
    checking?.controller.abort();
    betaChannel = !!allowBeta;
    // Which releases are eligible is decided by `fetchTargetRelease`, which
    // queries the GitHub API itself. electron-updater is handed the chosen
    // release as a generic feed (see `updater:download`), so its own channel and
    // pre-release settings no longer take part in the decision — leaving them
    // alone avoids the ERR_UPDATER_NO_PUBLISHED_VERSIONS its GitHub provider
    // used to throw on pre-release builds.
    // A pending target from the previous channel would be stale.
    pendingTag = null;
    pendingMacAsset = null;
    return { ok: true };
  });

  registry.handle(UPDATER_IPC.cancel, 'main', async (_event, requestId): Promise<CheckResult> => {
    if (!validRequestId(requestId)) return { ok: false, error: mt('error.invalidUpdateRequest') };
    const task = [checking, downloading].find(item => item?.id === requestId);
    if (installing || task?.phase === 'installing') return { ok: true, cancelled: false };
    // Keep consent cancelled across the gap between preflight and download IPC.
    rememberCancellation(requestId);
    task?.controller.abort();
    task?.token?.cancel();
    updateLog('Update operation cancelled', { phase: task?.phase ?? 'pending' });
    return { ok: true, cancelled: true };
  });

  registry.handle(UPDATER_IPC.check, 'main', async (_event, requestId): Promise<CheckResult> => {
    if (requestId !== undefined && !validRequestId(requestId)) return { ok: false, error: mt('error.invalidUpdateRequest') };
    if (typeof requestId === 'string' && cancelledRequests.has(requestId)) return { ok: false, cancelled: true };
    if (downloading || installing || checking?.phase === 'preflight') return { ok: false, error: mt('error.updateBusy') };
    checking?.controller.abort();
    const task = operation(typeof requestId === 'string' ? requestId : 'automatic', 'checking');
    checking = task;
    try {
      return await checkViaGitHub(task.controller.signal);
    } finally {
      if (checking === task) checking = null;
    }
  });

  registry.handle(UPDATER_IPC.preflight, 'main', async (_event, version, requestId): Promise<UpdatePreflightResult> => {
    if (!isReleaseVersion(version) || cleanVer(pendingTag ?? '') !== version || !validRequestId(requestId)) {
      return { ok: false, error: mt('error.noPendingUpdate') };
    }
    if (cancelledRequests.has(requestId)) return { ok: false, cancelled: true };
    if (downloading || installing) return { ok: false, error: mt('error.updateBusy') };
    checking?.controller.abort();
    const task = operation(requestId, 'preflight');
    checking = task;
    try {
      const servers = await getInventory(task.controller.signal);
      task.controller.signal.throwIfAborted();
      if (!servers.some(server => server.bots.length)) return { ok: true, warnings: [] };
      const compatibility = await fetchReleaseCompatibility(version, requestUpdateMetadata, task.controller.signal);
      task.controller.signal.throwIfAborted();
      if (compatibility.status === 'unavailable') {
        updateLog('Release compatibility metadata unavailable', { version, reason: compatibility.reason });
      }
      const warnings = servers.map(server => ({
        serverName: server.serverName,
        bots: server.bots.flatMap<HostedBotUpdateWarning['bots'][number]>(bot => {
          if (compatibility.status !== 'available' || bot.protocolVersion === null ||
              bot.protocolVersion > compatibility.manifest.protocolVersion) {
            return [{ name: bot.name, status: 'unknown' as const }];
          }
          const manifest = compatibility.manifest;
          const minimum = manifest.minimumBotProtocol ?? manifest.protocolVersion;
          return bot.protocolVersion < minimum
            ? [{ name: bot.name, status: 'incompatible' as const }] : [];
        }),
      })).filter(server => server.bots.length);
      return { ok: true, warnings };
    } catch (error) {
      if (task.controller.signal.aborted) return { ok: false, cancelled: true };
      updateLog('Local update compatibility check failed', { error: msg(error) });
      return { ok: false, error: mt('error.updateInventoryFailed') };
    } finally {
      if (checking === task) checking = null;
    }
  });

  registry.handle(UPDATER_IPC.download, 'main', async (_event, expectedVersion, requestId): Promise<CheckResult> => {
    if (requestId !== undefined && !validRequestId(requestId)) return { ok: false, error: mt('error.invalidUpdateRequest') };
    if (typeof requestId === 'string' && cancelledRequests.has(requestId)) return { ok: false, cancelled: true };
    if (downloading || installing) return { ok: false, error: mt('error.updateBusy') };
    if (expectedVersion !== undefined &&
        (!isReleaseVersion(expectedVersion) || cleanVer(pendingTag ?? '') !== expectedVersion)) {
      return { ok: false, error: mt('error.noPendingUpdate') };
    }
    const updater = isMac ? null : loadAutoUpdater();
    if (!isMac && !updater) {
      return { ok: false, error: mt('error.updaterUnavailable') };
    }
    if (!app.isPackaged) {
      if (process.env.MONKY_SIM_UPDATE === 'relaunch') return simulateDownloadedUpdate();
      return { ok: false, error: mt('error.updaterDevMode') };
    }
    checking?.controller.abort();
    const task = operation(typeof requestId === 'string' ? requestId : 'download', 'downloading');
    downloading = task;
    try {
      if (isMac) return await downloadMacDmg(task);
      if (!updater) return { ok: false, error: mt('error.updaterUnavailable') };
      // Point electron-updater straight at the release `checkViaGitHub` picked,
      // as a generic feed, instead of letting its GitHub provider search for one
      // (#354).
      //
      // Betas used to be tagged `v3.1.0-beta003` — zero padded and without a
      // dot, so that GitHub's releases page (which sorts by tag name) listed
      // them in order while the version stayed valid SemVer (#338). But
      // `semver.prerelease` read the whole `beta003` as one identifier, so
      // electron-updater saw a *custom channel* named `beta003` rather than the
      // `beta` channel, and its release loop only accepts releases whose
      // channel matches. Nothing matched except the running build itself, so
      // `checkForUpdates` concluded "no update", `downloadUpdate` had nothing
      // recorded to fetch and failed with "Please check update first". Tags
      // carry a plain `-beta` since #382, so that trap is gone.
      //
      // Letting the provider search is still wrong, though: its loop takes the
      // first release of the matching channel in the feed, which may be *older*
      // than the one the user is on. Our own SemVer comparison already picked
      // the right release, so the library only needs to be told where it is.
      if (!pendingTag) {
        const recheck = await checkViaGitHub(task.controller.signal);
        if (!recheck.ok) return recheck;
      }
      if (!pendingTag) {
        return { ok: false, error: mt('error.noPendingUpdate') };
      }
      updater.setFeedURL({ provider: 'generic', url: feedUrlForTag(pendingTag) });
      updateLog('updater:download', { tag: pendingTag, feedUrl: feedUrlForTag(pendingTag) });
      // electron-updater requires its own check before it can download.
      const detected = await updater.checkForUpdates();
      task.controller.signal.throwIfAborted();
      if (cleanVer(detected?.updateInfo?.version ?? '') !== cleanVer(pendingTag)) {
        return { ok: false, error: mt('error.noPendingUpdate') };
      }
      const { CancellationToken: Token } = require('electron-updater') as typeof import('electron-updater');
      task.token = new Token();
      updateLog('checkForUpdates done, starting downloadUpdate');
      await updater.downloadUpdate(task.token);
      task.controller.signal.throwIfAborted();
      updateLog('downloadUpdate resolved');
      return { ok: true };
    } catch (e) {
      if (task.controller.signal.aborted) return { ok: false, cancelled: true };
      updateLog('updater:download FAILED', { error: msg(e) });
      return { ok: false, error: msg(e) };
    } finally {
      task.token?.dispose();
      if (downloading === task) downloading = null;
    }
  });

  registry.handle(UPDATER_IPC.install, 'main', async (): Promise<CheckResult> => {
    if (downloading || installing) return { ok: false, error: mt('error.updateBusy') };
    if (isMac) {
      if (downloadedMacPath) {
        const openError = await shell.openPath(downloadedMacPath);
        if (openError) {
          return { ok: false, error: openError };
        }
      }
      // Asked for explicitly, so there is no reason to wait as long as the
      // automatic path does.
      if (!downloadedMacPath) return { ok: false, error: mt('error.noPendingUpdate') };
      installing = true;
      quitForMacInstall(1000);
      return { ok: true };
    }
    const updater = loadAutoUpdater();
    if (!updater) {
      return { ok: false, error: mt('error.updaterUnavailable') };
    }
    if (!downloadedVersion) return { ok: false, error: mt('error.noPendingUpdate') };
    installing = true;
    // Defer so the IPC reply is delivered before the app quits to install.
    setImmediate(() => {
      beginUpdateInstall(downloadedVersion || cleanVer(pendingTag ?? ''), reportingWindow())
        .then(() => delay(SPLASH_LINGER_MS))
        .then(() => {
          updateLog('updater:install calling quitAndInstall', {
            version: downloadedVersion || cleanVer(pendingTag ?? ''),
          });
          updater.quitAndInstall(false, true);
        })
        .catch((e) => {
          installing = false;
          updateLog('updater:install chain FAILED', { error: msg(e) });
          notify('updater:error', msg(e));
        });
    });
    return { ok: true };
  });

  // Reported once per launch, right after an install: the renderer turns it
  // into the "updated to X" (or "update did not finish") banner (#498).
  registry.handle(UPDATER_IPC.outcome, 'main', async (): Promise<UpdateOutcome | null> => {
    return consumeUpdateOutcome();
  });

  // Release notes for the in-app changelog: shown once after an update and on
  // demand from Settings (#547). Defaults to the running version's release.
  registry.handle(UPDATER_IPC.releaseNotes, 'main', async (_e, tag): Promise<ReleaseNotesResult> => {
    return fetchReleaseNotes(typeof tag === 'string' ? tag : undefined);
  });

  // Older releases, loaded page by page as the changelog is scrolled.
  registry.handle(UPDATER_IPC.releaseHistory, 'main', async (_e, page, before): Promise<ReleaseHistoryResult> => {
    if (typeof page !== 'number' || (before !== undefined && typeof before !== 'string')) {
      return { ok: false, error: 'Invalid release history request' };
    }
    const result = await fetchReleaseHistory(app.getVersion(), page, before, net.fetch);
    if (!result.ok) updateLog('fetchReleaseHistory FAILED', { page, error: result.error });
    return result;
  });
}
