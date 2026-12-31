const test = require('node:test');
const assert = require('node:assert/strict');
const { keyboardOffset } = require('../src/app/keyboardOffset.ts');

// What KeyboardAvoidingView pads the screen by.
const padding = (screen, keyboardTop, header) =>
  Math.max(screen.y + screen.height - (keyboardTop - keyboardOffset(header, screen.y)), 0);

test('a screen laid out below the header rises exactly to the keyboard', () => {
  // Measured on the Android emulator: the header is 117 tall and the keyboard starts at 578.
  assert.equal(padding({ y: 117, height: 797 }, 578, 117), 117 + 797 - 578);
});

test('a screen whose position does not include the header still counts it', () => {
  assert.equal(padding({ y: 0, height: 797 }, 578, 117), 117 + 797 - 578);
});
