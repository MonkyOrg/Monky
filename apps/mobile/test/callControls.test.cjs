// A call control that can't be used now (the camera to flip is off, the server muted the microphone) stays in place,
// looks off and says why when touched. A bare `disabled` swallowed the touch: "eu clico nele e nada acontece".
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const CALL_CONTROLS = ['screens/CallScreen.tsx', 'components/main/UserCard.tsx'];

test('no call control ignores a touch: a locked one explains why instead of being disabled', () => {
  const silent = CALL_CONTROLS.flatMap(file => readFileSync(path.join(__dirname, '..', 'src', file), 'utf8').split('\n')
    .map((line, index) => ({ line, at: `${file}:${index + 1}` }))
    .filter(({ line }) => /\bdisabled=\{/.test(line))
    .map(({ at }) => at));
  assert.deepEqual(silent, []);
});
