const test = require('node:test');
const assert = require('node:assert/strict');
const { createServerInviteLink } = require('@monky/shared');
const { renderMarkdown } = require('@monky/client-core');
const { parseHtml } = require('../src/app/htmlTree.ts');
const { messageLinks } = require('../src/app/messageLinks.ts');

const linksOf = (text, files) => messageLinks(parseHtml(renderMarkdown(text)), files);

test('each page gets one card, whatever its formatting and anchor', () => {
  assert.deepEqual(linksOf('**https://site.com/a** e https://site.com/a#fim e https://outro.com/').pages, ['https://site.com/a', 'https://outro.com/']);
});

test('links in code, local addresses and the files of the message get none', () => {
  assert.deepEqual(linksOf('`https://site.com/a` http://localhost:3000/ https://files.com/x.png', ['https://files.com/x.png']).pages, []);
});

test('an invitation is a server card, once, and never a page', () => {
  const invite = createServerInviteLink({ v: 1, host: 'monky.example.com', port: 3000, name: 'Amigos' });
  const { invites, pages } = linksOf(`${invite} ${invite}`);
  assert.equal(invites.length, 1);
  assert.equal(invites[0].invite.host, 'monky.example.com');
  assert.deepEqual(pages, []);
});
