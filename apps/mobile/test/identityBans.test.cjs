// The bans list reads itself again after an unban and when its scope changes, so it has no "Refresh" button
// ("pra que esse botão atualizar???"). A retry appears only after a page failed to load.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const screen = readFileSync(path.join(__dirname, '..', 'src', 'screens', 'admin', 'IdentityBansScreen.tsx'), 'utf8');

test('the bans list offers no refresh button', () => {
  assert.doesNotMatch(screen, /t\('common\.refresh'\)/);
});
