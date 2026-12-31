import assert from 'node:assert/strict';
import test from 'node:test';
import { ACCENT_COLORS, ACCENT_NAMES, accentTones, restoreAccent } from '../src';

const CARD = '#1c232d';

function luminance(color: string): number {
  const [r, g, b] = [1, 3, 5].map(at => {
    const value = Number.parseInt(color.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

test('white text reads on every accent and its tones, and every accent shows on a card', () => {
  for (const name of ACCENT_NAMES) {
    const { primary, hover, active } = accentTones(name);
    for (const tone of [primary, hover, active]) assert.ok(contrast('#ffffff', tone) >= 4.5, `${name} ${tone}`);
    assert.ok(contrast(primary, CARD) >= 3, name);
  }
});

test('the default accent keeps the tones the app has always had', () => {
  assert.deepEqual(accentTones('indigo'), { primary: '#5865f2', hover: '#4752c4', active: '#3c45a5' });
});

test('a saved accent that is not offered falls back to the default', () => {
  assert.equal(restoreAccent('teal'), 'teal');
  for (const saved of ['toString', ACCENT_COLORS.teal, '', null, undefined, 3]) assert.equal(restoreAccent(saved), 'indigo');
});
