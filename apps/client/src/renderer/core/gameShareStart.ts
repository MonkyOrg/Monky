import { captureScreenShareCall, discardUnpublishedScreen, notifyScreenShareState, screenShareLimit } from './screenShareControls';
import { webRtcManager } from './WebRtcManager';
import { videoService } from './VideoService';
import { voiceStore } from '../stores/voiceStore';
import { confirmExtraScreen } from '../views/screenShare/extraScreens';
import { liveScreens } from '../views/screenShare/liveScreens';
import { hasUnownedAudio, isMacPlatform, supportsCaptureKind, systemAudioShareIds } from '../views/screenShare/captureRules';
import { ScreenShareUserError } from '../utils/screenShareFailure';
import { t } from '../i18n';

export interface GameShareAudioSelection {
  readonly choice: 'current' | 'game';
  /** Only whole-system audio owners explicitly confirmed may give up their sound. */
  readonly shareIds: readonly string[];
}

/**
 * Streams the game window straight away, without the picker (#763): the click
 * on the game row is the explicit confirmation sharing requires, and there is
 * nothing to choose — the game window, Game Capture on Windows, the game's
 * audio, the whole call as audience. macOS uses its window capture. Other
 * application audio stays on; system audio only moves to the game when the
 * person explicitly chose it in the confirmation.
 *
 * Mirrors the native start of core/screenShareStart; any error is thrown to
 * the caller after the half-started capture is cleaned up.
 * `claim` learns the share id right before it is published, so the game strip
 * owns the "live" status from the first voice update on.
 */
export async function startGameShare(
  sourceId: string, claim: (shareId: string) => void, audio: GameShareAudioSelection,
): Promise<void> {
  const call = captureScreenShareCall();
  const limit = screenShareLimit(call);
  const assertRoom = (): void => {
    if (!voiceStore.canAddScreenShare(limit)) {
      throw new ScreenShareUserError(t('screenShare.limitMessage', { max: String(limit) }));
    }
  };
  const existing = voiceStore.screenShareIds.find(id => videoService.getScreenSourceId(id) === sourceId);
  if (existing) {
    claim(existing);
    return;
  }
  assertRoom();
  if (!await confirmExtraScreen(limit, undefined) || !call.isCurrent()) return;
  const capabilities = await webRtcManager.getNativeScreenCapabilities();
  if (!call.isCurrent()) return;
  const captureKind = isMacPlatform() ? 'window' : 'game';
  if (!supportsCaptureKind(capabilities, captureKind)) {
    throw new ScreenShareUserError(t('screenShare.captureMethodUnavailable', {
      method: t(captureKind === 'game' ? 'screenShare.gameCapture' : 'screenShare.windowCapture'),
    }));
  }
  const shareAudio = !voiceStore.permissionMuted && capabilities.captureAudio === true && audio.choice === 'game';
  if (shareAudio && hasUnownedAudio(liveScreens())) {
    throw new ScreenShareUserError(t('screenShare.audioAlreadySharing'));
  }
  const initialAudioOwners = [...voiceStore.screenAudioShareIds];
  const systemAudioOwners = () => systemAudioShareIds(liveScreens(), isMacPlatform());
  const audioOwners = shareAudio ? systemAudioOwners() : [];
  const withdrawn: string[] = [];
  let stream: MediaStream | null = null;
  let published = false;
  const isWanted = () => call.isCurrent() && voiceStore.canAddScreenShare(limit)
    && (!shareAudio || (!voiceStore.permissionMuted && !hasUnownedAudio(liveScreens())
      && systemAudioOwners().every(id => audio.shareIds.includes(id))));
  const handOverAudio = async (): Promise<void> => {
    for (const shareId of audioOwners) {
      if (!isWanted()) throw new DOMException('Screen share was cancelled', 'AbortError');
      await webRtcManager.withdrawScreenAudio(shareId);
      withdrawn.push(shareId);
    }
    if (!isWanted()) throw new DOMException('Screen share was cancelled', 'AbortError');
  };
  try {
    if (!isWanted()) return;
    // A minimized game is restored first, or the capture would be blank.
    if (await window.api.prepareScreenShareWindow(sourceId)) await new Promise(resolve => setTimeout(resolve, 350));
    if (!isWanted()) return;
    if (videoService.getActiveSourceIds().has(sourceId)) return;
    stream = await webRtcManager.startNativeScreenShare(sourceId, shareAudio, isWanted, captureKind, true,
      shareAudio && audioOwners.length ? {
        shareIds: audioOwners,
        retirePrevious: handOverAudio,
      } : undefined);
    if (!isWanted()) throw new DOMException('Screen share was cancelled', 'AbortError');
    assertRoom();
    // Consent was for the game, not one window: the share follows it from client to match and back (#812).
    webRtcManager.followScreenSource(stream.id, current => window.api.followGameWindow(current), captureKind);
    if (shareAudio) voiceStore.addScreenAudioShare(stream.id);
    claim(stream.id);
    voiceStore.addScreenShare(stream.id);
    notifyScreenShareState(call);
    published = true;
  } catch (error) {
    if (stream && !published) await discardUnpublishedScreen(call, stream);
    const failures: unknown[] = [];
    for (const shareId of withdrawn) {
      if (!call.isCurrent() || voiceStore.permissionMuted
        || voiceStore.screenAudioShareIds.some(id => !initialAudioOwners.includes(id))) break;
      if (!voiceStore.screenShareIds.includes(shareId) || !videoService.getNativeScreenCapture(shareId)) continue;
      try {
        await webRtcManager.grantScreenAudio(shareId);
      } catch (restoreError: unknown) {
        failures.push(restoreError);
      }
    }
    if (withdrawn.length) notifyScreenShareState(call);
    if (failures.length) throw new AggregateError([error, ...failures], 'Game audio handover and restoration failed');
    if (error instanceof Error && error.name === 'AbortError') return;
    throw error;
  }
}
