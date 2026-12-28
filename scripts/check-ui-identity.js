import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Keeps the renderer on the app's visual identity: every color, font and
 * corner comes from the tokens in `styles/base.css`, and font sizes and
 * weights stay on the app's scale. A screen built with stray values looks
 * like it belongs to another app even when each value is "close enough", and
 * a misspelled token (`var(--primary)`) silently paints nothing.
 *
 * Checked, in the renderer's CSS and in the inline styles of its TypeScript:
 * - colors: literal hex, rgb(), hsl() and named colors are refused; tints of a
 *    token use `color-mix(in srgb, var(--token) N%, transparent)`. Translucent
  *   black and white (shadows, scrims, sheen) stay allowed: they carry no hue;
 * - tokens: every `var(--name)` must be declared somewhere;
 * - font-size, font-weight, font-family and border-radius: only the values below;
 * - modals: a dialog opened from inside a modal becomes a step of it
 *   (modalShell.ts); only the short confirmations below may stack over it;
 * - icons: a Material Symbols glyph is written as a word ("close", "mic_off"),
 *   which a screen reader would read aloud. Each one is hidden from it
 *   (`aria-hidden="true"`, the control carries the name) or names itself
 *   (`role="img"` with an `aria-label`).
 *
 * `node scripts/check-ui-identity.js` fails listing each violation.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RENDERER = path.join(ROOT, 'apps', 'client', 'src', 'renderer');

export const FONT_SIZES = new Set([9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 36, 40, 48]);
export const FONT_WEIGHTS = new Set(['400', '500', '600', '700', 'normal', 'inherit']);
const FONT_FAMILIES = new Set(['var(--font-main)', 'var(--font-mono)', 'inherit', "'material symbols outlined'"]);
const RADIUS_WORDS = new Set(['0', 'inherit']);
/** The only dialogs that stay over the modal below them instead of becoming one of its steps. */
const STACKED_DIALOGS = new Set(['views/Dialog.ts', 'views/LogoutDialog.ts', 'utils/desktopOnly.ts']);

/** Values a file may keep, and why: the only exceptions to the rules above. */
const ALLOWED = [
  { file: 'styles/colorPicker.css', rule: 'color', why: 'The picker draws the hue and saturation spectrum itself.' },
];

const COLOR_PROPERTY = /^(color|background(-color|-image)?|border(-(top|right|bottom|left|block|inline)(-start|-end)?)?(-color)?|outline(-color)?|box-shadow|text-shadow|fill|stroke|caret-color|accent-color|text-decoration(-color)?|column-rule(-color)?|scrollbar-color|--[\w-]+)$/;
const NAMED_COLORS = /\b(white|black|red|green|blue|gray|grey|yellow|orange|purple|pink|silver|gold|cyan|magenta)\b/i;
const NEUTRAL = /^(rgba?\(\s*(0\s*,\s*0\s*,\s*0|255\s*,\s*255\s*,\s*255)\s*,\s*[\d.]+%?\s*\)|rgba?\(\s*(0 0 0|255 255 255)\s*\/\s*[\d.]+%?\s*\)|#(000|fff)[0-9a-f]|#(000000|ffffff)[0-9a-f]{2})$/i;
const LITERAL_COLOR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\([^)]*\)/g;
/** The opening tag of a Material Symbols glyph in a template, up to its `>` (template expressions included). */
const ICON_TAG = /<(?:span|i)\b(?:[^>$]|\$\{[^}]*\})*?class="(?:[^"$]|\$\{[^}]*\})*\bmaterial-symbols-outlined\b(?:[^>$]|\$\{[^}]*\})*>/g;

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (/\.(css|ts)$/.test(entry.name) && !/\.(test|d)\.ts$/.test(entry.name)) files.push(full);
  }
  return files;
}

/** Comments out, keeping line numbers. */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (line, before) => before + ' '.repeat(line.length - before.length));
}

/** Declarations of a CSS text, or of the inline styles and style assignments of a TypeScript file. */
function declarations(text, isCss) {
  const found = [];
  const lines = stripComments(text).split('\n');
  lines.forEach((line, index) => {
    if (!isCss && !/style|cssText|setProperty|font-|color|radius/.test(line)) return;
    const pattern = isCss
      ? /(?:^|[;{\s])(--[\w-]+|[a-z-]+)\s*:\s*([^;{}]+)/g
      : /(?:^|[;"'`\s{])(--[\w-]+|[a-z-]+)\s*:\s*([^;"'`]+)/g;
    for (const match of line.matchAll(pattern)) {
      found.push({ line: index + 1, property: match[1].toLowerCase(), value: match[2].trim() });
    }
    if (!isCss) {
      for (const match of line.matchAll(/\.style\.(color|background(?:Color)?|borderColor|fontSize|fontWeight|borderRadius)\s*=\s*['"`]([^'"`]+)/g)) {
        found.push({ line: index + 1, property: match[1].replace(/[A-Z]/g, c => `-${c.toLowerCase()}`), value: match[2].trim() });
      }
      // A color picked in code for a style: `color: ${on ? '#fff' : 'var(--x)'}`.
      if (/style|setProperty|var\(--/.test(line)) {
        for (const match of line.matchAll(/['"`](#[0-9a-fA-F]{3,8})['"`]/g)) found.push({ line: index + 1, property: 'color', value: match[1] });
      }
      for (const match of line.matchAll(/setProperty\(\s*['"`](--[\w-]+)['"`]\s*,\s*['"`]([^'"`]+)/g)) {
        found.push({ line: index + 1, property: match[1], value: match[2].trim() });
      }
    }
  });
  return found;
}

/**
 * Every custom property declared in CSS, inline styles or `setProperty`, and
 * those written in a stylesheet or a `style` attribute: the others exist only
 * once code calls `setProperty`.
 */
function declaredTokens(files) {
  const tokens = new Set();
  const stylesheet = new Set();
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/(--[\w-]+)\s*:/g)) {
      tokens.add(match[1]);
      stylesheet.add(match[1]);
    }
    for (const match of text.matchAll(/setProperty\(\s*['"`](--[\w-]+)/g)) tokens.add(match[1]);
    if (file.endsWith('.ts')) for (const match of text.matchAll(/['"`](--[\w-]+)['"`]/g)) tokens.add(match[1]);
  }
  return { tokens, stylesheet };
}

function pixels(value) {
  const match = /^(-?[\d.]+)px$/.exec(value);
  return match ? Number(match[1]) : null;
}

function checkValue(property, value, insideTokens) {
  const problems = [];
  const plain = value.replace(/\s*!important$/, '').trim();
  if (COLOR_PROPERTY.test(property) && !(insideTokens && property.startsWith('--'))) {
    const colors = (plain.match(LITERAL_COLOR) ?? []).filter(color => !NEUTRAL.test(color.replace(/\s+/g, ' ')));
    const named = /url\(/.test(plain) ? null : NAMED_COLORS.exec(plain.replace(/var\([^)]*\)/g, ''));
    if (colors.length || named) problems.push({ rule: 'color', message: `cor fixa ${colors[0] ?? named?.[0]} em ${property}: use um token de base.css` });
  }
  if (property === 'font-size' && !/^(inherit|var\(|calc\(|[\d.]+(em|%)$|\$\{)/.test(plain)) {
    const size = pixels(plain);
    if (size === null || !FONT_SIZES.has(size)) problems.push({ rule: 'font-size', message: `font-size ${plain} fora da escala (${[...FONT_SIZES].join(', ')} px)` });
  }
  if (property === 'font-weight' && !FONT_WEIGHTS.has(plain) && !plain.startsWith('var(')) {
    problems.push({ rule: 'font-weight', message: `font-weight ${plain} fora de 400, 500, 600 e 700` });
  }
  if (property === 'font-family' && !FONT_FAMILIES.has(plain.toLowerCase())) {
    problems.push({ rule: 'font-family', message: `font-family ${plain}: use var(--font-main) ou var(--font-mono)` });
  }
  if (property === 'border-radius' && !/\$\{/.test(plain)) {
    const parts = plain.replace(/var\(--radius-[a-z]+\)/g, '').split(/\s+/).filter(Boolean);
    const stray = parts.filter(part => !RADIUS_WORDS.has(part) && !/^var\(|^[\d.]+%$/.test(part) && part !== '/');
    if (stray.length) problems.push({ rule: 'border-radius', message: `border-radius ${plain}: use var(--radius-sm|md|lg|xl|sheet|full), 0 ou %` });
  }
  return problems;
}

export function checkIdentity({ renderer = RENDERER } = {}) {
  const files = walk(renderer);
  const { tokens, stylesheet } = declaredTokens(files);
  const violations = [];
  for (const file of files) {
    const relative = path.relative(renderer, file).replaceAll('\\', '/');
    const text = fs.readFileSync(file, 'utf8');
    const isCss = file.endsWith('.css');
    const tokensFile = relative === 'styles/base.css';
    const rootEnd = tokensFile ? text.indexOf('\n}', text.indexOf(':root')) : -1;
    const rootEndLine = rootEnd < 0 ? 0 : text.slice(0, rootEnd).split('\n').length;
    if (!isCss && !STACKED_DIALOGS.has(relative)) {
      stripComments(text).split('\n').forEach((source, index) => {
        if (/\bstack:\s*true\b/.test(source)) {
          violations.push({ file: relative, line: index + 1, rule: 'modal', message: 'modal empilhado sobre outro: abra-o como etapa do modal atual (sem stack: true)' });
        }
      });
    }
    if (!isCss) {
      const source = stripComments(text);
      for (const match of source.matchAll(ICON_TAG)) {
        if (/\baria-hidden=|\brole="img"/.test(match[0])) continue;
        violations.push({
          file: relative, line: source.slice(0, match.index).split('\n').length, rule: 'icon',
          message: 'ícone lido em voz alta pelo leitor de tela: use aria-hidden="true" (ou role="img" com aria-label)',
        });
      }
    }
    for (const { line, property, value } of declarations(text, isCss)) {
      const insideTokens = tokensFile && line <= rootEndLine;
      const problems = checkValue(property, value, insideTokens);
      for (const match of value.matchAll(/var\(\s*(--[\w-]+)\s*([,)]?)/g)) {
        if (!tokens.has(match[1])) problems.push({ rule: 'token', message: `${match[1]} não existe: use um token de base.css` });
        // Code sets it, and may not have yet (or removes it): without a fallback the declaration is dropped.
        else if (isCss && !stylesheet.has(match[1]) && match[2] !== ',') {
          problems.push({ rule: 'token', message: `${match[1]} só existe quando o código a define: dê um valor reserva, var(${match[1]}, ...)` });
        }
      }
      for (const problem of problems) {
        if (ALLOWED.some(allowed => allowed.file === relative && allowed.rule === problem.rule)) continue;
        violations.push({ file: relative, line, ...problem });
      }
    }
  }
  return violations;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const violations = checkIdentity();
  if (process.argv.includes('--summary')) {
    const byRule = Object.groupBy(violations, violation => violation.rule);
    for (const [rule, list] of Object.entries(byRule)) console.log(`${rule}: ${list.length}`);
  } else {
    for (const violation of violations) console.log(`apps/client/src/renderer/${violation.file}:${violation.line}  ${violation.message}`);
  }
  if (violations.length) {
    console.error(`\n${violations.length} desvio(s) da identidade visual. Veja "Funcionalidade nova segue o layout do app" no AGENTS.md.`);
    process.exit(1);
  }
  console.log('Identidade visual: nenhum desvio.');
}
