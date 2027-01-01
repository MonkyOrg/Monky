import {
  nativeScreenAudioBitrateSchema, nativeScreenVideoProfileSchema, screenShareProfileKey,
  type NativeScreenCaptureKind, type NativeScreenCaptureMode, type NativeScreenPreviewState, type NativeScreenSource,
  type NativeScreenVideoProfile, type QualityProfile, type ScreenCodecPreference,
} from '@monky/shared';
import { appEvents } from '../../EventBus';
import { emitOutsideRouting } from '../../sessionRouting';
import { t } from '../../../i18n';
import { videoService, type NativeScreenCapture } from '../../VideoService';
import { settingsStore } from '../../../stores/settingsStore';
import { customVideoFpsLimit } from '../../../utils/qualityProfileLimits';
import { acceptScreenEncoding } from '../../screenEncoding';
import {
  announceScreenChange, cancelled, reportScreenError, type Call, type NativeScreenCalls, type NativeScreenNotice,
} from './NativeScreenCall';

/** Why viewers see a frozen picture of a local source: its window is minimized or hidden, or a browser stopped drawing it. */
export type NativeScreenSourceWarning = 'hidden' | 'covered';

/** The window a source moves to once its own closed or hid, or null to stay where it is (#812). */
export type SourceSuccessor = (desktopSourceId: string) => Promise<string | null>;


export type SourceInput = Omit<NativeScreenCapture, 'source'> & {
  shareId: string; video: NativeScreenVideoProfile; audio: boolean;
  replacesAudioShareIds?: readonly string[];
  audience?: NativeScreenSource['audience'];
};

/** A screen this client publishes, from its admission in Main until Main retires it. */
export interface LocalSource {
  readonly ready: Promise<NativeScreenSource>;
  descriptor: NativeScreenSource | null;
  /** The encoding settings Main prepared this source with; changing them replaces the source on air. */
  encoding: string;
  removing: boolean;
  reconfiguration?: { retired: boolean };
  retirement?: Promise<void>;
  previewState?: NativeScreenPreviewState;
  /** Confirmed by native capture producing frames, independently of local preview playback. */
  captureMode?: NativeScreenCaptureMode;
  fallbackNotified?: boolean;
  sourceCovered?: boolean;
  sourceHidden?: boolean;
  failureNotified?: boolean;
  sourceUnavailableNotified?: boolean;
  preview?: {
    presentationId: string; video: HTMLVideoElement; stream: MediaStream | null;
    attachment: Promise<void>; retirement?: Promise<void>;
  };
}

function encodingSettings() {
  return {
    encodingMode: settingsStore.screenEncodingMode, codec: settingsStore.preferredScreenCodec,
    encodingStrategy: settingsStore.screenEncodingStrategy, screenFormat: settingsStore.screenFormat,
    gpuPriority: settingsStore.screenCaptureGpuPriority,
  };
}

export function nativeScreenProfile(profile: QualityProfile): NativeScreenVideoProfile | null {
  if (profile.screenFps > customVideoFpsLimit(profile.screenWidth, profile.screenHeight)) return null;
  const parsed = nativeScreenVideoProfileSchema.safeParse({
    width: Math.floor(profile.screenWidth / 4) * 4, height: Math.floor(profile.screenHeight / 2) * 2,
    fps: profile.screenFps, maxBitrateKbps: profile.screenBitrateKbps,
  });
  return parsed.success ? parsed.data : null;
}

/**
 * The screens this client publishes in the call: their admission and retirement in Main, the quality
 * and audio changes that replace them, and the local preview that shows what viewers receive.
 */
export class LocalScreenSources {
  /** How often a hidden source asks where its game went. Static so DOM smokes can shorten it. */
  static FOLLOW_INTERVAL_MS = 1500;
  /** How long a source whose window closed waits for the game's next window before the share ends. */
  static FOLLOW_CLOSED_WAIT_MS = 6000;

  /** Sources that follow their game to its next window, by share id. */
  private readonly successors = new Map<string, { next: SourceSuccessor; captureKind: NativeScreenCaptureKind }>();
  /** Shares looking for their next window, so a window that hides and then closes moves the share once. */
  private readonly following = new Set<string>();

  constructor(
    private readonly calls: NativeScreenCalls,
    private readonly retireStream: (stream: MediaStream) => Promise<void>,
  ) {}

  public async add(input: SourceInput): Promise<NativeScreenSource> {
    return this.addToCall(await this.calls.ensure(), input);
  }

  public previewState(shareId: string): NativeScreenPreviewState {
    return this.calls.active?.sources.get(shareId)?.previewState ?? 'waiting';
  }

  /** Why viewers currently see a frozen picture of this local source, or null while it is captured normally. */
  public warning(shareId: string): NativeScreenSourceWarning | null {
    const source = this.calls.active?.sources.get(shareId);
    if (source?.sourceHidden) return 'hidden';
    return source?.sourceCovered ? 'covered' : null;
  }

  public captureMode(call: Call, shareId: string): NativeScreenCaptureMode | null {
    const source = call.sources.get(shareId);
    return source && !source.removing ? source.captureMode ?? null : null;
  }

  public async attachPreview(shareId: string): Promise<MediaStream> {
    const call = await this.calls.ensure();
    const entry = call.sources.get(shareId);
    if (!entry?.descriptor || entry.removing || entry.preview) throw cancelled();
    const video = document.createElement('video');
    video.id = crypto.randomUUID();
    video.className = 'native-screen-presentation-owner';
    video.setAttribute('aria-hidden', 'true');
    document.body.append(video);
    const presentationId = crypto.randomUUID();
    const preview: NonNullable<LocalSource['preview']> = { presentationId, video, stream: null,
      attachment: Promise.resolve().then(() => call.api.attachNativeScreenPreview({ presentationId, elementId: video.id })) };
    entry.preview = preview;
    entry.previewState = 'waiting';
    try {
      await preview.attachment;
      this.calls.current(call);
      if (entry.removing || call.sources.get(shareId) !== entry) throw cancelled();
      if (!(video.srcObject instanceof MediaStream)) throw new Error('The local preview did not expose its owned stream.');
      preview.stream = video.srcObject;
      await this.calls.ok(call, { action: 'preview-start', callId: call.config.callId, shareId,
        sourceInstanceId: entry.descriptor.instanceId, presentationId });
      this.calls.current(call);
      if (entry.removing || call.sources.get(shareId) !== entry) throw cancelled();
      const captureStream = videoService.getScreenStream(shareId);
      if (!captureStream) throw cancelled();
      for (const track of captureStream.getVideoTracks()) {
        if (track.readyState === 'ended') captureStream.removeTrack(track);
      }
      for (const track of preview.stream.getVideoTracks()) captureStream.addTrack(track);
      return preview.stream;
    } catch (error) {
      entry.previewState = 'unavailable';
      await this.releasePreview(call, entry);
      throw error;
    } finally { announceScreenChange(); }
  }

  public releasePreview(call: Call, entry: LocalSource): Promise<void> {
    const preview = entry.preview;
    if (!preview) return Promise.resolve();
    if (preview.retirement) return preview.retirement;
    const work = (async () => {
      await Promise.allSettled([preview.attachment]);
      if (preview.stream) await this.retireStream(preview.stream);
      await call.api.stopNativeScreenPresentation(preview.presentationId);
      preview.video.remove();
      preview.stream = null;
    })();
    preview.retirement = work;
    void work.catch(() => { if (preview.retirement === work) preview.retirement = undefined; });
    return work;
  }

  public withPreviewId(call: Call, presentationId: string): LocalSource | undefined {
    return [...call.sources.values()].find(item => item.preview?.presentationId === presentationId);
  }

  private addToCall(call: Call, input: SourceInput): Promise<NativeScreenSource> {
    this.calls.current(call);
    const existing = call.sources.get(input.shareId);
    if (existing) return existing.removing ? Promise.reject(new Error('The native source is still retiring.')) : existing.ready;
    const encoding = encodingSettings();
    const entry: LocalSource = {
      descriptor: null, removing: false, encoding: JSON.stringify(encoding),
      ready: call.api.nativeScreenCommand({
        action: 'source-add', callId: call.config.callId, shareId: input.shareId,
        desktopSourceId: input.desktopSourceId, video: input.video, audio: input.audio, audioBitrateKbps: input.audioBitrateKbps,
        preserveAspectRatio: input.preserveAspectRatio ?? true, ...encoding,
        ...(input.replacesAudioShareIds?.length ? { replacesAudioShareIds: [...input.replacesAudioShareIds] } : {}),
        ...(input.captureKind ? { captureKind: input.captureKind } : {}),
      }).then(result => {
        this.calls.current(call);
        if (call.sources.get(input.shareId) !== entry || entry.removing) throw cancelled();
        if (result.kind !== 'source') throw new Error('Native source preparation returned no descriptor.');
        acceptScreenEncoding(result.encoding);
        entry.descriptor = { ...result.source, ...(input.audience ? { audience: input.audience } : {}) };
        return entry.descriptor;
      }),
    };
    call.sources.set(input.shareId, entry);
    void entry.ready.catch(() => {
      if (!entry.removing && call.sources.get(input.shareId) === entry) call.sources.delete(input.shareId);
    });
    return entry.ready;
  }

  /**
   * Keeps a share on air when the program it captures swaps windows (#812): once its window hides or closes,
   * `successor` names the next one and the share moves there under the same id, so viewers keep watching. Only
   * the game share asks for this; a window the person chose stays that window. Each window is tried with
   * `captureKind` again: Game Capture refused by the game's client says nothing about its match.
   */
  public follow(shareId: string, successor: SourceSuccessor, captureKind: NativeScreenCaptureKind): void {
    // A share discarded outside its call never reached remove(): its capture is gone, so is its successor.
    for (const id of this.successors.keys()) if (!videoService.getNativeScreenCapture(id)) this.successors.delete(id);
    this.successors.set(shareId, { next: successor, captureKind });
  }

  public async remove(shareId: string): Promise<void> {
    this.successors.delete(shareId);
    const call = this.calls.active;
    if (call) await this.removeFromCall(call, shareId);
  }

  private removeFromCall(call: Call, shareId: string): Promise<void> {
    const entry = call.sources.get(shareId);
    if (!entry) return Promise.resolve();
    if (entry.retirement) return entry.retirement;
    entry.removing = true;
    const work = this.calls.ok(call, { action: 'source-remove', callId: call.config.callId, shareId }).then(async () => {
      await this.releasePreview(call, entry);
      if (call.sources.get(shareId) === entry) call.sources.delete(shareId);
    });
    entry.retirement = work;
    void work.catch(() => { if (entry.retirement === work) entry.retirement = undefined; });
    return work;
  }

  /**
   * Brings a captured source in Main in line with its capture, or with `selected` quality and audio. Mutations
   * of one source run in order; the replies they await do not.
   */
  public refresh(call: Call, shareId: string, selected?: {
    video: NativeScreenVideoProfile; audioBitrateKbps: number; audio?: boolean;
  }): Promise<void> {
    this.calls.current(call);
    const execute = async (): Promise<void> => {
      this.calls.current(call);
      const capture = videoService.getNativeScreenCapture(shareId);
      if (!capture) return;
      const video = selected?.video ?? capture.source.video;
      const audioBitrateKbps = selected?.audioBitrateKbps ?? capture.audioBitrateKbps;
      // A source gives up its audio in place (#253), or takes over the sound of a screen that stopped.
      const audio = selected?.audio ?? capture.source.audio;
      const previous = call.sources.get(shareId);
      const encoding = encodingSettings(), encodingKey = JSON.stringify(encoding);
      // A codec, encoder or format change also replaces the source on air: Main prepares a new encoder for it.
      if (previous && !previous.removing && screenShareProfileKey(capture.source.video) === screenShareProfileKey(video)
        && capture.audioBitrateKbps === audioBitrateKbps && capture.source.audio === audio
        && previous.encoding === encodingKey) return;
      const isCurrentCapture = () => this.calls.active === call && !call.stopping && call.context.isCurrent()
        && videoService.getNativeScreenCapture(shareId) === capture;
      if (selected && previous?.descriptor && !previous.removing) {
        const transition = { retired: false };
        previous.reconfiguration = transition;
        try {
          const result = await call.api.nativeScreenCommand({
            action: 'source-add', callId: call.config.callId, shareId,
            replacesSourceInstanceId: previous.descriptor.instanceId,
            desktopSourceId: capture.desktopSourceId, captureKind: capture.captureKind,
            preserveAspectRatio: capture.preserveAspectRatio ?? true,
            video, audio, audioBitrateKbps, ...encoding,
          });
          this.calls.current(call);
          if (!isCurrentCapture() || previous.removing || call.sources.get(shareId) !== previous) {
            await this.removeFromCall(call, shareId);
            return;
          }
          if (result.kind !== 'source') throw new Error('Native quality preparation returned no source descriptor.');
          acceptScreenEncoding(result.encoding);
          transition.retired = true;
          await this.releasePreview(call, previous);
          this.calls.current(call);
          if (!isCurrentCapture() || previous.removing || call.sources.get(shareId) !== previous) {
            await this.removeFromCall(call, shareId);
            return;
          }
          const source = { ...result.source, ...(capture.source.audience ? { audience: capture.source.audience } : {}) };
          call.sources.set(shareId, { descriptor: source, ready: Promise.resolve(source), removing: false,
            encoding: encodingKey });
          videoService.updateNativeScreenCapture({ ...capture, source, audioBitrateKbps });
          try { await this.attachPreview(shareId); }
          catch (error) { reportScreenError(error); }
          call.context.announceSources();
        } catch (error) {
          if (transition.retired && isCurrentCapture())
            emitOutsideRouting(() => appEvents.emit('local.screen_ended_externally', shareId));
          throw error;
        } finally {
          if (previous.reconfiguration === transition) previous.reconfiguration = undefined;
        }
        return;
      }
      const replace = async (nextVideo: NativeScreenVideoProfile, nextAudioBitrate: number, nextAudio: boolean): Promise<void> => {
        const source = await this.addToCall(call, {
          ...capture, shareId, video: nextVideo, audioBitrateKbps: nextAudioBitrate, audio: nextAudio,
          audience: capture.source.audience,
        });
        this.calls.current(call);
        if (videoService.getNativeScreenCapture(shareId) !== capture) { await this.removeFromCall(call, shareId); return; }
        videoService.updateNativeScreenCapture({ ...capture, source, audioBitrateKbps: nextAudioBitrate });
        try { await this.attachPreview(shareId); }
        catch (error) { reportScreenError(error); }
        call.context.announceSources();
      };
      let removed = false;
      try {
        await this.removeFromCall(call, shareId);
        removed = true;
        this.calls.current(call);
        if (videoService.getNativeScreenCapture(shareId) !== capture) return;
        await replace(video, audioBitrateKbps, audio);
      } catch (error) {
        if (isCurrentCapture()) {
          if (removed && previous && selected) {
            try { await replace(capture.source.video, capture.audioBitrateKbps, capture.source.audio); }
            catch (rollbackError) {
              if (isCurrentCapture()) emitOutsideRouting(() => appEvents.emit('local.screen_ended_externally', shareId));
              throw new AggregateError([error, rollbackError], 'Native screen quality change and restoration failed.');
            }
          } else emitOutsideRouting(() => appEvents.emit('local.screen_ended_externally', shareId));
        }
        throw error;
      }
    };
    return this.serialize(call, shareId, execute);
  }

  /** Serializes only mutations of one source, never the replies they await. */
  private serialize(call: Call, shareId: string, execute: () => Promise<void>): Promise<void> {
    const task = (call.sourceTasks.get(shareId) ?? Promise.resolve()).then(execute, execute);
    call.sourceTasks.set(shareId, task);
    const remove = () => { if (call.sourceTasks.get(shareId) === task) call.sourceTasks.delete(shareId); };
    void task.then(remove, remove);
    return task;
  }

  /**
   * Looks for the window a followed share moves to while its own stays hidden, and for a while once it closed;
   * one search per share, which notices the close by itself. A share whose game shows no other window in time
   * ends as any closed window does; one whose window comes back stays where it was.
   */
  private async followGame(call: Call, shareId: string): Promise<void> {
    if (this.following.has(shareId)) return;
    this.following.add(shareId);
    try {
      let deadline: number | null = null;
      for (;;) {
        const capture = videoService.getNativeScreenCapture(shareId);
        const successor = this.successors.get(shareId);
        if (!capture || !successor || this.calls.active !== call || call.stopping) return;
        const entry = call.sources.get(shareId);
        if (entry && (entry.removing || !entry.sourceHidden)) return;
        if (!entry) deadline ??= Date.now() + LocalScreenSources.FOLLOW_CLOSED_WAIT_MS;
        const next = await successor.next(capture.desktopSourceId).catch(() => null);
        if (videoService.getNativeScreenCapture(shareId) !== capture || this.calls.active !== call) return;
        if (next) {
          await this.moveTo(call, shareId, next, successor.captureKind);
          return;
        }
        if (deadline !== null && Date.now() >= deadline) {
          emitOutsideRouting(() => appEvents.emit('native_screen.source_failed', { reason: 'source-unavailable', shareId }));
          emitOutsideRouting(() => appEvents.emit('local.screen_ended_externally', shareId));
          return;
        }
        await new Promise(resolve => setTimeout(resolve, LocalScreenSources.FOLLOW_INTERVAL_MS));
      }
    } finally {
      this.following.delete(shareId);
    }
  }

  /** Captures another window under the same share: the old instance retires and viewers wait for the new one. */
  private moveTo(
    call: Call, shareId: string, desktopSourceId: string, captureKind: NativeScreenCaptureKind,
  ): Promise<void> {
    return this.serialize(call, shareId, async () => {
      this.calls.current(call);
      const capture = videoService.getNativeScreenCapture(shareId);
      if (!capture) return;
      try {
        await this.removeFromCall(call, shareId);
        this.calls.current(call);
        if (videoService.getNativeScreenCapture(shareId) !== capture) return;
        const moved = { ...capture, desktopSourceId, captureKind };
        const source = await this.addToCall(call, {
          ...moved, shareId, video: capture.source.video, audio: capture.source.audio, audience: capture.source.audience,
        });
        this.calls.current(call);
        if (videoService.getNativeScreenCapture(shareId) !== capture) { await this.removeFromCall(call, shareId); return; }
        videoService.updateNativeScreenCapture({ ...moved, source });
        try { await this.attachPreview(shareId); }
        catch (error) { reportScreenError(error); }
        call.context.announceSources();
      } catch (error) {
        if (this.calls.active === call && videoService.getNativeScreenCapture(shareId) === capture)
          emitOutsideRouting(() => appEvents.emit('local.screen_ended_externally', shareId));
        throw error;
      }
    });
  }

  public async applyQuality(profile: QualityProfile): Promise<number> {
    const captures = videoService.getNativeScreenCaptures();
    if (!captures.length) return 0;
    const video = nativeScreenProfile(profile);
    if (!video) throw new Error(t('screenShare.nativeProfileChangeBlocked'));
    const call = await this.calls.ensure();
    await Promise.all(captures.map(capture => this.refresh(call, capture.source.shareId,
      { video, audioBitrateKbps: profile.audioBitrateKbps })));
    announceScreenChange();
    return captures.length;
  }

  /**
   * Keeps the share on air and only starts or stops capturing its audio: a whole screen taking the sound over
   * withdraws it (#253), and the sound of a screen that stopped moves to another share.
   */
  public async setAudio(shareId: string, audio: boolean): Promise<void> {
    const capture = videoService.getNativeScreenCapture(shareId);
    if (!capture || capture.source.audio === audio) return;
    const call = await this.calls.ensure();
    await this.refresh(call, shareId,
      { video: capture.source.video, audioBitrateKbps: capture.audioBitrateKbps, audio });
    announceScreenChange();
  }

  public settingsIssue(profile: QualityProfile, codec: ScreenCodecPreference): 'profile' | 'codec' | null {
    if (!videoService.getNativeScreenCaptures().length) return null;
    if (!nativeScreenProfile(profile) || !nativeScreenAudioBitrateSchema.safeParse(profile.audioBitrateKbps).success)
      return 'profile';
    return codec === 'auto' || codec === 'h264' || codec === 'av1' ? null : 'codec';
  }

  /** What Main reports about a screen this client publishes. */
  public async notice(call: Call, event: NativeScreenNotice, shareId: string): Promise<void> {
    const entry = call.sources.get(shareId), source = entry?.descriptor;
    if (!source || entry.removing || source.instanceId !== event.sourceInstanceId) return;
    if (event.type === 'state' && event.state === 'closed') {
      if (entry.reconfiguration) { entry.reconfiguration.retired = true; return; }
      await this.releasePreview(call, entry);
      call.sources.delete(shareId);
      if (this.successors.has(shareId)) {
        void this.followGame(call, shareId).catch(reportScreenError);
        return;
      }
      emitOutsideRouting(() => appEvents.emit('local.screen_ended_externally', shareId));
    } else if (event.type === 'preview-state') {
      entry.previewState = event.state;
      if (event.state === 'playing') entry.failureNotified = false;
      announceScreenChange();
    } else if (event.type === 'capture-mode') {
      if (entry.preview?.presentationId !== event.presentationId) return;
      entry.captureMode = event.mode;
      announceScreenChange();
    } else if (event.type === 'capture-fallback') {
      const capture = videoService.getNativeScreenCapture(shareId);
      if (!capture || capture.source.instanceId !== source.instanceId || entry.fallbackNotified) return;
      entry.fallbackNotified = true;
      entry.captureMode = undefined;
      videoService.updateNativeScreenCapture({ ...capture, captureKind: 'window' });
      emitOutsideRouting(() => appEvents.emit('native_screen.capture_fallback', { shareId }));
      announceScreenChange();
    } else if (event.type === 'source-occlusion') {
      if ((entry.sourceCovered ?? false) === event.occluded) return;
      entry.sourceCovered = event.occluded;
      announceScreenChange();
    } else if (event.type === 'source-visibility') {
      if ((entry.sourceHidden ?? false) === event.hidden) return;
      entry.sourceHidden = event.hidden;
      announceScreenChange();
      if (event.hidden && this.successors.has(shareId)) void this.followGame(call, shareId).catch(reportScreenError);
    } else if (event.type === 'error') {
      if (event.reason === 'source-unavailable') {
        // A share that follows its game says so only if no next window turns up.
        if (entry.sourceUnavailableNotified || this.successors.has(shareId)) return;
        entry.sourceUnavailableNotified = true;
      } else {
        if (entry.failureNotified) return;
        entry.failureNotified = true;
      }
      emitOutsideRouting(() => appEvents.emit('native_screen.source_failed', {
        reason: event.reason, shareId, ...(event.code ? { code: event.code } : {}),
        ...(event.category ? { category: event.category } : {}),
      }));
    }
  }

  /** Main stopped presenting a local preview: viewers keep receiving, only the preview goes. */
  public previewFailed(call: Call, event: { presentationId: string | null; message: string }): void {
    for (const entry of call.sources.values()) {
      if (entry.preview && event.presentationId === entry.preview.presentationId) {
        entry.previewState = 'unavailable';
        reportScreenError(new Error(event.message));
        void this.releasePreview(call, entry).catch(reportScreenError);
      }
    }
  }

  /** The call retired: the previews it showed are released. */
  public async releaseAll(call: Call): Promise<void> {
    for (const shareId of call.sources.keys()) this.successors.delete(shareId);
    await Promise.all([...call.sources.values()].map(entry => this.releasePreview(call, entry)));
  }
}
