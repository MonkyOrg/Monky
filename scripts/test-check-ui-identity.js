import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkIdentity } from './check-ui-identity.js';

function renderer(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'monky-identity-'));
  const tokens = ':root {\n  --accent-primary: #5865f2;\n  --radius-md: 8px;\n  --font-main: Inter;\n}\n';
  for (const [name, text] of Object.entries({ 'styles/base.css': tokens, ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

const rules = files => checkIdentity({ renderer: renderer(files) }).map(violation => violation.rule);

test('the app tokens pass, including tints made from them', () => {
  assert.deepEqual(rules({
    'views/a.css': '.a { color: var(--accent-primary); background: color-mix(in srgb, var(--accent-primary) 15%, transparent);'
      + ' border-radius: var(--radius-md); font-size: 13px; font-weight: 600; font-family: var(--font-main);'
      + ' box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35); }',
  }), []);
});

test('stray colors, sizes, weights, families, corners and misspelled tokens fail', () => {
  assert.deepEqual(rules({
    'views/a.css': '.a { color: #5865f2; font-size: 15px; font-weight: 650; font-family: Arial; border-radius: 6px; background: var(--primary); }',
  }).sort(), ['border-radius', 'color', 'font-family', 'font-size', 'font-weight', 'token']);
});

test('inline styles in TypeScript are checked, including colors chosen in code', () => {
  assert.deepEqual(rules({
    'views/a.ts': 'const a = `<div style="color: rgba(88, 101, 242, 0.2); font-size: 12.5px;"></div>`;\n'
      + "const b = `<span style=\"color: ${on ? '#fff' : 'var(--accent-primary)'}\"></span>`;",
  }).sort(), ['color', 'color', 'font-size']);
});

test('data colors outside styles and comments are left alone', () => {
  assert.deepEqual(rules({
    'views/a.ts': "export const PRESETS = ['#5865f2', '#57f287'];\n// color: #fff in a comment",
    'views/b.css': '/* color: #fff */ .b { color: var(--accent-primary); }',
  }), []);
});

test('a variable only code sets needs a fallback in the stylesheet', () => {
  assert.deepEqual(rules({
    'views/a.ts': "element.style.setProperty('--panel-height', '10px');",
    'views/a.css': '.a { height: var(--panel-height); } .b { height: var(--panel-height, 100dvh); }',
  }), ['token']);
});

test('only the short confirmations may stack over another modal', () => {
  assert.deepEqual(rules({
    'views/Dialog.ts': 'openModal({ stack: true, card });',
    'views/Other.ts': 'openModal({ stack: true, card });',
  }), ['modal']);
});

test('an icon glyph is hidden from screen readers or names itself', () => {
  assert.deepEqual(rules({
    'views/a.ts': 'const a = `<button><span class="material-symbols-outlined md-16">close</span></button>`;\n'
      + 'const b = `<span class="material-symbols-outlined ${size}" aria-hidden="true">mic</span>`;\n'
      + "const c = `<span class=\"material-symbols-outlined\" title=\"${t('x')}\" role=\"img\" aria-label=\"${t('x')}\">lock</span>`;\n"
      + 'const d = `<span class="icon ${on ? \'a\' : \'b\'} material-symbols-outlined" data-x="${id}">add</span>`;',
  }), ['icon', 'icon']);
});
