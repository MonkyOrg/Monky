import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyTextEdit, linePrefixEdit, linkEdit, normalizeLinkAddress, wrapTextEdit, type TextEdit } from '../src';

const range = (value: string, part: string) => ({ start: value.indexOf(part), end: value.indexOf(part) + part.length });
const result = (value: string, edit: TextEdit) => {
  const text = applyTextEdit(value, edit);
  return [text, text.slice(edit.selection.start, edit.selection.end)];
};

test('a mark goes around the selection and comes off again, from inside or outside it', () => {
  assert.deepEqual(result('um dois', wrapTextEdit('um dois', range('um dois', 'dois'), '**')), ['um **dois**', 'dois']);
  assert.deepEqual(result('um **dois**', wrapTextEdit('um **dois**', range('um **dois**', 'dois'), '**')), ['um dois', 'dois']);
  assert.deepEqual(result('um **dois**', wrapTextEdit('um **dois**', range('um **dois**', '**dois**'), '**')), ['um dois', 'dois']);
});

test('italic and bold share the asterisk without eating each other', () => {
  const italic = (value: string) => result(value, wrapTextEdit(value, range(value, 'a'), '*'))[0];
  const bold = (value: string) => result(value, wrapTextEdit(value, range(value, 'a'), '**'))[0];
  assert.equal(italic('**a**'), '***a***');
  assert.equal(italic('***a***'), '**a**');
  assert.equal(bold('***a***'), '*a*');
  assert.equal(bold('*a*'), '***a***');
});

test('a list, title or quote marks whole lines, trades an earlier mark and comes off when every line has it', () => {
  const value = 'um\n> dois\ntrês';
  const edit = linePrefixEdit(value, { start: 1, end: value.length }, 'numbered');
  assert.equal(applyTextEdit(value, edit), '1. um\n2. dois\n3. três');
  assert.equal(applyTextEdit('- a\n- b', linePrefixEdit('- a\n- b', { start: 0, end: 7 }, 'bullet')), 'a\nb');
  assert.equal(applyTextEdit('# a', linePrefixEdit('# a', { start: 3, end: 3 }, 'heading', 2)), '## a');
  assert.deepEqual(linePrefixEdit('oi', { start: 2, end: 2 }, 'quote').selection, { start: 4, end: 4 });
});

test('a link completes a bare site, refuses other schemes and escapes what would break the Markdown', () => {
  assert.equal(normalizeLinkAddress('www.exemplo.com/a'), 'https://www.exemplo.com/a');
  assert.equal(normalizeLinkAddress('example.com/docs?q=1#part'), 'https://example.com/docs?q=1#part');
  assert.equal(normalizeLinkAddress('example.com/?next=https://other.example/'), 'https://example.com/?next=https://other.example/');
  assert.equal(normalizeLinkAddress('example.com:8443/a b'), 'https://example.com:8443/a%20b');
  assert.equal(normalizeLinkAddress('http://example.com/'), 'http://example.com/');
  for (const bad of ['javascript:alert(1)', 'data:text/html,test', 'file:///tmp/test', 'ftp://a.com', 'custom.example://path',
    'texto solto', 'not-address', 'localhost', '//example.com', 'www.', 'user@example.com', '']) assert.equal(normalizeLinkAddress(bad), null, bad);
  assert.equal(linkEdit({ start: 0, end: 0 }, 'a]b', 'https://a.com/(x)').text, '[a\\]b](https://a.com/%28x%29)');
});
