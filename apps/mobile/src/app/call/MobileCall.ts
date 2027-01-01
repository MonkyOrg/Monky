import { AppState, PermissionsAndroid, Platform } from 'react-native';
import {
  MessageType, ProtocolErrorCode, voiceModeTransitionSchema, type VoiceConnectionHealth, type VoiceRestrictions, type VoiceUserJoinedPayload,
} from '@monky/shared';
import {
  EventBus, P2pMeshTransport, ProtocolRequestError, RemoteVadMonitor, SfuCallSession, isMicrophoneSilenced,
  isOwnOtherDevice, isPeerInCall, isVoiceAdmissionFor, microphoneConstraints, withDeafen, withMute,
  type CallEvent, type CameraEffectError, type CoreLogger, type LocalVoiceSwitches, type VoiceEnv, type VoiceModeration,
} from '@monky/client-core';
import MonkyCall, { type CallAudio } from '../../../modules/monky-call';
import { t } from '../../i18n';
import { releaseTrack } from '../../platform/media';
import type { MobileSession } from '../monky';
import { announceCallEvent } from '../announcements';
import { followCameraEffects } from '../cameraEffects';
import { preferenceEvents, preferences, updateVoice } from '../preferences';
import { playCue, setReconnectingCue } from '../sounds';
import { soundboardPlayer } from '../soundboard/playback';
import { NO_CALL_AUDIO, findSavedDevice, readCallAudio, savedCallDevice } from './callAudio';
import { CameraPause } from './cameraPause';
import { isCameraSeen, leavesCamera } from './cameraVisibility';
import { phoneQualityProfile, type NamedQuality } from './phoneQuality';
import { trackGain, volumeOf } from './volumes';
import { holdCallKeepAlive, releaseCallKeepAlive } from './keepAlive';
import { openCamera } from './openCamera';
import { MobileRemoteMedia } from './remoteMedia';
import { MobileScreenWatches } from './screenWatches';
import { MobileScreenShare } from './screenShare';
import { VOICE_POLL_MS, VoiceActivityDetector, levelBetween, microphoneEnergy, type EnergyReading } from './voiceActivity';

export type CallEndReason = 'left' | 'kicked' | 'removed' | 'unavailable' | 'failed';

export interface CallEvents {
  'call.changed': void;
  /** The microphone could not be opened: the call goes on, listening only. */
  'call.microphone_failed': void;
  /** The camera could not be opened again on the way back from off screen, or its effect stopped working. */
  'call.camera_failed': { error: unknown };
  'call.ended': { reason: CallEndReason; error?: string };
}

/** How long a voice-mode switch may take before the call gives up on it (as the desktop, VoiceModeReconnect). */
const MODE_SWITCH_TIMEOUT_MS = 15_000;
/**
 * Readings in a row with not a trace of sound while voice activity holds the microphone closed. A microphone
 * always hears some noise; total silence means this phone measures after muting, so it could never reopen.
 */
const SILENT_WHILE_CLOSED = 10;

class Superseded extends Error {
  constructor() {
    super('The voice admission was superseded');
    this.name = 'AbortError';
  }
}

/**
 * The phone's call: one voice room on one server, carried by the same P2P mesh
 * and SFU session as the desktop's (`@monky/client-core/voice`). This class
 * does what the desktop's serverConnection and voiceEvents do for it: the
 * admission, the microphone, the room's arrivals and departures, moderation,
 * moves, kicks, a lost connection and a change of voice mode.
 */
export class MobileCall {
  public readonly bus = new EventBus<CallEvents>();
  public switches: LocalVoiceSwitches = { isMuted: false, isDeafened: false, mutedBeforeDeafen: false };
  public moderation: VoiceModeration = { serverMuted: false, serverDeafened: false, permissionMuted: false };
  public health: VoiceConnectionHealth = 'connecting';
  public reconnecting = false;
  /** The microphone could not be opened, or ended: the call goes on listening only. */
  public microphoneMissing = false;
  /** Where the call sounds and which microphone it hears, and the devices it could use instead. */
  public audio: CallAudio = NO_CALL_AUDIO;
  /** The saved device was applied when the call first started; re-admissions keep what is in use. */
  private audioRestored = false;
  /** The camera the call publishes, and which side of the phone it films. */
  public camera: MediaStreamTrack | null = null;
  public facing: 'user' | 'environment' = 'user';
  /** The camera was asked for and does not film yet. */
  public cameraOpening = false;
  /** Stops the open camera from following the person's effects. */
  private unfollowEffects: (() => void) | null = null;
  /** Bumped by every camera change: a slow start that a newer change overtook is dropped. */
  private cameraRevision = 0;
  /** Lets go of the camera while Monky is off screen, when the person chose so in Settings. */
  private readonly cameraPause = new CameraPause({
    filming: () => !!this.camera,
    offScreen: () => leavesCamera(preferences().voice.cameraInBackground, Platform.OS, AppState.currentState),
    switchCamera: on => this.switchCamera(on),
    failed: error => { if (!this.ended) this.bus.emit('call.camera_failed', { error }); },
  });
  /** The room whose arrival was heard: a join rings once per room, a leave only after it (desktop's callCues). */
  private announcedChannel: string | null = null;
  /** Who in the room was heard arriving, and who shares a screen: a second report of the same thing stays silent. */
  private heard = new Set<string>();
  private sharing = new Set<string>();
  /** Push to talk: the button is held (or was let go less than the release delay ago). */
  private pttHeld = false;
  private pttRelease: ReturnType<typeof setTimeout> | null = null;
  /** Whether the person is speaking, by voice activity; null while the microphone can't be measured. */
  private voice: boolean | null = null;
  private readonly detector = new VoiceActivityDetector();
  private voiceTimer: ReturnType<typeof setInterval> | null = null;
  private voiceReading: { sender: RTCRtpSender; reading: EnergyReading } | null = null;
  private voiceSampling = false;
  private silentWhileClosed = 0;
  /** This phone measures the microphone after muting it: voice activity can't gate what is sent. */
  private voiceGateBlind = false;
  /** The screens of the room this phone watches. */
  public readonly screens: MobileScreenWatches;
  /** This phone's own screen, while it shares it. */
  public readonly share: MobileScreenShare;

  /** What this phone sends: the camera is opened again, and the encoders are told, when it changes. */
  private quality: NamedQuality = preferences().voice.quality;
  private microphone: MediaStreamTrack | null = null;
  /** The transport the admitted call runs on; the server's setting may already say otherwise. */
  private transport: 'p2p' | 'sfu' | null = null;
  private suspended = true;
  private ended = false;
  /** Bumped by every admission: an answer for an older one is not applied. */
  private generation = 0;
  private modeSwitch: { transitionId: string; timer: ReturnType<typeof setTimeout> } | null = null;
  private readonly vad: RemoteVadMonitor;
  private readonly media: MobileRemoteMedia;
  private readonly p2p: P2pMeshTransport;
  private readonly sfu: SfuCallSession;
  private readonly unbind: () => void;

  constructor(public readonly session: MobileSession, public channelId: string, log: CoreLogger) {
    const participants = () => session.stores.participants;
    const env: VoiceEnv = { log, events: session.events, fromClient: () => true };
    this.vad = new RemoteVadMonitor(participants);
    this.media = new MobileRemoteMedia(participants, this.vad, peer => this.isOwnOtherDevice(peer), peer => this.gain('userVolumes', peer));
    this.p2p = new P2pMeshTransport({
      client: () => session.client,
      participants,
      selfSessionId: () => this.me()?.sessionId ?? '',
      channelId: () => this.ended ? null : this.channelId,
      isPeerInCall: peer => isPeerInCall(participants(), this.ended ? null : this.channelId, peer),
      microphone: () => this.microphone,
      camera: () => this.camera,
      media: this.media,
      applyQuality: () => { void this.p2p.applyQuality(this.quality, phoneQualityProfile(this.quality), () => !this.ended); },
      linkConnected: () => {},
      reconnect: (peer, initiator) => this.suspended ? Promise.resolve() : this.p2p.addParticipant(peer, initiator),
      removePeer: peer => this.removePeer(peer),
      env,
    });
    this.sfu = new SfuCallSession({
      client: () => session.client,
      selfSessionId: () => this.me()?.sessionId ?? '',
      isSfuMode: () => this.isSfuMode(),
      isSuspended: () => this.suspended,
      participants,
      microphone: () => this.microphone,
      camera: () => this.camera,
      media: this.media,
      rosterChanged: () => {},
      microphoneEnded: track => this.microphoneEnded(track),
      cameraFailed: track => { if (this.camera === track) void this.setCamera(false); },
      applyQuality: () => this.sfu.applyQuality(this.quality, phoneQualityProfile(this.quality), () => !this.ended),
      mediaFlowing: () => {},
      voice: {
        channelId: () => this.ended ? null : this.channelId,
        permissionMuted: () => this.moderation.permissionMuted,
        isReconnecting: () => this.reconnecting,
        setReconnecting: reconnecting => this.update(() => { this.reconnecting = reconnecting; }),
        setConnectionHealth: health => this.update(() => { this.health = health; }),
      },
      env,
    });
    this.screens = new MobileScreenWatches(session, () => this.channelId, () => this.update(() => {}), log, peer => this.gain('screenVolumes', peer));
    this.share = new MobileScreenShare(session, () => this.channelId, () => this.update(() => {}), log);
    this.unbind = this.bindEvents();
  }

  private me(): { sessionId: string; userId: string } | null {
    const user = this.session.stores.server.currentUser;
    return user?.sessionId ? { sessionId: user.sessionId, userId: user.id } : null;
  }

  private isSfuMode(): boolean {
    return this.session.stores.server.serverDetails?.voiceMode === 'sfu';
  }

  private isOwnOtherDevice(peerSessionId: string): boolean {
    const me = this.me();
    return !!me && isOwnOtherDevice(this.session.stores.participants, me, peerSessionId);
  }

  /** The volume chosen for the person of that session, under the call's general one. */
  private gain(kind: 'userVolumes' | 'screenVolumes', peerSessionId: string): number {
    const userId = this.session.stores.participants.get(peerSessionId)?.user.id ?? peerSessionId;
    return trackGain(volumeOf(preferences()[kind], userId), preferences().outputVolume);
  }

  public get isDeafened(): boolean {
    return this.switches.isDeafened || this.moderation.serverDeafened;
  }

  public get isMuted(): boolean {
    return isMicrophoneSilenced(this.switches, this.moderation);
  }

  public get isEnded(): boolean {
    return this.ended;
  }

  private update(change: () => void): void {
    change();
    setReconnectingCue(!this.ended && this.reconnecting);
    if (!this.ended) this.bus.emit('call.changed');
  }

  /** The room's current people and screens, so only what changes from here on is heard. */
  private listenToRoom(): void {
    const inRoom = this.session.stores.participants.getInVoiceChannel(this.channelId);
    this.heard = new Set(inRoom.map(participant => participant.user.sessionId ?? participant.user.id));
    this.sharing = new Set(inRoom.filter(participant => participant.voiceState?.isScreenSharing)
      .map(participant => participant.user.sessionId ?? participant.user.id));
    if (this.announcedChannel === this.channelId) return;
    this.announcedChannel = this.channelId;
    playCue('join_voice');
  }

  /** What the room's sounds mark, told to a screen reader too, with the name the room shows. */
  private announce(event: CallEvent, sessionId: string): void {
    const participants = this.session.stores.participants;
    const participant = participants.get(sessionId);
    if (participant) announceCallEvent(event, participants.displayName(participant));
  }

  /** The room is gone, or suspended until the server admits us again: the join cue marks the way back. */
  private announceLeft(): void {
    if (this.announcedChannel === null) return;
    this.announcedChannel = null;
    playCue('leave_voice');
  }

  /**
   * Asks the server for the room, then opens the microphone and links up. A
   * move (`moveId`) and a change of voice mode (`transitionId`) go through
   * here too, as the desktop's admission does.
   */
  public async join(options: { moveId?: string; transitionId?: string } = {}): Promise<void> {
    const generation = ++this.generation;
    const channelId = this.channelId;
    const { client, stores } = this.session;
    const isCurrent = () => !this.ended && generation === this.generation && this.channelId === channelId
      && client.getStatus() === 'CONNECTED';
    this.suspendMedia();
    this.update(() => { this.health = 'connecting'; });
    const me = this.me();
    if (!me || client.getStatus() !== 'CONNECTED') throw new Error(t('call.unavailable'));

    const payload = {
      channelId, isMuted: this.switches.isMuted, isDeafened: this.switches.isDeafened,
      ...(options.moveId !== undefined ? { moveId: options.moveId } : {}),
    };
    let joined: VoiceUserJoinedPayload;
    try {
      joined = await (options.transitionId
        ? client.sendRequest<VoiceUserJoinedPayload>(MessageType.VOICE_RECONNECT, { ...payload, transitionId: options.transitionId })
        : client.sendRequest<VoiceUserJoinedPayload>(MessageType.VOICE_JOIN, payload));
    } catch (error) {
      if (!isCurrent()) {
        // A join a later move overtook was refused without moving anyone: there is nothing to leave.
        const superseded = error instanceof ProtocolRequestError && error.code === ProtocolErrorCode.VOICE_MOVE_SUPERSEDED;
        if (!superseded && client.getStatus() === 'CONNECTED') client.send(MessageType.VOICE_LEAVE, { channelId });
        throw new Superseded();
      }
      throw error;
    }
    if (!isCurrent()) throw new Superseded();
    if (!isVoiceAdmissionFor(joined, me, channelId)) throw new Error(t('call.invalidResponse'));

    stores.participants.reconcileVoiceChannel(channelId, joined.participants ?? []);
    stores.participants.updateVoiceState({ ...joined.voiceState, isMuted: this.switches.isMuted, isDeafened: this.switches.isDeafened });
    this.applyModeration(joined.voiceState);
    if (joined.voiceState.isMuted !== this.switches.isMuted || joined.voiceState.isDeafened !== this.switches.isDeafened) {
      client.send(MessageType.VOICE_STATE_UPDATE, { isMuted: this.switches.isMuted, isDeafened: this.switches.isDeafened });
    }
    this.p2p.setIceServers(this.session.iceServers);
    // The microphone first: Android only keeps a call alive in the background once it is granted.
    if (!this.microphone) await this.openMicrophone();
    if (!isCurrent()) throw new Superseded();
    this.startCallAudio();
    this.applyLocalAudio();
    this.suspended = false;
    // The room must be told after suspension ends, or only the local preview comes back.
    if (this.camera) this.announceCamera();
    this.update(() => { this.reconnecting = false; });
    this.listenToRoom();
    this.startVoiceActivity();
    this.transport = this.isSfuMode() ? 'sfu' : 'p2p';
    this.screens.start(me.sessionId, this.transport);
    this.share.start(me.sessionId, this.transport);
    if (this.transport === 'sfu') {
      await this.sfu.setMicrophone(this.microphone);
    } else {
      await this.p2p.setMicrophone(this.microphone);
      for (const peer of stores.participants.getInVoiceChannel(channelId)) {
        if (!isCurrent()) throw new Superseded();
        const peerSessionId = peer.user.sessionId ?? peer.user.id;
        if (!stores.server.isMySession(peerSessionId)) await this.p2p.addParticipant(peerSessionId, true);
      }
      this.update(() => { this.health = 'connected'; });
    }
  }

  /** The microphone, asked for on the first admission (react-native-webrtc asks the system for the permission). */
  private async openMicrophone(): Promise<void> {
    try {
      // Opened as the desktop opens it; the noise suppression is the system's own or none (Settings > Voice).
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: microphoneConstraints('', preferences().voice.noiseSuppression), video: false,
      });
      const track = stream.getAudioTracks()[0];
      if (!track || track.readyState !== 'live') throw new Error('no live audio track');
      if (this.ended) {
        releaseTrack(track);
        return;
      }
      this.microphone = track;
      this.update(() => { this.microphoneMissing = false; });
    } catch {
      this.update(() => { this.microphoneMissing = true; });
      this.bus.emit('call.microphone_failed');
    }
  }

  private microphoneEnded(track: MediaStreamTrack): void {
    if (this.microphone !== track) return;
    this.microphone = null;
    this.update(() => { this.microphoneMissing = true; });
  }

  private startCallAudio(): void {
    const server = this.session.stores.server;
    const channel = server.getChannel(this.channelId);
    holdCallKeepAlive();
    MonkyCall.start(t('call.notificationChannel'), t('call.notificationTitle', { channel: channel?.name ?? '' }),
      server.serverDetails?.name ?? '');
    const audio = readCallAudio(MonkyCall.audio());
    // The device picked in an earlier call, as the desktop keeps its microphone; a re-admission keeps today's.
    const saved = this.audioRestored ? null : findSavedDevice(audio, preferences().voice.audioDevice);
    this.audioRestored = true;
    if (saved) MonkyCall.selectDevice(saved.id);
    this.update(() => { this.audio = saved ? readCallAudio(MonkyCall.audio()) : audio; });
  }

  /** What the call's server imposes on this member, on the microphone and the voices at once. */
  private applyModeration(restrictions: VoiceRestrictions): void {
    const wasPermissionMuted = this.moderation.permissionMuted;
    this.update(() => {
      this.moderation = {
        serverMuted: restrictions.serverMuted,
        serverDeafened: restrictions.serverDeafened,
        permissionMuted: !!restrictions.permissionMuted,
      };
    });
    this.applyLocalAudio();
    if (wasPermissionMuted && !this.moderation.permissionMuted && !this.suspended) {
      void this.sfu.syncMicrophonePublication();
    }
  }

  /**
   * Whether the voice goes out now. Push to talk: while held. An open microphone: while the person
   * speaks, as the desktop's gate, so the others hear (and see lit) only the voice, never the room;
   * a microphone the phone can't measure stays open.
   */
  public get transmitting(): boolean {
    if (this.isMuted) return false;
    if (preferences().voice.inputMode === 'push_to_talk') return this.pttHeld;
    return this.voice !== false || this.voiceGateBlind;
  }

  /** Whether this person's ring is lit: speaking with the microphone on, or holding push to talk. */
  public get speaking(): boolean {
    if (this.isMuted || this.suspended) return false;
    return preferences().voice.inputMode === 'push_to_talk' ? this.pttHeld : this.voice === true;
  }

  /**
   * The push-to-talk button: pressed opens the microphone at once, let go closes it after the
   * release delay, so the end of the last word is not cut (as the desktop's PTT key).
   */
  public pressToTalk(held: boolean): void {
    if (this.pttRelease) clearTimeout(this.pttRelease);
    this.pttRelease = null;
    const { pttReleaseDelay, pttSoundCue } = preferences().voice;
    const set = (next: boolean) => {
      if (this.pttHeld === next) return;
      this.update(() => { this.pttHeld = next; });
      this.applyLocalAudio();
      if (pttSoundCue && !this.isMuted) playCue(next ? 'ptt_press' : 'ptt_release');
    };
    if (held || pttReleaseDelay === 0) set(held);
    else this.pttRelease = setTimeout(() => { this.pttRelease = null; set(false); }, pttReleaseDelay);
  }

  private applyLocalAudio(): void {
    if (this.microphone) this.microphone.enabled = this.transmitting;
    this.media.setDeafened(this.isDeafened);
    this.media.applyVolumes();
    this.screens.setMuted(this.isDeafened);
    this.screens.applyVolumes();
    soundboardPlayer.setDeafened(this.isDeafened);
    this.showSpeaking();
  }

  /** Lights this person's ring in the room, as the others see it, from what is said on this phone. */
  private showSpeaking(): void {
    const me = this.me();
    if (!me) return;
    this.session.stores.participants.setSpeaking(me.sessionId, this.speaking, {
      isMuted: this.switches.isMuted, isDeafened: this.switches.isDeafened, ...this.moderation,
    });
  }

  /** The microphone's sender whose stats measure it: any one of them, they all carry the same capture. */
  private microphoneSender(): RTCRtpSender | null {
    const microphone = this.microphone;
    if (!microphone || this.suspended) return null;
    const senders = this.transport === 'sfu' ? this.sfu.microphoneSenders() : this.transport === 'p2p' ? this.p2p.microphoneSenders() : [];
    return senders.find(sender => sender.track?.id === microphone.id) ?? null;
  }

  private startVoiceActivity(): void {
    if (this.voiceTimer) return;
    this.voiceTimer = setInterval(() => { void this.sampleVoice(); }, VOICE_POLL_MS);
  }

  private stopVoiceActivity(): void {
    if (this.voiceTimer) clearInterval(this.voiceTimer);
    this.voiceTimer = null;
    this.voiceReading = null;
    this.silentWhileClosed = 0;
    this.detector.reset();
    this.setVoice(null);
  }

  private setVoice(voice: boolean | null): void {
    if (this.voice === voice) return;
    this.update(() => { this.voice = voice; });
    this.applyLocalAudio();
  }

  /** One reading of the microphone: voice activity decides from the level heard since the previous one. */
  private async sampleVoice(): Promise<void> {
    if (this.voiceSampling) return;
    // Muted or on push to talk, nothing depends on it: the next reading starts over.
    const sender = this.isMuted || preferences().voice.inputMode !== 'voice_activity' ? null : this.microphoneSender();
    if (!sender) {
      this.voiceReading = null;
      this.detector.reset();
      this.setVoice(null);
      // A server echo may have turned the ring off; it shows what this phone knows.
      this.showSpeaking();
      return;
    }
    this.voiceSampling = true;
    try {
      const reading = microphoneEnergy((await sender.getStats()).values());
      if (this.ended || this.microphoneSender() !== sender) return;
      const previous = this.voiceReading?.sender === sender ? this.voiceReading.reading : null;
      this.voiceReading = reading ? { sender, reading } : null;
      if (!reading) return this.setVoice(null);
      const level = previous ? levelBetween(previous, reading) : null;
      if (level === null) return;
      this.watchGateBlindness(level);
      this.setVoice(this.detector.update(level, Date.now()));
      this.showSpeaking();
    } catch {
      if (!this.ended) this.setVoice(null);
    } finally {
      this.voiceSampling = false;
    }
  }

  private watchGateBlindness(level: number): void {
    if (this.voiceGateBlind) return;
    this.silentWhileClosed = this.voice === false && level === 0 ? this.silentWhileClosed + 1 : 0;
    if (this.silentWhileClosed < SILENT_WHILE_CLOSED) return;
    this.voiceGateBlind = true;
    this.applyLocalAudio();
  }

  public setMuted(muted: boolean): void {
    if (this.moderation.permissionMuted) return;
    if (this.switches.isMuted !== muted) playCue(muted ? 'mic_mute' : 'mic_unmute');
    this.setSwitches(withMute(this.switches, muted));
  }

  public setDeafened(deafened: boolean): void {
    if (this.switches.isDeafened !== deafened) playCue(deafened ? 'deafen' : 'undeafen');
    this.setSwitches(withDeafen(this.switches, deafened));
  }

  private setSwitches(next: LocalVoiceSwitches): void {
    this.update(() => { this.switches = next; });
    this.applyLocalAudio();
    const me = this.me();
    const state = me ? this.session.stores.participants.get(me.sessionId)?.voiceState : undefined;
    if (state) this.session.stores.participants.updateVoiceState({ ...state, isMuted: next.isMuted, isDeafened: next.isDeafened });
    if (this.session.client.getStatus() === 'CONNECTED') {
      this.session.client.send(MessageType.VOICE_STATE_UPDATE, { isMuted: next.isMuted, isDeafened: next.isDeafened });
    }
  }

  /**
   * Turns the camera on or off. Both transports publish whatever `camera` holds
   * when they link up, so a re-admission brings it back by itself.
   */
  public async setCamera(on: boolean): Promise<void> {
    this.cameraPause.forget();
    await this.switchCamera(on);
    // Monky may have left the screen while the camera was opening.
    if (on) void this.cameraPause.sync();
  }

  private async switchCamera(on: boolean): Promise<void> {
    const revision = ++this.cameraRevision;
    const ensureCurrent = () => {
      if (revision !== this.cameraRevision || this.ended) throw new DOMException('Camera change was overtaken', 'AbortError');
    };
    const previous = this.camera;
    if (!on) {
      this.cameraOpening = false;
      this.dropCamera();
      this.announceCamera();
      previous?.stop();
      if (!this.suspended) {
        this.sfu.closeCamera();
        if (this.transport === 'p2p') await this.p2p.setCamera(null, () => {});
      }
      if (previous) releaseTrack(previous);
      return;
    }
    if (previous) return;
    this.update(() => { this.cameraOpening = true; });
    let track: MediaStreamTrack;
    try {
      track = await openCamera(this.facing, this.quality, ensureCurrent);
      this.camera = track;
      this.unfollowEffects = followCameraEffects(track, error => this.effectsFailed(track, error));
    } finally {
      if (revision === this.cameraRevision) this.update(() => { this.cameraOpening = false; });
    }
    await this.publishCamera(track, ensureCurrent);
  }

  private async publishCamera(track: MediaStreamTrack, ensureCurrent: () => void): Promise<void> {
    this.announceCamera();
    if (this.suspended) return;
    try {
      if (this.transport === 'sfu') await this.sfu.setCamera(track, ensureCurrent);
      else await this.p2p.setCamera(track, ensureCurrent);
    } catch (error) {
      if (this.camera === track) {
        this.dropCamera();
        this.announceCamera();
        await this.sfu.detachCamera(track);
        await this.p2p.detachCamera(track);
        releaseTrack(track);
      }
      throw error;
    }
  }

  private dropCamera(): void {
    this.unfollowEffects?.();
    this.unfollowEffects = null;
    this.camera = null;
  }

  /** The camera stops with the effect that hid the room. */
  private effectsFailed(track: MediaStreamTrack, error: CameraEffectError): void {
    if (this.camera !== track) return;
    this.setCamera(false).catch(() => undefined);
    this.bus.emit('call.camera_failed', { error });
  }

  /** The profile picked in Settings applies to the call going on; a shared screen takes it the next time it is shared. */
  private async followQuality(): Promise<void> {
    const { quality } = preferences().voice;
    if (quality === this.quality) return;
    this.quality = quality;
    if (this.suspended) return;
    const profile = phoneQualityProfile(quality);
    if (this.transport === 'sfu') await this.sfu.applyQuality(quality, profile, () => !this.ended && this.quality === quality);
    else await this.p2p.applyQuality(quality, profile, () => !this.ended && this.quality === quality);
    if (!this.camera || this.ended || this.quality !== quality) return;
    await this.switchCamera(false);
    await this.switchCamera(true);
  }

  /** Films with the other side of the phone; the published track keeps going. */
  public async flipCamera(): Promise<void> {
    const facing = this.facing === 'user' ? 'environment' : 'user';
    if (this.camera) await this.camera.applyConstraints({ facingMode: facing });
    this.update(() => { this.facing = facing; });
  }

  private announceCamera(): void {
    this.holdCamera();
    this.update(() => {});
    this.tellRoomCamera();
  }

  /** Android only keeps the camera off screen while the call's service holds it. */
  private holdCamera(): void {
    MonkyCall.setCamera(!!this.camera && preferences().voice.cameraInBackground);
  }

  /** What the room is told about the camera: off while the system pauses it, so nobody watches a frozen picture. */
  private tellRoomCamera(): void {
    const on = isCameraSeen(!!this.camera, Platform.OS, AppState.currentState);
    const me = this.me();
    const state = me ? this.session.stores.participants.get(me.sessionId)?.voiceState : undefined;
    if (state) this.session.stores.participants.updateVoiceState({ ...state, isCameraOn: on });
    if (this.session.client.getStatus() === 'CONNECTED' && !this.suspended) {
      this.session.client.send(MessageType.VOICE_STATE_UPDATE, { isCameraOn: on });
    }
  }

  /**
   * Plays and hears the call on that device; null follows the system default (a headset when there is
   * one). The choice is kept for the next calls, as the desktop keeps its devices.
   */
  public selectAudioDevice(id: string | null): void {
    const device = id === null ? null : this.audio.devices.find(entry => entry.id === id) ?? null;
    if (id !== null && !device) return;
    MonkyCall.selectDevice(id);
    updateVoice({ audioDevice: device ? savedCallDevice(device) : null });
    // Android 12+ answers later, through onRouteChange; older versions already switched.
    this.update(() => { this.audio = readCallAudio(MonkyCall.audio()); });
  }

  /** Hanging up: the server is told, the room forgets us at once. */
  public leave(): void {
    if (this.ended) return;
    const { client, stores } = this.session;
    if (client.getStatus() === 'CONNECTED') client.send(MessageType.VOICE_LEAVE, { channelId: this.channelId });
    const me = this.me();
    if (me) stores.participants.removeVoiceState(me.sessionId);
    this.end('left');
  }

  /** The call is over for good: every link, the microphone and the call audio are released. */
  public end(reason: CallEndReason, error?: string): void {
    if (this.ended) return;
    this.ended = true;
    this.generation++;
    this.announceLeft();
    setReconnectingCue(false);
    if (this.pttRelease) clearTimeout(this.pttRelease);
    this.pttRelease = null;
    this.clearModeSwitch();
    this.unbind();
    this.suspendMedia();
    // The transports let go of them above: the native capture is freed, not only paused.
    if (this.microphone) releaseTrack(this.microphone);
    this.microphone = null;
    this.cameraRevision++;
    this.cameraPause.forget();
    if (this.camera) releaseTrack(this.camera);
    this.dropCamera();
    this.screens.dispose();
    this.share.dispose();
    // The call's clips end with it; nothing it no longer hears stays silenced.
    soundboardPlayer.stopAll();
    soundboardPlayer.setDeafened(false);
    MonkyCall.stop();
    releaseCallKeepAlive();
    this.bus.emit('call.ended', { reason, ...(error ? { error } : {}) });
    this.bus.clear();
  }

  /** Media stops while the call is admitted again; the room and the microphone stay. */
  private suspendMedia(): void {
    this.suspended = true;
    this.transport = null;
    this.stopVoiceActivity();
    this.screens.suspend();
    this.share.suspend();
    this.sfu.close();
    for (const peer of this.p2p.peerIds()) this.media.peerGone(peer);
    this.p2p.closeAll();
    this.media.closeAll();
  }

  private removePeer(peerSessionId: string): void {
    this.p2p.remove(peerSessionId);
    this.media.peerGone(peerSessionId);
  }

  private rejoin(options: { moveId?: string; transitionId?: string } = {}): void {
    this.join(options).catch((error: unknown) => {
      if (error instanceof Superseded || this.ended) return;
      this.leaveAfterFailure(error);
    });
  }

  private leaveAfterFailure(error: unknown): void {
    const { client } = this.session;
    if (client.getStatus() === 'CONNECTED') client.send(MessageType.VOICE_LEAVE, { channelId: this.channelId });
    const me = this.me();
    if (me) this.session.stores.participants.removeVoiceState(me.sessionId);
    this.end('failed', error instanceof Error ? error.message : String(error));
  }

  private clearModeSwitch(): void {
    if (this.modeSwitch) clearTimeout(this.modeSwitch.timer);
    this.modeSwitch = null;
  }

  private bindEvents(): () => void {
    const { events, stores, client } = this.session;
    const mine = (sessionId: string | undefined) => !!sessionId && stores.server.isMySession(sessionId);
    const unbind = [
      // A sound someone played in this call, this phone's own included: each participant plays it on their own.
      events.on(`message.${MessageType.SOUNDBOARD_PLAYED}`, payload => {
        if (payload.channelId !== this.channelId || this.ended || typeof payload.audioBase64 !== 'string') return;
        soundboardPlayer.playBytes({
          userId: payload.userId || 'unknown', userName: payload.userName, soundName: payload.soundName,
          base64: payload.audioBase64.replace(/^data:[^,]*,/u, ''), mimeType: payload.mimeType,
        });
      }),
      // Whoever started a sound stopped it, so the whole call drops it (#499).
      events.on(`message.${MessageType.SOUNDBOARD_STOPPED}`, payload => {
        if (payload.channelId === this.channelId && payload.userId) soundboardPlayer.stop(payload.userId);
      }),
      events.on(`message.${MessageType.RTC_SIGNAL}`, payload => {
        if (!this.suspended && !this.isSfuMode()) void this.p2p.handleSignal(payload);
      }),
      events.on(`message.${MessageType.VOICE_USER_JOINED}`, payload => {
        if (payload.channelId !== this.channelId) return;
        if (mine(payload.sessionId)) {
          this.applyModeration(payload.voiceState);
          return;
        }
        if (!this.suspended && !this.isSfuMode()) void this.p2p.addParticipant(payload.sessionId, false);
        // Everyone already in the room hears that someone arrived (#54).
        if (!this.suspended && !this.heard.has(payload.sessionId)) {
          this.heard.add(payload.sessionId);
          playCue('join_voice');
          this.announce('joined', payload.sessionId);
        }
      }),
      events.on(`message.${MessageType.VOICE_USER_LEFT}`, payload => {
        if (!mine(payload.sessionId)) {
          if (payload.channelId !== this.channelId) return;
          this.removePeer(payload.sessionId);
          this.sharing.delete(payload.sessionId);
          if (!this.suspended && this.heard.delete(payload.sessionId)) {
            playCue('leave_voice');
            this.announce('left', payload.sessionId);
          }
          return;
        }
        if (client.isLocalVoiceLeaveAcknowledgement(payload) || payload.channelId !== this.channelId) return;
        // The server switches the room to another voice mode: it lets us back in once its settings say so (#515).
        const transition = voiceModeTransitionSchema.safeParse(payload.reconnect);
        if (transition.success) {
          this.suspendMedia();
          this.update(() => { this.reconnecting = true; this.health = 'connecting'; });
          this.clearModeSwitch();
          this.modeSwitch = {
            transitionId: transition.data.id,
            timer: setTimeout(() => this.leaveAfterFailure(new Error(t('call.timeout'))), MODE_SWITCH_TIMEOUT_MS),
          };
          return;
        }
        this.end('removed');
      }),
      events.on(`message.${MessageType.SERVER_SETTINGS_UPDATED}`, payload => {
        const pending = this.modeSwitch;
        if (pending) {
          if (payload.voiceMode !== undefined && payload.voiceMode !== 'p2p') {
            this.leaveAfterFailure(new Error(t('call.timeout')));
          } else if (payload.voiceTransition?.id === pending.transitionId) {
            this.clearModeSwitch();
            this.rejoin({ transitionId: pending.transitionId });
          }
          return;
        }
        // P2P to SFU: the call moves over without leaving the room.
        if (!this.suspended && this.transport === 'p2p' && payload.voiceMode === 'sfu') {
          for (const peer of this.p2p.peerIds()) this.media.peerGone(peer);
          this.p2p.closeAll();
          this.transport = 'sfu';
          const me = this.me();
          if (me) {
            this.screens.start(me.sessionId, 'sfu');
            this.share.start(me.sessionId, 'sfu');
          }
          void this.sfu.setMicrophone(this.microphone);
        }
      }),
      events.on(`message.${MessageType.VOICE_STATE_CHANGED}`, payload => {
        const state = payload.voiceState;
        if (state.channelId !== this.channelId) return;
        if (mine(state.sessionId)) {
          this.applyModeration(state);
          return;
        }
        if (this.suspended) return;
        this.p2p.syncBotVoiceReception(state.sessionId);
        // Someone in the room started or stopped sharing a screen.
        if (state.isScreenSharing && !this.sharing.has(state.sessionId)) {
          this.sharing.add(state.sessionId);
          playCue('screen_share_start');
          this.announce('started-sharing', state.sessionId);
        } else if (!state.isScreenSharing && this.sharing.delete(state.sessionId)) {
          playCue('screen_share_stop');
          this.announce('stopped-sharing', state.sessionId);
        }
      }),
      events.on(`message.${MessageType.ADMIN_KICK_VOICE}`, payload => {
        if (mine(payload.targetSessionId)) {
          const me = this.me();
          if (me) stores.participants.removeVoiceState(me.sessionId);
          this.end('kicked');
        }
      }),
      events.on(`message.${MessageType.ADMIN_MOVE_USER}`, payload => {
        if (!mine(payload.targetSessionId)) return;
        this.channelId = payload.channelId;
        this.rejoin({ moveId: payload.moveId });
      }),
      events.on('network.status', status => {
        if (status === 'CONNECTED' || this.suspended) return;
        // The server dropped us from the room; the sign-in that comes back admits us again.
        this.announceLeft();
        this.suspendMedia();
        this.update(() => { this.reconnecting = true; this.health = 'connecting'; });
      }),
      events.on('network.connected', payload => {
        const channel = payload.server.channels.find(entry => entry.id === this.channelId);
        if (channel?.type === 'VOICE') this.rejoin();
        else this.end('unavailable');
      }),
      events.on('network.disposed', () => this.end('unavailable')),
      // Switching between an open microphone and push to talk applies to the call going on.
      preferenceEvents.on('changed', () => {
        this.holdCamera();
        this.update(() => this.applyLocalAudio());
        this.followQuality().catch((error: unknown) => { if (!this.ended && !this.camera) this.bus.emit('call.camera_failed', { error }); });
      }),
      appStateChanges(() => { void this.cameraPause.sync(); }),
      cameraPauses(() => { if (this.camera) this.tellRoomCamera(); }),
      routeChanges(audio => this.update(() => { this.audio = readCallAudio(audio); })),
    ];
    return () => unbind.forEach(off => off());
  }
}

/** Hears Monky leaving the screen and coming back, where the system pauses the camera meanwhile. */
function cameraPauses(listener: () => void): () => void {
  let seen = isCameraSeen(true, Platform.OS, AppState.currentState);
  const subscription = AppState.addEventListener('change', state => {
    const next = isCameraSeen(true, Platform.OS, state);
    if (next === seen) return;
    seen = next;
    listener();
  });
  return () => subscription.remove();
}

function appStateChanges(listener: () => void): () => void {
  const subscription = AppState.addEventListener('change', listener);
  return () => subscription.remove();
}

function routeChanges(listener: (audio: CallAudio) => void): () => void {
  const subscription = MonkyCall.addListener('onRouteChange', listener);
  return () => subscription.remove();
}

/** The devices a call could use, outside a call: what the settings list before a call picks one. */
export function idleCallAudio(): CallAudio {
  return { ...readCallAudio(MonkyCall.audio()), current: null, chosen: null };
}

/** Android 13 asks before showing the call's notification; the call goes on either way. */
export async function allowCallNotification(): Promise<void> {
  if (Platform.OS !== 'android' || typeof Platform.Version !== 'number' || Platform.Version < 33) return;
  await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(() => undefined);
}
