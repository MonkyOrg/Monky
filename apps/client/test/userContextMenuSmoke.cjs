const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const clientRoot = path.resolve(__dirname, '..');

if (require.main === module || process.versions.electron) {
  if (!process.versions.electron) {
    const profile = path.join(clientRoot, 'dist-test', `user-menu-profile-${process.pid}`);
    fs.mkdirSync(profile, { recursive: true });
    const env = { ...process.env, MONKY_USER_MENU_PROFILE: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(require('electron'), [__filename], { cwd: clientRoot, env, stdio: 'inherit' });
    const cleanup = () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    child.once('error', (error) => { console.error(error); cleanup(); process.exitCode = 1; });
    child.once('exit', (code) => { cleanup(); process.exitCode = code ?? 1; });
  } else {
    const { app, BrowserWindow } = require('electron');
    app.setPath('userData', process.env.MONKY_USER_MENU_PROFILE);
    app.on('window-all-closed', () => {});
    let vite;
    let window;
    let timeout;
    const finish = async (code) => {
      clearTimeout(timeout);
      if (window && !window.isDestroyed()) window.destroy();
      if (vite) await vite.close();
      app.exit(code);
    };
    app.whenReady().then(async () => {
      const { createServer } = await import('vite');
      vite = await createServer({
        configFile: path.join(clientRoot, 'vite.config.ts'),
        logLevel: 'error',
        server: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
        plugins: [{
          name: 'user-menu-fixture',
          configureServer(server) {
            server.middlewares.use((request, response, next) => {
              if (request.url !== '/__user_menu__') return next();
              response.setHeader('Content-Type', 'text/html');
              response.end('<!doctype html><html><head><link rel="stylesheet" href="/styles/theme.css"></head><body></body></html>');
            });
          },
        }],
      });
      const httpServer = vite.httpServer;
      if (!httpServer) throw new Error('Missing Vite HTTP server');
      await new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(0, '127.0.0.1', () => { httpServer.removeListener('error', reject); resolve(); });
      });
      const address = httpServer.address();
      if (!address || typeof address === 'string') throw new Error('Missing Vite listener');
      window = new BrowserWindow({
        show: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
      });
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      timeout = setTimeout(() => { console.error('User menu smoke timed out'); void finish(1); }, 45_000);
      await window.loadURL(`http://127.0.0.1:${address.port}/__user_menu__`);
      const checks = await window.webContents.executeJavaScript(`(${runUserContextMenuSmoke.toString()})()`, true);
      console.log(`User context menu smoke: ${checks} checks passed`);
      await finish(0);
    }).catch(async (error) => { console.error(error); await finish(1); });
  }
}

async function runUserContextMenuSmoke() {
  const [{ userContextMenu: menu }, servers, participants, { voiceStore: voice },
    { settingsStore: settings }, { networkClient: network }, { audioProcessor: audio },
    { webRtcManager: rtc }, { soundEffects: sounds }, { appEvents }, language,
    { connectionStore: connection }, { gameShareRequests: shares },
    { gameShareSuggestion: suggestion, GAME_SHARE_SUGGESTION_SLOT: suggestionSlot }, { videoService: video },
    { voiceInvite: invites }, { sessionManager: sessions }] = await Promise.all([
    import('/views/UserContextMenu.ts'), import('/stores/serverStore.ts'),
    import('/core/ParticipantManager.ts'), import('/stores/voiceStore.ts'),
    import('/stores/settingsStore.ts'), import('/core/NetworkClient.ts'),
    import('/core/AudioProcessor.ts'), import('/core/WebRtcManager.ts'),
    import('/core/SoundEffects.ts'), import('/core/EventBus.ts'), import('/i18n/index.ts'),
    import('/stores/connectionStore.ts'), import('/core/GameShareRequests.ts'), import('/core/GameShareSuggestion.ts'),
    import('/core/VideoService.ts'), import('/core/VoiceInvite.ts'), import('/core/SessionManager.ts'),
  ]);
  let checks = 0;
  let lastClose;
  const originalClose = menu.close;
  menu.close = function() {
    if (document.querySelector('.user-context-menu:not([data-ui-closing])')) lastClose = new Error('Menu closed').stack;
    return originalClose.call(this);
  };
  const check = (condition, message) => {
    if (!condition) throw new Error(`${message} (check ${checks}; actions: ${[...document.querySelectorAll('.user-context-menu [data-action]')].map(button => button.dataset.action).join(',')})\n${lastClose}`);
    checks++;
  };
  const delay = () => new Promise(resolve => setTimeout(resolve, 20));
  const find = selector => document.querySelector(`.user-context-menu:not([data-ui-closing]) ${selector}`);
  const button = action => find(`[data-action="${action}"]`);
  const label = action => button(action)?.querySelector('[data-row-label]')?.textContent;
  const click = action => { check(!!button(action), `${action} action exists`); button(action).click(); };
  const currentServer = servers.getActiveServerStore();
  const server = servers.createServerStore();
  const manager = participants.createParticipantManager();
  const user = { id: 'menu-local', sessionId: 'local-session', clientId: 'local-client', nickname: '<b>Local</b>', status: 'ONLINE', joinedAt: 1 };
  const second = { ...user, sessionId: 'second-session' };
  const remote = { ...user, id: 'menu-remote', clientId: 'remote-client', sessionId: 'remote-session', nickname: 'Remote' };
  const offline = { ...remote, id: 'menu-offline', clientId: 'offline-client', sessionId: undefined, nickname: 'Offline', status: 'DISCONNECTED' };
  const state = who => ({
    userId: who.id, sessionId: who.sessionId, channelId: 'room', isMuted: false, isDeafened: false,
    serverMuted: false, serverDeafened: false, isSpeaking: false, isCameraOn: false, isScreenSharing: false,
  });
  const originals = {
    send: network.send, request: network.sendRequest, play: sounds.play, peerVolume: rtc.setPeerVolume,
    save: settings.save, voiceChannel: voice.currentVoiceChannelId, voiceSession: voice.voiceSessionKey,
    muted: voice.isMuted, deafened: voice.isDeafened, serverMuted: voice.serverMuted, serverDeafened: voice.serverDeafened,
    settingsMuted: settings.isMuted, settingsDeafened: settings.isDeafened, clientId: connection.clientId,
    language: language.getLanguage(), volumes: { ...settings.userVolumes },
  };
  const requests = [];
  const sent = [];
  const volumes = [];
  const policies = new Map();
  const policy = id => policies.get(id) ?? { serverMuted: false, serverDeafened: false };
  network.send = (type, payload) => sent.push({ type, payload });
  const request = async (type, payload) => {
    requests.push({ type, payload });
    if (type === 'ADMIN_GET_VOICE_RESTRICTIONS') {
      return { userId: payload.targetUserId, ...policy(payload.targetUserId) };
    }
    if (type === 'ADMIN_MUTE_USER' || type === 'ADMIN_DEAFEN_USER') {
      const updated = { ...policy(payload.targetUserId),
        ...(type === 'ADMIN_MUTE_USER' ? { serverMuted: payload.muted } : { serverDeafened: payload.deafened }) };
      policies.set(payload.targetUserId, updated);
      server.updateVoiceRestrictions(payload.targetUserId, updated);
      return { userId: payload.targetUserId, ...updated };
    }
    if (type === 'ADMIN_SOFT_MUTE_USER') return { outcome: 'applied' };
  };
  network.sendRequest = request;
  const open = async target => { menu.open(30, 30, target); await delay(); };
  sounds.play = () => {};
  settings.save = () => {};
  rtc.setPeerVolume = (sessionId, volume) => volumes.push({ sessionId, volume });
  servers.setActiveServerStore(server);
  participants.setActiveParticipantManager(manager);
  connection.clientId = user.clientId;
  server.setServerDetails({
    id: 'menu-server', name: 'Menu fixture', createdAt: 1, maxUsers: 10, voiceStates: {},
    channels: ['room', 'other-room'].map((id, position) => ({
      id, serverId: 'menu-server', name: id, type: 'VOICE', position, createdAt: 1, isPrivate: false, allowedRoleIds: [],
    })),
    members: [user, second, remote], knownMembers: [user, remote, offline],
    roles: [], userRoles: [], ownerId: 'owner', myPermissions: 0,
  }, user);
  for (const who of [second, user, remote]) { manager.addUser(who); manager.updateVoiceState(state(who)); }
  voice.currentVoiceChannelId = null;
  voice.voiceSessionKey = null;
  voice.isMuted = voice.isDeafened = voice.serverMuted = voice.serverDeafened = false;
  try {
    language.setLanguage('en');
    menu.open(30, 30, user);
    check(!!document.querySelector('.user-context-menu:not([data-ui-closing])'), 'Own menu opens');
    check(find('.context-menu-nickname').textContent === user.nickname && !find('.context-menu-nickname b'), 'Own nickname is escaped');
    check(!find('#ctx-volume-slider') && !find('.context-menu-volume-section') && !find('.btn-ctx-quick'), 'Self has no volume controls');
    check(!find('input[type="checkbox"],input[type="radio"]'), 'No native checkboxes or radio buttons');
    check(!button('server-mute') && !button('toggle-role'), 'Permission-gated actions absent without permission');
    check(label('self-mute') === 'Mute microphone', 'Initial manual microphone label');
    click('self-mute');
    check(voice.isMuted && settings.isMuted && button('self-mute').getAttribute('aria-pressed') === 'true', 'Pre-call mute preference persists and updates menu');
    check(sent.length === 0, 'Pre-call preferences do not send voice traffic');
    click('self-mute');
    click('self-deafen');
    check(voice.isDeafened && voice.isMuted && settings.isDeafened, 'Deafening also manually mutes');
    click('self-deafen');
    check(!voice.isMuted && !voice.isDeafened, 'Undeafen restores earlier microphone preference');
    voice.setMuted(true);
    check(label('self-mute') === 'Unmute microphone', 'External mute updates open menu');
    language.setLanguage('pt-BR');
    check(label('self-mute') === language.t('stage.unmuteMic'), 'Open self buttons follow language');
    voice.setServerMuted(true);
    server.updateVoiceRestrictions(user.id, voice);
    click('self-mute');
    check(!voice.isMuted && voice.getEffectiveMuted() && voice.serverMuted && audio.isMuted, 'Manual unmute cannot bypass admin microphone block');
    voice.setServerDeafened(true);
    server.updateVoiceRestrictions(user.id, voice);
    click('self-deafen');
    click('self-deafen');
    check(!voice.isDeafened && voice.getEffectiveDeafened() && voice.serverDeafened, 'Manual undeafen cannot bypass admin deafen');
    check(button('self-deafen').title === language.t('permissions.serverDeafened'), 'Admin deafen explained by tooltip');
    voice.serverMuted = voice.serverDeafened = false;
    server.updateVoiceRestrictions(user.id, voice);
    voice.currentVoiceChannelId = 'room';
    click('self-mute');
    check(sent.length === 1 && sent[0].payload.isMuted === voice.isMuted, 'In-call manual action sends voice state');

    // Opened from a row with the keyboard (Shift+F10): the focus goes into the
    // menu, Tab goes round inside it, and Escape gives it back to the row.
    menu.close();
    const row = document.createElement('div');
    row.tabIndex = 0;
    document.body.appendChild(row);
    row.focus();
    menu.open(30, 30, remote, row);
    await delay();
    const controls = () => [...document.querySelectorAll('.user-context-menu:not([data-ui-closing]) :is(button:not(:disabled), input:not(:disabled))')]
      .filter(control => control.getClientRects().length > 0);
    const press = (key, init = {}) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    check(controls().length > 2 && document.activeElement === controls()[0], 'A menu opened from a row takes the focus');
    press('Tab', { shiftKey: true });
    check(document.activeElement === controls().at(-1), 'Shift+Tab on its first control goes round to the last');
    press('Tab');
    check(document.activeElement === controls()[0], 'Tab on its last control goes round to the first');
    press('ArrowDown');
    check(document.activeElement === controls()[0] && controls()[0].type === 'range', 'The volume slider keeps the arrows for the volume');
    controls()[1].focus();
    press('ArrowDown');
    check(document.activeElement === controls()[2], 'The down arrow steps to the next control');
    press('Escape');
    await delay();
    check(!document.querySelector('.user-context-menu:not([data-ui-closing])') && document.activeElement === row,
      'Escape closes the menu and gives the focus back to its row');
    row.remove();

    // "Pedir para ver a partida" (#763): only for someone else, playing, in the
    // same call, not on screen yet, on a server that negotiated the feature.
    const asks = [];
    const originalAsk = shares.ask;
    shares.ask = target => { asks.push(target); return Promise.resolve(); };
    const askActivity = { source: 'steam', appId: 606150, name: 'Moonlighter', startedAt: Date.now() };
    const playing = { ...remote, activity: askActivity };
    server.serverDetails.protocol = { version: 36, minimumVersion: 35, features: ['game-activity', 'game-share-request'] };
    await open(playing);
    check(button('ask-to-watch-game')?.closest('.context-menu-activity') !== null, 'Ask to watch sits on the game card');
    check(!find('input[type="checkbox"],input[type="radio"]'), 'Ask to watch adds no native checkbox');
    button('ask-to-watch-game').focus();
    check(document.activeElement === button('ask-to-watch-game'), 'Ask to watch is reachable by keyboard');
    click('ask-to-watch-game');
    check(asks.length === 1 && asks[0].id === remote.id && asks[0].nickname === remote.nickname, 'Ask to watch targets the player');
    await delay();
    check(!document.querySelector('.user-context-menu:not([data-ui-closing])'), 'Asking closes the menu');
    await open({ ...user, activity: askActivity });
    check(!button('ask-to-watch-game'), 'Nobody asks to watch themselves');
    manager.updateVoiceState({ ...state(remote), isScreenSharing: true });
    await open(playing);
    check(!button('ask-to-watch-game'), 'No ask while the player is already on screen');
    manager.updateVoiceState({ ...state(remote), channelId: 'other-room' });
    await open(playing);
    check(!button('ask-to-watch-game'), 'No ask across different calls');
    manager.updateVoiceState(state(remote));
    server.serverDetails.protocol = { version: 36, minimumVersion: 35, features: ['game-activity'] };
    await open(playing);
    check(!button('ask-to-watch-game'), 'No ask on a server without the feature');
    menu.close();
    server.serverDetails.protocol = undefined;
    shares.ask = originalAsk;

    // "Chamar para o canal de voz": the row is always there and says why it cannot be used.
    const invited = [];
    const { call } = invites;
    const { getActiveKey } = sessions;
    invites.call = target => { invited.push(target); return Promise.resolve(); };
    sessions.getActiveKey = () => 'fixture-session';
    voice.voiceSessionKey = 'fixture-session';
    voice.currentVoiceChannelId = 'room';
    const reason = () => button('invite-to-voice')?.querySelector('.context-menu-row-note')?.textContent;
    const blocked = why => button('invite-to-voice')?.disabled && reason() === language.t(`userMenu.inviteBlocked.${why}`);
    const invitable = { version: 36, minimumVersion: 35, features: ['voice-invite'] };
    server.serverDetails.protocol = invitable;
    await open(remote);
    check(!button('invite-to-voice'), 'Nobody is called to the room they are already in');
    await open(user);
    check(!button('invite-to-voice'), 'Nobody calls themselves');
    manager.updateVoiceState({ ...state(remote), channelId: 'other-room' });
    await open(remote);
    check(blocked('in-voice'), 'Who is in another room is not called away from it');
    manager.removeVoiceState(remote.sessionId);
    server.serverDetails.protocol = { ...invitable, features: [] };
    await open(remote);
    check(blocked('server'), 'An older server says so');
    server.serverDetails.protocol = invitable;
    await open(offline);
    check(blocked('offline'), 'Who is offline cannot be called');
    voice.voiceSessionKey = 'another-server';
    await open(remote);
    check(blocked('not-in-voice'), 'A call on another server does not count');
    voice.voiceSessionKey = 'fixture-session';
    await open(remote);
    check(!button('invite-to-voice').disabled && !reason(), 'Who is online and out of voice can be called');
    click('invite-to-voice');
    check(invited.length === 1 && invited[0].id === remote.id && invited[0].nickname === remote.nickname, 'The call goes to that person');
    await delay();
    check(!document.querySelector('.user-context-menu:not([data-ui-closing])'), 'Calling closes the menu');
    invites.call = call;
    sessions.getActiveKey = getActiveKey;
    voice.voiceSessionKey = null;
    server.serverDetails.protocol = undefined;
    manager.updateVoiceState(state(remote));

    // The game strip atop the voice panel (#763): in a call with a game running
    // it names the game with one written action, and turns into the live status.
    const activity = { source: 'steam', appId: 606150, name: 'Moonlighter', startedAt: Date.now() };
    const slot = document.createElement('div');
    slot.id = suggestionSlot;
    document.body.appendChild(slot);
    const shared = [];
    const originalShare = suggestion.shareGame;
    const originalSource = video.getScreenSourceId;
    const originalCapture = video.getNativeScreenCapture;
    const originalApi = window.api;
    let audioCaptureKind = 'monitor';
    video.getScreenSourceId = id => id === 'manual-game' ? 'window:game' : null;
    video.getNativeScreenCapture = id => id === 'manual-share' || id === 'silent-screen'
      ? { captureKind: id === 'silent-screen' ? 'monitor' : audioCaptureKind } : null;
    window.api = { ...(originalApi ?? {}), platform: 'win32', findGameWindows: async () => ['window:game'] };
    suggestion.shareGame = audio => { shared.push(audio); return Promise.resolve(); };
    const strip = () => slot.querySelector('.game-share-suggestion:not([data-ui-closing])');
    const cta = () => strip()?.querySelector('.game-share-suggestion-cta');
    const settle = () => new Promise(resolve => setTimeout(resolve, 300));
    const liveChanges = [];
    const offLive = appEvents.on('game_share.live_changed', live => liveChanges.push(live));
    const setShares = ids => {
      voice.screenShareIds = [...ids];
      voice.isScreenSharing = ids.length > 0;
      appEvents.emit('voice.state_updated');
    };
    try {
      voice.currentVoiceChannelId = null;
      setShares([]);
      settings.suggestGameShare = true;
      suggestion.start();
      appEvents.emit('game_presence.changed', activity);
      check(!strip(), 'No game strip outside a call');
      voice.currentVoiceChannelId = 'room';
      appEvents.emit('voice.channel_changed', 'room');
      check(strip()?.dataset.state === 'playing', 'Joining a call with a game running shows the game strip');
      check(strip().querySelector('.game-share-suggestion-name')?.textContent === 'Moonlighter', 'The strip names the game');
      check(strip().querySelector('[role="status"]')?.textContent.includes(language.t('gameShare.playing')), 'The status line says the game is being played');
      check(strip().querySelector('.game-share-suggestion-art .material-symbols-outlined'), 'A game without art gets the generic icon');
      check(cta()?.textContent === language.t('gameShare.share'), 'The action is written, not just an icon');
      check(cta()?.getAttribute('aria-label')?.includes('Moonlighter'), 'The action is labelled with the game');
      check(![...strip().querySelectorAll('.material-symbols-outlined')].some(icon => /screen_share/.test(icon.textContent)),
        'The strip does not repeat the screen share icon');
      check(!strip().querySelector('input[type="checkbox"],input[type="radio"]'), 'The strip adds no native checkbox');
      check(!strip().querySelector('[data-game-share-suggestion="dismiss"]'), 'As in Discord, there is nothing to dismiss');
      check(document.activeElement !== cta(), 'The strip does not steal focus');
      cta().focus();
      check(document.activeElement === cta(), 'The action is reachable by keyboard');
      let sameStrip = strip();
      appEvents.emit('voice.state_updated');
      check(strip() === sameStrip, 'Unrelated voice updates keep the same strip instead of rebuilding it');
      // One explicit yes before anything is captured.
      const dialog = () => document.querySelector(':is(.modal-backdrop:not([data-ui-closing]), [data-modal-step]) .dialog-card');
      cta().click();
      await settle();
      const spinner = getComputedStyle(cta(), '::after');
      const spinnerHeight = parseFloat(spinner.height) + (spinner.boxSizing === 'border-box' ? 0
        : parseFloat(spinner.borderTopWidth) + parseFloat(spinner.borderBottomWidth)
          + parseFloat(spinner.paddingTop) + parseFloat(spinner.paddingBottom));
      const spinnerWidth = parseFloat(spinner.width) + (spinner.boxSizing === 'border-box' ? 0
        : parseFloat(spinner.borderLeftWidth) + parseFloat(spinner.borderRightWidth)
          + parseFloat(spinner.paddingLeft) + parseFloat(spinner.paddingRight));
      check(cta().getAttribute('aria-busy') === 'true' && cta().disabled,
        'The game share action keeps its accessible loading state while confirmation is pending');
      check(Math.abs(parseFloat(spinner.marginTop) + spinnerHeight / 2) <= 0.5
        && Math.abs(parseFloat(spinner.marginLeft) + spinnerWidth / 2) <= 0.5,
      `The loading spinner must be centered including its borders (${spinnerWidth}×${spinnerHeight})`);
      check(dialog()?.textContent.includes(language.t('gameShare.confirmTitle', { game: 'Moonlighter' })), 'Compartilhar asks for confirmation first');
      check(dialog().querySelector('[data-action="cancel"]')?.textContent === language.t('common.cancel'), 'The way out is Cancelar');
      check(shared.length === 0, 'Nothing is shared while the question is open');
      dialog().querySelector('[data-action="cancel"]').click();
      await settle();
      check(!dialog(), 'Cancelar closes the question');
      check(shared.length === 0, `Cancelar shares nothing (${shared.length})`);
      check(strip()?.dataset.state === 'playing', `Cancelar leaves the strip as it was (${strip()?.dataset.state})`);
      cta().click();
      await settle();
      dialog().querySelector('[data-action="confirm"]').click();
      await settle();
      check(shared.length === 1, 'Confirming starts the game share');
      check(shared[0]?.choice === 'game' && shared[0].shareIds.length === 0,
        'Without existing sound the normal confirmation shares the game audio');

      setShares(['manual-share']);
      voice.screenAudioShareIds = ['manual-share'];
      for (const locale of ['pt-BR', 'en']) {
        language.setLanguage(locale);
        for (const kind of ['window', 'game']) {
          audioCaptureKind = kind;
          setShares(['manual-share', 'silent-screen']);
          const beforeChoice = shared.length;
          cta().click();
          await settle();
          check(!dialog().querySelector('[data-dialog-choice]'),
            'Independent window sound and a silent monitor never trigger the system-audio question');
          dialog().querySelector('[data-action="confirm"]').click();
          await settle();
          check(shared.length === beforeChoice + 1 && shared.at(-1)?.choice === 'game'
            && shared.at(-1).shareIds.length === 0,
          'The ordinary confirmation starts game audio without asking to take other application audio');
          check(voice.screenAudioShareIds.join(',') === 'manual-share', 'Other window audio stays untouched');
        }
        window.api.platform = 'darwin';
        cta().click();
        await settle();
        check(dialog().querySelector('[data-dialog-choice="game"]')?.textContent.includes(language.t('gameShare.audioGameMacHint')),
          'On macOS, even window audio explains that it includes the whole system sound');
        dialog().querySelector('[data-action="cancel"]').click();
        await settle();
        window.api.platform = 'win32';
        audioCaptureKind = 'monitor';
        setShares(['manual-share']);
        for (const choice of ['cancel', 'current', 'game']) {
          const beforeChoice = shared.length;
          cta().click();
          await settle();
          check(dialog()?.textContent.includes(language.t('gameShare.audioLegend')),
            'Existing whole-system audio asks which sound to keep in the current language');
          const current = dialog().querySelector('[data-dialog-choice="current"]');
          const game = dialog().querySelector('[data-dialog-choice="game"]');
          check(current?.getAttribute('aria-pressed') === 'true' && game?.getAttribute('aria-pressed') === 'false',
            'Keeping the current audio is the safe default');
          check(current.textContent.includes(language.t('gameShare.audioCurrent')) &&
            game.textContent.includes(language.t('gameShare.audioGame')), 'Both audio choices have translated labels');
          check(!dialog().querySelector('input[type="radio"], input[type="checkbox"]'),
            'Audio selection uses the app choice cards, not native radio buttons');
          if (choice === 'game') {
            game.focus();
            const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
            game.dispatchEvent(event);
            check(game.getAttribute('aria-pressed') === 'true' && current.getAttribute('aria-pressed') === 'false',
              'The game sound card can be selected by keyboard without confirming');
            check(shared.length === beforeChoice, 'Selecting an audio card never starts sharing');
          }
          dialog().querySelector(`[data-action="${choice === 'cancel' ? 'cancel' : 'confirm'}"]`).click();
          await settle();
          check(choice === 'cancel' ? shared.length === beforeChoice
            : shared.length === beforeChoice + 1 && shared.at(-1)?.choice === choice &&
              shared.at(-1).shareIds.join(',') === 'manual-share',
          'Cancel leaves everything untouched; confirmation passes the chosen sound and its exact previous owner');
          check(voice.screenAudioShareIds.join(',') === 'manual-share',
            'The confirmation itself never changes existing audio');
        }
      }
      voice.screenAudioShareIds = [];
      setShares([]);
      sameStrip = strip();

      // Live: the strip becomes the status and the action stops the game share.
      suggestion.claimShare('game-share');
      setShares(['game-share']);
      check(strip() === sameStrip && strip().dataset.state === 'live', 'Going live keeps the same strip and only changes its state');
      check(strip().querySelector('.live-pulse-dot') && strip().textContent.includes(language.t('gameShare.live')), 'The live status shows in the strip');
      check(cta()?.textContent === language.t('gameShare.stop') && cta().dataset.gameShareSuggestion === 'stop', 'Parar takes the place of Compartilhar');
      check(suggestion.isLive() && liveChanges.at(-1) === true, 'The strip owns the "you are sharing" status while live');
      setShares(['game-share', 'manual-share']);
      await settle();
      check(!strip() && !suggestion.isLive() && liveChanges.at(-1) === false, 'A second, manual share hands the status back to the panel');
      setShares(['game-share']);
      check(strip()?.dataset.state === 'live', 'Back to the game share alone, the strip is live again');
      setShares([]);
      check(strip()?.dataset.state === 'playing' && cta()?.textContent === language.t('gameShare.share'), 'Stopping returns the strip to Compartilhar');
      setShares(['manual-share']);
      await settle();
      check(strip()?.dataset.state === 'playing' && cta()?.dataset.gameShareSuggestion === 'share',
        'Sharing something else keeps the game suggestion and its action available');
      check(!suggestion.isLive(), 'An unrelated share never claims to be the game');
      setShares([]);
      check(strip()?.dataset.state === 'playing', 'The strip comes back once the manual share stops');
      setShares(['manual-game']);
      await settle();
      check(strip()?.dataset.state === 'live', 'Sharing the actual game through the picker is recognised as live');
      setShares([]);
      check(strip()?.dataset.state === 'playing', 'Stopping the game chosen through the picker restores its suggestion');
      const findGameWindows = window.api.findGameWindows;
      try {
        let resolveWindows;
        window.api.findGameWindows = () => new Promise(resolve => { resolveWindows = resolve; });
        setShares(['manual-game']);
        setShares(['manual-share']);
        resolveWindows(['window:game']);
        await settle();
        check(strip()?.dataset.state === 'playing' && !suggestion.isLive(),
          'A late game-window lookup cannot claim a share that has already stopped');
        window.api.findGameWindows = async () => [];
        suggestion.claimShare('manual-share');
        suggestion.render();
        check(strip()?.dataset.state === 'live', 'The currently claimed game is live before changing games');
        appEvents.emit('game_presence.changed', { ...activity, appId: 1, name: 'Another game' });
        await settle();
        check(strip()?.dataset.state === 'playing' && !suggestion.isLive(),
          'Sharing the previous game does not hide the suggestion for a different game');
      } finally {
        window.api.findGameWindows = findGameWindows;
        setShares([]);
        appEvents.emit('game_presence.changed', activity);
      }

      // Someone asked to watch (A3): the strip names them, counts down and answers.
      const answers = [];
      const originalCurrent = shares.current;
      const originalAnswer = shares.answer;
      let pending = { id: 'ask-1', nickname: 'lucas', expiresAt: Date.now() + 20000, durationMs: 30000 };
      shares.current = () => pending;
      shares.answer = (id, accepted) => { answers.push({ id, accepted }); pending = null; appEvents.emit('game_share.request_changed'); };
      try {
        const before = strip();
        setShares(['manual-share']);
        appEvents.emit('game_share.request_changed');
        check(strip() === before && strip().dataset.state === 'request' && strip().dataset.request === 'ask-1', 'A request takes over the same strip');
        check(voice.isScreenSharing, 'A request to share the game remains available beside an unrelated screen');
        setShares([]);
        check(strip().textContent.includes(language.t('gameShare.wantsToWatch', { name: 'lucas' })), 'The strip says who wants to watch');
        check(strip().querySelector('.game-share-suggestion-avatar')?.textContent === 'L', 'The asker shows as an initial');
        const timer = strip().querySelector('.game-share-suggestion-timer');
        check(timer?.classList.contains('game-share-suggestion-timer--run') && Math.abs(parseFloat(timer.style.getPropertyValue('--game-share-timer-start')) - 2 / 3) < 0.05,
          'The timer starts from the time actually left');
        const dismiss = strip().querySelector('.game-share-suggestion-dismiss');
        check(!dismiss.hidden && dismiss.getAttribute('aria-label') === language.t('gameShare.notNow'), 'The × means Agora não');
        dismiss.focus();
        check(document.activeElement === dismiss, 'Agora não is reachable by keyboard');
        dismiss.click();
        check(answers.at(-1)?.id === 'ask-1' && answers.at(-1).accepted === false, 'Agora não declines the request');
        check(strip().dataset.state === 'playing' && strip().querySelector('.game-share-suggestion-dismiss').hidden, 'Declining returns the strip to Jogando');
        settings.suggestGameShare = false;
        appEvents.emit('game_presence.changed', activity);
        await settle();
        check(!strip(), 'With the suggestion off there is no strip while nobody asks');
        pending = { id: 'ask-2', nickname: 'lucas', expiresAt: Date.now() + 30000, durationMs: 30000 };
        appEvents.emit('game_share.request_changed');
        check(strip()?.dataset.state === 'request', 'A request still shows with the suggestion off: a person asking is not a nudge');
        const sharedBefore = shared.length;
        const answeredBefore = answers.length;
        cta().click();
        await settle();
        dialog().querySelector('[data-action="cancel"]').click();
        await settle();
        check(answers.length === answeredBefore && strip()?.dataset.state === 'request' && shared.length === sharedBefore,
          'Cancelar on a request keeps it waiting, unanswered');
        cta().click();
        await settle();
        dialog().querySelector('[data-action="confirm"]').click();
        await settle();
        check(answers.at(-1)?.id === 'ask-2' && answers.at(-1).accepted === true && shared.length === sharedBefore + 1,
          'Confirming accepts the request and starts the game share');
        settings.suggestGameShare = true;
        appEvents.emit('game_presence.changed', activity);
        pending = { id: 'ask-3', nickname: 'lucas', expiresAt: Date.now() + 30000, durationMs: 30000 };
        suggestion.claimShare('game-share');
        setShares(['game-share']);
        check(strip()?.dataset.state === 'live', 'No request state while already live');
        setShares([]);
        check(strip()?.dataset.state === 'request', 'A request still waiting shows again once the share stops');
        pending = null;
        appEvents.emit('game_share.request_changed');
        check(strip()?.dataset.state === 'playing', 'An expired or closed request leaves the strip');
      } finally {
        shares.current = originalCurrent;
        shares.answer = originalAnswer;
        settings.suggestGameShare = true;
      }

      const art = '/9j/' + 'A'.repeat(16);
      appEvents.emit('game_presence.changed', { ...activity, startedAt: activity.startedAt + 1, iconBase64: art });
      check(strip()?.querySelector('.game-share-suggestion-art img')?.getAttribute('src') === `data:image/jpeg;base64,${art}`,
        'A new launch rebuilds the strip with the game art');
      // Without a game window there is no picker to fall back to: the shared error toast says so.
      const realApi = window.api;
      window.api = { ...(realApi ?? {}), findGameWindows: () => Promise.resolve([]) };
      try {
        await originalShare.call(suggestion);
      } finally {
        window.api = realApi;
      }
      const toast = [...document.querySelectorAll('.chat-copy-toast[role="alert"]')].at(-1);
      check(toast?.textContent.includes(language.t('gameShare.windowNotFound')), 'A missing game window is reported in an error toast');
      check(!document.querySelector('.screen-share-picker-card'), 'Streaming the game never opens the picker');
      settings.suggestGameShare = false;
      appEvents.emit('game_presence.changed', activity);
      await settle();
      check(!strip(), 'Turning the suggestion off in the settings removes the strip');
      settings.suggestGameShare = true;
      appEvents.emit('game_presence.changed', activity);
      check(!!strip(), 'Turning it back on shows the strip again');
      appEvents.emit('game_presence.changed', null);
      await settle();
      check(!strip(), 'Closing the game removes the strip');
      appEvents.emit('game_presence.changed', activity);
      voice.currentVoiceChannelId = null;
      appEvents.emit('voice.channel_changed', null);
      await settle();
      check(!strip(), 'Leaving the call removes the strip');
      suggestion.dispose();
      voice.currentVoiceChannelId = 'room';
      appEvents.emit('game_presence.changed', activity);
      check(!strip() && slot.childElementCount === 0, 'Disposal stops listening');
    } finally {
      offLive();
      suggestion.dispose();
      suggestion.shareGame = originalShare;
      video.getScreenSourceId = originalSource;
      video.getNativeScreenCapture = originalCapture;
      window.api = originalApi;
      voice.currentVoiceChannelId = null;
      voice.screenShareIds = [];
      voice.screenAudioShareIds = [];
      voice.isScreenSharing = false;
      slot.remove();
    }

    server.myPermissions = 2147483647;
    for (const action of ['server-mute', 'server-deafen', 'kick-voice', 'move-user']) {
      await open(user);
      click(action);
      await delay();
      if (action === 'server-mute' || action === 'server-deafen') {
        check(requests.at(-1).payload.targetUserId === user.id && !('targetSessionId' in requests.at(-1).payload),
          `${action} targets the identity rather than an arbitrary device`);
      } else {
        check(requests.at(-1).payload.targetSessionId === user.sessionId,
          `${action} still targets the exact voice connection`);
      }
    }
    await open({ ...user, sessionId: undefined });
    click('server-mute');
    await delay();
    check(requests.at(-1).payload.targetUserId === user.id, 'Own profile without a session still resolves the correct identity');
    await open(user);
    manager.removeVoiceState(user.sessionId);
    const count = requests.length;
    click('server-mute');
    await delay();
    check(requests.length === count + 1 && requests.at(-1).payload.targetUserId === user.id,
      'Leaving voice while the menu is open does not prevent identity moderation');
    await open({ ...user, sessionId: undefined });
    check(!!button('server-mute') && !!button('server-deafen') && !!button('self-mute')
      && !button('kick-voice') && !button('move-user'),
      'Pre-call profiles expose identity moderation but never kick or move another device');
    manager.updateVoiceState(state(user));

    for (const alias of [{ ...user, id: 'alias-id' }, { ...user, clientId: 'different-client' }]) {
      await open(alias);
      check(!!button('self-mute') && !find('#ctx-volume-slider'), 'Self resolves by either user or nonempty client ID');
      check(requests.at(-1).payload.targetUserId === user.id, 'Self aliases query the canonical authenticated identity');
    }
    connection.clientId = '';
    server.currentUser = { ...user, clientId: '' };
    await open({ ...remote, clientId: '' });
    check(!!find('#ctx-volume-slider') && !button('self-mute'), 'Empty client IDs do not classify strangers as self');
    server.currentUser = user;
    connection.clientId = user.clientId;

    await open(remote);
    check(!!find('#ctx-volume-slider') && !button('self-mute'), 'Other-user menu retains volume but not local controls');
    find('#ctx-vol-200').click();
    check(volumes.at(-1).sessionId === remote.sessionId && volumes.at(-1).volume === 200, 'Remote boost retains per-session targeting');
    click('server-deafen');
    await delay();
    check(requests.at(-1).payload.targetUserId === remote.id, 'Other-user moderation targets the member identity');

    // "Mutar microfone" (voice-soft-mute): a mute the person can undo, beside the server mute.
    const protocol = server.serverDetails.protocol;
    server.serverDetails.protocol = { version: 41, minimumVersion: 35, features: ['voice-soft-mute'] };
    await open(remote);
    check(button('soft-mute')?.querySelector('[data-row-label]').textContent === language.t('userMenu.softMute') && !button('soft-mute').disabled
      && button('soft-mute').nextElementSibling === button('soft-deafen')
      && button('soft-deafen').querySelector('[data-row-label]').textContent === language.t('userMenu.softDeafen')
      && button('soft-deafen').nextElementSibling === button('server-mute'),
    'A moderator can mute or deafen someone in a call, next to the server mute');
    check(button('server-mute').classList.contains('danger') === !policy(remote.id).serverMuted
      && button('server-deafen').classList.contains('danger') === !policy(remote.id).serverDeafened
      && !button('soft-mute').classList.contains('danger'), 'Applying a server mute or deafen reads as danger; lifting it and the undoable ones do not');
    for (const action of ['mute', 'deafen']) {
      await open(remote);
      click('soft-' + action);
      await delay();
      check(requests.at(-1).type === 'ADMIN_SOFT_MUTE_USER' && requests.at(-1).payload.targetUserId === remote.id
        && requests.at(-1).payload.action === action
        && !document.querySelector('.user-context-menu:not([data-ui-closing])'), 'soft ' + action + ' asks for that person and closes the menu');
    }
    manager.updateVoiceState({ ...state(remote), isMuted: true });
    await open(remote);
    check(button('soft-mute')?.disabled && button('soft-mute').querySelector('[data-row-label]').textContent === language.t('userMenu.softMuteAlready')
      && !button('soft-deafen').disabled, 'A person already muted shows mute as unavailable, but can still be deafened');
    manager.updateVoiceState(state(remote));
    await open(user);
    check(!button('soft-mute'), 'Nobody soft-mutes themselves');
    server.myPermissions = 0;
    await open(remote);
    check(!button('soft-mute') && !button('soft-deafen'), 'Mutar microfone and Ensurdecer need their permissions');
    server.myPermissions = 2147483647;
    server.serverDetails.protocol = protocol;
    await open(remote);
    check(!button('soft-mute'), 'A server without the feature does not offer it');
    menu.close();

    // Being muted: the microphone turns off as a personal mute, with the way to turn it back on.
    {
      const [{ voiceSoftMute }, routing] = await Promise.all([import('/core/VoiceSoftMute.ts'), import('/core/sessionRouting.ts')]);
      voiceSoftMute.start();
      const callKey = voice.voiceSessionKey, callChannel = voice.currentVoiceChannelId;
      voice.voiceSessionKey = 'menu-call';
      voice.currentVoiceChannelId = 'room';
      voice.setMuted(false);
      const receive = (channelId, action = 'mute') => {
        routing.setEventOrigin('menu-call');
        appEvents.emit('message.VOICE_SOFT_MUTED', { fromUserId: remote.id, nickname: '<i>Mod</i>', channelId, action });
        routing.setEventOrigin(null);
      };
      const restrictions = { ...server.voiceRestrictions };
      server.updateVoiceRestrictions(user.id, { serverMuted: false, serverDeafened: false });
      try {
        receive('other-room');
        check(!voice.isMuted, 'A mute about another call is ignored');
        receive('room');
        const toast = document.querySelector('.chat-copy-toast:not([data-ui-closing])');
        check(voice.isMuted && !voice.serverMuted && toast?.querySelector('.chat-copy-toast-title')?.textContent
          === language.t('softMute.title', { name: '<i>Mod</i>' }) && !toast.querySelector('i'),
        'Being muted turns the microphone off as a personal mute and says who did it');
        toast.querySelector('.chat-copy-toast-action').click();
        check(!voice.isMuted, 'The person turns the microphone back on from the notice');
        server.updateVoiceRestrictions(user.id, { serverMuted: true, serverDeafened: false });
        receive('room');
        check(voice.isMuted && !document.querySelector('.chat-copy-toast:not([data-ui-closing]) .chat-copy-toast-action'),
          'Under a server mute the notice offers no way around it');
        server.updateVoiceRestrictions(user.id, { serverMuted: false, serverDeafened: false });
        voice.setMuted(false);
        receive('room', 'deafen');
        const deafenToast = document.querySelector('.chat-copy-toast:not([data-ui-closing])');
        check(voice.isDeafened && !voice.serverDeafened && deafenToast?.querySelector('.chat-copy-toast-title')?.textContent
          === language.t('softMute.titleDeafen', { name: '<i>Mod</i>' }), 'Being deafened turns the audio off as a personal deafen');
        deafenToast.querySelector('.chat-copy-toast-action').click();
        check(!voice.isDeafened, 'The person turns the audio back on from the notice');
      } finally {
        voiceSoftMute.dispose();
        server.updateVoiceRestrictions(user.id, restrictions);
        voice.setDeafened(false);
        voice.setMuted(false);
        voice.voiceSessionKey = callKey;
        voice.currentVoiceChannelId = callChannel;
      }
    }

    const musicBot = {
      ...remote, id: 'menu-music-bot', clientId: 'bot-menu-music',
      sessionId: 'bot:menu-music-bot', nickname: 'Music bot', isBot: true,
    };
    manager.addUser(musicBot);
    manager.updateVoiceState(state(musicBot));
    for (const action of ['server-mute', 'server-deafen']) {
      await open(musicBot);
      check(!!button('bot-settings') && !!button('server-mute') && !!button('server-deafen'),
        'Bot settings coexist with administrative voice controls');
      click(action);
      await delay();
      check(requests.at(-1).payload.targetUserId === musicBot.id,
        'Bot voice moderation targets the bot account rather than a human or session ID');
    }
    manager.removeVoiceState(musicBot.sessionId);
    await open({ ...musicBot, sessionId: undefined, status: 'DISCONNECTED' });
    check(label('server-mute') === language.t('userMenu.serverUnmute') &&
      label('server-deafen') === language.t('userMenu.serverUndeafen'),
    'Bot moderation remains visible with its saved values after leaving voice');
    server.myPermissions = 0;
    await open(musicBot);
    check(!button('server-mute') && !button('server-deafen') && !!button('bot-settings'),
      'Adding bot voice support does not bypass moderator permissions');
    server.myPermissions = 2147483647;

    for (const target of [offline, { ...remote, sessionId: undefined }]) {
      manager.removeVoiceState(remote.sessionId);
      for (const enabled of [true, false]) {
        for (const [action, field, onLabel, offLabel] of [
          ['server-mute', 'muted', 'userMenu.serverUnmute', 'userMenu.serverMute'],
          ['server-deafen', 'deafened', 'userMenu.serverUndeafen', 'userMenu.serverDeafen'],
        ]) {
          policies.set(target.id, { ...policy(target.id),
            [field === 'muted' ? 'serverMuted' : 'serverDeafened']: !enabled });
          await open(target);
          check(!!button('server-mute') && !!button('server-deafen') && !button('kick-voice') && !button('move-user'),
            'Administrative apply/remove remains available for idle and offline members without voice-only actions');
          check(label(action) === language.t(enabled ? offLabel : onLabel) && !button(action).disabled,
            'Administrative labels reflect the authoritative saved restriction, not a missing voice participant');
          click(action);
          await delay();
          check(requests.at(-1).payload.targetUserId === target.id && requests.at(-1).payload[field] === enabled,
            'Both applying and removing a restriction address the offline or idle identity');
        }
      }
    }
    manager.updateVoiceState(state(remote));
    const beforeBot = requests.length;
    await open({ ...remote, id: 'bot-profile', sessionId: undefined, isBot: true });
    check(!!button('server-mute') && !!button('server-deafen') && requests.length === beforeBot + 1 &&
      requests.at(-1).payload.targetUserId === 'bot-profile',
    'Bot profiles load their own restrictions even without an active voice connection');

    let resolvePolicy;
    network.sendRequest = (type, payload) => type === 'ADMIN_GET_VOICE_RESTRICTIONS'
      ? new Promise(resolve => { resolvePolicy = resolve; }) : request(type, payload);
    menu.open(30, 30, remote);
    check(button('server-mute').disabled && button('server-deafen').disabled,
      'The menu cannot submit a guessed restriction before the lookup finishes');
    network.sendRequest = request;
    await open(user);
    const ownLabel = label('server-mute');
    resolvePolicy({ userId: remote.id, serverMuted: true, serverDeafened: true });
    await delay();
    check(find('.context-menu-nickname').textContent === user.nickname && label('server-mute') === ownLabel,
      'A late lookup never overwrites a newly opened member menu');

    let resolveAction;
    network.sendRequest = (type, payload) => type === 'ADMIN_MUTE_USER'
      ? new Promise(resolve => { resolveAction = resolve; }) : request(type, payload);
    await open(remote);
    click('server-mute');
    check(button('server-mute').disabled && button('server-deafen').disabled,
      'An in-flight administrative action cannot be submitted twice');
    network.sendRequest = request;
    await open(user);
    resolveAction();
    await delay();
    check(find('.context-menu-nickname').textContent === user.nickname,
      'A late administrative acknowledgement does not close a different member menu');

    network.sendRequest = async () => { throw new Error('Policy lookup failed'); };
    menu.open(30, 30, remote);
    await delay();
    const lookupFailure = document.querySelector('.chat-copy-toast--danger:not([data-ui-closing])');
    check(!document.querySelector('.user-context-menu:not([data-ui-closing])') && lookupFailure?.getAttribute('role') === 'alert'
      && lookupFailure.textContent.includes('Policy lookup failed') && !document.querySelector('.modal-backdrop:not([data-ui-closing])'),
      'A failed lookup is explained in the alert toast instead of guessing an unmuted state');
    lookupFailure.querySelector('.chat-copy-toast-close').click();
    network.sendRequest = request;
    await delay();

    server.roles = [
      { id: 'custom-role', name: 'Custom', color: '#fff', permissions: 0, position: 1, isDefault: false },
      { id: 'admin-role', name: 'Admin', color: '#fff', permissions: 1 << 11, position: 2, isDefault: false },
    ];
    server.addMember(musicBot);
    await open(musicBot);
    check(!button('toggle-role') && !button('toggle-admin') && !!button('bot-settings'),
      'Bots use their capability settings and never offer human role or administrator assignment');
    const { ServerRolesTab } = await import('/views/serverSettings/tabs/ServerRolesTab.ts');
    const originalRoleMemberships = server.userRoles;
    server.userRoles = [{ userId: user.id, roleIds: ['custom-role'] }, { userId: musicBot.id, roleIds: ['custom-role'] }];
    const roleMembers = new ServerRolesTab().renderRoleMembersEditorPanel('custom-role');
    check(roleMembers.includes(`data-user-id="${user.id}"`) && !roleMembers.includes(`data-user-id="${musicBot.id}"`),
      'Role membership lists assigned humans, not bots');
    server.userRoles = originalRoleMemberships;
    const toastText = danger => document.querySelector(`.chat-copy-toast${danger ? '.chat-copy-toast--danger' : ':not(.chat-copy-toast--danger)'}:not([data-ui-closing]) .chat-copy-toast-label`)?.textContent ?? '';
    await open(user);
    click('toggle-role');
    await delay();
    check(requests.at(-1).type === 'ROLE_ASSIGN' && requests.at(-1).payload.userId === user.id,
      'Permitted self role assignment remains available');
    check(toastText(false) === language.t('roles.memberAdded', { name: user.nickname, role: 'Custom' }),
      'A role change from the member menu is confirmed like in the Members tab');
    const refuse = message => async (type, payload) => {
      if (type !== 'ROLE_ASSIGN') return request(type, payload);
      requests.push({ type, payload });
      throw new Error(message);
    };
    network.sendRequest = refuse('Role change refused');
    await open(remote);
    const roleButton = button('toggle-role');
    roleButton.click();
    check(roleButton.querySelector('.role-option-check').classList.contains('checked') && roleButton.disabled,
      'A role toggle shows the change at once and cannot be sent twice while pending');
    await delay();
    check(!roleButton.querySelector('.role-option-check').classList.contains('checked') && !roleButton.disabled,
      'A refused role change takes back the optimistic check mark');
    check(toastText(true) === 'Role change refused', 'A refused role change is reported instead of swallowed');
    check(!button('toggle-admin'), 'Members who manage roles but do not own the server are not offered administrator changes (#397)');
    network.sendRequest = request;
    server.ownerId = user.id;
    await open(remote);
    click('toggle-admin');
    await delay();
    check(requests.at(-1).type === 'ROLE_ASSIGN' && requests.at(-1).payload.userId === remote.id
      && requests.at(-1).payload.roleId === 'admin-role'
      && !document.querySelector('.user-context-menu:not([data-ui-closing])'),
    'The owner promotes a member to administrator from the menu, which then closes');
    network.sendRequest = refuse('Administrator change refused');
    await open(remote);
    click('toggle-admin');
    await delay();
    check(!!button('toggle-admin') && !button('toggle-admin').disabled && toastText(true) === 'Administrator change refused',
      'A refused administrator change keeps the menu open and reports the refusal');
    network.sendRequest = request;
    await open(user);
    check(!button('toggle-admin') && !!button('toggle-role'), 'Owner keeps roles but not redundant administrator toggle');

    // "Gerenciar cargos" stays open for what opened it: the mouse hovered in and then clicks the row;
    // a finger's tap fires enter, press, lift (leave) and click at once, with no hover.
    const rolesTrigger = button('toggle-role').closest('.ctx-submenu-wrap').querySelector('.ctx-submenu-trigger');
    const rolesWrapFor = () => rolesTrigger.closest('.ctx-submenu-wrap');
    const pointer = (target, type, pointerType) => target.dispatchEvent(new PointerEvent(type, { bubbles: type !== 'pointerenter' && type !== 'pointerleave', pointerType }));
    const tap = (target, pointerType) => {
      pointer(target, 'pointerenter', pointerType);
      pointer(target, 'pointerdown', pointerType);
      pointer(target, 'pointerup', pointerType);
      pointer(target, 'pointerleave', pointerType);
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    };
    const afterCloseDelay = () => new Promise(resolve => setTimeout(resolve, 250));
    pointer(rolesWrapFor(), 'pointerenter', 'mouse');
    pointer(rolesTrigger, 'pointerdown', 'mouse');
    rolesTrigger.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await afterCloseDelay();
    check(rolesWrapFor().classList.contains('open'), 'Clicking the roles row the mouse already opened keeps its submenu open');
    menu.close();
    await open(user);
    const touchTrigger = button('toggle-role').closest('.ctx-submenu-wrap').querySelector('.ctx-submenu-trigger');
    const touchWrap = touchTrigger.closest('.ctx-submenu-wrap');
    const touchSubmenu = touchWrap.querySelector('.ctx-submenu');
    pointer(touchWrap, 'pointerenter', 'touch');
    pointer(touchTrigger, 'pointerdown', 'touch');
    pointer(touchTrigger, 'pointerup', 'touch');
    pointer(touchWrap, 'pointerleave', 'touch');
    touchTrigger.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await afterCloseDelay();
    check(touchWrap.classList.contains('open') && !touchSubmenu.hidden, 'A tap on the roles row opens its submenu and it stays open');
    // Smaller rows let the browser's touch adjustment aim the tap at the list instead of the role.
    check(window.innerWidth <= 960 && touchSubmenu.querySelector('[data-action="toggle-role"]').getBoundingClientRect().height >= 44,
      'On a narrow or touch screen each role in the submenu is a full 44 px touch target');
    tap(touchSubmenu.querySelector('[data-action="toggle-role"]'), 'touch');
    await afterCloseDelay();
    check(touchWrap.classList.contains('open'), 'Tapping a role keeps the submenu open for the next one');
    tap(touchTrigger, 'touch');
    await afterCloseDelay();
    check(!touchWrap.classList.contains('open'), 'A second tap on the roles row closes its submenu');
    menu.close();
    // Layout: every action is the same icon + label row, red only when destructive,
    // and the header names the member's highest role instead of "Audio settings".
    const memberRoles = server.userRoles;
    server.userRoles = [{ userId: remote.id, roleIds: ['custom-role', 'admin-role'] }];
    await open(remote);
    const menuEl = document.querySelector('.user-context-menu:not([data-ui-closing])');
    check(find('.context-menu-subtext')?.textContent === 'Admin', 'The header names the highest role of the member');
    const rows = [...menuEl.querySelectorAll('.server-dropdown-item')];
    check(rows.length >= 5 && !menuEl.querySelector('button.btn') && rows.every(row => !!row.querySelector('[data-row-icon]')?.textContent.trim()),
      'Every menu action is a row with an icon, never a centered button');
    check(new Set(rows.map(row => Math.round(row.querySelector('[data-row-icon]').getBoundingClientRect().left))).size === 1,
      'All action icons line up on the same left edge');
    check(button('kick-voice').classList.contains('danger') && (!button('ban-identity') || button('ban-identity').classList.contains('danger'))
      && button('server-mute').classList.contains('danger') === !policy(remote.id).serverMuted,
      'Only destructive actions, including applying a server mute, use the danger row');
    server.userRoles = [];
    await open(remote);
    check(!find('.context-menu-subtext'), 'Members without a role get no misleading subtitle');
    server.userRoles = memberRoles;

    // A menu taller than the window scrolls, and its submenus stay visible beside it.
    await open(remote);
    const tall = document.querySelector('.user-context-menu:not([data-ui-closing])');
    const spacer = document.createElement('div');
    spacer.style.height = `${window.innerHeight * 2}px`;
    tall.prepend(spacer);
    const tallBox = tall.getBoundingClientRect();
    check(tallBox.height <= window.innerHeight - 24 + 1 && tall.scrollHeight > tall.clientHeight
      && getComputedStyle(tall).overflowY === 'auto', 'A menu taller than the window scrolls inside the viewport');
    tall.scrollTop = tall.scrollHeight;
    await delay();
    const rolesWrap = button('toggle-role').closest('.ctx-submenu-wrap');
    const rolesSubmenu = rolesWrap.querySelector('.ctx-submenu');
    // Opened while the menu still carries an entrance transform, as on a slow machine.
    tall.style.scale = '0.96';
    rolesWrap.querySelector('.ctx-submenu-trigger').click();
    tall.style.scale = '';
    await delay();
    const submenuBox = rolesSubmenu.getBoundingClientRect();
    const optionButton = rolesSubmenu.querySelector('[data-action="toggle-role"]');
    const option = optionButton.getBoundingClientRect();
    const hit = document.elementFromPoint(option.left + option.width / 2, option.top + option.height / 2);
    check(!rolesSubmenu.hidden && submenuBox.left >= tall.getBoundingClientRect().right && rolesSubmenu.contains(hit),
      'An open submenu is beside the scrolling menu, even mid-entrance, and not clipped by it');
    check(submenuBox.bottom <= window.innerHeight - 12 + 1 && submenuBox.top >= 12 - 1, 'The submenu stays inside the window');
    optionButton.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    check(!!document.querySelector('.user-context-menu:not([data-ui-closing])'), 'Pressing inside an open submenu keeps the menu open');
    tall.scrollTop = 0;
    // A hidden test window paints no frames, so the scroll event is sent by hand.
    tall.dispatchEvent(new Event('scroll'));
    check(!rolesWrap.classList.contains('open'), 'Scrolling the menu closes a submenu that would drift off its row');
    menu.close();
    check(!rolesSubmenu.isConnected || rolesSubmenu.hasAttribute('data-ui-closing'), 'Closing the menu removes its submenus');
    const [{ ServerMembersTab }, { ServerMemberMenu }] = await Promise.all([
      import('/views/serverSettings/tabs/ServerMembersTab.ts'), import('/views/serverSettings/ServerMemberMenu.ts'),
    ]);
    menu.close();
    const membersRoot = document.createElement('div');
    membersRoot.innerHTML = new ServerMembersTab().renderHtml();
    document.body.appendChild(membersRoot);
    const memberMenu = new ServerMemberMenu();
    const memberContext = { store: server, operations: { isPending: () => false }, isCurrent: () => true };
    const memberAnchor = [...membersRoot.querySelectorAll('.member-actions-trigger')]
      .find(anchor => anchor.dataset.userId === remote.id);
    const memberAction = label => [...document.querySelectorAll('.floating-context-menu:not([data-ui-closing]) button')]
      .find(action => action.textContent.includes(label));
    const assignments = [];
    const assignRole = (...args) => assignments.push(args);
    try {
      memberMenu.open(memberAnchor, remote.id, memberContext, assignRole);
      check(!!memberAction(language.t('userMenu.promoteToAdmin')), 'The owner is offered administrator changes in the Members tab');
      memberAction(language.t('userMenu.promoteToAdmin')).click();
      check(JSON.stringify(assignments.at(-1)) === JSON.stringify([remote.id, 'admin-role', true]),
        'The Members tab administrator action addresses the selected identity and administrator role');
      server.ownerId = 'owner';
      memberMenu.open(memberAnchor, remote.id, memberContext, assignRole);
      check(!memberAction(language.t('userMenu.promoteToAdmin')) && !!memberAction(language.t('userMenu.rolesSubmenu')),
        'The Members tab follows the same owner-only administrator rule as the member menu');
      memberAction(language.t('userMenu.rolesSubmenu')).click();
      const roleOption = [...document.querySelectorAll('.floating-context-submenu:not([data-ui-closing]) button')]
        .find(action => action.textContent.includes('Custom'));
      // A long role list scrolls inside its submenu; scrolling it must not dismiss the menu.
      roleOption.closest('.floating-context-submenu').dispatchEvent(new Event('scroll'));
      check(!!document.querySelector('.floating-context-submenu:not([data-ui-closing])')
        && !!document.querySelector('.floating-context-menu:not(.floating-context-submenu):not([data-ui-closing])'),
        'Scrolling the roles list of the Members tab keeps the menu and its roles open');
      check(memberAction(language.t('userMenu.rolesSubmenu'))?.querySelector('.material-symbols-outlined')?.textContent === 'admin_panel_settings'
        && !!roleOption?.querySelector('.role-option-dot') && roleOption.getAttribute('role') === 'menuitemcheckbox'
        && roleOption.getAttribute('aria-checked') === 'false',
        'The Members tab roles look like the member menu: same icon, colour dot and check');
      memberAction('Custom').click();
      check(JSON.stringify(assignments.at(-1)) === JSON.stringify([remote.id, 'custom-role', true]),
        'A non-owner role manager can still assign an ordinary role in the Members tab');
    } finally {
      memberMenu.dispose();
      membersRoot.remove();
      server.ownerId = user.id;
    }

    // Removing someone from the server is in their menu too, even outside a call.
    manager.removeVoiceState(remote.sessionId);
    await open(remote);
    check(!!button('kick-member') && !button('kick-voice') && button('kick-member').classList.contains('danger'),
      'The member menu offers removal from the server without a live call');
    await open(user);
    check(!button('kick-member'), 'Nobody is offered to remove themselves');
    await open({ ...remote, id: 'bot-profile', isBot: true });
    check(!button('kick-member'), 'Bots are not removed as members');
    server.ownerId = remote.id;
    await open(remote);
    check(!button('kick-member'), 'The owner is never offered for removal');
    server.ownerId = user.id;
    server.myPermissions = 0;
    await open(remote);
    check(!button('kick-member'), 'Removal needs the kick permission');
    server.myPermissions = 2147483647;
    await open(remote);
    const kicksBefore = requests.filter(entry => entry.type === 'MEMBER_KICK').length;
    click('kick-member');
    await delay();
    const kickDialog = document.querySelector('.dialog-card:not([data-ui-closing])');
    check(!document.querySelector('.user-context-menu:not([data-ui-closing])')
      && kickDialog?.textContent.includes(language.t('roles.confirmKickMember', { name: remote.nickname }))
      && requests.filter(entry => entry.type === 'MEMBER_KICK').length === kicksBefore,
      'Removing a member from the menu asks first, like the Members tab');
    kickDialog.querySelector('[data-action="confirm"]').click();
    await delay();
    check(requests.at(-1).type === 'MEMBER_KICK' && requests.at(-1).payload.targetUserId === remote.id,
      'Confirming removes the member from the server');
    await open(remote);
    click('kick-member');
    await delay();
    appEvents.emit('session.changed');
    await delay();
    const closingDialog = document.querySelector('.dialog-card');
    check(!closingDialog || !!closingDialog.closest('[data-ui-closing]'),
      'Switching servers drops a pending removal question');
    check(requests.filter(entry => entry.type === 'MEMBER_KICK').length === kicksBefore + 1,
      'A dropped removal question sends nothing');
    manager.updateVoiceState(state(remote));

    // A left click opens the same menu, and clicking the same place again closes it.
    const anchor = document.createElement('div');
    document.body.appendChild(anchor);
    menu.toggle(30, 30, remote, anchor);
    await delay();
    check(!!document.querySelector('.user-context-menu:not([data-ui-closing])'), 'A left click opens the member menu');
    anchor.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    menu.toggle(30, 30, remote, anchor);
    check(!document.querySelector('.user-context-menu:not([data-ui-closing])'), 'Clicking the same member again closes the menu');
    menu.toggle(30, 30, remote, anchor);
    await delay();
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    check(!document.querySelector('.user-context-menu:not([data-ui-closing])'), 'Clicking elsewhere still closes a left-click menu');
    anchor.remove();
    for (const event of ['network.disconnected', 'voice.channel_changed', 'session.changed']) {
      await open(user);
      appEvents.emit(event);
      check(!document.querySelector('.user-context-menu:not([data-ui-closing])'), `${event} closes menu`);
    }
    menu.open(30, 30, user);
    menu.close();
    await delay();
    menu.open(30, 30, user);
    await delay();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    check(!document.querySelector('.user-context-menu:not([data-ui-closing])'), 'Escape works after immediate close/reopen');
    menu.open(30, 30, user);
    await delay();
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    check(!document.querySelector('.user-context-menu:not([data-ui-closing])'), 'Outside pointer closes menu');
    const listenerCount = () => [...appEvents.listeners.values()].reduce((total, listeners) => total + listeners.size, 0);
    const before = listenerCount();
    for (let attempt = 0; attempt < 5; attempt++) { menu.open(30, 30, user); menu.close(); }
    await delay();
    check(listenerCount() === before, 'Repeated close removes all menu EventBus subscriptions');
    return checks;
  } finally {
    menu.close();
    menu.close = originalClose;
    network.send = originals.send;
    network.sendRequest = originals.request;
    sounds.play = originals.play;
    rtc.setPeerVolume = originals.peerVolume;
    settings.save = originals.save;
    settings.isMuted = originals.settingsMuted;
    settings.isDeafened = originals.settingsDeafened;
    settings.userVolumes = originals.volumes;
    voice.currentVoiceChannelId = originals.voiceChannel;
    voice.voiceSessionKey = originals.voiceSession;
    voice.isMuted = originals.muted;
    voice.isDeafened = originals.deafened;
    voice.serverMuted = originals.serverMuted;
    voice.serverDeafened = originals.serverDeafened;
    audio.setMuted(voice.getEffectiveMuted());
    audio.setDeafened(voice.getEffectiveDeafened());
    rtc.setDeafened(voice.getEffectiveDeafened());
    connection.clientId = originals.clientId;
    servers.setActiveServerStore(currentServer);
    manager.clear();
    language.setLanguage(originals.language);
  }
}
