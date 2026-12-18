import { settingsStore } from '../../stores/settingsStore';
import { voiceStore } from '../../stores/voiceStore';
import type { ParticipantManager } from '../ParticipantManager';
import { normalizeAudioOutputId } from '../../utils/audioPreferences';
import { effectiveAudioOutput, routeToOutput } from '../audioOutputRouting';
import { clientLog } from '../ClientLogService';
import type { VoicePlaybackSnapshot } from '@monky/client-core';

interface AudioPlaybackPipeline {
  source: MediaStreamAudioSourceNode;
  gain: GainNode;
  trackId: string;
  activity?: { analyser: AnalyserNode; samples: Float32Array<ArrayBuffer>; level: number | null; measuredAt: number | null };
}

interface AudioContextRetirement {
  peerSessionId: string | null;
  track?: MediaStreamTrack;
  work?: Promise<void>;
}

const SHARE_KEY_SEPARATOR = '\u0000';
/**
 * Screen audio plays per shared source: one person may share several applications' sound at once
 * (#253). Legacy screen audio, a single resource per person, keeps the person's own key.
 */
function screenAudioKey(peerSessionId: string, shareId?: string): string {
  return shareId === undefined ? peerSessionId : `${peerSessionId}${SHARE_KEY_SEPARATOR}${shareId}`;
}
function screenAudioPeer(key: string): string {
  return key.split(SHARE_KEY_SEPARATOR, 1)[0];
}

/**
 * RemoteMediaRouter manages playback, volume (0–200%), audio routing and
 * speaker device sinks for remote voice and screen audio.
 *
 * Chromium shares one native renderer/output for remote WebRTC audio elements.
 * Keep them playing silently for decoding, and route every audible track through
 * its category's AudioContext. The shared native output follows voice only,
 * because Chromium also uses it to select the echo-cancellation reference device.
 */
export class RemoteMediaRouter {
  private audioElements: Map<string, HTMLAudioElement> = new Map();
  private screenAudioElements: Map<string, HTMLAudioElement> = new Map();
  private voicePipelines: Map<string, AudioPlaybackPipeline> = new Map();
  private screenAudioPipelines: Map<string, AudioPlaybackPipeline> = new Map();
  private isDeafened: boolean = false;
  private audioContexts = new Map<'voice' | 'screen', AudioContext>();
  private retiringAudioContexts = new Map<AudioContext, AudioContextRetirement>();
  private speakerDeviceIds: Record<'voice' | 'screen', string | null> = { voice: null, screen: null };
  private decoderOutputQueue: Promise<void> = Promise.resolve();

  constructor(private getVoiceParticipants: () => ParticipantManager) {}

  // ── AudioContext (one per active playback category) ──

  private getOrCreateAudioContext(category: 'voice' | 'screen'): AudioContext {
    let context = this.audioContexts.get(category);
    if (!context || context.state === 'closed') {
      // A new graph stays silent until its category's output has been selected.
      context = new AudioContext({ sinkId: { type: 'none' } });
      this.audioContexts.set(category, context);
    }
    return context;
  }

  private async routeAudioOutput(category: 'voice' | 'screen'): Promise<void> {
    const context = this.getOrCreateAudioContext(category);
    // Without AudioContext.setSinkId (Safari, #883) the graph already plays on the default output;
    // only a specific speaker is out of reach, and setAudioOutputSink refuses that one.
    await routeToOutput(context, this.chosenOutput(category));
    if (context.state === 'suspended') await context.resume();
  }

  private routeDecoderOutput(audioEl: HTMLAudioElement): Promise<void> {
    const apply = async () => {
      if (!audioEl.isConnected) return;
      // The native renderer is shared across elements. Serialize its switches
      // globally and resolve the latest voice preference after waiting.
      await routeToOutput(audioEl, this.chosenOutput('voice'));
    };
    const change = this.decoderOutputQueue.then(apply, apply);
    this.decoderOutputQueue = change;
    return change;
  }

  private chosenOutput(category: 'voice' | 'screen'): string {
    return this.speakerDeviceIds[category] ?? effectiveAudioOutput(category);
  }

  private async playRemoteAudio(
    category: 'voice' | 'screen',
    audioEl: HTMLAudioElement,
    stream: MediaStream,
  ): Promise<void> {
    const isCurrent = () => audioEl.isConnected && audioEl.srcObject === stream;
    try {
      await this.routeDecoderOutput(audioEl);
    } catch (error) {
      if (category !== 'screen') throw error;
      console.warn('[WebRTC:MediaRouter] Could not align the voice echo-reference device for independent screen playback:', error);
    }
    if (!isCurrent()) return;
    await this.routeAudioOutput(category);
    if (isCurrent()) await audioEl.play();
  }

  // ── Public getters (preserving existing API) ──

  public getAudioElement(peerSessionId: string): HTMLAudioElement | undefined {
    return this.audioElements.get(peerSessionId);
  }

  public getScreenAudioElement(peerSessionId: string, shareId?: string): HTMLAudioElement | undefined {
    return this.screenAudioElements.get(screenAudioKey(peerSessionId, shareId));
  }

  public getVoiceAudioLevel(peerSessionId: string): number | null {
    const activity = this.voicePipelines.get(peerSessionId)?.activity;
    if (!activity || activity.analyser.context.state !== 'running') return null;
    activity.analyser.getFloatTimeDomainData(activity.samples);
    let energy = 0;
    for (const sample of activity.samples) energy += sample * sample;
    activity.level = Math.sqrt(energy / activity.samples.length);
    activity.measuredAt = Date.now();
    return activity.level;
  }

  public voicePlaybackSnapshot(peerSessionId: string): VoicePlaybackSnapshot {
    const element = this.audioElements.get(peerSessionId);
    const stream = element?.srcObject instanceof MediaStream ? element.srcObject : null;
    const track = stream?.getAudioTracks()[0];
    const pipeline = this.voicePipelines.get(peerSessionId);
    const context = this.audioContexts.get('voice');
    const sink = context?.sinkId;
    const state = this.getVoiceParticipants().get(peerSessionId)?.voiceState;
    const activity = pipeline?.activity;
    return {
      peerSessionId, trackId: track?.id ?? null, trackState: track?.readyState ?? null,
      trackMuted: track?.muted ?? null, trackEnabled: track?.enabled ?? null,
      elementConnected: element?.isConnected ?? false, decoderMuted: element?.muted ?? null,
      paused: element?.paused ?? null,
      readyState: element?.readyState ?? null, playbackTime: element?.currentTime ?? null,
      contextState: context?.state ?? null,
      output: !context ? 'unavailable' : typeof sink === 'object' ? 'silent'
        : sink && sink !== 'default' ? 'selected' : 'default',
      gain: pipeline?.gain.gain.value ?? null,
      deafened: this.isDeafened || voiceStore.getEffectiveDeafened(),
      senderMuted: !!(state?.isMuted || state?.isDeafened || state?.serverMuted
        || state?.serverDeafened || state?.permissionMuted),
      preGainLevel: activity?.level === null || activity?.level === undefined
        ? null : Math.round(activity.level * 10_000) / 10_000,
      preGainSampleAgeMs: activity?.measuredAt === null || activity?.measuredAt === undefined
        ? null : Date.now() - activity.measuredAt,
    };
  }

  // ── Deafen ──

  public setDeafened(deafened: boolean): void {
    this.isDeafened = deafened;
    for (const audioEl of this.audioElements.values()) {
      audioEl.muted = deafened;
    }
    if (deafened) {
      for (const pipeline of this.voicePipelines.values()) {
        pipeline.gain.gain.value = 0;
      }
    } else {
      this.applyUserVolumes();
    }
  }

  // ── Speaker device routing ──

  public async setOutputDeviceIds(voiceDeviceId: string, screenDeviceId: string): Promise<void> {
    const voiceId = normalizeAudioOutputId(voiceDeviceId);
    const screenId = normalizeAudioOutputId(screenDeviceId);
    this.speakerDeviceIds = { voice: voiceId, screen: screenId };
    for (const audioEl of [...this.audioElements.values(), ...this.screenAudioElements.values()]) {
      await this.routeDecoderOutput(audioEl);
    }
    for (const category of this.audioContexts.keys()) await this.routeAudioOutput(category);
  }

  // ── Screen audio routing ──

  public routeScreenAudioTrack(peerSessionId: string, track: MediaStreamTrack, onError?: (error: unknown) => void,
    shareId?: string): void {
    const key = screenAudioKey(peerSessionId, shareId);
    let screenAudioEl = this.screenAudioElements.get(key);
    if (!screenAudioEl) {
      screenAudioEl = document.createElement('audio');
      screenAudioEl.autoplay = true;
      screenAudioEl.volume = 0;
      // Playback preference is independent of the call's transport subscription.
      screenAudioEl.muted = true;
      screenAudioEl.setAttribute('data-screen-audio-session', peerSessionId);
      if (shareId !== undefined) screenAudioEl.setAttribute('data-screen-audio-share', shareId);
      document.body.appendChild(screenAudioEl);
      this.screenAudioElements.set(key, screenAudioEl);
    }
    const screenStream = new MediaStream([track]);
    screenAudioEl.srcObject = screenStream;
    const participant = this.getVoiceParticipants().get(peerSessionId);
    const volume = settingsStore.getScreenAudioVolume(peerSessionId, participant?.user.clientId);
    this.applyVolumeToElement(screenAudioEl, volume, key, this.screenAudioPipelines, track);
    void this.playRemoteAudio('screen', screenAudioEl, screenStream)
      .catch((error: unknown) => {
        console.warn('[WebRTC:MediaRouter] Screen audio playback failed:', error);
        onError?.(error);
      });
    track.onended = () => {
      this.cleanupScreenAudio(peerSessionId, track);
    };
  }

  /** Every shared source of this person: like the microphone, mute and volume are per person. */
  private peerScreenAudio(peerSessionId: string): Array<[string, HTMLAudioElement]> {
    return [...this.screenAudioElements].filter(([key]) => screenAudioPeer(key) === peerSessionId);
  }

  private screenAudioStream(key: string): MediaStream | null {
    const element = this.screenAudioElements.get(key);
    return element?.srcObject instanceof MediaStream ? element.srcObject : null;
  }

  public setScreenAudioMuted(peerSessionId: string, muted: boolean): void {
    for (const [, screenAudioEl] of this.peerScreenAudio(peerSessionId)) screenAudioEl.muted = muted;
    const participant = this.getVoiceParticipants().get(peerSessionId);
    this.setScreenAudioVolume(peerSessionId, settingsStore.getScreenAudioVolume(peerSessionId, participant?.user.clientId));
  }

  // ── Peer voice audio ──

  public ensureVoiceAudioElement(peerSessionId: string, stream: MediaStream): HTMLAudioElement {
    let audioEl = this.audioElements.get(peerSessionId);
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      audioEl.volume = 0;
      audioEl.muted = this.isDeafened || voiceStore.getEffectiveDeafened();
      audioEl.setAttribute('data-peer-session', peerSessionId);
      document.body.appendChild(audioEl);
      this.audioElements.set(peerSessionId, audioEl);
      console.log(`[MediaRouter] Created new <audio> element for peerSessionId: ${peerSessionId}`);
    }
    if (audioEl.srcObject !== stream) {
      audioEl.srcObject = stream;
      console.log(`[MediaRouter] Set srcObject on <audio> element for ${peerSessionId} with ${stream.getAudioTracks().length} audio tracks`);
    }
    const participant = this.getVoiceParticipants().get(peerSessionId);
    const volume = settingsStore.getUserVolume(peerSessionId, participant?.user.clientId);
    const audioTrack = stream.getAudioTracks()[0];
    console.log(`[MediaRouter] Applying volume ${volume}% to peerSessionId ${peerSessionId} (audioTrack id: ${audioTrack?.id}, enabled: ${audioTrack?.enabled})`);
    this.applyVolumeToElement(audioEl, volume, peerSessionId, this.voicePipelines, audioTrack);
    void this.playRemoteAudio('voice', audioEl, stream)
      .catch((error: unknown) => {
        if (this.audioElements.get(peerSessionId) !== audioEl || audioEl.srcObject !== stream) return;
        console.warn('[WebRTC:MediaRouter] Voice audio playback failed:', error);
        clientLog.warn('AUDIO', 'Voice playback failed', {
          ...this.voicePlaybackSnapshot(peerSessionId),
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
      });
    return audioEl;
  }

  // ── Volume control (0–200% on the category's output graph) ──
  private applyVolumeToElement(
    audioEl: HTMLAudioElement,
    volume: number,
    sessionId: string,
    pipelineMap: Map<string, AudioPlaybackPipeline>,
    track?: MediaStreamTrack
  ): void {
    const clamped = Math.max(0, Math.min(200, volume));
    const isScreenAudio = audioEl.hasAttribute('data-screen-audio-session');
    const isDeaf = !isScreenAudio && (this.isDeafened || voiceStore.getEffectiveDeafened());

    audioEl.volume = 0;
    if (!isScreenAudio) audioEl.muted = isDeaf;
    this.ensurePlaybackPipeline(sessionId, audioEl, pipelineMap, track);
    const pipeline = pipelineMap.get(sessionId);
    const state = isScreenAudio ? undefined : this.getVoiceParticipants().get(sessionId)?.voiceState;
    const senderMuted = state?.isMuted || state?.isDeafened || state?.serverMuted || state?.serverDeafened || state?.permissionMuted;
    if (pipeline) {
      pipeline.gain.gain.value = audioEl.muted || senderMuted ? 0 : clamped / 100 * settingsStore.outputVolume / 100;
    }
  }

  private ensurePlaybackPipeline(
    sessionId: string,
    audioEl: HTMLAudioElement,
    pipelineMap: Map<string, AudioPlaybackPipeline>,
    track?: MediaStreamTrack
  ): void {
    const existingPipeline = pipelineMap.get(sessionId);
    const category = audioEl.hasAttribute('data-screen-audio-session') ? 'screen' : 'voice';

    const audioTrack = track || (audioEl.srcObject as MediaStream | null)?.getAudioTracks()[0];
    if (!audioTrack) {
      this.cleanupAudioPipeline(sessionId, pipelineMap);
      return;
    }
    if (existingPipeline?.trackId === audioTrack.id) return;

    this.cleanupAudioPipeline(sessionId, pipelineMap);

    const ctx = this.getOrCreateAudioContext(category);
    const source = ctx.createMediaStreamSource(new MediaStream([audioTrack]));
    const gain = ctx.createGain();
    gain.gain.value = 0;
    // Muting the native decoder makes Chromium's RTP audioLevel report zero.
    // Meter this microphone before the listener's volume gain, not the mixed output.
    const activity = category === 'voice'
      ? { analyser: ctx.createAnalyser(), samples: new Float32Array(1024), level: null, measuredAt: null }
      : undefined;
    if (activity) {
      activity.analyser.fftSize = activity.samples.length;
      source.connect(activity.analyser);
      activity.analyser.connect(gain);
    } else {
      source.connect(gain);
    }
    gain.connect(ctx.destination);

    pipelineMap.set(sessionId, {
      source,
      gain,
      trackId: audioTrack.id,
      activity,
    });
  }

  public setPeerVolume(peerSessionId: string, volume: number): void {
    const audioEl = this.audioElements.get(peerSessionId);
    if (audioEl) {
      const stream = audioEl.srcObject as MediaStream | null;
      const track = stream?.getAudioTracks()[0];
      this.applyVolumeToElement(audioEl, volume, peerSessionId, this.voicePipelines, track);
    }
  }

  public setScreenAudioVolume(peerSessionId: string, volume: number): void {
    for (const [key, screenAudioEl] of this.peerScreenAudio(peerSessionId)) {
      const track = this.screenAudioStream(key)?.getAudioTracks()[0];
      this.applyVolumeToElement(screenAudioEl, volume, key, this.screenAudioPipelines, track);
    }
  }

  public applyUserVolumes(): void {
    for (const [peerSessionId, audioEl] of this.audioElements.entries()) {
      const participant = this.getVoiceParticipants().get(peerSessionId);
      const vol = settingsStore.getUserVolume(peerSessionId, participant?.user.clientId);
      const stream = audioEl.srcObject as MediaStream | null;
      const track = stream?.getAudioTracks()[0];
      this.applyVolumeToElement(audioEl, vol, peerSessionId, this.voicePipelines, track);
    }
  }

  /** The master output level moved: every voice and screen source is recomputed from its own volume. */
  public applyMasterVolume(): void {
    this.applyUserVolumes();
    const peers = new Set([...this.screenAudioElements.keys()].map(screenAudioPeer));
    for (const peerSessionId of peers) {
      const participant = this.getVoiceParticipants().get(peerSessionId);
      this.setScreenAudioVolume(peerSessionId, settingsStore.getScreenAudioVolume(peerSessionId, participant?.user.clientId));
    }
  }

  // ── Cleanup ──

  private cleanupAudioPipeline(sessionId: string, pipelineMap: Map<string, AudioPlaybackPipeline>): void {
    const pipeline = pipelineMap.get(sessionId);
    if (pipeline) {
      for (const node of [pipeline.source, pipeline.activity?.analyser, pipeline.gain]) {
        try { node?.disconnect(); }
        catch (error: unknown) { console.warn('[WebRTC:MediaRouter] Could not disconnect playback node:', error); }
      }
      pipelineMap.delete(sessionId);
    }
  }

  /** Without a track, every source of this person stops; with one, only the source still playing it. */
  public cleanupScreenAudio(peerSessionId: string, expectedTrack?: MediaStreamTrack): Promise<void> {
    const keys = [...new Set([...this.screenAudioElements.keys(), ...this.screenAudioPipelines.keys()])]
      .filter(key => screenAudioPeer(key) === peerSessionId
        && (!expectedTrack || this.screenAudioStream(key)?.getTracks().includes(expectedTrack)));
    if (!expectedTrack || keys.length) {
      let retiredTrack = expectedTrack;
      for (const key of keys) {
        const el = this.screenAudioElements.get(key);
        const stream = this.screenAudioStream(key);
        retiredTrack ??= stream?.getAudioTracks()[0];
        if (el) {
          try { el.pause(); }
          catch (error: unknown) { console.warn('[WebRTC:MediaRouter] Could not pause screen decoder:', error); }
          for (const track of stream?.getAudioTracks() ?? []) track.onended = null;
          el.srcObject = null;
          el.remove();
          this.screenAudioElements.delete(key);
        }
        this.cleanupAudioPipeline(key, this.screenAudioPipelines);
      }
      if (!this.screenAudioPipelines.size) {
        const context = this.audioContexts.get('screen');
        this.audioContexts.delete('screen');
        if (context) this.retiringAudioContexts.set(context, { peerSessionId, track: retiredTrack });
      }
    }
    // The element may be gone while an earlier context close still needs acknowledgement.
    const pending = [...this.retiringAudioContexts].filter(([, retirement]) =>
      retirement.peerSessionId === peerSessionId && (!expectedTrack || retirement.track === expectedTrack));
    const closing = Promise.all(pending.map(([context]) => this.retireAudioContext(context))).then(() => {});
    void closing.catch((error: unknown) => console.warn('[WebRTC:MediaRouter] Screen output cleanup failed:', error));
    return closing;
  }

  private retireAudioContext(context: AudioContext): Promise<void> {
    let retirement = this.retiringAudioContexts.get(context);
    if (!retirement) {
      retirement = { peerSessionId: null };
      this.retiringAudioContexts.set(context, retirement);
    }
    if (retirement.work) return retirement.work;
    const entry = retirement;
    const work = Promise.resolve().then(async () => {
      if (context.state !== 'closed') await context.close();
      if (context.state !== 'closed') throw new Error('Audio context closure did not retire its output.');
    });
    entry.work = work;
    void work.then(() => this.retiringAudioContexts.delete(context), () => { entry.work = undefined; });
    return work;
  }

  /** Stops playing a person's microphone: its element and its playback graph. */
  public removeVoiceAudio(peerSessionId: string): void {
    const audioEl = this.audioElements.get(peerSessionId);
    if (audioEl) {
      try {
        audioEl.pause();
      } catch {}
      audioEl.srcObject = null;
      audioEl.remove();
      this.audioElements.delete(peerSessionId);
    }
    this.cleanupAudioPipeline(peerSessionId, this.voicePipelines);
  }

  /** Everything a person plays: the microphone and every screen's audio. */
  public cleanupPeerMedia(peerSessionId: string): void {
    this.removeVoiceAudio(peerSessionId);
    this.cleanupScreenAudio(peerSessionId);
  }

  public closeAllMedia(): void {
    for (const audioEl of this.audioElements.values()) {
      try {
        audioEl.pause();
      } catch {}
      audioEl.srcObject = null;
      audioEl.remove();
    }
    this.audioElements.clear();

    for (const peerSessionId of new Set([...this.screenAudioElements.keys()].map(screenAudioPeer)))
      void this.cleanupScreenAudio(peerSessionId);

    for (const id of this.voicePipelines.keys()) this.cleanupAudioPipeline(id, this.voicePipelines);
    for (const id of this.screenAudioPipelines.keys()) this.cleanupAudioPipeline(id, this.screenAudioPipelines);

    const contexts = new Set([...this.audioContexts.values(), ...this.retiringAudioContexts.keys()]);
    this.audioContexts.clear();
    for (const context of contexts)
      void this.retireAudioContext(context)
        .catch((error: unknown) => console.warn('[WebRTC:MediaRouter] Could not close audio context:', error));
  }
}
