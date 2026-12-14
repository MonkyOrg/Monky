// An inverted list (the chat and the direct messages) already turns its empty state right side up: VirtualizedList
// gives it the list's own inversion, `scale: -1` on Android and `scaleY: -1` on iOS. A flip written by hand replaces
// that one, and on Android the text came out mirrored ("!io agiD").
const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const src = path.join(__dirname, '..', 'src');

function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

test('no screen flips its content by hand to undo an inverted list', () => {
  const flips = sources(src).flatMap(file => readFileSync(file, 'utf8').split('\n')
    .map((line, index) => ({ line, at: `${path.relative(src, file)}:${index + 1}` }))
    .filter(({ line }) => /\bscale[XY]?\s*:\s*-1\b/.test(line))
    .map(({ at }) => at));
  assert.deepEqual(flips, []);
});
