import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// dist-test/test → package root
const root = path.resolve(__dirname, '..', '..');
const source = path.join(root, 'src');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : full.endsWith('.ts') ? [full] : [];
  });
}

/** Code without comments or string contents, so prose and texts cannot trip the check. */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
    .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, '""');
}

const IMPORT = /from\s+'([^']+)'|import\(\s*'([^']+)'\s*\)|require\(\s*'([^']+)'\s*\)/g;
// Plain JavaScript that runs in the browser and in React Native alike: mediasoup-client over WebRTC, and the
// Markdown parser and code highlighter the chat renders with.
const ALLOWED_PACKAGES = new Set(['@monky/shared', 'mediasoup-client', '@lezer/markdown', 'highlight.js']);
/** `highlight.js/lib/core` is the package `highlight.js`; `@lezer/markdown` is a scoped one. */
const packageOf = (specifier: string): string => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
const BROWSER_ONLY = /\b(window|document|localStorage|sessionStorage|navigator|indexedDB|HTMLElement|AudioContext|matchMedia)\b/;

test('the core runs where there is no DOM, Electron or Node: desktop, browser and phone alike', () => {
  const found: string[] = [];
  for (const file of files(source)) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(IMPORT)) {
      const specifier = match[1] ?? match[2] ?? match[3];
      if (!specifier.startsWith('.') && !ALLOWED_PACKAGES.has(packageOf(specifier))) found.push(`${path.relative(root, file)} imports ${specifier}`);
    }
    const global = BROWSER_ONLY.exec(code(text));
    if (global) found.push(`${path.relative(root, file)} uses ${global[1]}`);
  }
  assert.deepEqual(found, []);
});
