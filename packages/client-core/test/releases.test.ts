import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReleaseHistoryResult } from '@monky/shared';
import { ReleaseHistory, choosePhoneUpdate, fetchPhoneUpdate } from '../src';

const release = (version: string, { files = ['Monky-android.apk'], ...rest }: { files?: string[]; draft?: boolean } = {}) => ({
  tag_name: `v${version}`, prerelease: version.includes('-'), assets: files.map(name => ({ name, browser_download_url: 'https://x.test' })), ...rest,
});
const query = { installed: '43.5.2', beta: false, platform: 'android' } as const;

test('a newer version is told only when it can be installed on this phone', () => {
  assert.deepEqual(choosePhoneUpdate([release('43.5.3')], query),
    { version: '43.5.3', url: 'https://github.com/MonkyOrg/Monky/releases/tag/v43.5.3' });
  assert.equal(choosePhoneUpdate([release('43.5.3', { files: ['Monky-Setup.exe'] })], query), null);
  assert.equal(choosePhoneUpdate([release('43.5.3')], { ...query, platform: 'ios' }), null);
  assert.equal(choosePhoneUpdate([release('43.5.2')], query), null);
  assert.equal(choosePhoneUpdate([null, { tag_name: 'nightly' }, release('44.0.0', { draft: true })], query), null);
});

test('betas count only for who asked for them, and the newest with a file wins', () => {
  const list = [release('43.6.0-beta', { files: [] }), release('43.5.4-beta'), release('43.5.3'), release('43.5.3-beta')];
  assert.equal(choosePhoneUpdate(list, query)?.version, '43.5.3');
  assert.equal(choosePhoneUpdate(list, { ...query, beta: true })?.version, '43.5.4-beta');
  assert.equal(choosePhoneUpdate([release('43.5.3')], { ...query, installed: '43.5.3-beta' })?.version, '43.5.3', 'a stable replaces its own beta');
});

test('a refused or failed answer is an error, not "up to date"', async () => {
  await assert.rejects(fetchPhoneUpdate(query, async () => new Response('', { status: 403 })), /403/);
  const urls: string[] = [];
  const answer = (body: unknown) => async (url: string) => { urls.push(url); return new Response(JSON.stringify(body)); };
  assert.equal((await fetchPhoneUpdate(query, answer(release('43.5.3'))))?.version, '43.5.3');
  assert.equal((await fetchPhoneUpdate({ ...query, beta: true }, answer([release('43.5.4-beta')])))?.version, '43.5.4-beta');
  assert.match(urls[0], /\/releases\/latest$/);
  assert.match(urls[1], /\/releases\?per_page=\d+$/);
});

test('older versions come a page at a time, once per number, and a failed page is read again', async () => {
  const entry = (version: string) => ({ version, body: '', url: '', publishedAt: null });
  const pages: ReleaseHistoryResult[] = [
    { ok: false, error: 'offline' },
    { ok: true, hasMore: true, entries: [entry('3.0.0'), entry('2.1.0'), entry('2.1.0-beta')] },
    { ok: true, hasMore: false, entries: [entry('2.1.0-beta'), entry('2.0.0')] },
  ];
  const asked: number[] = [];
  const history = new ReleaseHistory('3.0.0-beta', async page => { asked.push(page); return pages.shift() ?? { ok: false }; });
  await assert.rejects(history.loadMore(), /offline/);
  assert.equal(history.state, 'error');
  assert.deepEqual((await history.loadMore()).map(({ version }) => version), ['2.1.0'], 'the version on screen is not its own past');
  const last = history.loadMore();
  assert.deepEqual(await history.loadMore(), [], 'one page at a time');
  assert.deepEqual((await last).map(({ version }) => version), ['2.0.0']);
  assert.equal(history.state, 'done');
  assert.deepEqual(asked, [1, 1, 2]);
});
