// The outlined font keeps Material Icons' code points but lacks some of them, as Discord's: one of those would show an empty box.
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

/** Whether a TrueType font has a glyph for each code point (`cmap` formats 4 and 12). */
function glyphLookup(font) {
  const tables = new Map(Array.from({ length: font.readUInt16BE(4) }, (_, index) => {
    const at = 12 + index * 16;
    return [font.toString('latin1', at, at + 4), font.readUInt32BE(at + 8)];
  }));
  const cmap = tables.get('cmap');
  const ranges = [];
  for (let index = 0; index < font.readUInt16BE(cmap + 2); index++) {
    const at = cmap + font.readUInt32BE(cmap + 4 + index * 8 + 4);
    const format = font.readUInt16BE(at);
    if (format === 12) {
      for (let group = 0; group < font.readUInt32BE(at + 12); group++) {
        ranges.push([font.readUInt32BE(at + 16 + group * 12), font.readUInt32BE(at + 20 + group * 12)]);
      }
    } else if (format === 4) {
      const size = font.readUInt16BE(at + 6);
      for (let segment = 0; segment < size; segment += 2) {
        const last = font.readUInt16BE(at + 14 + segment);
        const first = font.readUInt16BE(at + 16 + size + segment);
        const offsetAt = at + 16 + size * 3 + segment;
        const offset = font.readUInt16BE(offsetAt);
        // A segment may cover codes with no glyph: those point to glyph 0.
        for (let code = first; code <= last && code < 0xffff; code++) {
          if (!offset || font.readUInt16BE(offsetAt + offset + (code - first) * 2) !== 0) ranges.push([code, code]);
        }
      }
    }
  }
  return code => ranges.some(([first, last]) => code >= first && code <= last);
}

test('every icon the app names exists in the outlined font', () => {
  const root = path.join(__dirname, '..');
  const codes = JSON.parse(readFileSync(require.resolve('@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/MaterialIcons.json'), 'utf8'));
  const folder = path.join(root, 'node_modules/@expo-google-fonts/material-symbols/400Regular');
  const has = glyphLookup(readFileSync(path.join(folder, readdirSync(folder).find(file => file.endsWith('.ttf')))));
  assert.equal(has(codes.discord), false, 'the lookup must notice a missing icon');
  const missing = [];
  for (const file of readdirSync(path.join(root, 'src'), { recursive: true }).filter(name => name.endsWith('.tsx'))) {
    const source = readFileSync(path.join(root, 'src', file), 'utf8');
    for (const [, name] of source.matchAll(/['"]([a-z0-9]+(?:-[a-z0-9]+)*)['"]/g)) {
      // Discord keeps the solid font, the only one that has it.
      if (name in codes && name !== 'discord' && !has(codes[name])) missing.push(`${file}: ${name}`);
    }
  }
  assert.deepEqual(missing, []);
});
