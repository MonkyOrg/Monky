// The phone's colors and corners are the desktop's tokens (AGENTS.md: new UI follows the app's identity).
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { applyAccent, colors, contrastColors, radius } = require('../src/theme.ts');

const css = readFileSync(path.join(__dirname, '..', '..', 'client', 'src', 'renderer', 'styles', 'base.css'), 'utf8');
// The first definition of each token is the default theme's; later ones belong to other themes.
const root = css.slice(css.indexOf(':root'), css.indexOf('}', css.indexOf(':root')));

function token(name) {
  const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(root);
  assert.ok(match, `--${name} is not defined in base.css`);
  return match[1].trim();
}

const kebab = name => name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);

test('every color of the phone is the desktop token of the same name', () => {
  for (const [name, value] of Object.entries(colors)) {
    assert.equal(value.toLowerCase(), token(kebab(name)).toLowerCase(), name);
  }
});

test('every corner of the phone is a desktop radius token', () => {
  for (const [name, value] of Object.entries(radius)) {
    assert.equal(`${value}px`, token(`radius-${name}`), name);
  }
});

test('high contrast uses the desktop contrast tokens', () => {
  const tokens = { textPrimary: 'contrast-text-primary', textSecondary: 'contrast-text-secondary', textMuted: 'contrast-text-muted',
    textDim: 'contrast-text-dim', borderColor: 'contrast-border' };
  assert.deepEqual(Object.keys(contrastColors).sort(), Object.keys(tokens).sort());
  for (const [name, value] of Object.entries(contrastColors)) assert.equal(value.toLowerCase(), token(tokens[name]).toLowerCase(), name);
});

test('an accent changes only the accent tokens, and the default one is the look the app already has', () => {
  const original = { ...colors };
  try {
    applyAccent('indigo');
    assert.deepEqual(colors, original);
    applyAccent('teal');
    const changed = Object.keys(colors).filter(name => colors[name] !== original[name]).sort();
    assert.deepEqual(changed, ['accentActive', 'accentHover', 'accentPrimary', 'borderFocus']);
  } finally {
    Object.assign(colors, original);
  }
});
