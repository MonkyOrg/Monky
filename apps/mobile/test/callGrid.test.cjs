const assert = require('node:assert/strict');
const test = require('node:test');
const { callGrid, isCallOnSide, rowsOf } = require('../src/app/call/callGrid.ts');

const phone = { width: 412, height: 915 };
const room = { width: 388, height: 680 };

test('up to three people stand one per row and fit the phone without scrolling', () => {
  for (const people of [1, 2, 3]) {
    const { columns, height } = callGrid(people, 0, room, phone);
    assert.equal(columns, 1);
    assert.ok(height * people + 8 * (people - 1) <= room.height, `${people} people overflow`);
  }
  // A small phone shrinks the cards instead of pushing the third person out of sight.
  assert.equal(callGrid(3, 0, { width: 336, height: 440 }, { width: 360, height: 640 }).height, 141);
});

test('more people go side by side, and a card never gets too small to recognize someone', () => {
  assert.equal(callGrid(4, 0, room, phone).columns, 2);
  assert.deepEqual(callGrid(20, 0, room, phone), { columns: 2, height: 124 });
  assert.equal(callGrid(3, 0, { width: 744, height: 900 }, { width: 768, height: 1100 }).columns, 3);
});

test('a phone on its side fills the grid the web fills', () => {
  const side = { width: 915, height: 412 };
  assert.equal(isCallOnSide(side), true);
  assert.equal(isCallOnSide(phone), false);
  assert.deepEqual([1, 3, 4, 5, 6, 7].map(people => callGrid(people, 0, { width: 800, height: 330 }, side).columns), [1, 3, 2, 3, 3, 4]);
});

test('rows keep everyone, in order', () => {
  assert.deepEqual(rowsOf([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});
