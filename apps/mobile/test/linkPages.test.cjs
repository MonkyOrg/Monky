const test = require('node:test');
const assert = require('node:assert/strict');
const { linkPageReader } = require('../src/app/linkPages.ts');

function reading({ hosts, pages, allows = () => true }) {
  const read = [];
  const reader = linkPageReader({
    resolve: async host => hosts[host] ?? [],
    read: async (url, addresses) => { read.push([url, addresses]); return { status: 200, location: null, contentType: 'text/html; charset=utf-8', body: 'page', ...pages[url] }; },
  });
  return { read, open: url => reader({ url: new URL(url), allows, contentType: 'text/html', maxBytes: 1000, timeoutMs: 1000, userAgent: 'Monky' }) };
}

test('a page is read only from the public addresses of its host', async () => {
  const { read, open } = reading({ hosts: { 'site.com': ['192.168.0.1', '93.184.216.34'] }, pages: {} });
  assert.equal((await open('https://site.com/a')).body, 'page');
  assert.deepEqual(read, [['https://site.com/a', ['93.184.216.34']]]);
});

test('a private host is never called, directly or through a redirect', async () => {
  const { read, open } = reading({
    hosts: { 'home.example': ['192.168.0.1'], 'site.com': ['93.184.216.34'], '::1': ['::1'] },
    pages: { 'https://site.com/': { status: 302, location: 'http://home.example/admin' } },
  });
  assert.equal(await open('http://home.example/'), null);
  assert.equal(await open('http://[::1]/'), null);
  assert.equal(await open('https://site.com/'), null);
  assert.deepEqual(read.map(([url]) => url), ['https://site.com/']);
});

test('redirects are followed from the current address, up to a limit, and the final one is reported', async () => {
  const hosts = { 'site.com': ['93.184.216.34'] };
  const moved = reading({ hosts, pages: { 'https://site.com/a': { status: 301, location: '/b' } } });
  assert.equal((await moved.open('https://site.com/a')).url.href, 'https://site.com/b');
  const loop = reading({ hosts, pages: { 'https://site.com/a': { status: 301, location: '/a' } } });
  assert.equal(await loop.open('https://site.com/a'), null);
  assert.equal(loop.read.length, 6);
  const file = reading({ hosts, pages: { 'https://site.com/a': { status: 301, location: 'file:///etc/hosts' } } });
  assert.equal(await file.open('https://site.com/a'), null);
});

test('other content types and refused addresses give no page', async () => {
  const hosts = { 'site.com': ['93.184.216.34'] };
  assert.equal(await reading({ hosts, pages: { 'https://site.com/': { contentType: 'image/png' } } }).open('https://site.com/'), null);
  const refused = reading({ hosts, pages: {}, allows: () => false });
  assert.equal(await refused.open('https://site.com/'), null);
  assert.equal(refused.read.length, 0);
});
