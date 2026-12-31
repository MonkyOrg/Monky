// A call control that can't be used now (the camera to flip is off, the server muted the microphone) stays in place,
// looks off and says why when touched. A bare `disabled` swallowed the touch: "eu clico nele e nada acontece".
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const CALL_CONTROLS = ['screens/CallScreen.tsx', 'components/main/UserCard.tsx'];

test('no call control ignores a touch: a locked one explains why instead of being disabled', () => {
  const silent = CALL_CONTROLS.flatMap(file => readFileSync(path.join(__dirname, '..', 'src', file), 'utf8').split('\n')
    .map((line, index) => ({ line, at: `${file}:${index + 1}` }))
    .filter(({ line }) => /\bdisabled=\{/.test(line))
    .map(({ at }) => at));
  assert.deepEqual(silent, []);
});

function renderScreen(file, name, props) {
  const person = { user: { id: 'peer' }, voiceState: { nativeScreenShares: [{ shareId: 'screen', video: { width: 1280, height: 720, fps: 30, maxBitrateKbps: 2500 } }] } };
  const call = {
    channelId: 'voice',
    switches: { isMuted: false, isDeafened: false },
    share: { availability: () => 'available' },
    screens: {
      status: () => ({ state: 'playing', stream: { toURL: () => 'screen-stream' } }),
      isWatching: () => true,
      quality: () => 'source',
    },
    session: { stores: {
      server: { getChannel: () => ({ name: 'Voice' }) },
      participants: { getInVoiceChannel: () => [], get: () => person, displayName: () => 'Peer' },
    } },
  };
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: { useEffect() {}, useLayoutEffect() {}, useMemo: fn => fn(), useState: value => [value, () => {}] },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { View: 'View', FlatList: 'FlatList', StyleSheet: { create: styles => styles }, useWindowDimensions: () => ({ width: 412, height: 915 }) },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    'react-native-webrtc': { RTCView: 'RTCView' },
    '@monky/shared': require('@monky/shared'),
    '../app/call/useFloatingScreen': { FLOATING_BLOCKED: { ready: null }, useFloatingScreen: () => ({ support: 'ready', videoProps: {} }) },
    '../app/call/callGrid': require('../src/app/call/callGrid.ts'),
    '../app/call/volumes': require('../src/app/call/volumes.ts'),
    '../app/monky': { monky: { call } },
    '../app/useBus': { useBus() {} },
    '../app/preferences': { preferences: () => ({ voice: { inputMode: 'voice_activity' }, screenVolumes: {} }) },
    '../app/call/voiceLocks': { microphoneLock() {}, headphonesLock() {}, audioDeviceLock() {} },
    '../app/call/callAudio': { currentCallDevice() {} },
    '../components/CallDevicePicker': { callDeviceIcon: () => 'headset' },
    '../i18n': { t: key => key },
    '../theme': { colors: {}, spacing: {}, radius: {}, fonts: {}, fontSize: {}, translucent() {} },
    './CallScreen': { streamUrl: stream => stream.toURL() },
  };
  const source = readFileSync(path.join(__dirname, '..', 'src', 'screens', file), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: id => modules[id] ?? {} }, { filename: file });
  return exports[name](props);
}

for (const name of ['CallScreen', 'ScreenScreen']) {
  test(`${name} keeps content outside navigation bars and landscape cutouts without adding a second header inset`, () => {
    const screen = renderScreen(`${name}.tsx`, name, {
      navigation: {},
      route: { params: { publisher: 'peer', shareId: 'screen' } },
    });
    assert.equal(screen.type, 'SafeAreaView');
    assert.deepEqual(Array.from(screen.props.edges).sort(), ['bottom', 'left', 'right']);
    // The actual controls/video belong to the safe area, not an unrelated footer or empty spacer.
    assert.ok(screen.props.children);
  });
}
