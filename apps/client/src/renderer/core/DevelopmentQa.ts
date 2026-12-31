import {
  LOCAL_CAPABILITY_TOOLS, MessageType, Permission, recentSoundsListSchema,
  type BotInstalledPayload, type BotInstallPreview,
  type BotPermissionsSnapshot, type DevelopmentQaConfig, type DevelopmentQaReport,
} from '@monky/shared';
import { connectionStore, type CreatedServer } from '../stores/connectionStore';
import { dmStore } from '../stores/dmStore';
import { settingsStore } from '../stores/settingsStore';
import { voiceStore } from '../stores/voiceStore';
import { sessionManager } from './SessionManager';
import { joinCallOnSession, openServerSession } from './serverConnection';
import { captureScreenShareCall } from './screenShareControls';
import { startScreenShare } from './screenShareStart';
import { toggleCamera } from './CameraPublication';
import { stageTileKey } from '../views/stage/stageTiles';
import { ensureHostedServerStarted } from './hostedServerStart';
import { addServerModal } from '../views/addServer/AddServerModal';
import { settingsModal } from '../views/SettingsModal';
import { webRtcManager } from './WebRtcManager';
import { localExecutionFor } from './LocalExecutionController';
import { getCommandPresentation } from '@monky/shared';
import { getLanguage } from '../i18n';
import { restoreScrollWithMotion } from '../utils/scroll';

async function until(check: () => boolean, description: string, signal: AbortSignal): Promise<void> {
  const deadline = performance.now() + 30_000;
  while (!check()) {
    signal.throwIfAborted();
    if (performance.now() > deadline) throw new Error(`Prepared QA timed out: ${description}`);
    await new Promise<void>((resolve) => window.setTimeout(resolve, 40));
  }

}

function qaToneBase64(frequency: number): string {
  const sampleRate = 8000;
  const sampleCount = 800;
  const bytes = new Uint8Array(44 + sampleCount * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index++) bytes[offset + index] = value.charCodeAt(index);
  };
  text(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, sampleCount * 2, true);
  for (let index = 0; index < sampleCount; index++) {
    view.setInt16(44 + index * 2, Math.round(Math.sin(2 * Math.PI * frequency * index / sampleRate) * 5000), true);
  }
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * The owner's prepared screens, started as the picker would: the monitor and the
 * Monky window. Computer audio is enabled only with the explicit QA option.
 * Only Monky's own window is chosen, so no other application is brought forward.
 */
async function sharePreparedScreens(signal: AbortSignal, screenAudio: boolean): Promise<number> {
  const { sources } = await window.api.getDesktopSources({ metadataOnly: true });
  const monitor = sources.find(source => source.type === 'screen' && !source.unidentified);
  const ownWindow = sources.find(source => source.type === 'window' && source.isOwnWindow && !source.unidentified);
  if (!monitor || !ownWindow) throw new Error('Prepared screens need a monitor and the Monky window to capture.');
  const call = captureScreenShareCall();
  for (const [index, source] of [monitor, ownWindow].entries()) {
    signal.throwIfAborted();
    await startScreenShare({
      mode: index === 0 ? 'replace' : 'add', sourceId: source.id, label: source.name,
      captureKind: source.type === 'screen' ? 'monitor' : 'window', audio: screenAudio && index === 0, audioHandover: null,
      macSystemMix: screenAudio, preserveAspectRatio: true,
    }, {
      call, isOpen: () => !signal.aborted, isSelected: () => !signal.aborted,
      confirmExtraScreen: async () => true, confirmAudioTakeover: async () => false,
      confirmMacSystemAudio: async () => screenAudio, captureBlocked: () => null,
    });
  }
  await until(() => voiceStore.screenShareIds.length === 2, 'two prepared screens on air', signal);
  return voiceStore.screenShareIds.length;
}

/** The member watches every screen the owner prepared, as a "Watch broadcast" click on each would. */
async function watchPreparedScreens(sessionKey: string, channelId: string, signal: AbortSignal): Promise<number> {
  const session = sessionManager.get(sessionKey);
  if (!session) throw new Error('The prepared call session is gone.');
  const sharer = () => session.participants.getInVoiceChannel(channelId).find(participant =>
    !session.serverStore.isMySession(participant.user.sessionId) && (participant.voiceState?.screenShareIds?.length ?? 0) >= 2);
  await until(() => !!sharer(), "the owner's two prepared screens", signal);
  const state = sharer()?.voiceState;
  const shareIds = state?.screenShareIds ?? [];
  if (!state?.sessionId) throw new Error("The owner's prepared screens have no call session.");
  for (const shareId of shareIds) webRtcManager.setRemoteScreenWatching(state.sessionId, shareId, true);
  await until(() => shareIds.every(shareId => voiceStore.isWatchingScreen(state.sessionId, shareId)),
    "watching the owner's prepared screens", signal);
  return shareIds.length;
}

/** The member focuses the owner's first screen and its camera, by clicking each card and then its own to leave the focus. */
async function focusPreparedCamera(channelId: string, ownSessionId: string, signal: AbortSignal): Promise<void> {
  const ownerParticipant = () => sessionManager.getActive()?.participants.getInVoiceChannel(channelId)
    .find(participant => participant.voiceState?.isCameraOn && participant.voiceState.sessionId !== ownSessionId);
  await until(() => !!ownerParticipant(), "the owner's prepared camera", signal);
  const sharer = ownerParticipant()?.voiceState;
  const shareId = sharer?.screenShareIds?.[0];
  if (!sharer?.sessionId || !shareId) throw new Error("The owner's prepared screen and camera are not on air.");
  const card = (key: string) => document.querySelector<HTMLElement>(`.voice-stage-container [data-tile-key="${CSS.escape(key)}"]`);
  const focused = (key: string) => card(key)?.classList.contains('stage-focused-main') === true;
  const screen = stageTileKey.screen(sharer.sessionId, shareId);
  const camera = stageTileKey.camera(sharer.sessionId);
  const own = stageTileKey.voice(ownSessionId);
  for (const key of [screen, camera, own]) {
    const wasFocused = focused(key);
    await until(() => !!card(key), 'a prepared card on the stage', signal);
    card(key)?.click();
    await until(() => focused(key) !== wasFocused, 'the focus of a prepared card', signal);
  }
}

/** The member's friend request to the owner, the only other person online, until the owner's app accepts it. */
async function befriendOwner(ownKey: string, signal: AbortSignal): Promise<void> {
  const ownerKey = () => [...dmStore.onlineIdentities()].find(key => key !== ownKey);
  await until(() => !!ownerKey(), "the owner's identity", signal);
  const key = ownerKey();
  if (!key) throw new Error('The QA owner is no longer online.');
  const failure = await dmStore.sendFriendRequest(key, 'QA Host');
  if (failure) throw new Error(`The QA friend request was refused: ${JSON.stringify(failure)}`);
  await until(() => dmStore.peer(key)?.relation === 'friend', 'friend request accepted by the owner', signal);
}

export async function prepareDevelopmentQaProfile(config: DevelopmentQaConfig): Promise<void> {
  // Use the real identity service in the already isolated Main profile.
  await window.api.getIdentity();
  connectionStore.saveUserProfile(config.nickname);
  settingsStore.onboardingCompleted = true;
  settingsStore.minimizeToTrayOnClose = false;
  settingsStore.autoEntryServerKeys = [];
  voiceStore.setMuted(true);
  settingsStore.save();
}

export async function startDevelopmentQa(config: DevelopmentQaConfig): Promise<void> {
  const owner = new AbortController();
  const abort = () => owner.abort();
  window.addEventListener('pagehide', abort, { once: true });
  const report: DevelopmentQaReport = { runId: config.runId, scenario: config.scenario, phase: 'ready', connected: false };
  const publish = async (phase: DevelopmentQaReport['phase']): Promise<void> => {
    if (!await window.api.reportDevelopmentQaState({ ...report, phase })) throw new Error('Prepared QA launcher is no longer available.');
  };
  try {
    if (config.scenario === 'home' || config.scenario === 'login') {
      if (!document.querySelector('#home-view')) throw new Error('The real Home view was not rendered.');
      if (config.scenario === 'login') {
        addServerModal.open('join');
        await until(() => !!document.querySelector('#add-server-join-form'), 'add-server join form', owner.signal);
        for (const [id, value] of Object.entries({
          'add-server-host': config.server.host, 'add-server-port': String(config.server.port),
          'add-server-password': config.server.password,
        })) {
          const input = document.getElementById(id);
          if (!(input instanceof HTMLInputElement)) throw new Error(`Missing real login field: ${id}`);
          input.value = value;
        }
      }
      await publish('ready');
      return;
    }
    if (config.scenario === 'updates') {
      if (!config.hostedPort) throw new Error('The updates QA scenario needs the port of its hosted server.');
      settingsStore.updateBetaChannel = true;
      settingsStore.save();
      const channel = await window.api.setUpdateChannel(true);
      if (!channel.ok) throw new Error(channel.error || 'The beta update channel could not be selected.');
      const now = Date.now();
      const hosted: CreatedServer = {
        id: `qa-hosted-${config.runId.slice(0, 8)}`, name: 'QA Hospedado', port: config.hostedPort,
        textChannel: 'geral', voiceChannel: 'Geral', createdAt: now, lastStarted: now,
      };
      // The real start creates its database with every migration of this build.
      await ensureHostedServerStarted(hosted);
      const status = await window.api.hostServerStatus();
      if (!status.servers.some((server) => server.serverId === hosted.id && server.port === hosted.port)) {
        throw new Error('The server hosted by the QA app is not running.');
      }
      await settingsModal.open('about');
      await until(() => !!document.querySelector('#btn-previous-version'), 'About and Updates settings', owner.signal);
      await publish('ready');
      return;
    }
    const identity = await window.api.getIdentity();
    const auth = await openServerSession(config.server.host, config.server.port, identity, config.nickname, config.server.password, { timeoutMs: 30_000 });
    const session = sessionManager.getActive();
    const isMember = config.role === 'member';
    if (!session || session.client.getStatus() !== 'CONNECTED' ||
        session.serverStore.hasPermission(Permission.MANAGE_SERVER) !== !isMember) {
      throw new Error(isMember
        ? 'Prepared QA did not authenticate as an ordinary server member.'
        : 'Prepared QA did not authenticate as the first real server owner.');
    }
    const text = auth.server.channels.find((channel) => channel.type === 'TEXT');
    const voice = auth.server.channels.find((channel) => channel.type === 'VOICE');
    if (!text || !voice) throw new Error('The real QA server is missing its seeded channels.');
    Object.assign(report, { connected: true, serverId: auth.server.id, userId: auth.currentUser.id, textChannelId: text.id });
    await publish('connected');
    const channel = document.querySelector<HTMLButtonElement>(`[data-channel-id="${CSS.escape(text.id)}"][data-channel-type="TEXT"]`);
    if (!channel) throw new Error('The real text-channel control is missing.');
    channel.click();
    await until(() => !!document.querySelector('#chat-message-input'), 'chat view', owner.signal);
    if (config.scenario === 'empty-forum') {
      const forum = auth.server.channels.find(channel => channel.type === 'FORUM');
      if (!forum) throw new Error('The empty QA forum was not created.');
      await until(() => session.serverStore.knownMembers.size === 20 && session.serverStore.roles.length === 10,
        '20 QA members and 10 roles', owner.signal);
      const forumButton = document.querySelector<HTMLButtonElement>(
        `[data-channel-id="${CSS.escape(forum.id)}"][data-channel-type="FORUM"]`,
      );
      if (!forumButton) throw new Error('The empty QA forum control is missing.');
      forumButton.click();
      await until(() => !!document.querySelector('.forum-empty-state strong')
        && document.querySelector('[data-forum-posts]')?.getAttribute('aria-busy') === 'false',
      'loaded empty QA forum', owner.signal);
      if (document.querySelector('.forum-post-row') || session.chatStore.getMessages(text.id).length !== 0) {
        throw new Error('The empty QA scenario unexpectedly contains threads or chat messages.');
      }
    } else if (!isMember) {
      const seed = '**QA preparado / Prepared QA**\nPerfil, servidor e dados isolados / Isolated profile, server and data.';
      session.client.send(MessageType.CHAT_SEND, { channelId: text.id, content: seed });
      await until(() => session.chatStore.getMessages(text.id).some((message) => message.content === seed), 'authenticated seeded message acknowledgement', owner.signal);
    } else {
      // A message of someone else in the owner's chat, to act on that person from it.
      const greeting = 'Oi! Sou o membro comum / Hi! I am the ordinary member.';
      session.client.send(MessageType.CHAT_SEND, { channelId: text.id, content: greeting });
      await until(() => session.chatStore.getMessages(text.id).some((message) => message.content === greeting
        && message.userId === auth.currentUser.id), 'authenticated member message acknowledgement', owner.signal);
    }

    if (config.scenario === 'connected' && !config.smoke && !isMember) {
      // Outside a call the real client plays a sound locally and keeps it with
      // RECENT_SOUND_RECORD: the server relays SOUNDBOARD_PLAY only to the call
      // its author is in.
      session.client.send(MessageType.RECENT_SOUND_RECORD, {
        soundName: 'QA Bell', mimeType: 'audio/wav', audioBase64: qaToneBase64(660),
      });
      session.client.send(MessageType.RECENT_SOUND_RECORD, {
        soundName: 'QA Chime', mimeType: 'audio/wav', audioBase64: qaToneBase64(880),
      });
      const recent = recentSoundsListSchema.parse(await session.client.sendRequest<unknown>(
        MessageType.RECENT_SOUNDS_LIST, {},
      ));
      if (!recent.enabled || recent.limit !== 5 || recent.items.length !== 2) {
        throw new Error('The connected QA recent-audio fixture was not prepared through the authenticated protocol.');
      }
      const serverMenu = document.querySelector<HTMLButtonElement>('#server-dropdown-toggle');
      if (!serverMenu) throw new Error('The real server menu is unavailable.');
      serverMenu.click();
      const recentButton = document.querySelector<HTMLButtonElement>('#btn-recent-sounds');
      if (!recentButton || recentButton.hidden || recentButton.style.display === 'none') {
        throw new Error('The recent-audio menu action is unavailable.');
      }
      recentButton.click();
      await until(() => document.querySelectorAll('.recent-sound-item').length === 2,
        'recent audio list with the played QA clips', owner.signal);
      if (!document.querySelector('.recent-sounds-overview') ||
          document.querySelectorAll('[data-preview-recent]').length !== 2 ||
          document.querySelector('.recent-sounds-section-heading')?.textContent?.includes('2') !== true) {
        throw new Error('The recent-audio list is missing its guidance, capacity or local preview controls.');
      }
      session.client.send(MessageType.RECENT_SOUND_RECORD, {
        soundName: 'QA Local Preview', mimeType: 'audio/wav', audioBase64: qaToneBase64(440),
      });
      await until(() => document.querySelectorAll('.recent-sound-item').length === 3 &&
        document.querySelector('.recent-sound-item')?.textContent?.includes('QA Local Preview') === true,
      'live recent-audio update after a local Soundboard use', owner.signal);
      const localPreviewId = document.querySelector<HTMLElement>('.recent-sound-item')?.dataset.recentSound;
      session.client.send(MessageType.RECENT_SOUND_RECORD, {
        soundName: 'QA Local Preview Again', mimeType: 'audio/wav', audioBase64: qaToneBase64(440),
      });
      await until(() => document.querySelectorAll('.recent-sound-item').length === 3 &&
        document.querySelector<HTMLElement>('.recent-sound-item')?.dataset.recentSound === localPreviewId &&
        document.querySelector('.recent-sound-item')?.textContent?.includes('QA Local Preview Again') === true,
      'deduplicated recent audio moved to the top without another row', owner.signal);
      document.querySelector<HTMLButtonElement>('.recent-sounds-modal [data-community-close]')?.click();
      await until(() => !document.querySelector('.recent-sounds-modal'),
        'close recent audio list', owner.signal);
      const forum = auth.server.channels.find(channel => channel.type === 'FORUM');
      if (!forum) throw new Error('The connected QA forum fixture was not created.');
      const forumButton = () => document.querySelector<HTMLButtonElement>(
        `[data-channel-id="${CSS.escape(forum.id)}"][data-channel-type="FORUM"]`,
      );
      await until(() => !!forumButton(), 'example forum control', owner.signal);
      forumButton()?.click();
      await until(() => document.querySelectorAll('.forum-view [data-forum-id]').length === 25,
        'open example forum with its first lazy page', owner.signal);
    }

    if (config.scenario === 'bot-install') {
      (await import('../views/ServerSettingsModal')).serverSettingsModal.open('bots');
      const input = document.querySelector<HTMLInputElement>('#bot-manifest-url');
      if (!input || !config.bot) throw new Error('Bot installation UI is not available.');
      input.value = config.bot.manifestUrl;
      await publish('ready');
      return;
    }
    if (config.bot && isMember) {
      await until(() => session.chatStore.getCommands().length > 0,
        'existing authenticated bot command catalog', owner.signal);
      report.botId = session.chatStore.getCommands()[0]?.botId;
      if (!report.botId) throw new Error('The QA member did not receive the installed bot command catalog.');
      report.commandCount = session.chatStore.getCommands().filter(command => command.botId === report.botId).length;
    } else if (config.bot) {
      if (!session.serverStore.hasPermission(Permission.MANAGE_BOTS)) throw new Error('The QA owner cannot review bot capabilities.');
      const preview = await session.client.sendRequest<BotInstallPreview>(
        MessageType.BOT_INSTALL_PREVIEW, { manifestUrl: config.bot.manifestUrl }, undefined, 30_000);
      const requested = preview.manifest.requestedCapabilities;
      const installed = await session.client.sendRequest<BotInstalledPayload>(MessageType.BOT_INSTALL, {
        previewId: preview.previewId, grantedCapabilities: requested,
      }, undefined, 30_000);
      report.botId = installed.bot.id;
      await until(() => session.chatStore.getCommands().some((command) => command.botId === installed.bot.id),
        'authenticated bot connection and registered commands', owner.signal);
      report.commandCount = session.chatStore.getCommands().filter((command) => command.botId === installed.bot.id).length;
      const snapshot = await session.client.sendRequest<BotPermissionsSnapshot>(
        MessageType.BOT_PERMISSIONS_GET, { botId: installed.bot.id }, undefined, 30_000);
      const permissions = snapshot.permissions;
      if (snapshot.botId !== installed.bot.id || permissions.reviewRequired || permissions.reviewedBy !== auth.currentUser.id ||
          permissions.requested?.length !== requested.length || permissions.granted.length !== requested.length ||
          !requested.every((capability) => permissions.requested?.includes(capability) && permissions.granted.includes(capability))) {
        throw new Error('The QA owner did not approve exactly the bot capabilities reviewed in its real manifest.');
      }
      report.botPermissions = permissions;
    }
    if (config.scenario === 'voice' || config.scenario === 'voice-receive' || config.scenario === 'music') {
      await joinCallOnSession(session.key, voice.id);
      report.voiceChannelId = voice.id;
      await publish('voice-joined');
      await until(() => webRtcManager.getVoiceStatus().connectedP2pPeers.length > 0, 'real SDK bot P2P peer', owner.signal);
      report.peers = webRtcManager.getVoiceStatus().connectedP2pPeers.length;
      report.muted = voiceStore.isMuted;
      if (!report.muted) throw new Error('Prepared QA must start with its microphone muted.');
      if (config.scenario === 'voice-receive') {
        const botRow = () => {
          const user = session.serverStore.serverDetails?.members.find((member) => member.id === report.botId);
          return user ? document.getElementById(`voice-mini-user-${user.sessionId}`) : null;
        };
        await until(() => {
          const row = botRow();
          return !!row?.querySelector('.bot-voice-listening') && !row.querySelector('.audio-state-icon--blocked');
        }, 'visible listening notice without a denial for unrequested publication', owner.signal);
        if (config.smoke) {
          const botId = report.botId;
          if (!botId) throw new Error('Listening QA needs the installed bot.');
          for (const listening of [false, true]) {
            await session.client.sendRequest(MessageType.COMMAND_INVOKE, {
              botId, channelId: text.id, commandName: 'qa-listen',
            }, undefined, 30_000);
            await until(() => {
              const row = botRow();
              return !!row && !row.querySelector('.audio-state-icon--blocked') &&
                !!row.querySelector('.bot-voice-listening') === listening;
            }, 'listening toggle through the real SDK command and voice roster', owner.signal);
          }
          const restrict = (key: 'muted' | 'deafened', enabled: boolean) => key === 'muted'
            ? session.client.sendRequest(MessageType.ADMIN_MUTE_USER, { targetUserId: botId, muted: enabled }, undefined, 30_000)
            : session.client.sendRequest(MessageType.ADMIN_DEAFEN_USER, { targetUserId: botId, deafened: enabled }, undefined, 30_000);
          for (const [key, blocked] of [['muted', 1], ['deafened', 2]] as const) {
            for (const enabled of [true, false]) {
              await restrict(key, enabled);
              await until(() => {
                const row = botRow();
                return !!row && row.querySelectorAll('.audio-state-icon--blocked').length === (enabled ? blocked : 0) &&
                  !!row.querySelector('.bot-voice-listening') === !(key === 'deafened' && enabled);
              }, 'administrative restrictions independent of bot capability requests', owner.signal);
            }
          }
        }
      }
    }
    if (config.scenario === 'tool-consent' || config.scenario === 'music') {
      const command = session.chatStore.getCommands().find((candidate) => candidate.botId === report.botId &&
        candidate.localCapabilities?.includes('youtube-audio') && (config.scenario !== 'music' || candidate.name === 'play'));
      if (!command?.botPublicKey) throw new Error('The selected bot did not register the required authenticated local-audio command.');
      const snapshot = await window.api.getLocalExecutionState();
      if (!snapshot.supported) throw new Error('Local tool preparation is unavailable on this platform.');
      if (snapshot.permissions.length) throw new Error('A fresh QA profile must never inherit local consent.');
      const requiredTools = LOCAL_CAPABILITY_TOOLS['youtube-audio'];
      if (!requiredTools.every((id) => snapshot.tools.some((tool) => tool.id === id && tool.status === 'absent'))) {
        throw new Error('Fresh QA must not skip preparation by inheriting installed tools.');
      }
      report.localConsentCount = snapshot.permissions.length;
      report.localToolStatus = 'absent';
      if (config.scenario === 'music') {
        await publish('waiting-consent');
        if (config.smoke) throw new Error('Music QA needs real user consent and verified local tools. Unattended smoke cannot approve that dialog; use tool-consent --smoke to test its prerequisites.');
        await localExecutionFor(session.client).prepare({
          botId: command.botId, botName: command.botName, botPublicKey: command.botPublicKey,
        }, 'youtube-audio', owner.signal);
        const prepared = await window.api.getLocalExecutionState();
        if (!requiredTools.every((id) => prepared.tools.some((tool) => tool.id === id && tool.status === 'ready'))) {
          throw new Error('Production music tools did not become ready.');
        }
        report.localConsentCount = prepared.permissions.length;
        report.localToolStatus = 'ready';
      }
      const input = document.querySelector<HTMLTextAreaElement>('#chat-message-input');
      if (!input) throw new Error('The command composer is not available.');
      input.value = `/${getCommandPresentation(command, getLanguage()).displayName}`;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    }
    if (config.scenario === 'server-settings') {
      (await import('../views/ServerSettingsModal')).serverSettingsModal.open('general');
      if (!document.querySelector('.server-settings-modal-card')) throw new Error('The real server-settings UI did not open.');
    }
    // The member only opens after this window is ready, so the owner accepts from then on.
    if (config.befriend === 'accept') dmStore.bus.on('friend-request', ({ peer }) => { void dmStore.acceptFriend(peer); });
    if (config.befriend === 'ask') await befriendOwner(identity.publicKey, owner.signal);
    if (config.joinVoice) {
      sessionManager.saveCustomStatus({ emoji: '💻', tag: 'QA STATUS', text: 'QA', color: '#FF0000', showEmoji: true, showTag: true });
      await until(() => session.serverStore.currentUser?.customStatus?.tag === 'QA STATUS',
        'custom status acknowledged by the QA server', owner.signal);
      await joinCallOnSession(session.key, voice.id);
      await until(() => voiceStore.currentVoiceChannelId === voice.id, 'prepared voice channel', owner.signal);
      report.voiceChannelId = voice.id;
      report.muted = voiceStore.isMuted;
      if (!report.muted) throw new Error('Prepared QA must join voice with its microphone muted.');
      if (isMember) {
        const voiceButton = document.querySelector<HTMLElement>(
          `.channel-item[data-channel-id="${CSS.escape(voice.id)}"][data-channel-type="VOICE"]`,
        );
        if (!voiceButton || !auth.currentUser.sessionId) throw new Error('The prepared voice room or member session is unavailable.');
        voiceButton.click();
        const ownTile = `[data-kind="voice"][data-session-id="${CSS.escape(auth.currentUser.sessionId)}"]`;
        await until(() => !!document.querySelector(`.stage-card${ownTile}`), 'member voice tile', owner.signal);
        document.querySelector<HTMLElement>(`.stage-card${ownTile}`)?.click();
        await until(() => !!document.querySelector(`.stage-focused-main${ownTile}`)
          && document.querySelector<HTMLElement>('.stage-mini-card')?.dataset.tooltip?.includes('QA STATUS') === true,
        'focused member and host thumbnail with custom status', owner.signal);
      }
    }
    if (config.screens === 'share') {
      if (config.screenCodec) {
        // As choosing it in Settings → Quality and sharing: this codec, on the hardware encoder.
        settingsStore.screenEncodingStrategy = 'manual';
        settingsStore.preferredScreenCodec = config.screenCodec;
        settingsStore.save();
      }
      report.screens = await sharePreparedScreens(owner.signal, config.screenAudio === true);
      report.screenAudio = voiceStore.screenAudioShareIds.length > 0;
      if (config.camera) {
        await toggleCamera();
        await until(() => voiceStore.isCameraOn, 'the prepared camera', owner.signal);
        report.camera = true;
      }
    }
    if (config.screens === 'watch') {
      report.screens = await watchPreparedScreens(session.key, voice.id, owner.signal);
      // The broadcasts and their controls are on the stage, where the person starts testing.
      document.querySelector<HTMLButtonElement>(`[data-channel-id="${CSS.escape(voice.id)}"][data-channel-type="VOICE"]`)?.click();
      await until(() => !!document.querySelector('.voice-stage-container .stage-call-controls'), 'stage of the prepared call', owner.signal);
      if (config.camera && auth.currentUser.sessionId) {
        await focusPreparedCamera(voice.id, auth.currentUser.sessionId, owner.signal);
        report.camera = true;
      }
    }
    if (session.client.getStatus() !== 'CONNECTED') throw new Error('The QA session disconnected during preparation.');
    if (config.scenario === 'voice' || config.scenario === 'voice-receive' || config.scenario === 'music') {
      const current = webRtcManager.getVoiceStatus();
      if (current.channelId !== voice.id || current.connectedP2pPeers.length === 0) {
        throw new Error('The real voice peer disconnected during preparation.');
      }
      report.peers = current.connectedP2pPeers.length;
      report.muted = voiceStore.isMuted;
    }
    if (config.scenario === 'connected' && !config.joinVoice) {
      const chatButton = document.querySelector<HTMLElement>(
        `[data-channel-id="${CSS.escape(text.id)}"][data-channel-type="TEXT"]`,
      );
      if (!chatButton) throw new Error('The prepared chat channel control is unavailable.');
      chatButton.click();
      await until(() => {
        const feed = document.querySelector<HTMLElement>('#chat-messages-feed');
        return !!feed && feed.querySelectorAll('.chat-message-row').length >= 40 &&
          feed.scrollHeight > feed.clientHeight;
      }, 'scrollable chat history', owner.signal);
      const feed = document.querySelector<HTMLElement>('#chat-messages-feed');
      if (!feed) throw new Error('The prepared chat history is unavailable.');
      // Hidden smoke windows restore fixture state; visible QA uses the normal animated reveal.
      if (config.smoke) feed.scrollTo({ top: feed.scrollHeight, behavior: 'instant' });
      else restoreScrollWithMotion(feed, feed.scrollHeight);
      await until(() => feed.scrollHeight - feed.scrollTop - feed.clientHeight <= 1,
        'newest message in the scrollable chat history', owner.signal);
    }
    await publish('ready');
  } catch (error: unknown) {
    if (!owner.signal.aborted) {
      await window.api.reportDevelopmentQaState({
        ...report, phase: 'failed', error: (error instanceof Error ? error.message : String(error)).slice(0, 2000),
      });
    }
  } finally {
    owner.abort();
    window.removeEventListener('pagehide', abort);
  }
}
