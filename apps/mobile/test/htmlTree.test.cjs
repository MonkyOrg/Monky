// The phone reads the Markdown the core renders, so it shows the formatting the desktop shows.
const assert = require('node:assert/strict');
const test = require('node:test');
const { MentionMatcher } = require('@monky/shared');
const { renderMarkdown } = require('@monky/client-core');
const { classesOf, parseHtml, textOf } = require('../src/app/htmlTree.ts');

const element = (nodes, tag) => nodes.find(node => typeof node !== 'string' && node.tag === tag);

test('formatting, links and mentions come back as the elements the renderer made, with the text as typed', () => {
  const html = renderMarkdown('**forte** _ênfase_ ~~riscado~~ `a < b` [site](https://monky.app) @Ana & <b>', {
    mentions: new MentionMatcher(['Ana']), currentNickname: 'Ana',
  });
  const [paragraph] = parseHtml(html);
  assert.equal(paragraph.tag, 'p');
  assert.deepEqual(paragraph.children.filter(node => typeof node !== 'string').map(node => node.tag),
    ['strong', 'em', 'del', 'code', 'a', 'span']);
  assert.equal(textOf(element(paragraph.children, 'code')), 'a < b');
  assert.equal(element(paragraph.children, 'a').attrs.href, 'https://monky.app');
  const mention = element(paragraph.children, 'span');
  assert.deepEqual(classesOf(mention), ['chat-mention', 'chat-mention-me']);
  assert.equal(textOf(mention), '@Ana');
  assert.match(textOf(paragraph), /& <b>$/, 'typed markup stays text');
});

test('a code block keeps its language, its lines and the code exactly as typed', () => {
  const source = 'const a = "<x>";\nif (a) return 1;';
  const [block] = parseHtml(renderMarkdown('```ts\n' + source + '\n```'));
  assert.deepEqual(classesOf(block), ['md-code']);
  const code = (function find(nodes) {
    for (const node of nodes) {
      if (typeof node === 'string') continue;
      if (node.tag === 'code') return node;
      const inner = find(node.children);
      if (inner) return inner;
    }
  })(block.children);
  assert.equal(textOf(code), source);
  assert.ok(code.children.some(node => typeof node !== 'string' && classesOf(node).some(name => name.startsWith('hljs-'))),
    'the code arrives highlighted');
});

test('lists, quotes and line breaks keep their structure', () => {
  const nodes = parseHtml(renderMarkdown('> citação\n> segunda\n\n3. três\n4. quatro'));
  const quote = element(nodes, 'blockquote');
  assert.equal(textOf(quote), 'citação\nsegunda');
  const list = element(nodes, 'ol');
  assert.equal(list.attrs.start, '3');
  assert.deepEqual(list.children.map(textOf), ['três', 'quatro']);
});
