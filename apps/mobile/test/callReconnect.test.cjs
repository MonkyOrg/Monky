const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

// Run the real admission and camera methods without loading React Native or opening devices.
const MessageType = { VOICE_JOIN: 'VOICE_JOIN', VOICE_RECONNECT: 'VOICE_RECONNECT', VOICE_STATE_UPDATE: 'VOICE_STATE_UPDATE' };
const source = readFileSync(path.join(__dirname, '..', 'src', 'app', 'call', 'MobileCall.ts'), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const moduleUnderTest = { exports: {} };
const dependencies = {
  'react-native': { Platform: { OS: 'android' }, AppState: { currentState: 'active' } },
  '@monky/shared': { MessageType },
  '@monky/client-core': { isVoiceAdmissionFor: (joined, me, channelId) =>
    joined.voiceState.sessionId === me.sessionId && joined.channelId === channelId },
  '../../platform/media': { releaseTrack: track => track.stop() },
  '../sounds': { setReconnectingCue() {} },
  '../../../modules/monky-call': { __esModule: true, default: { setCamera() {} } },
  '../../i18n': {},
  '../announcements': {},
  '../preferences': { preferences: () => ({ voice: { cameraInBackground: true, quality: 'NORMAL' } }) },
  '../soundboard/playback': {},
  './callAudio': {},
  '../cameraEffects': { followCameraEffects: () => () => {} },
  './openCamera': { openCamera: async () => { throw new Error('No camera here'); } },
  './cameraPause': require('../src/app/call/cameraPause.ts'),
  './cameraVisibility': require('../src/app/call/cameraVisibility.ts'),
  './keepAlive': {},
  './phoneQuality': require('../src/app/call/phoneQuality.ts'),
  './volumes': require('../src/app/call/volumes.ts'),
  './remoteMedia': {},
  './screenWatches': {},
  './screenShare': {},
  './voiceActivity': {},
};
vm.runInNewContext(compiled, {
  exports: moduleUnderTest.exports,
  require: name => {
    if (!(name in dependencies)) throw new Error(`Unexpected call dependency: ${name}`);
    return dependencies[name];
  },
  DOMException,
});
const { MobileCall } = moduleUnderTest.exports;

function fixture(mode) {
  let state;
  const sent = [];
  const published = [];
  const camera = { readyState: 'live', stop() { this.readyState = 'ended'; } };
  const call = Object.create(MobileCall.prototype);
  const admission = () => ({
    channelId: call.channelId, participants: [],
    voiceState: { sessionId: 'phone', channelId: call.channelId, isMuted: false, isDeafened: false, isCameraOn: false },
  });
  Object.assign(call, {
    channelId: 'room', generation: 0, cameraRevision: 0, ended: false, suspended: true,
    camera, microphone: {}, switches: { isMuted: false, isDeafened: false },
    bus: { emit() {} }, cameraPause: { forget() {}, async sync() {} },
    session: {
      client: {
        getStatus: () => 'CONNECTED',
        sendRequest: async () => admission(),
        send: (type, payload) => sent.push({ type, ...payload }),
      },
      stores: {
        server: { currentUser: { id: 'user', sessionId: 'phone' }, serverDetails: { voiceMode: mode } },
        participants: {
          reconcileVoiceChannel() {},
          updateVoiceState: next => { state = next; },
          get: () => ({ voiceState: state }),
          getInVoiceChannel: () => [],
        },
      },
    },
    p2p: { setIceServers() {}, async setMicrophone() { published.push(call.camera); } },
    sfu: { async setMicrophone() { published.push(call.camera); } },
    screens: { start() {} }, share: { start() {} },
    suspendMedia() { this.suspended = true; this.transport = null; },
    applyModeration() {}, startCallAudio() {}, applyLocalAudio() {}, listenToRoom() {}, startVoiceActivity() {},
  });
  return { call, camera, sent, published, admission, state: () => state };
}

for (const mode of ['p2p', 'sfu']) {
  test(`${mode}: each re-admission tells the room the retained camera is on, not just the phone`, async () => {
    const f = fixture(mode);
    for (let attempt = 0; attempt < 3; attempt++) {
      f.sent.length = 0;
      await f.call.join();
      assert.equal(f.call.camera, f.camera);
      assert.equal(f.state().isCameraOn, true);
      assert.equal(f.sent.length, 1);
      assert.equal(f.sent[0].type, MessageType.VOICE_STATE_UPDATE);
      assert.equal(f.sent[0].isCameraOn, true);
      assert.equal(f.published.at(-1), f.camera);
    }
  });
}

test('turning the camera off during admission does not announce or republish it afterwards', async () => {
  const f = fixture('sfu');
  let admit;
  f.call.session.client.sendRequest = () => new Promise(resolve => { admit = resolve; });
  const joining = f.call.join();
  await f.call.setCamera(false);
  admit(f.admission());
  await joining;
  assert.equal(f.call.camera, null);
  assert.equal(f.camera.readyState, 'ended');
  assert.equal(f.sent.length, 0);
  assert.equal(f.published.at(-1), null);
});

test('an admission overtaken by a new one cannot announce its retained camera', async () => {
  const f = fixture('p2p');
  let admit;
  f.call.session.client.sendRequest = () => new Promise(resolve => { admit = resolve; });
  const joining = f.call.join();
  f.call.generation++;
  admit(f.admission());
  await assert.rejects(joining, { name: 'AbortError' });
  assert.equal(f.sent.length, 0);
  assert.equal(f.published.length, 0);
});
