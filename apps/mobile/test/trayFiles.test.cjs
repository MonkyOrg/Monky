// Files picked and not sent yet belong to the channel, not to the screen: leaving it and coming back finds
// them there, with their uploads going on meanwhile.
const assert = require('node:assert/strict');
const test = require('node:test');
const { LIMITS } = require('@monky/shared');
const { ChatStore, EventBus } = require('@monky/client-core');
const { PostDraft, TrayFiles } = require('../src/app/trayFiles.ts');

/** The server's side, recorded: each upload waits for the test to finish or refuse it. */
function server() {
  const uploads = [];
  const errors = [];
  const start = async (file, progress) => {
    const upload = { name: file.name, progress, cancelled: false };
    const promise = new Promise((resolve, reject) => {
      upload.finish = () => resolve({ id: `stored-${file.name}` });
      upload.refuse = reject;
    });
    uploads.push(upload);
    return { promise, cancel: () => { upload.cancelled = true; upload.refuse(new Error('cancelled')); } };
  };
  return { uploads, errors, start, failed: error => errors.push(error.message) };
}

const file = name => ({ uri: `file:///cache/${name}`, name });
const settle = () => new Promise(resolve => setImmediate(resolve));
const names = files => files.items.map(item => item.name);
const chat = () => new ChatStore(new EventBus());

test('files wait in their channel, and their uploads go on, while the screen is away', async () => {
  const [store, host] = [chat(), server()];
  const left = store.unsentFilesOf('general', TrayFiles);
  let drawn = 0;
  const close = left.subscribe(() => { drawn++; });
  void left.add([file('beach.jpg'), file('notes.pdf')], host.start, host.failed);
  await settle();
  assert.deepEqual(names(left), ['beach.jpg', 'notes.pdf'], 'every file shows at once');
  close();
  const before = drawn;
  host.uploads[0].finish();
  await settle();
  host.uploads[1].finish();
  await settle();
  assert.equal(drawn, before, 'a closed screen is not drawn');
  assert.deepEqual(names(store.unsentFilesOf('other', TrayFiles)), []);
  const back = store.unsentFilesOf('general', TrayFiles);
  assert.deepEqual(back.items.map(item => item.meta?.id), ['stored-beach.jpg', 'stored-notes.pdf']);
  assert.ok(host.uploads.every(upload => !upload.cancelled));
});

test('removing a file cancels its upload, and one refused by the server leaves with an explanation', async () => {
  const host = server();
  const files = new TrayFiles();
  void files.add([file('a'), file('b'), file('c'), file('d')], host.start, host.failed);
  await settle();
  files.remove(files.items[1].key);
  files.remove(files.items[0].key);
  await settle();
  assert.equal(host.uploads[0].cancelled, true);
  assert.deepEqual(host.uploads.map(upload => upload.name), ['a', 'c'], 'a file removed while waiting is never sent');
  host.uploads[1].refuse(new Error('full'));
  await settle();
  assert.deepEqual([names(files), host.errors], [['d'], ['full']]);
  files.clear();
  await settle();
  assert.deepEqual([names(files), host.uploads[2].cancelled, host.errors], [[], true, ['full']]);
});

test('a file removed before its upload begins is cancelled as soon as it does', async () => {
  const host = server();
  const files = new TrayFiles();
  let open;
  const opened = new Promise(resolve => { open = resolve; });
  void files.add([file('slow')], async (...args) => { await opened; return host.start(...args); }, host.failed);
  files.clear();
  open();
  await settle();
  assert.deepEqual([names(files), host.uploads[0].cancelled, host.errors], [[], true, []]);
});

test('coming back late sends again what the server is about to let go of', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  const host = server();
  const files = new TrayFiles();
  void files.add([file('old')], host.start, host.failed);
  await settle();
  host.uploads[0].finish();
  await settle();
  void files.renew(host.start, host.failed);
  await settle();
  assert.equal(host.uploads.length, 1, 'a recent file is still there');
  t.mock.timers.setTime(LIMITS.ATTACHMENT_PENDING_TTL_MS * 0.75);
  void files.renew(host.start, host.failed);
  await settle();
  assert.equal(files.items[0].meta, undefined, 'the message waits for it');
  host.uploads[1].finish();
  await settle();
  assert.equal(files.items[0].meta.id, 'stored-old');
});

test('a new post is kept whole until it is published or the forum is lost', async () => {
  const [store, host] = [chat(), server()];
  const draft = store.unsentFilesOf('forum', PostDraft);
  draft.edit({ title: 'Trip' });
  draft.edit({ content: 'photos', conceal: { reason: 'surprise' } });
  void draft.files.add([file('beach.jpg')], host.start, host.failed);
  await settle();
  const back = store.unsentFilesOf('forum', PostDraft);
  assert.deepEqual([back.fields, names(back.files)], [{ title: 'Trip', content: 'photos', conceal: { reason: 'surprise' } }, ['beach.jpg']]);
  store.revokeChannel('forum');
  assert.deepEqual([back.fields, names(back.files), host.uploads[0].cancelled], [{ title: '', content: '' }, [], true]);
});
