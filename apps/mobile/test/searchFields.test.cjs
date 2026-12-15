// Every search on the phone is the shared SearchField (components/ui.tsx): magnifier, text, a button that clears it.
// Each screen used to draw its own (a labelled Field, a bare input, an icon beside an input), and the member search
// of the server settings came out off the app's standard.
const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const src = path.join(__dirname, '..', 'src');
const shared = path.join('components', 'ui.tsx');

function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

test('no screen draws its own search box', () => {
  const own = sources(src).filter(file => path.relative(src, file) !== shared).flatMap(file => {
    const text = readFileSync(file, 'utf8');
    const at = index => `${path.relative(src, file)}:${lineOf(text, index)}`;
    // An input whose text is a search ("Buscar membro...", "Pesquisar"), or the magnifier drawn beside one.
    const inputs = [...text.matchAll(/<(?:Field|TextInput)\b[\s\S]*?\/>/g)]
      .filter(match => /t\('[\w.]*\.\w*search\w*'/i.test(match[0]))
      .map(match => at(match.index));
    const magnifiers = [...text.matchAll(/<Icon\s+name="search"/g)].map(match => at(match.index));
    return [...inputs, ...magnifiers];
  });
  assert.deepEqual(own, []);
});
