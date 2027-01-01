'use strict';

module.exports = { runScreenStageSmoke };

async function runScreenStageSmoke(fallbackHandlerSource) {
  let checks = 0;
  const check = (value, message) => { if (!value) throw new Error(message); checks++; };
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  };
  const restore = [];
  const replace = (object, key, value) => {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    Object.defineProperty(object, key, { configurable: true, writable: true, value });
    restore.push(() => descriptor ? Object.defineProperty(object, key, descriptor) : Reflect.deleteProperty(object, key));
  };
  let mediaRequests = 0;
  let copiedTelemetry = '';
  replace(navigator.clipboard, 'writeText', async text => { copiedTelemetry = text; });
  const pipRequests = [];
  const pipPopups = [];
  let rejectPip = false;
  const denyMedia = async () => { mediaRequests++; throw new Error('The screen stage UI smoke cannot capture media.'); };
  replace(navigator.mediaDevices, 'getUserMedia', denyMedia);
  replace(navigator.mediaDevices, 'getDisplayMedia', denyMedia);
  replace(window, 'api', {
    ...window.api,
    onWindowInactive: () => () => {},
    onWindowActive: () => () => {},
    openScreenPictureInPicture: async (requestId, requireInactive, aspectRatio) => {
      if (rejectPip) throw new Error('Expected Picture-in-Picture rejection');
      pipRequests.push({ requestId, requireInactive, aspectRatio });
      return true;
    },
  });
  // A same-origin frame stands in for the popup Main allows for the request.
  replace(window, 'open', (url, name, features) => {
    const frame = document.createElement('iframe');
    document.documentElement.append(frame);
    const popup = {
      url, name, features, closed: false, document: frame.contentDocument,
      addEventListener: (type, listener) => frame.contentWindow.addEventListener(type, listener),
      close() { popup.closed = true; frame.remove(); },
    };
    pipPopups.push(popup);
    return popup;
  });

  const [{ VoiceStageView }, { MainView }, { voiceStore: voice }, { settingsStore: settings }, { serverStore: server },
    { participantManager: participants }, { appEvents }, { videoService }, { webRtcManager: rtc },
    { sessionManager }, language, { showWarningToast }, { overlayBridgeService }] = await Promise.all([
    import('/views/VoiceStageView.ts'), import('/views/MainView.ts'), import('/stores/voiceStore.ts'), import('/stores/settingsStore.ts'),
    import('/stores/serverStore.ts'), import('/core/ParticipantManager.ts'), import('/core/EventBus.ts'),
    import('/core/VideoService.ts'), import('/core/WebRtcManager.ts'), import('/core/SessionManager.ts'),
    import('/i18n/index.ts'), import('/views/CopyToast.ts'), import('/core/OverlayBridgeService.ts'),
  ]);
  const originalLanguage = language.getLanguage();
  const session = sessionManager.create('screen-stage-ui.test', 7890, 'UI fixture');
  replace(session.client, 'send', () => {});
  sessionManager.activate(session.key);
  const local = { id: 'local-user', sessionId: 'local-session', clientId: 'local-client',
    nickname: 'Local <UI>', status: 'ONLINE', joinedAt: 1 };
  const remote = { ...local, id: 'remote-user', sessionId: 'remote-session', clientId: 'remote-client', nickname: 'Remote <UI>' };
  const channel = { id: 'stage-ui-channel', name: 'Screen controls', type: 'VOICE', position: 0 };
  const profile = { width: 1920, height: 1080, fps: 60, maxBitrateKbps: 6000 };
  const remoteSource = { shareId: 'remote-native', instanceId: crypto.randomUUID(), video: profile, audio: false };
  const streams = new Map();
  const captures = new Map();
  const modes = new Map();
  const previewStates = new Map();
  const modeKey = (sessionId, shareId) => `${sessionId}/${shareId}`;
  const modeCalls = [];
  replace(videoService, 'getScreenStream', id => streams.get(id) ?? null);
  replace(videoService, 'getScreenShareIds', () => [...streams.keys()]);
  replace(videoService, 'getNativeScreenCapture', id => captures.get(id) ?? null);
  replace(rtc, 'getScreenCaptureMode', (sessionId, shareId) => {
    modeCalls.push([sessionId, shareId]);
    return modes.get(modeKey(sessionId, shareId)) ?? null;
  });
  replace(rtc, 'getNativeScreenSource', (sessionId, shareId) =>
    sessionId === remote.sessionId && shareId === remoteSource.shareId ? remoteSource : null);
  replace(rtc, 'getLocalScreenPreviewState', id => previewStates.get(id) ?? 'waiting');
  const sourceWarnings = new Map();
  replace(rtc, 'getLocalScreenSourceWarning', id => sourceWarnings.get(id) ?? null);
  let watchState = null;
  replace(rtc, 'getNativeScreenWatchState', (sessionId, shareId) =>
    sessionId === remote.sessionId && shareId === remoteSource.shareId ? watchState : null);
  replace(rtc, 'getCallPing', () => 0);
  let viewerRequests = 0;
  replace(rtc, 'getScreenViewers', async () => { viewerRequests++; return []; });
  const screenWatchCalls = [];
  replace(rtc, 'setRemoteScreenWatching', (sessionId, shareId, watching) => {
    screenWatchCalls.push({ sessionId, shareId, watching });
    if (!watching) modes.delete(modeKey(sessionId, shareId));
    voice.setScreenWatching(sessionId, shareId, watching);
  });
  replace(settings, 'screenShareTelemetryEnabled', false);
  replace(settings, 'screenShareTelemetryPosition', 'top-left');
  replace(settings, 'overlayHideStagePreviews', false);
  replace(settings, 'overlayAutoOpenOnLeaveStage', true);
  let overlayOpen = false;
  replace(overlayBridgeService, 'getIsOpen', () => overlayOpen);
  let stage;
  let fullscreen = null;
  let exitGate = null;
  let exitCalls = 0;
  const fullscreenDescriptor = Object.getOwnPropertyDescriptor(document, 'fullscreenElement');
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fullscreen });
  restore.push(() => fullscreenDescriptor ? Object.defineProperty(document, 'fullscreenElement', fullscreenDescriptor)
    : Reflect.deleteProperty(document, 'fullscreenElement'));
  replace(document, 'exitFullscreen', () => {
    exitCalls++;
    if (!exitGate) return Promise.reject(new Error('Unexpected fullscreen exit'));
    return exitGate.promise;
  });
  const clearToasts = [];
  const notifyExports = {};
  new Function('exports', 't', 'showWarningToast', fallbackHandlerSource)(notifyExports, language.t, (message, durationMs) => {
    const clear = showWarningToast(message, durationMs);
    clearToasts.push(clear);
    return clear;
  });
  const watchedEvents = ['local.screen_started', 'local.screen_stopped', 'native_screen.updated', 'voice.state_updated'];
  const listenerCounts = () => watchedEvents.map(name => appEvents.listeners.get(name)?.size ?? 0).join(',');
  const baselineListeners = listenerCounts();
  const card = (sessionId, shareId) => document.querySelector(`[data-tile-key="${sessionId}:screen:${shareId}"]`);
  const badge = (sessionId, shareId) => card(sessionId, shareId)?.querySelector('.stage-capture-mode-badge');
  const video = (sessionId, shareId) => card(sessionId, shareId)?.querySelector('video');
  const focused = () => [...document.querySelectorAll('.stage-focused-main')].map(element => element.dataset.tileKey);
  const focusKey = shareId => `${local.sessionId}:screen:${shareId}`;
  const verifyBadge = (sessionId, shareId, mode) => {
    const element = badge(sessionId, shareId);
    if (mode === null && sessionId !== local.sessionId) {
      check(element?.hidden && getComputedStyle(element).display === 'none',
        'An unconfirmed native mode must be hidden, not labelled Normal or pending');
      check(!element.hasAttribute('data-capture-mode') && element.textContent === '' && !element.getAttribute('aria-label'),
        'Unknown mode must not retain an old confirmation or provisional diagnostic label');
      return;
    }
    const label = language.t(mode === null ? 'stage.captureModePending'
      : mode === 'game' ? 'stage.captureModeGame' : 'stage.captureModeNormal');
    check(element && (mode === null ? !element.hasAttribute('data-capture-mode') : element.dataset.captureMode === mode)
      && element.textContent === label, `Wrong ${mode ?? 'pending'} badge for ${shareId}`);
    check(!element.hidden, 'A local screen must distinguish pending capture from a confirmed native mode');
    check(element.getAttribute('role') === 'status' && element.getAttribute('aria-live') === 'polite'
      && element.getAttribute('aria-atomic') === 'true', 'Capture mode must be an accessible noninteractive status');
    check(element.getAttribute('aria-label') === language.t('stage.captureModeLabel', { mode: label }),
      'Mode status must expose a localized accessible name');
  };
  const checkBadgeLayout = () => {
    for (const element of document.querySelectorAll('.stage-capture-mode-badge')) {
      if (element.hidden) {
        check(element.getBoundingClientRect().width === 0 && element.getBoundingClientRect().height === 0,
          'An unconfirmed badge must not occupy layout space');
        continue;
      }
      const bounds = element.getBoundingClientRect();
      const parent = element.closest('[data-kind="screen"]').getBoundingClientRect();
      check(bounds.width > 0 && bounds.height > 0 && getComputedStyle(element).visibility === 'visible',
        'Capture mode remains visible in grid, focus and mini layouts');
      check(bounds.left >= parent.left && bounds.right <= parent.right + 1
        && bounds.top >= parent.top && bounds.bottom <= parent.bottom + 1,
      `Capture mode must fit its card: ${JSON.stringify({ viewport: [innerWidth, innerHeight],
        mode: element.dataset.captureMode, badge: bounds.toJSON(), card: parent.toJSON() })}`);
      check(element.scrollWidth <= element.clientWidth + 1, 'Localized mode text must fit without truncation');
    }
    for (const hint of document.querySelectorAll('.stage-focused-main .stage-focus-hint-badge')) {
      const viewers = hint.parentElement.querySelector('.stage-viewers');
      if (!viewers) continue;
      const hintBounds = hint.getBoundingClientRect(), viewerBounds = viewers.getBoundingClientRect();
      check(hintBounds.bottom <= viewerBounds.top || hintBounds.top >= viewerBounds.bottom
        || hintBounds.right <= viewerBounds.left || hintBounds.left >= viewerBounds.right,
      'The focus hint and viewer badge must not overlap');
    }
  };
  const start = () => {
    const stream = new MediaStream();
    streams.set(stream.id, stream);
    captures.set(stream.id, {
      desktopSourceId: `native-window:${stream.id}`,
      source: { shareId: stream.id, instanceId: crypto.randomUUID(), video: profile, audio: false },
    });
    appEvents.emit('local.screen_started', { shareId: stream.id, stream });
    return stream;
  };
  const stop = stream => {
    streams.delete(stream.id);
    captures.delete(stream.id);
    modes.delete(modeKey(local.sessionId, stream.id));
    appEvents.emit('local.screen_stopped', stream.id);
    voice.removeScreenShare(stream.id);
  };
  const clearShares = () => {
    for (const stream of streams.values()) stop(stream);
    voice.setScreenSharing(false);
    appEvents.emit('participants.updated');
    stage?.setFocusedTiles([]);
  };
  const announceParticipants = () => {
    participants.setUsers([local, remote]);
    for (const user of [local, remote]) {
      participants.updateVoiceState({
        userId: user.id, sessionId: user.sessionId, channelId: channel.id,
        isSpeaking: false, isMuted: false, isDeafened: false, isCameraOn: user === remote,
        isScreenSharing: user === remote, screenShareIds: user === remote ? [remoteSource.shareId, 'remote-browser'] : [],
        nativeScreenShares: user === remote ? [remoteSource] : [],
      });
    }
    participants.get(remote.sessionId).remoteScreenStreams.set(remoteSource.shareId, new MediaStream());
  };
  // A third participant joins, changes and leaves while the others keep watching (#490).
  const third = { ...local, id: 'third-user', sessionId: 'third-session', clientId: 'third-client', nickname: 'Third <UI>' };
  const updateThird = (state = {}) => participants.updateVoiceState({
    userId: third.id, sessionId: third.sessionId, channelId: channel.id, isSpeaking: false, isMuted: false,
    isDeafened: false, isCameraOn: false, isScreenSharing: false, screenShareIds: [], nativeScreenShares: [], ...state,
  });
  const stageCards = () => new Map([...document.querySelectorAll('[data-tile-key]')].map(element => [element.dataset.tileKey, element]));
  const stageVideos = () => new Map([...document.querySelectorAll('video')].map(element => [element, element.srcObject]));
  const keepsCards = cards => [...cards].every(([key, element]) => element.isConnected
    && document.querySelector(`[data-tile-key="${CSS.escape(key)}"]`) === element);
  const keepsVideos = videos => [...videos].every(([element, stream]) => element.isConnected && element.srcObject === stream);

  try {
    for (const locale of ['pt-BR', 'en']) {
      language.setLanguage(locale);
      document.body.innerHTML = '<div id="screen-stage-fixture" style="height:100vh;width:100vw;display:flex;flex-direction:column;min-height:0"></div>';
      server.setServerDetails({
        id: 'stage-ui-server', name: 'UI fixture', createdAt: 1, maxUsers: 10, voiceStates: {},
        protocol: { version: 30, minimumVersion: 29, features: ['screen-viewers'] },
        channels: [channel, { ...channel, id: 'other-channel' }], members: [local, remote], knownMembers: [local, remote],
        roles: [], userRoles: [], myPermissions: 2147483647, ownerId: local.id,
      }, local);
      voice.setChannel(channel.id, session.key);
      voice.isCameraOn = false;
      voice.setScreenSharing(false);
      announceParticipants();
      const root = document.getElementById('screen-stage-fixture');
      stage = new VoiceStageView(root);
      stage.setChannel(channel.id);
      await document.fonts.ready;
      await frame();
      verifyBadge(remote.sessionId, remoteSource.shareId, null);
      verifyBadge(remote.sessionId, 'remote-browser', 'normal');
      check(!root.querySelector('[data-kind="camera"] .stage-capture-mode-badge'), 'Camera tiles must not inherit a screen capture mode');
      check(!root.querySelector('.stage-pip-btn'), 'Locked broadcasts and ordinary camera tiles do not expose Picture-in-Picture');
      check(card(remote.sessionId, remoteSource.shareId).querySelector('.stage-viewers'),
        'Allowed non-watchers can see a remote screen audience');
      check(!root.querySelector('[data-kind="camera"] .stage-viewers'), 'Cameras do not acquire screen viewer badges');
      check(!modeCalls.some(([, id]) => id === 'remote-browser'), 'A legacy/browser share must not invent a native confirmation');

      const cameraCanvas = document.createElement('canvas');
      cameraCanvas.width = cameraCanvas.height = 32;
      const watchedCameraStream = cameraCanvas.captureStream(0), cameraTrack = watchedCameraStream.getVideoTracks()[0];
      try {
        rtc.remoteMedia.trackArrived({ peerSessionId: remote.sessionId, kind: 'camera', track: cameraTrack });
        stage.renderParticipants();
        const cameraCard = () => root.querySelector(`[data-tile-key="${remote.sessionId}:camera"]`);
        const playing = cameraCard().querySelector('video');
        const stopCamera = cameraCard().querySelector('.stage-stopwatch-btn');
        check(voice.isWatchingCamera(remote.sessionId) && cameraTrack.enabled && playing.srcObject.getVideoTracks()[0] === cameraTrack,
          'A remote camera starts watched without an opt-in');
        check(stopCamera?.getAttribute('aria-label') === language.t('stage.stopWatching') && !stopCamera.closest('.stage-card-menu'),
          'Each remote camera has the same accessible stop control as a screen, always in sight');
        const gear = cameraCard().querySelector('.stage-card-menu-button');
        gear.click();
        check(gear.getAttribute('aria-label') === language.t('stage.cardOptions') && gear.getAttribute('aria-expanded') === 'true'
          && cameraCard().querySelector('.stage-card-menu').matches(':popover-open') && document.activeElement.closest('.stage-card-menu'),
        'The gear opens the options and moves keyboard focus into them');
        stopCamera.focus();
        check(gear.getAttribute('aria-expanded') === 'false', 'Leaving the options with the keyboard closes them');
        stopCamera.click();
        await settle();
        const watchCamera = cameraCard().querySelector('.stage-watch-btn');
        check(!voice.isWatchingCamera(remote.sessionId) && !cameraTrack.enabled && cameraTrack.readyState === 'live',
          'Stopping the camera disables only the reversible received track');
        check(!playing.isConnected && playing.srcObject === null && cameraCard().querySelector('video').srcObject === null,
          'A stopped camera releases playback and cannot display its last frame');
        check(!stage.getTelemetryTiles().some(tile => tile.key === `${remote.sessionId}:camera`)
          && !cameraCard().querySelector('[data-telemetry-key]'),
          'A stopped camera cannot keep sampling telemetry or retain video diagnostics');
        check(watchCamera?.getAttribute('aria-label') === language.t('stage.watchCamera')
          && document.activeElement === watchCamera && !cameraCard().querySelector('.stage-loading-overlay'),
          'The stopped card offers a localized keyboard-focusable way back, without a false loading spinner');
        check(cameraCard().querySelector('.stage-watch-caption').textContent ===
          language.t('stage.watchCameraCaption', { name: remote.nickname }), 'Camera captions escape the participant name');
        stage.renderParticipants();
        check(cameraCard().querySelector('.stage-watch-btn') === watchCamera, 'Roster redraws keep the stopped camera stopped');
        watchCamera.click();
        await settle();
        const resumedStop = cameraCard().querySelector('.stage-stopwatch-btn');
        check(voice.isWatchingCamera(remote.sessionId) && cameraTrack.enabled
          && cameraCard().querySelector('video').srcObject.getVideoTracks()[0] === cameraTrack,
          'Watching again restores the same camera track');
        check(document.activeElement === resumedStop && focused().includes(`${remote.sessionId}:camera`),
          'Watching focuses that camera and keeps keyboard focus on its new stop control');
        stopCamera.click();
        check(voice.isWatchingCamera(remote.sessionId), 'An unmounted stop button cannot change camera intent');
        check(!voice.isWatchingScreen(remote.sessionId, remoteSource.shareId),
          'Camera watch controls do not subscribe to the participant screen');
        stage.setFocusedTiles([]);
      } finally {
        rtc.remoteMedia.trackEnded(remote.sessionId, 'camera', cameraTrack);
        cameraTrack.stop();
      }

      // Presence must not squeeze the name out of the small, unfocused voice tile.
      {
        stage.setFocusedTiles([`${remote.sessionId}:camera`]);
        const wasMuted = voice.isMuted;
        voice.isMuted = true;
        const mini = root.querySelector(`[data-tile-key="${local.sessionId}:voice"]`);
        for (const tag of ['TRABAIO', 'A'.repeat(12)]) {
          participants.updateUser({ ...local, customStatus: {
            emoji: '💻', tag, text: 'Working', color: '#FF0000', showEmoji: true, showTag: true,
          } });
          stage.renderParticipants();
          await frame();
          const name = mini.querySelector('.stage-badge-name').getBoundingClientRect();
          const avatar = mini.querySelector('.stage-avatar-img').getBoundingClientRect();
          check(name.width >= 24 && name.height > 0, 'A miniature with a custom status must retain a readable name');
          check(!mini.querySelector('.presence-custom, .presence-brb-tag')
            && mini.dataset.tooltip.includes('💻 Working') && mini.dataset.tooltip.includes(tag),
          'A miniature keeps emoji, text and tag in its hover tooltip, not over the picture');
          check(mini.isConnected && avatar.width === 44 && avatar.height === 44,
            'Updating the status keeps the miniature and its original avatar size');
        }
        const { initTooltips } = await import('/core/TooltipService.ts');
        const disposeTooltips = initTooltips();
        try {
          mini.tabIndex = 0;
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
          mini.focus();
          await frame();
          const tooltip = document.querySelector('[role="tooltip"]');
          check(tooltip && !tooltip.hidden && tooltip.textContent.includes('Working')
            && tooltip.textContent.includes('A'.repeat(12)),
          'The shared tooltip exposes the full miniature status on keyboard focus');
        } finally {
          mini.removeAttribute('tabindex');
          disposeTooltips();
        }
        voice.isMuted = wasMuted;
        participants.updateUser(local);
        stage.renderParticipants();
        check(!mini.dataset.tooltip.includes('Working') && !mini.dataset.tooltip.includes('AAAA'),
          'Removing a custom status clears the kept miniature tooltip');
        stage.setFocusedTiles([]);
        stage.renderParticipants();
      }

      // Any number of tiles share the focus, in a grid past two, and the strip beside them fades after a pause.
      {
        const { FocusStripAutoHide } = await import('/views/stage/FocusStripAutoHide.ts');
        const container = root.querySelector('.voice-stage-container');
        const strip = () => root.querySelector('.stage-focused-strip');
        const waitFor = async (condition, message) => {
          for (let tries = 0; tries < 120 && !condition(); tries++) await new Promise(resolve => setTimeout(resolve, 10));
          check(condition(), message);
        };
        const delay = FocusStripAutoHide.HIDE_DELAY_MS;
        FocusStripAutoHide.HIDE_DELAY_MS = 40;
        try {
          const keys = [`${remote.sessionId}:camera`, `${remote.sessionId}:screen:${remoteSource.shareId}`,
            `${remote.sessionId}:screen:remote-browser`];
          stage.setFocusedTiles(keys);
          await frame();
          const stack = root.querySelector('.stage-focused-stack');
          check(focused().join() === keys.join() && stack.classList.contains('stage-focused-stack--grid')
            && Number(stack.style.getPropertyValue('--stage-focus-columns')) > 0,
          'Three focused tiles stay focused together in a grid');
          const panes = [...stack.children].map(pane => pane.getBoundingClientRect());
          check(panes.every(pane => pane.width > 0 && pane.height > 0 && pane.right <= stack.getBoundingClientRect().right + 1
            && pane.bottom <= stack.getBoundingClientRect().bottom + 1), 'Every focused pane fits the focus area');
          check(strip()?.querySelector(`[data-tile-key="${local.sessionId}:voice"]`), 'The remaining tile waits in the strip');
          // A screen waiting in the strip shows only its picture and name, with no controls.
          stage.setFocusedTiles(keys.slice(0, 2));
          await frame();
          const stripScreen = strip().querySelector(`[data-tile-key="${keys[2]}"]`);
          check(stripScreen && !stripScreen.querySelector('.stage-card-controls, .stage-card-menu-button, .stage-stopwatch-btn, .stage-fullscreen-btn'),
            'A screen in the strip carries no controls');
          // A long name gives way before the screen's number and the controls beside it.
          rtc.setRemoteScreenWatching(remote.sessionId, remoteSource.shareId, true);
          participants.updateUser({ ...remote, nickname: 'Remote '.repeat(30).trim() });
          stage.renderParticipants();
          const namedCard = card(remote.sessionId, remoteSource.shareId);
          const badge = namedCard.querySelector('.stage-badges-overlay').getBoundingClientRect();
          const suffix = namedCard.querySelector('.stage-badge-suffix').getBoundingClientRect();
          const bar = namedCard.querySelector('.stage-card-controls').getBoundingClientRect();
          check(suffix.right <= badge.right + 1 && suffix.width > 0 && badge.right <= bar.left
            && namedCard.querySelector('.stage-badge-label').title.endsWith(language.t('stage.screenLabelNumbered', { index: '1' })),
          `A long name is cut short, keeping its screen number and clearing the controls: ${JSON.stringify({ badge, suffix, bar })}`);
          participants.updateUser(remote);
          stage.renderParticipants();
          // Telemetry turns on from any video's options, and stacks below the corner badges instead of covering them.
          settings.screenShareTelemetryPosition = 'top-right';
          const telemetryToggle = namedCard.querySelector('.stage-telemetry-toggle');
          telemetryToggle.checked = true;
          telemetryToggle.dispatchEvent(new Event('change', { bubbles: true }));
          stage.renderParticipants();
          const hint = namedCard.querySelector('.stage-focus-hint-badge');
          const overlay = namedCard.querySelector('.telemetry-overlay');
          check(settings.screenShareTelemetryEnabled && [...root.querySelectorAll('.stage-telemetry-toggle')].every(toggle => toggle.checked)
            && !overlay.classList.contains('is-hidden') && !namedCard.querySelector('.stage-diagnostics-btn').hidden,
          'The options switch turns telemetry on for every video, with its copy action');
          check(overlay.getBoundingClientRect().top >= hint.getBoundingClientRect().bottom
            && overlay.getBoundingClientRect().top >= namedCard.querySelector('.stage-viewers').getBoundingClientRect().bottom,
          'Telemetry in the top-right corner sits below the audience badge and the focus hint');
          check(getComputedStyle(hint).opacity === '0' && getComputedStyle(namedCard.querySelector('.stage-capture-mode-badge')).opacity === '0',
            'Focus mode\'s hint and the capture mode stay out of the picture until the card is hovered or focused');
          telemetryToggle.checked = false;
          telemetryToggle.dispatchEvent(new Event('change', { bubbles: true }));
          check(!settings.screenShareTelemetryEnabled && overlay.classList.contains('is-hidden'), 'The same switch turns telemetry back off');
          rtc.setRemoteScreenWatching(remote.sessionId, remoteSource.shareId, false);
          stage.setFocusedTiles(keys);
          await frame();
          await waitFor(() => container.hasAttribute('data-strip-idle') && strip().getBoundingClientRect().height < 1,
            'The strip gives way to the focused tiles after a pause');
          // Long enough for the strip to come back before it would fade again.
          FocusStripAutoHide.HIDE_DELAY_MS = 60_000;
          document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
          check(!container.hasAttribute('data-strip-idle'), 'Moving the mouse brings the strip back');
          await waitFor(() => strip().getBoundingClientRect().height > 50, 'The strip returns to its size');
          FocusStripAutoHide.HIDE_DELAY_MS = 40;
          stage.setFocusedTiles([]);
          await waitFor(() => !root.querySelector('.stage-focused-strip'), 'Back to the grid');
          await new Promise(resolve => setTimeout(resolve, 80));
          check(!container.hasAttribute('data-strip-idle'), 'The grid has no strip to fade');
        } finally {
          FocusStripAutoHide.HIDE_DELAY_MS = delay;
        }
      }

      // The header spans the stage and keeps the call's state by the room's name, apart from the plain icon buttons.
      {
        const stageBox = root.querySelector('.voice-stage-container').getBoundingClientRect();
        const header = root.querySelector('.voice-stage-container > .content-header');
        const headerBox = header.getBoundingClientRect();
        check([headerBox.left - stageBox.left, headerBox.top - stageBox.top, headerBox.right - stageBox.right]
          .every(gap => Math.abs(gap) <= 1), 'The stage header reaches the edges of the stage');
        const buttons = [...header.querySelectorAll('#stage-btn-layout, #stage-btn-chat')];
        check(buttons.length === 2 && buttons.every(button => getComputedStyle(button).backgroundColor === 'rgba(0, 0, 0, 0)'),
          'The stage header buttons have no box at rest');
        const badges = ['#stage-ping-badge', '#stage-header-mode-badge-wrapper'].map(id => header.querySelector(id));
        check(badges.every(badge => badge?.closest('.channel-title-container')), 'Ping and connection sit beside the room name');
        const title = header.querySelector('.channel-title');
        const nameWidth = title.getBoundingClientRect().width;
        header.style.width = '480px';
        check(nameWidth > 0 && title.getBoundingClientRect().width === nameWidth
          && header.lastElementChild.getBoundingClientRect().right <= header.getBoundingClientRect().right, 'In a narrow stage the connection label shrinks before the room name');
        header.style.width = '';
      }

      // The viewer picks how the focused tiles share the stage, from the header or by hand.
      {
        const cameraKey = `${remote.sessionId}:camera`;
        const screenKey = `${remote.sessionId}:screen:${remoteSource.shareId}`;
        const otherKey = `${remote.sessionId}:screen:remote-browser`;
        const stack = () => root.querySelector('.stage-focused-stack');
        const handle = () => root.querySelector('.stage-layout-handle');
        const box = element => element.getBoundingClientRect();
        const tileBox = key => box(stack().querySelector(`[data-tile-key="${key}"]`));
        const picker = root.querySelector('#stage-btn-layout');
        const menu = root.querySelector('#stage-layout-menu');
        const choice = value => menu.querySelector(`[data-choice="${value}"]`);
        const settled = async () => {
          await frame();
          for (const tile of stack().children) for (const animation of tile.getAnimations()) animation.finish();
          await frame();
        };
        // The parts of the options in sight, leaving out one still folding away.
        const parts = () => [...menu.querySelectorAll(':scope > [data-part]:not([hidden], [data-ui-closing])')]
          .map(part => part.dataset.part).join();
        const isOpen = () => picker.getAttribute('aria-expanded') === 'true';
        const pick = async value => { if (!isOpen()) picker.click(); choice(value).click(); await settled(); };
        const point = (target, type, x, y) => target.dispatchEvent(new PointerEvent(type, { pointerId: 1, isPrimary: true,
          pointerType: 'mouse', button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1,
          clientX: x, clientY: y, bubbles: true, cancelable: true }));
        const drag = async (target, from, to) => {
          const capture = target.setPointerCapture;
          target.setPointerCapture = () => {};
          point(target, 'pointerdown', ...from);
          point(target, 'pointermove', from[0] + (to[0] - from[0]) / 2, from[1] + (to[1] - from[1]) / 2);
          await frame();
          point(target, 'pointermove', ...to);
          await frame();
          point(target, 'pointerup', ...to);
          target.setPointerCapture = capture;
          await settled();
        };
        const centre = rect => [rect.left + rect.width / 2, rect.top + rect.height / 2];

        stage.setFocusedTiles([cameraKey]);
        await frame();
        picker.click();
        check(isOpen() && choice('layout/side').disabled
          && menu.textContent.includes(language.t('stage.layoutNeedsTwo')) && parts() === 'options',
        'With one tile in focus the layouts stay in sight, disabled, saying why');
        const videos = () => [...stack().querySelectorAll('video')];
        stage.setFocusedTiles([cameraKey, screenKey, otherKey]);
        await settled();
        check(!choice('layout/side').disabled && choice('layout/auto').getAttribute('aria-pressed') === 'true'
          && parts() === 'options,hint', 'The open options follow the focused tiles, without what the automatic layout cannot change');
        const mounted = videos().map(element => ({ element, stream: element.srcObject }));

        await pick('layout/side');
        check(tileBox(cameraKey).width > tileBox(screenKey).width * 1.5
          && Math.abs(tileBox(cameraKey).height - box(stack()).height) < 2
          && tileBox(otherKey).top >= tileBox(screenKey).bottom && settings.stageFocusLayout === 'side',
        'The side layout gives the main tile the whole height, with the others stacked beside it');
        check(parts() === 'options,main,hint', 'A layout with a main tile lets the viewer pick it, without the floating corner');
        await pick(`main/${otherKey}`);
        check(focused()[0] === otherKey && tileBox(otherKey).width > tileBox(cameraKey).width * 1.5
          && choice(`main/${otherKey}`).getAttribute('aria-pressed') === 'true', 'Any tile can become the main one');
        const width = tileBox(otherKey).width;
        const grip = centre(box(handle()));
        await drag(handle(), grip, [grip[0] - 80, grip[1]]);
        check(Math.abs(tileBox(otherKey).width - (width - 80)) < 4 && settings.stageFocusMainShare < 0.72,
          `Dragging the divider resizes the main tile: ${width} to ${tileBox(otherKey).width}`);
        handle().dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
        await settled();
        check(settings.stageFocusMainShare === 0.85 && handle().getAttribute('aria-valuenow') === '85',
          'The divider also moves from the keyboard, up to its limit');
        handle().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await settled();
        check(settings.stageFocusMainShare === 0.72, 'A double click puts the divider back');

        await pick('layout/bottom');
        check(tileBox(otherKey).height > tileBox(cameraKey).height * 1.5 && tileBox(cameraKey).top >= tileBox(otherKey).bottom
          && Math.abs(tileBox(cameraKey).top - tileBox(screenKey).top) < 1, 'The bottom layout lines the others up below the main tile');
        choice('layout/columns').focus();
        await pick('layout/columns');
        check(parts() === 'options,hint' && document.activeElement === choice('layout/columns'),
          'An even layout folds the main tile away and keeps the keyboard on the layout picked');
        check(new Set(focused().map(key => Math.round(tileBox(key).width))).size === 1
          && new Set(focused().map(key => Math.round(tileBox(key).top))).size === 1 && !handle(), 'Side by side splits the width evenly');
        await pick('layout/rows');
        check(new Set(focused().map(key => Math.round(tileBox(key).height))).size === 1
          && new Set(focused().map(key => Math.round(tileBox(key).left))).size === 1, 'Stacked splits the height evenly');
        await drag(stack().querySelector(`[data-tile-key="${otherKey}"]`), centre(tileBox(otherKey)), centre(tileBox(cameraKey)));
        check(focused()[0] === cameraKey && focused().length === 3, 'Dropping a tile on another swaps the two, without leaving focus');
        check(mounted.length > 0 && mounted.every(({ element, stream }) => element.isConnected && element.srcObject === stream), 'Rearranging keeps every video mounted');

        // The reason for all this: a camera over the screen, like a stream.
        stage.setFocusedTiles([cameraKey, screenKey]);
        await settled();
        await pick('layout/floating');
        const inside = () => tileBox(cameraKey).left > box(stack()).left && tileBox(cameraKey).right < box(stack()).right
          && tileBox(cameraKey).top > box(stack()).top && tileBox(cameraKey).bottom < box(stack()).bottom;
        check(focused()[0] === screenKey && Math.abs(tileBox(screenKey).width - box(stack()).width) < 2 && inside()
          && tileBox(cameraKey).right > centre(box(stack()))[0] && tileBox(cameraKey).top > centre(box(stack()))[1] - 40,
        'The floating layout puts the screen behind and the camera over its bottom right corner');
        const [x, y] = centre(tileBox(cameraKey));
        check(document.elementFromPoint(x, y)?.closest('[data-tile-key]')?.dataset.tileKey === cameraKey || menu.contains(document.elementFromPoint(x, y)),
          'The floating camera is above the screen');
        check(parts() === 'options,main,corner,hint', 'Only the floating layout offers the corner');
        await pick('corner/top-right');
        check(tileBox(cameraKey).top < centre(box(stack()))[1] && settings.stageFocusFloatCorner === 'top-right', 'The camera goes to the corner picked');
        const area = box(stack());
        await drag(stack().querySelector(`[data-tile-key="${cameraKey}"]`), centre(tileBox(cameraKey)), [area.left + 60, area.bottom - 60]);
        check(settings.stageFocusFloatCorner === 'bottom-left' && inside() && focused().join() === [screenKey, cameraKey].join(),
          'Dropped near another corner, the floating camera settles there');
        const small = tileBox(cameraKey).width;
        const tip = centre(box(handle()));
        await drag(handle(), tip, [tip[0] + 60, tip[1]]);
        check(tileBox(cameraKey).width > small + 20 && settings.stageFocusFloatShare > 0.25 && inside(), 'Its corner resizes the floating camera');

        const promote = key => stack().querySelector(`[data-tile-key="${key}"] .stage-promote-btn`);
        rtc.setRemoteScreenWatching(remote.sessionId, remoteSource.shareId, true);
        stage.renderParticipants();
        check(promote(screenKey).disabled && promote(screenKey).title === language.t('stage.layoutAlreadyMain') && !promote(cameraKey).disabled,
          'The main tile\'s menu keeps the option, saying it is already the main one');
        promote(cameraKey).click();
        await settled();
        check(focused().join() === [cameraKey, screenKey].join(), 'A tile becomes the main one from its own menu');
        stage.setFocusedTiles([cameraKey]);
        await frame();
        check(!stack().dataset.focusLayout && !handle(), 'A tile left alone takes the whole stage');
        stage.setFocusedTiles([cameraKey, screenKey]);
        await settled();
        check(stack().dataset.focusLayout === 'floating' && focused()[0] === screenKey, 'A screen joining a camera goes behind it again');

        check(!isOpen(), 'Pressing the stage closes the options');
        rtc.setRemoteScreenWatching(remote.sessionId, remoteSource.shareId, false);
        settings.stageFocusLayout = 'auto';
        settings.stageFocusFloatCorner = 'bottom-right';
        settings.stageFocusFloatShare = 0.25;
        settings.save();
        check(!stack().dataset.focusLayout && !handle(), 'The automatic layout leaves nothing of the others behind');
        stage.setFocusedTiles([]);
        await frame();
      }

      const first = start();
      check(!card(local.sessionId, first.id) && focused().length === 0,
        'The early start event must wait for the local source to enter the roster');
      voice.addScreenShare(first.id);
      check(focused().join() === focusKey(first.id), 'The newly announced local preview must enter focus exactly once');
      verifyBadge(local.sessionId, first.id, null);
      previewStates.set(first.id, 'paused');
      appEvents.emit('native_screen.updated');
      verifyBadge(local.sessionId, first.id, null);
      sourceWarnings.set(first.id, 'hidden');
      appEvents.emit('native_screen.updated');
      verifyBadge(local.sessionId, first.id, null);
      sourceWarnings.delete(first.id);
      previewStates.delete(first.id);
      appEvents.emit('native_screen.updated');
      check(card(remote.sessionId, remoteSource.shareId).classList.contains('stage-mini-card'), 'Remote status must also render in the mini strip');
      checkBadgeLayout();
      const focusedCard = card(local.sessionId, first.id);
      check(!focusedCard.querySelector('.stage-pip-btn'), 'The broadcaster preview never exposes viewer Picture-in-Picture');
      check(focusedCard.querySelector('.stage-viewers') && !root.querySelector('.stage-mini-card .stage-viewers'),
        'Viewer lists stay on full cards, never on the small cards of the strip');
      const focusedVideo = video(local.sessionId, first.id);
      const mountedVideos = [...root.querySelectorAll('video')].map(element => ({ element, stream: element.srcObject }));
      const previews = root.querySelector('#stage-participants-area');
      const previewNotice = root.querySelector('#stage-overlay-preview-notice');
      for (const [option, open] of [[false, false], [false, true], [true, false], [true, true], [false, true], [true, true], [true, false]]) {
        settings.overlayHideStagePreviews = option;
        overlayOpen = open;
        appEvents.emit('overlay_settings.updated');
        appEvents.emit('overlay.state_changed', open);
        const hidden = option && open;
        check((getComputedStyle(focusedVideo).visibility === 'hidden') === hidden && previews.inert === hidden,
          'Stage previews hide only for an actual open overlay, not an armed automatic overlay.');
        check(previewNotice.hidden !== hidden && previewNotice.textContent === language.t('overlay.stagePreviewsHidden'),
          'The hidden-preview explanation follows the selected language and visibility.');
        check(mountedVideos.every(({ element, stream }) => element.isConnected && element.srcObject === stream),
          'Toggling stage visibility never tears down or rebinds video streams.');
        check(getComputedStyle(root.querySelector('#stage-btn-mic')).visibility === 'visible'
          && !root.querySelector('.stage-call-controls').closest('[inert]'),
          'Call controls remain visible and interactive.');
      }
      settings.overlayHideStagePreviews = false;
      appEvents.emit('overlay_settings.updated');
      const bounds = focusedCard.getBoundingClientRect();
      const scroll = (target, deltaY, ctrlKey = false) => {
        const event = new WheelEvent('wheel', { deltaY, ctrlKey, bubbles: true, cancelable: true,
          clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2 });
        target.dispatchEvent(event);
        return event;
      };
      check(scroll(focusedVideo, -100).defaultPrevented && stage.zoom.transform.scale > 1
        && focusedVideo.style.transform.includes('scale('), 'Ordinary scroll zooms the focused screen without Ctrl');
      scroll(focusedVideo, 100);
      check(stage.zoom.transform.scale === 1 && focusedVideo.style.transform === '', 'Ordinary scroll restores the unzoomed image');
      scroll(focusedVideo, -100, true);
      check(stage.zoom.transform.scale > 1, 'Ctrl+scroll remains compatible');
      scroll(focusedVideo, 100);
      const controls = focusedCard.querySelector('.stage-card-controls');
      check(controls && !scroll(controls, -100).defaultPrevented && stage.zoom.transform.scale === 1,
        'Scrolling focused card controls must not zoom the picture');
      check(scroll(focusedVideo, -100).defaultPrevented && focusedCard.classList.contains('is-zoomed'),
        'The focused screen is zoomed before the focus splits');
      const remoteCameraKey = `${remote.sessionId}:camera`;
      document.querySelector(`[data-tile-key="${remoteCameraKey}"]`).click();
      check(focused().join() === [focusKey(first.id), remoteCameraKey].join()
        && card(local.sessionId, first.id) === focusedCard && video(local.sessionId, first.id) === focusedVideo,
      'Adding a second pane keeps the zoomed screen card');
      check(focusedVideo.style.transform === '' && !focusedCard.classList.contains('is-zoomed')
        && !focusedCard.classList.contains('is-panning') && stage.zoom.transform.scale === 1,
      'Two panes drop the zoom instead of leaving the kept pane cropped without its gestures');
      check(!scroll(focusedVideo, -100).defaultPrevented && focusedVideo.style.transform === '',
        'Two panes have no zoom target');
      document.querySelector(`[data-tile-key="${remoteCameraKey}"]`).click();
      check(focused().join() === focusKey(first.id) && card(local.sessionId, first.id) === focusedCard,
        'Clicking the second pane takes it out of focus, since nothing is zoomed');
      check(scroll(focusedVideo, -100).defaultPrevented && stage.zoom.transform.scale > 1 && focusedCard.classList.contains('is-zoomed'),
        'A single pane zooms again after the split');
      scroll(focusedVideo, 100);
      check(stage.zoom.transform.scale === 1 && focusedVideo.style.transform === '', 'The single pane unzooms again');
      card(local.sessionId, first.id).click();
      check(focused().length === 0, 'The publisher can unfocus the automatic preview');
      const localVideo = video(local.sessionId, first.id);
      const localBadge = badge(local.sessionId, first.id);
      const localStream = localVideo.srcObject;
      const placeholder = card(local.sessionId, first.id).querySelector('.stage-native-thumbnail');
      check(!placeholder.querySelector('img'), 'The local preview placeholder must not show a stale picker snapshot');
      modes.set(modeKey(local.sessionId, first.id), 'game');
      const previewLabels = { paused: 'stage.nativePreviewPaused', waiting: 'stage.nativeThumbnail', unavailable: 'stage.nativePreviewUnavailable' };
      const fadeMs = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--motion-notice-duration')) || 0;
      const live = () => placeholder.hasAttribute('data-live');
      let wasLive = live();
      for (const state of ['paused', 'waiting', 'unavailable', 'paused', 'playing', 'paused', 'playing']) {
        previewStates.set(first.id, state);
        appEvents.emit('native_screen.updated');
        verifyBadge(local.sessionId, first.id, 'game');
        check(video(local.sessionId, first.id) === localVideo && localVideo.srcObject === localStream,
          'Changing the paused preview background must not replace its video or stream');
        check(live() === (state === 'playing'), 'Resuming preview must reveal the live video');
        const fades = placeholder.getAnimations().filter(animation => animation.transitionProperty === 'opacity');
        if (live() !== wasLive) {
          check(fades.length === (fadeMs > 0 ? 1 : 0) && fadeMs <= 200,
            `Starting or stopping the live preview must use one quick fade that reduced motion disables (${state}: ${fades.length} at ${fadeMs}ms)`);
        }
        wasLive = live();
        for (const animation of placeholder.getAnimations()) animation.finish();
        const settled = getComputedStyle(placeholder);
        check(settled.opacity === (state === 'playing' ? '0' : '1')
          && settled.visibility === (state === 'playing' ? 'hidden' : 'visible'),
        'After its fade the standby layer must be fully gone for a live preview and fully opaque otherwise');
        if (state !== 'playing') {
          check(getComputedStyle(placeholder).backgroundColor === 'rgb(0, 0, 0)',
            `A ${state} preview must cover the last presented frame with an opaque black background`);
          check(placeholder.querySelector('span').textContent === language.t(previewLabels[state]),
            `The ${state} preview message must remain visible in the selected language`);
        }
      }
      const warningEl = card(local.sessionId, first.id).querySelector('.stage-source-warning');
      const placeholderLabel = placeholder.querySelector('span');
      check(warningEl && warningEl.hidden && getComputedStyle(warningEl).display === 'none',
        'A normally captured source must not show the frozen-broadcast warning');
      const yellow = 'rgb(240, 178, 50)';
      for (const warning of ['hidden', 'covered']) {
        for (const state of ['paused', 'playing']) {
          sourceWarnings.set(first.id, warning);
          previewStates.set(first.id, state);
          appEvents.emit('native_screen.updated');
          verifyBadge(local.sessionId, first.id, 'game');
          const box = warningEl.querySelector('.stage-source-warning-box');
          const detail = warningEl.querySelector('.stage-source-warning-detail');
          check(!warningEl.hidden && getComputedStyle(warningEl).display !== 'none'
            && warningEl.dataset.sourceWarning === warning
            && warningEl.querySelector('.stage-source-warning-title').textContent === language.t(`stage.sourceWarningTitle.${warning}`)
            && detail.textContent === language.t(`stage.sourceWarning.${warning}`),
          `The publisher's tile must explain why viewers see a frozen picture (${warning}, ${state})`);
          check(getComputedStyle(box).backgroundColor === yellow && getComputedStyle(warningEl).borderTopColor === yellow
            && getComputedStyle(warningEl).borderTopWidth === '3px',
          'The frozen-broadcast warning must be yellow and outline the tile');
          const boxBounds = box.getBoundingClientRect();
          const cardBounds = card(local.sessionId, first.id).getBoundingClientRect();
          check(boxBounds.width > 0 && boxBounds.height > 0 && boxBounds.left >= cardBounds.left && boxBounds.right <= cardBounds.right
            && boxBounds.top >= cardBounds.top && boxBounds.bottom <= cardBounds.bottom,
          'The frozen-broadcast warning must be visible inside the tile');
          check((getComputedStyle(detail).display === 'none') === (warningEl.clientHeight - 16 <= 150),
            'Only tiles too short for the explanation may hide it');
          check(placeholderLabel.hidden && getComputedStyle(placeholderLabel).display === 'none',
            'The preview label must never claim viewers keep receiving normally while the picture is frozen');
          check(card(local.sessionId, first.id).hasAttribute('data-source-hidden') === (warning === 'hidden'),
            'Only a minimized source is marked hidden');
          check(live() === (warning !== 'hidden' && state === 'playing'),
            'A minimized source covers the stale preview while a covered browser keeps its last frame visible');
          if (warning === 'hidden') {
            check(getComputedStyle(placeholder).backgroundColor === 'rgb(0, 0, 0)',
            'A minimized shared window must hide the stale preview behind an opaque background');
          }
          check(video(local.sessionId, first.id) === localVideo && localVideo.srcObject === localStream,
            'Reporting a frozen source must not replace the preview video or stream');
        }
      }
      sourceWarnings.delete(first.id);
      previewStates.set(first.id, 'paused');
      appEvents.emit('native_screen.updated');
      check(warningEl.hidden && !placeholderLabel.hidden
        && placeholderLabel.textContent === language.t('stage.nativePreviewPaused'),
      'Clearing the warning restores the ordinary preview label');
      previewStates.set(first.id, 'playing');
      appEvents.emit('native_screen.updated');
      check(live() && warningEl.hidden && !card(local.sessionId, first.id).hasAttribute('data-source-hidden'),
        'Restoring the shared window must reveal the live preview again');
      modes.set(modeKey(local.sessionId, first.id), 'game');
      previewStates.set(first.id, 'playing');
      for (let i = 0; i < 5; i++) appEvents.emit('native_screen.updated');
      verifyBadge(local.sessionId, first.id, 'game');
      check(video(local.sessionId, first.id) === localVideo && localVideo.srcObject === localStream
        && badge(local.sessionId, first.id) === localBadge, 'Mode updates must preserve the video, stream and badge node identities');
      check(focused().length === 0 && card(local.sessionId, first.id).querySelector('.stage-native-thumbnail').hasAttribute('data-live'),
        'Frames becoming ready must update the placeholder without refocusing the preview');
      modes.set(modeKey(local.sessionId, first.id), 'normal');
      appEvents.emit('native_screen.updated');
      verifyBadge(local.sessionId, first.id, 'normal');
      check(focused().length === 0 && video(local.sessionId, first.id) === localVideo,
        'Game to Normal fallback must neither recreate the video nor override manual unfocus');
      modes.delete(modeKey(local.sessionId, first.id));
      appEvents.emit('native_screen.updated');
      verifyBadge(local.sessionId, first.id, null);
      modes.set(modeKey(local.sessionId, first.id), 'game');
      modes.set(modeKey(remote.sessionId, remoteSource.shareId), 'game');
      card(remote.sessionId, remoteSource.shareId).querySelector('.stage-watch-btn').click();
      verifyBadge(local.sessionId, first.id, 'game');
      verifyBadge(remote.sessionId, remoteSource.shareId, 'game');
      check(card(remote.sessionId, remoteSource.shareId).querySelector('.stage-pip-btn')
        && !document.querySelector('[data-kind="camera"] .stage-pip-btn')
        && !card(local.sessionId, first.id).querySelector('.stage-pip-btn'),
      'Picture-in-Picture is limited to viewers of live screen broadcasts');
      const openPip = window.api.openScreenPictureInPicture;
      window.api.openScreenPictureInPicture = undefined;
      stage.renderParticipants();
      check(!root.querySelector('.stage-pip-btn'), 'Picture-in-Picture stays hidden when Monky cannot open its window');
      window.api.openScreenPictureInPicture = openPip;
      stage.renderParticipants();
      const remoteVideo = video(remote.sessionId, remoteSource.shareId);
      const remoteStream = remoteVideo.srcObject;
      let remoteCard = card(remote.sessionId, remoteSource.shareId);
      let pipButton = remoteCard.querySelector('.stage-pip-btn');
      const gearButton = remoteCard.querySelector('.stage-card-menu-button');
      const gearStyle = getComputedStyle(gearButton);
      const fullscreenButton = remoteCard.querySelector('.stage-fullscreen-btn');
      const fullscreenStyle = getComputedStyle(fullscreenButton);
      check(['width', 'height', 'backgroundColor', 'color', 'borderRadius', 'borderWidth', 'cursor', 'backdropFilter']
        .every(property => gearStyle[property] === fullscreenStyle[property])
        && gearStyle.width === '32px' && gearStyle.height === '32px' && gearStyle.cursor === 'pointer',
      'The options gear matches the size, dark background and clickable cursor of the fullscreen button');
      const visibleControls = [...remoteCard.querySelector('.stage-card-controls').children].filter(child => !child.hidden);
      check(visibleControls.length === 4 && visibleControls[0].matches('.stage-volume-wrapper') && visibleControls[1].matches('.stage-stopwatch-btn')
        && visibleControls[2].matches('.stage-card-menu-wrapper') && visibleControls[3] === fullscreenButton && pipButton.closest('.stage-card-menu')
        && pipButton.querySelector('.stage-card-menu-label').textContent === language.t('stage.pictureInPicture'),
      'A watched screen keeps only the volume, stop watching, the options and fullscreen in sight; Picture-in-Picture sits in the options');
      gearButton.click();
      const menu = pipButton.closest('.stage-card-menu');
      // Where the menu settles, read past its entering motion: the placed edges and the untransformed size.
      const gearBounds = gearButton.getBoundingClientRect();
      const menuLeft = parseFloat(menu.style.left), menuTop = parseFloat(menu.style.top);
      const menuBounds = { left: menuLeft, top: menuTop, right: menuLeft + menu.offsetWidth, bottom: menuTop + menu.offsetHeight };
      check(menu.matches(':popover-open') && (menuBounds.bottom <= gearBounds.top || menuBounds.top >= gearBounds.bottom)
        && (Math.abs(menuBounds.right - gearBounds.right) < 1 || menuBounds.right <= innerWidth - 8)
        && menuBounds.left >= 8 && menuBounds.top >= 8 && getComputedStyle(pipButton).cursor === 'pointer',
      `The options open beside the gear, above it when there is room, and inside the window: ${JSON.stringify({ open: menu.matches(':popover-open'), gear: gearBounds.toJSON(), menu: menuBounds, viewport: [innerWidth, innerHeight] })}`);
      pipButton.click();
      await settle();
      const manualPopup = pipPopups.at(-1);
      const popupVideo = manualPopup?.document.querySelector('video');
      const pipPlaceholder = card(remote.sessionId, remoteSource.shareId)?.querySelector('.stage-pip-placeholder');
      check(pipRequests.at(-1)?.requireInactive === false && manualPopup.name === `monky-screen-pip-${pipRequests.at(-1).requestId}`
        && manualPopup.url === '' && manualPopup.features === 'popup'
        && popupVideo?.srcObject === remoteStream && popupVideo.muted
        && remoteVideo.srcObject === remoteStream && !remoteVideo.paused && remoteVideo.closest('.screen-pip-host')
        && !video(remote.sessionId, remoteSource.shareId)
        && pipPlaceholder?.textContent.includes(language.t('stage.pictureInPictureShowing'))
        && pipPlaceholder.querySelector('.stage-pip-return-btn')?.textContent.includes(language.t('stage.pictureInPictureBringBack')),
      'Manual Picture-in-Picture moves the watched broadcast to its own window, leaving a localized placeholder, without disturbing playback');
      check(getComputedStyle(pipPlaceholder).backgroundColor === 'rgb(0, 0, 0)'
        && getComputedStyle(pipPlaceholder.querySelector('.stage-pip-return-btn')).cursor === 'pointer',
      'The Picture-in-Picture placeholder is a black tile with a clickable bring-back button');
      manualPopup.document.querySelector('[data-action="close"]').click();
      remoteCard = card(remote.sessionId, remoteSource.shareId);
      pipButton = remoteCard.querySelector('.stage-pip-btn');
      check(manualPopup.closed && popupVideo.srcObject === null && video(remote.sessionId, remoteSource.shareId) === remoteVideo
        && remoteVideo.srcObject === remoteStream && !remoteVideo.paused && !remoteCard.querySelector('.stage-pip-placeholder')
        && !document.querySelector('.screen-pip-host') && pipButton && !pipButton.disabled,
      'Closing the Picture-in-Picture window returns the same live broadcast to the stage');
      rejectPip = true;
      pipButton.click();
      await settle();
      const pipFailure = document.querySelector('.chat-copy-toast--danger:not([data-ui-closing])');
      check(pipFailure?.getAttribute('role') === 'alert' && pipFailure.textContent.includes(language.t('stage.pictureInPictureErrorMessage'))
        && !document.querySelector('.dialog-card'),
        'A rejected Picture-in-Picture request reports a localized error in the alert toast, like the automatic one, instead of failing silently');
      pipFailure.querySelector('.chat-copy-toast-close').click();
      await new Promise(resolve => setTimeout(resolve, 400));
      rejectPip = false;
      fullscreen = remoteCard;
      for (const muted of [true, false, true, false]) {
        const state = participants.get(remote.sessionId).voiceState;
        participants.updateVoiceState({ ...state, isMuted: muted, isDeafened: muted, isSpeaking: !muted });
        appEvents.emit('participants.updated');
        voice.setMuted(muted);
        stage.renderParticipants();
        check(video(remote.sessionId, remoteSource.shareId) === remoteVideo && remoteVideo.srcObject === remoteStream,
          'Microphone/deafen metadata must not recreate or reattach a playing screen video');
        check(card(remote.sessionId, remoteSource.shareId) === remoteCard && remoteCard.isConnected
          && document.fullscreenElement === remoteCard, 'Audio metadata must preserve the fullscreen card');
        check(remoteCard.querySelector('.stage-badges-overlay').textContent.includes('mic_off') === muted,
          'Remote mute indicators must update without replacing the video');
      }
      for (const audio of [true, false]) {
        const state = participants.get(remote.sessionId).voiceState;
        participants.updateVoiceState({ ...state, nativeScreenShares: state.nativeScreenShares
          .map(source => source.shareId === remoteSource.shareId ? { ...source, audio } : source) });
        appEvents.emit('participants.updated');
        stage.renderParticipants();
        const badge = remoteCard.querySelector('.stage-screen-audio-badge');
        check(card(remote.sessionId, remoteSource.shareId) === remoteCard && video(remote.sessionId, remoteSource.shareId) === remoteVideo
          && !!badge === audio && (!audio || (badge.textContent.includes(language.t('screenShare.withAudio'))
            && badge.title === language.t('stage.screenAudioBadgeTitle'))),
        'The screen carrying the sound is marked on its card, in place, without replacing the video');
      }
      const keepsFullscreen = () => card(remote.sessionId, remoteSource.shareId) === remoteCard && remoteCard.isConnected
        && document.fullscreenElement === remoteCard && video(remote.sessionId, remoteSource.shareId) === remoteVideo
        && remoteVideo.srcObject === remoteStream;
      const viewersButton = remoteCard.querySelector('.stage-viewers-button');
      const requestsBeforeRoster = viewerRequests;
      const volume = remoteCard.querySelector('.stage-screen-volume-slider');
      let cardsBefore = stageCards(), videosBefore = stageVideos();
      volume.value = '150';
      volume.dispatchEvent(new Event('input', { bubbles: true }));
      appEvents.emit('participants.updated');
      stage.renderParticipants();
      check(settings.getScreenAudioVolume(remote.sessionId, remote.clientId) === 150 && volume.isConnected && volume.value === '150'
        && keepsFullscreen() && keepsCards(cardsBefore) && keepsVideos(videosBefore),
      'Adjusting a screen volume and a later roster update must keep the watched card, its video and fullscreen');
      settings.screenShareTelemetryPosition = 'bottom-right';
      stage.renderParticipants();
      check(keepsFullscreen() && keepsCards(cardsBefore)
        && remoteCard.querySelector('.telemetry-overlay').classList.contains('position-bottom-right'),
      'Moving the telemetry overlay updates it in place, without rebuilding cards');
      settings.screenShareTelemetryPosition = 'top-left';
      participants.addUser(third);
      updateThird();
      stage.renderParticipants();
      check(document.querySelector('[data-tile-key="third-session:voice"]')?.closest('.stage-focused-strip')
        && keepsFullscreen() && keepsCards(cardsBefore) && keepsVideos(videosBefore),
      'A participant joining adds only their card; every other card, video and the fullscreen stay');
      cardsBefore = stageCards();
      updateThird({ isCameraOn: true });
      stage.renderParticipants();
      check(!document.querySelector('[data-tile-key="third-session:voice"]')
        && document.querySelector('[data-tile-key="third-session:camera"] video')
        && keepsFullscreen() && keepsVideos(videosBefore)
        && keepsCards([...cardsBefore].filter(([key]) => !key.startsWith('third-session:'))),
      'A camera turning on replaces only that participant card');
      cardsBefore = stageCards();
      videosBefore = stageVideos();
      for (const [sessionId, reconnecting] of [[third.sessionId, true], [remote.sessionId, true], [third.sessionId, false], [remote.sessionId, false]]) {
        participants.setReconnecting(sessionId, reconnecting);
        stage.renderParticipants();
        const notices = [...document.querySelectorAll(`[data-session-id="${sessionId}"][data-tile-key] > .stage-reconnecting-overlay:not([data-ui-closing])`)];
        const expected = reconnecting ? document.querySelectorAll(`[data-session-id="${sessionId}"][data-tile-key]`).length : 0;
        check(notices.length === expected && keepsFullscreen() && keepsCards(cardsBefore) && keepsVideos(videosBefore),
        `Reconnecting shows or hides the notice on that participant cards without rebuilding any card or leaving fullscreen: ${JSON.stringify({
          sessionId, reconnecting, notices: notices.length, expected, fullscreen: keepsFullscreen(),
          cards: [...cardsBefore].filter(([key, element]) => !keepsCards([[key, element]])).map(([key]) => key),
          videos: [...videosBefore].filter(([element, stream]) => !keepsVideos([[element, stream]])).map(([element]) => element.id) })}`);
      }
      participants.removeUser(third.sessionId);
      stage.renderParticipants();
      const othersBefore = [...cardsBefore].filter(([key]) => !key.startsWith('third-session:'));
      check(!document.querySelector('[data-tile-key^="third-session:"]') && keepsFullscreen() && keepsCards(othersBefore)
        && keepsVideos([...videosBefore].filter(([element]) => !element.closest('[data-tile-key^="third-session:"]'))),
      'A participant leaving removes only their card');
      check(remoteCard.querySelector('.stage-viewers-button') === viewersButton && viewerRequests === requestsBeforeRoster,
        'Roster changes keep the viewer badges instead of recreating them and querying the audience again');
      volume.value = '100';
      volume.dispatchEvent(new Event('input', { bubbles: true }));
      fullscreen = null;
      for (const receiver of ['native', 'chromium']) {
        watchState = { state: 'unavailable', reason: 'connection-failed', receiver };
        appEvents.emit('native_screen.updated');
        const error = card(remote.sessionId, remoteSource.shareId).querySelector('.stage-native-error:not([data-ui-closing])');
        check(error?.textContent.includes(language.t('screenShare.nativeFailure.connection-failed')),
          'Receiver failures must remain visible in the selected language.');
        check(error.textContent.includes(language.t('screenShare.nativeReceiverSettingsHint')) === (receiver === 'native'),
          'Only native receiver errors suggest manually choosing Chromium in settings.');
        watchState = null;
        appEvents.emit('native_screen.updated');
        check(!card(remote.sessionId, remoteSource.shareId).querySelector('.stage-native-error:not([data-ui-closing])'),
          'A cleared failure must remove the obsolete receiver hint.');
      }
      watchState = { state: 'unavailable', reason: 'unsupported', receiver: 'chromium' };
      appEvents.emit('native_screen.updated');
      const unsupported = card(remote.sessionId, remoteSource.shareId).querySelector('.stage-native-error:not([data-ui-closing])');
      check(unsupported?.textContent.includes(language.t('screenShare.chromiumReceiverSettingsHint')),
        'Chromium codec rejections must point the viewer at the native receiver, not only the publisher.');
      check(!unsupported.textContent.includes(language.t('screenShare.nativeReceiverSettingsHint')),
        'The Chromium hint must not also suggest switching to Chromium.');
      watchState = null;
      appEvents.emit('native_screen.updated');
      card(remote.sessionId, remoteSource.shareId).querySelector('.stage-quality-button').click();
      const qualityChoice = card(remote.sessionId, remoteSource.shareId).querySelector('[data-screen-quality="480p30"]');
      qualityChoice.click();
      const qualityValue = card(remote.sessionId, remoteSource.shareId).querySelector('.stage-card-menu-value');
      check(qualityValue.textContent === language.t('stage.screenQualityTitle', { height: 480, fps: 30 })
        && qualityChoice.getAttribute('aria-pressed') === 'true'
        && getComputedStyle(qualityChoice.querySelector('.stage-card-submenu-detail')).whiteSpace === 'nowrap',
      `The quality row names the chosen option, each on one compact line: ${qualityValue.textContent}`);
      modes.set(modeKey(remote.sessionId, remoteSource.shareId), 'normal');
      appEvents.emit('native_screen.updated');
      check(voice.getScreenQuality(remote.sessionId, remoteSource.shareId) === '480p30', 'Exercise the real viewer quality control');
      verifyBadge(remote.sessionId, remoteSource.shareId, 'normal');
      verifyBadge(local.sessionId, first.id, 'game');
      check(video(remote.sessionId, remoteSource.shareId) === remoteVideo && remoteVideo.srcObject === remoteStream,
        'A different confirmed receiver pipeline mode must not replace its video element');
      checkBadgeLayout();
      const overlay = card(remote.sessionId, remoteSource.shareId).querySelector('.telemetry-overlay');
      overlay.classList.remove('is-hidden');
      check(overlay.getBoundingClientRect().top >= badge(remote.sessionId, remoteSource.shareId).getBoundingClientRect().bottom,
        'Top-left telemetry must not cover the mode badge');
      overlay.classList.add('is-hidden');
      const callsBeforeNavigation = screenWatchCalls.length;
      stage.destroy();
      root.replaceChildren();
      check(voice.isWatchingScreen(remote.sessionId, remoteSource.shareId)
        && screenWatchCalls.length === callsBeforeNavigation && listenerCounts() === baselineListeners,
      'Leaving the stage preserves watching without adding subscriptions or listeners');

      const noticeHost = document.createElement('div');
      noticeHost.innerHTML = '<div id="screenshare-notice-slot"></div>';
      // The user bar under the channel list is about this wide.
      noticeHost.style.width = '280px';
      document.body.append(noticeHost);
      const mainView = new MainView(noticeHost);
      mainView.activeContentView = 'chat';
      mainView.updateScreenShareNotice();
      const notice = noticeHost.querySelector('#screenshare-viewer-stop-btn')?.closest('.screenshare-notice');
      check(notice?.querySelector('.screenshare-notice-text')?.textContent
        === (locale === 'pt-BR' ? 'Você está assistindo' : 'You are watching')
        && noticeHost.querySelector('#screenshare-viewer-stop-btn')?.textContent
        === (locale === 'pt-BR' ? 'Parar de assistir' : 'Stop watching'),
      'Navigating away shows the localized viewer status and stop affordance');
      const backToStage = noticeHost.querySelector('#screenshare-viewer-stage-btn');
      const stopFromNotice = noticeHost.querySelector('#screenshare-viewer-stop-btn');
      const noticeText = notice.querySelector('.screenshare-notice-text').getBoundingClientRect();
      const backBounds = backToStage?.getBoundingClientRect();
      const stopBounds = stopFromNotice.getBoundingClientRect();
      const noticeBounds = notice.getBoundingClientRect();
      check(backToStage?.textContent === (locale === 'pt-BR' ? 'Voltar ao palco' : 'Back to stage')
        && backToStage.closest('.screenshare-notice') === notice && backToStage.type === 'button'
        && Math.abs(backBounds.top - stopBounds.top) < 1 && backBounds.top >= noticeText.bottom
        && backBounds.left >= noticeBounds.left && stopBounds.right <= noticeBounds.right
        && [backToStage, stopFromNotice].every(button => button.scrollWidth <= button.clientWidth),
      'The watching notice offers a localized way back to the stage, both actions fully visible on their own row');
      const stageOpens = [];
      mainView.openVoiceStage = (...args) => stageOpens.push(args);
      backToStage.click();
      delete mainView.openVoiceStage;
      check(stageOpens.length === 1 && stageOpens[0].length === 0 && voice.isWatchingScreen(remote.sessionId, remoteSource.shareId),
        'Back to stage opens the call stage and keeps watching');

      stage = new VoiceStageView(root);
      stage.setChannel(channel.id);
      check(voice.isWatchingScreen(remote.sessionId, remoteSource.shareId)
        && !card(remote.sessionId, remoteSource.shareId).querySelector('.screen-locked')
        && screenWatchCalls.length === callsBeforeNavigation,
      'Re-entering the stage restores the viewer state without a duplicate subscription');
      stage.destroy();
      root.replaceChildren();
      noticeHost.querySelector('#screenshare-viewer-stop-btn').click();
      check(!voice.isWatchingScreen(remote.sessionId, remoteSource.shareId)
        && participants.get(remote.sessionId).voiceState.isScreenSharing
        && screenWatchCalls.at(-1)?.watching === false,
      'Stopping from the status affordance ends only the viewer subscription');
      noticeHost.remove();

      stage = new VoiceStageView(root);
      stage.setChannel(channel.id);
      check(card(remote.sessionId, remoteSource.shareId).querySelector('.screen-locked'),
        'Returning after stopping keeps the publisher live behind the viewer gate');
      verifyBadge(remote.sessionId, remoteSource.shareId, null);
      // The first watch renders the tile before the track arrives; the router
      // then attaches the stream straight to the tile video, bypassing the stage.
      card(remote.sessionId, 'remote-browser').querySelector('.stage-watch-btn').click();
      await settle();
      await frame();
      const lateVideo = video(remote.sessionId, 'remote-browser');
      const lateOverlay = card(remote.sessionId, 'remote-browser').querySelector('.stage-loading-overlay');
      check(lateVideo && !lateVideo.srcObject && lateOverlay?.isConnected,
        'Watching a screen whose track has not arrived shows the loading overlay');
      const lateCanvas = document.createElement('canvas');
      lateCanvas.width = lateCanvas.height = 16;
      const paintLate = setInterval(() => lateCanvas.getContext('2d').fillRect(0, 0, 16, 16), 20);
      const lateStream = lateCanvas.captureStream(30);
      lateVideo.muted = true;
      lateVideo.srcObject = lateStream;
      void lateVideo.play().catch(() => {});
      const lateReady = await Promise.race([
        new Promise(resolve => lateVideo.readyState >= 2 ? resolve(true)
          : lateVideo.addEventListener('loadeddata', () => resolve(true), { once: true })),
        new Promise(resolve => setTimeout(() => resolve(false), 5000)),
      ]);
      await settle();
      clearInterval(paintLate);
      check(lateReady, 'The late screen stream must render in the smoke');
      check(!lateOverlay.isConnected || lateOverlay.hasAttribute('data-ui-closing'),
        'A screen track arriving after the first watch must clear the loading overlay');
      lateStream.getTracks().forEach(track => track.stop());
      rtc.setRemoteScreenWatching(remote.sessionId, 'remote-browser', false);

      const camera = document.querySelector(`[data-tile-key="${remote.sessionId}:camera"] video`);
      const cameraStream = new MediaStream();
      participants.get(remote.sessionId).remoteStream = cameraStream;
      stage.renderParticipants();
      // A camera moving to a new track (a new SFU consumer, a rebuilt peer link) keeps its card
      // and element, which shows the new stream instead of the previous one (R-VOICE-5).
      check(document.querySelector(`[data-tile-key="${remote.sessionId}:camera"] video`) === camera
        && camera.srcObject === cameraStream, 'A real camera stream replacement must still retire the previous attachment, in place');
      participants.get(remote.sessionId).remoteStream = undefined;
      stage.renderParticipants();
      check(document.querySelector(`[data-tile-key="${remote.sessionId}:camera"] video`).srcObject === null,
        'Removing a camera stream must not retain its obsolete media');
      stage.setFocusedTiles([]);
      check(document.querySelector('#stage-grid') && focused().length === 0, 'The grid roster checks start without focus');
      const gridCards = stageCards(), gridVideos = stageVideos();
      participants.addUser(third);
      updateThird({ isCameraOn: true });
      stage.renderParticipants();
      check(document.querySelector('#stage-grid > [data-tile-key="third-session:camera"]')
        && keepsCards(gridCards) && keepsVideos(gridVideos),
      'In the grid, a participant joining with a camera keeps every other card and video');
      participants.removeUser(third.sessionId);
      stage.renderParticipants();
      check(!document.querySelector('[data-tile-key^="third-session:"]') && keepsCards(gridCards) && keepsVideos(gridVideos),
        'In the grid, a participant leaving keeps every other card and video');

      // A peer announcing one share twice must still get one card that stays put, without
      // extra viewer badges polling the server behind the scenes.
      const nativeKey = `${remote.sessionId}:screen:${remoteSource.shareId}`;
      const nativeCards = () => document.querySelectorAll(`[data-tile-key="${CSS.escape(nativeKey)}"]`).length;
      const remoteState = participants.get(remote.sessionId).voiceState;
      const nativeStream = participants.get(remote.sessionId).remoteScreenStreams.get(remoteSource.shareId);
      rtc.setRemoteScreenWatching(remote.sessionId, remoteSource.shareId, true);
      stage.renderParticipants();
      const watchedCard = card(remote.sessionId, remoteSource.shareId);
      check(watchedCard.querySelector('video').srcObject === nativeStream, 'The watched screen shows its stream');
      const requestsBeforeRepeat = viewerRequests;
      participants.updateVoiceState({ ...remoteState,
        screenShareIds: [remoteSource.shareId, remoteSource.shareId, 'remote-browser'] });
      for (let render = 0; render < 3; render++) stage.renderParticipants();
      check(nativeCards() === 1 && card(remote.sessionId, remoteSource.shareId) === watchedCard
        && watchedCard.querySelector('video').srcObject === nativeStream && viewerRequests === requestsBeforeRepeat,
      'A share announced twice keeps its single card and viewer badge');
      check(card(remote.sessionId, 'remote-browser').querySelector('.stage-badges-overlay').textContent
        .includes(language.t('stage.screenLabelNumbered', { index: '2' })), 'Numbering the screens ignores the repeat');
      const shareIdsOf = stage.getShareIds;
      // Two tiles with one key, whatever produced them, must not leave a second card behind, even
      // when a new stream rebuilds that card.
      stage.getShareIds = (participant, isLocal) => participant.user.sessionId === remote.sessionId
        ? ['remote-browser', remoteSource.shareId, remoteSource.shareId] : shareIdsOf.call(stage, participant, isLocal);
      const replacedStream = new MediaStream();
      participants.get(remote.sessionId).remoteScreenStreams.set(remoteSource.shareId, replacedStream);
      stage.renderParticipants();
      const repeatedCard = card(remote.sessionId, remoteSource.shareId);
      const requestsAfterRepeat = viewerRequests;
      check(nativeCards() === 1 && repeatedCard !== watchedCard && repeatedCard.querySelector('video').srcObject === replacedStream,
        `A key repeated within a render places a single card: ${JSON.stringify({ cards: nativeCards(),
          rebuilt: repeatedCard !== watchedCard, stream: repeatedCard?.querySelector('video')?.srcObject === replacedStream })}`);
      for (let render = 0; render < 3; render++) stage.renderParticipants();
      check(nativeCards() === 1 && card(remote.sessionId, remoteSource.shareId) === repeatedCard
        && repeatedCard.querySelector('video').srcObject === replacedStream && viewerRequests === requestsAfterRepeat,
      'A repeated key neither rebuilds the card on every render nor leaks the viewer badges of discarded cards');
      delete stage.getShareIds;
      participants.get(remote.sessionId).remoteScreenStreams.set(remoteSource.shareId, nativeStream);
      participants.updateVoiceState(remoteState);
      rtc.setRemoteScreenWatching(remote.sessionId, remoteSource.shareId, false);
      stage.renderParticipants();
      check(nativeCards() === 1 && card(remote.sessionId, remoteSource.shareId).querySelector('.screen-locked'),
        'Stopping the watch returns the share to its single locked card');

      notifyExports.notify({ shareId: '<img src=x onerror=bad()>' });
      const toast = document.querySelector('.chat-copy-toast');
      check(toast?.getAttribute('role') === 'status' && toast.getAttribute('aria-atomic') === 'true',
        'The actual fallback callback must announce the nonterminal warning without opening a modal');
      check(toast.querySelector('.chat-copy-toast-label').textContent === language.t('screenShare.gameFallback')
        && toast.querySelector('.material-symbols-outlined').textContent === 'warning',
      'Fallback announces a same-window attempt, not successful recovery');
      const warningColor = document.createElement('span');
      warningColor.style.color = 'var(--warning)';
      warningColor.style.borderColor = 'var(--border-color)';
      document.body.appendChild(warningColor);
      check(toast.classList.contains('chat-copy-toast--warning')
        && getComputedStyle(toast.querySelector('.material-symbols-outlined')).color === getComputedStyle(warningColor).color
        && getComputedStyle(toast).borderTopColor !== getComputedStyle(warningColor).borderTopColor,
      'Fallback uses the theme warning icon and tinted border, not success styling');
      warningColor.remove();
      check(!document.querySelector('.dialog-card') && !toast.querySelector('img'), 'Fallback must not show a terminal modal or interpolate opaque source metadata');
      const toastBounds = toast.getBoundingClientRect();
      check(toastBounds.left >= 0 && toastBounds.right <= innerWidth + 1, 'The localized notice must fit the small viewport');
      notifyExports.notify({ shareId: first.id });
      check(document.querySelectorAll('.chat-copy-toast').length === 1, 'The shared toast helper must not stack duplicate notices');
      for (const clear of clearToasts.splice(0)) clear();

      clearShares();
      const a = start(), b = start();
      voice.addScreenShare(a.id);
      voice.addScreenShare(b.id);
      check(focused().join() === [focusKey(a.id), focusKey(b.id)].join(), 'Two early start intents must focus both sources, not lose the second intent');
      card(local.sessionId, a.id).click();
      appEvents.emit('local.screen_started', { shareId: a.id, stream: a });
      appEvents.emit('native_screen.updated');
      appEvents.emit('participants.updated');
      check(focused().join() === focusKey(b.id), 'Duplicate starts and roster/native updates must not rearm a consumed intent');
      const ownCards = [card(local.sessionId, a.id), card(local.sessionId, b.id)];
      for (const [owner, other] of [[a, b], [b, a]]) {
        voice.removeScreenAudioShare(other.id);
        voice.addScreenAudioShare(owner.id);
        const marked = [a, b].filter(share => card(local.sessionId, share.id)?.querySelector('.stage-screen-audio-badge'));
        check(marked.length === 1 && marked[0] === owner && card(local.sessionId, a.id) === ownCards[0]
          && card(local.sessionId, b.id) === ownCards[1], 'Only my share carrying the sound is marked, and moving it keeps both cards');
      }
      voice.removeScreenAudioShare(b.id);
      const cancelled = start();
      stop(cancelled);
      voice.addScreenShare(cancelled.id);
      appEvents.emit('participants.updated');
      check(focused().join() === focusKey(b.id), 'A stopped source cannot acquire focus through a late roster update');
      voice.removeScreenShare(cancelled.id);
      const declined = start();
      card(local.sessionId, b.id).click();
      voice.addScreenShare(declined.id);
      appEvents.emit('participants.updated');
      check(focused().length === 0, 'A deliberate focus change must cancel a still-pending automatic intent');
      clearShares();

      participants.removeUser(local.sessionId);
      appEvents.emit('participants.updated');
      check(!participants.get(local.sessionId), 'The delayed-roster fixture must actually remove the local participant');
      const delayed = start();
      voice.addScreenShare(delayed.id);
      check(focused().length === 0, 'A valid share ID alone cannot focus a participant that has not appeared yet');
      announceParticipants();
      appEvents.emit('participants.updated');
      check(focused().join() === focusKey(delayed.id), 'The pending start must complete when its actual participant tile arrives');
      stage.destroy();
      check(listenerCounts() === baselineListeners, 'Destroy must remove the new start/stop/update listeners');
      stage = new VoiceStageView(root);
      stage.setChannel(channel.id);
      appEvents.emit('local.screen_started', { shareId: delayed.id, stream: delayed });
      appEvents.emit('native_screen.updated');
      check(focused().length === 0, 'Remounting or replaying an existing share must not refocus it');
      clearShares();

      const fullscreenA = start();
      voice.addScreenShare(fullscreenA.id);
      const beforeFullscreen = video(local.sessionId, fullscreenA.id);
      const beforeFullscreenStream = beforeFullscreen.srcObject;
      fullscreen = card(local.sessionId, fullscreenA.id);
      exitGate = deferred();
      const beforeExits = exitCalls;
      const fullscreenB = start();
      voice.addScreenShare(fullscreenB.id);
      await settle();
      check(exitCalls === beforeExits + 1 && focused().join() === focusKey(fullscreenA.id),
        'Adding a second focused preview must wait for native fullscreen exit even when the old key is retained');
      check(video(local.sessionId, fullscreenA.id) === beforeFullscreen && beforeFullscreen.srcObject === beforeFullscreenStream,
        'Fullscreen exit must retain the live video until its promise resolves');
      fullscreen = null;
      exitGate.resolve();
      await settle();
      check(focused().join() === [focusKey(fullscreenA.id), focusKey(fullscreenB.id)].join(),
        'Successful fullscreen exit commits both focused previews');

      fullscreen = card(local.sessionId, fullscreenA.id);
      exitGate = deferred();
      const cancelledFullscreen = start();
      voice.addScreenShare(cancelledFullscreen.id);
      await settle();
      stop(cancelledFullscreen);
      fullscreen = null;
      exitGate.resolve();
      await settle();
      check(!focused().includes(focusKey(cancelledFullscreen.id)), 'Stopping a source during fullscreen exit cancels its pending focus commit');
      appEvents.emit('participants.updated');

      fullscreen = card(local.sessionId, fullscreenA.id);
      exitGate = deferred();
      const staleFullscreen = start();
      voice.addScreenShare(staleFullscreen.id);
      await settle();
      stage.setFocusedTiles([]);
      fullscreen = null;
      exitGate.resolve();
      await settle();
      check(focused().length === 0, 'A later manual unfocus wins over an in-flight automatic fullscreen transition');
      clearShares();

      const protectedVideo = start();
      voice.addScreenShare(protectedVideo.id);
      fullscreen = card(local.sessionId, protectedVideo.id);
      const protectedElement = video(local.sessionId, protectedVideo.id);
      exitGate = deferred();
      const deniedFullscreen = start();
      voice.addScreenShare(deniedFullscreen.id);
      await settle();
      exitGate.reject(new Error('Expected device-free fullscreen refusal'));
      await settle();
      check(document.querySelector('.stage-focus-error[role="alert"]')?.textContent === language.t('stage.fullscreenExitError'),
        'A refused fullscreen exit must report the localized error');
      check(video(local.sessionId, protectedVideo.id) === protectedElement
        && focused().join() === focusKey(protectedVideo.id), 'Refused fullscreen exit must preserve the current preview and layout');
      check(stage.pendingScreenFocus.size === 0, 'A failed automatic focus attempt must not remain armed');
      fullscreen = null;
      document.dispatchEvent(new Event('fullscreenchange'));
      appEvents.emit('voice.state_updated');
      appEvents.emit('native_screen.updated');
      appEvents.emit('participants.updated');
      check(focused().join() === focusKey(protectedVideo.id),
        'Later updates must not retry a previously refused automatic focus');
      stage.setFocusedTiles([]);
      clearShares();

      const telemetrySource = start();
      voice.addScreenShare(telemetrySource.id);
      const telemetryKey = focusKey(telemetrySource.id);
      const originalDiagnostics = rtc.getScreenVideoDiagnostics;
      const originalTelemetryTrack = stage.telemetry.track;
      let telemetryTime = 0;
      let replacePreview = false;
      rtc.getScreenVideoDiagnostics = async (sessionId, shareId) => {
        if (sessionId !== local.sessionId || shareId !== telemetrySource.id) return null;
        if (replacePreview) {
          const preview = { id: crypto.randomUUID(), readyState: 'live' };
          stage.telemetry.track = tile => tile.key === telemetryKey ? preview
            : originalTelemetryTrack.call(stage.telemetry, tile);
          replacePreview = false;
        }
        telemetryTime += 1500;
        return { backend: 'native', source: captures.get(shareId).source, viewers: 1, endpoints: [{
          pipelineId: 'stable-native-publisher', profile, readErrors: 0, decoders: [], rtp: [{
            id: 'publisher', reports: [
              { id: 'video', type: 'outbound-rtp', kind: 'video', timestamp: telemetryTime,
                bytesSent: telemetryTime * 250, framesEncoded: telemetryTime * .06,
                framesSent: telemetryTime * .06, frameWidth: profile.width, frameHeight: profile.height,
                framesPerSecond: profile.fps, codecId: 'codec' },
              { id: 'codec', type: 'codec', mimeType: 'video/H264' },
            ],
          }],
        }] };
      };
      try {
        settings.screenShareTelemetryEnabled = true;
        stage.telemetry.sync();
        await settle();
        await stage.telemetry.refresh();
        const samplesBeforeRender = stage.telemetry.history.get(telemetryKey)?.length;
        check(samplesBeforeRender >= 2, 'The native sender must collect multiple actual diagnostic samples');
        stage.render();
        await settle();
        check(stage.telemetry.history.get(telemetryKey)?.length > samplesBeforeRender,
          'Repainting the same stage must not reset native sender telemetry to a single sample');
        const sample = stage.telemetry.snapshots.get(telemetryKey)?.streams[0]?.data;
        check(sample?.intervalMs === 1500 && sample.bitrateKbps === 2000,
          'Native RTP deltas must survive a DOM repaint of the unchanged publisher');
        replacePreview = true;
        await stage.telemetry.refresh();
        check(stage.telemetry.history.get(telemetryKey)?.length > samplesBeforeRender + 1,
          'Replacing only the native local preview during an RTP read must not erase sender diagnostics');
        stage.telemetry.track = originalTelemetryTrack;
        for (let i = 0; i < 22; i++) await stage.telemetry.refresh();
        await stage.telemetry.copy(telemetryKey, card(local.sessionId, telemetrySource.id).querySelector('.stage-diagnostics-btn'));
        const report = JSON.parse(copiedTelemetry);
        check(report.history.length === 20 && report.history.every(entry => entry.streams[0].data.bitrateKbps === 2000),
          'Copy must export the bounded 20-sample history with real RTP deltas, not only the last reading');
        const capture = captures.get(telemetrySource.id);
        capture.source = { ...capture.source, instanceId: crypto.randomUUID() };
        await stage.telemetry.refresh();
        check(stage.telemetry.history.get(telemetryKey)?.length === 1,
          'A replaced native source must not inherit the previous source telemetry history');
        stage.setChannel('other-channel');
        check(stage.telemetry.history.size === 0, 'Changing the displayed channel must clear diagnostic history');
        stage.setChannel(channel.id);
      } finally {
        settings.screenShareTelemetryEnabled = false;
        stage.telemetry.sync();
        check(stage.telemetry.history.size === 0, 'Disabling telemetry must discard its diagnostic history');
        stage.telemetry.track = originalTelemetryTrack;
        rtc.getScreenVideoDiagnostics = originalDiagnostics;
        clearShares();
      }

      const oldChannel = start();
      stage.setChannel('other-channel');
      voice.addScreenShare(oldChannel.id);
      stage.setChannel(channel.id);
      check(focused().length === 0 && stage.pendingScreenFocus.size === 0, 'Changing the displayed channel invalidates a pending start');
      clearShares();
      const endedCall = start();
      voice.setChannel(null);
      voice.addScreenShare(endedCall.id);
      appEvents.emit('participants.updated');
      check(focused().length === 0 && stage.pendingScreenFocus.size === 0, 'Leaving the call invalidates a start before any late state arrives');
      clearShares();
      voice.setChannel(channel.id, session.key);
      const destroyed = start();
      stage.destroy();
      voice.addScreenShare(destroyed.id);
      appEvents.emit('native_screen.updated');
      check(stage.pendingScreenFocus.size === 0 && listenerCounts() === baselineListeners, 'Destroy must retire pending intentions and event handlers');
      stage = null;
      for (const stream of [...streams.values()]) stop(stream);
      modes.clear();
      previewStates.clear();
      voice.setScreenSharing(false);
      voice.setChannel(null);
      document.body.replaceChildren();
    }
    check(mediaRequests === 0, 'The stage and toast regression must never request microphone, camera or screen capture');
    return checks;
  } finally {
    fullscreen = null;
    exitGate?.resolve();
    stage?.destroy();
    for (const clear of clearToasts) clear();
    voice.setScreenSharing(false);
    voice.setChannel(null);
    for (const reset of restore.reverse()) reset();
    language.setLanguage(originalLanguage);
    sessionManager.remove(session.key);
    document.body.replaceChildren();
  }
}
