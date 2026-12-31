const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtempSync, readFileSync, mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const http = require('node:http');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const shared = require('@monky/shared');
const { loadMain, fakeIpcMain } = require('./mainModules.cjs');
const { AutomationStore } = loadMain('automation/AutomationStore');
const { AutomationService } = loadMain('automation/AutomationService');
const { AutomationFiles } = loadMain('automation/automationFiles');

function profile(t) {
  const directory = mkdtempSync(join(tmpdir(), 'monky-mcp-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('tool schemas reject arbitrary commands, excessive history, ambiguous destinations and invalid event dates', () => {
  assert.equal(shared.messageLengthLimitFor(null), shared.LIMITS.MAX_MESSAGE_LENGTH);
  assert.equal(shared.messageLengthLimitFor({}), 2000);
  assert.equal(shared.messageLengthLimitFor({ maxMessageLength: 0 }), 0);
  assert.equal(shared.messageLengthLimitFor({ maxMessageLength: 80 }), 80);
  const parse = (tool, args) => shared.automationCommandSchema.safeParse({ tool, args }).success;
  assert.equal(parse('execute_js', { code: 'process.exit()' }), false);
  assert.equal(parse('list_channels', {}), false);
  assert.equal(parse('list_channels', { sessionRef: 'socket', shell: 'anything' }), false);
  assert.equal(parse('read_messages', { sessionRef: 'socket', channelId: 'chat', limit: 51 }), false);
  assert.equal(parse('send_message', { sessionRef: 'socket', channelId: 'chat', content: 'hello' }), false);
  const event = { title: 'Meeting', description: '', startsAt: 1000, endsAt: 2000, timeZone: 'UTC', location: { kind: 'voice', channelId: 'voice' } };
  assert.equal(parse('create_event', { sessionRef: 'socket', event }), true);
  assert.equal(parse('create_event', { sessionRef: 'socket', event: { ...event, endsAt: null } }), false);
  assert.equal(parse('create_event', { sessionRef: 'socket', event: { ...event, endsAt: 999 } }), false);
  assert.equal(parse('create_event', { sessionRef: 'socket', event: { ...event, timeZone: 'unknown' } }), false);
});

async function fixture(t, execute = async () => ({ ok: true, data: { connectedServers: 1 } }), capabilities = ['read'], files) {
  const store = new AutomationStore(profile(t));
  const service = new AutomationService(store, execute, undefined, files);
  t.after(() => service.close());
  const enabled = await service.mutate({ action: 'enable', enabled: true });
  assert.equal(enabled.error, undefined);
  assert.ok(enabled.snapshot.url);
  const created = await service.mutate({ action: 'save', connection: {
    name: 'Personal assistant', serverIds: ['server-a'], capabilities,
  } });
  assert.ok(created.credential);
  return { store, service, credential: created.credential, url: created.snapshot.url };
}

test('credentials are private, hashed, persistent and independently revocable', async t => {
  const { store, service, credential } = await fixture(t);
  assert.equal(store.authenticate(credential.token).name, 'Personal assistant');
  assert.equal(store.authenticate('wrong'), undefined);
  assert.equal(JSON.stringify(store.snapshot()).includes('tokenHash'), false);
  assert.equal(readFileSync(store.file, 'utf8').includes(credential.token), false);
  const reloaded = new AutomationStore(require('node:path').dirname(store.file));
  assert.equal(reloaded.authenticate(credential.token).id, credential.id);
  const rotated = await service.mutate({ action: 'rotate', id: credential.id });
  assert.ok(rotated.credential.token);
  assert.equal(store.authenticate(credential.token), undefined);
  assert.ok(store.authenticate(rotated.credential.token));
  await service.mutate({ action: 'revoke', id: credential.id });
  assert.equal(store.authenticate(rotated.credential.token), undefined);
});

test('a real MCP client discovers permitted tools and invocation still enforces grants', async t => {
  let calls = 0;
  const { service, url, credential } = await fixture(t, async () => {
    calls++;
    return { ok: true, data: { connectedServers: 1 } };
  });
  const client = new Client({ name: 'automation-test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${credential.token}` } },
  }));
  const tools = (await client.listTools()).tools;
  assert.equal(tools.length, 12);
  assert.ok(tools.some(tool => tool.name === 'read_messages' && tool.inputSchema.properties.limit.maximum === 50));
  assert.equal(tools.some(tool => tool.name === 'send_message'), false);
  assert.equal(tools.some(tool => tool.name === 'save_attachment'), false, 'saving to disk also needs the files grant');
  const result = await client.callTool({ name: 'get_state', arguments: {} });
  assert.equal(result.isError, false);
  assert.deepEqual(result.structuredContent, { connectedServers: 1 });
  const denied = await client.callTool({ name: 'send_message', arguments: {
    sessionRef: 'socket', channelId: 'chat', clientMessageId: randomUUID(), content: 'private message',
  } });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /not_authorized/);
  assert.equal(calls, 1);
  const audit = service.snapshot().audit;
  assert.equal(audit.length, 1);
  assert.equal(JSON.stringify(audit).includes('private message'), false);
  await service.mutate({ action: 'revoke', id: credential.id });
  await assert.rejects(client.listTools());
});

test('HTTP rejects missing credentials, foreign origins and hosts, invalid methods and oversized bodies', async t => {
  const { url, credential } = await fixture(t);
  const headers = { Authorization: `Bearer ${credential.token}`, 'Content-Type': 'application/json' };
  assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 401);
  assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, Origin: 'https://foreign.example' }, body: '{}' })).status, 403);
  const foreignHost = await new Promise((resolve, reject) => {
    const request = http.request(url, { method: 'POST', headers: { ...headers, Host: 'foreign.example' } }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    request.on('error', reject);
    request.end('{}');
  });
  assert.equal(foreignHost, 403);
  assert.equal((await fetch(url, { headers })).status, 405);
  assert.equal((await fetch(url + '/other', { method: 'POST', headers, body: '{}' })).status, 404);
  assert.equal((await fetch(url, { method: 'POST', headers, body: 'invalid' })).status, 400);
  assert.equal((await fetch(url, { method: 'POST', headers, body: 'x'.repeat(65537) })).status, 413);
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

async function attachmentHost(t, files) {
  let downloads = 0;
  const host = http.createServer((request, response) => {
    const file = files[request.url];
    downloads++;
    if (!file) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(file);
  });
  await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => host.close(resolve)));
  return { base: `http://127.0.0.1:${host.address().port}`, downloads: () => downloads };
}

async function mcpClient(t, url, token) {
  const client = new Client({ name: 'attachment-test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}

test('attachments reach the assistant as media, text or a saved file, never as an address', async t => {
  const host = await attachmentHost(t, { '/attachments/photo.png': PNG, '/attachments/notes.txt': Buffer.from('olá'), '/attachments/movie.mp4': Buffer.from('movie') });
  const metadata = {
    photo: { name: 'photo.png', mimeType: 'image/png', sizeBytes: PNG.length, path: '/attachments/photo.png' },
    notes: { name: 'notes.txt', mimeType: 'text/plain', sizeBytes: 4, path: '/attachments/notes.txt' },
    movie: { name: 'movie.mp4', mimeType: 'video/mp4', sizeBytes: 5, path: '/attachments/movie.mp4' },
    huge: { name: 'huge.png', mimeType: 'image/png', sizeBytes: shared.AUTOMATION_INLINE_MAX_BYTES + 1, path: '/attachments/huge.png' },
  };
  const folder = join(profile(t), 'saved');
  const { url, credential } = await fixture(t, async command => {
    const { path: address, ...attachment } = metadata[command.args.attachmentId];
    return { ok: true, data: { attachment, url: host.base + address } };
  }, ['read', 'files'], new AutomationFiles(folder));
  const client = await mcpClient(t, url, credential.token);
  const read = id => client.callTool({ name: 'read_attachment', arguments: { sessionRef: 'socket', attachmentId: id } });

  const photo = await read('photo');
  assert.equal(photo.isError, false);
  assert.deepEqual(photo.content[1], { type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' });
  assert.deepEqual(photo.structuredContent, { attachment: { name: 'photo.png', mimeType: 'image/png', sizeBytes: PNG.length } });
  assert.equal(JSON.stringify(photo.structuredContent).includes(host.base) || photo.content[0].text.includes(host.base), false);
  assert.deepEqual((await read('notes')).content[1], { type: 'text', text: 'olá' });

  const before = host.downloads();
  assert.match((await read('movie')).content[0].text, /inline_unavailable/);
  assert.match((await read('huge')).content[0].text, /too_large/);
  assert.equal(host.downloads(), before, 'files the model cannot receive are refused before downloading');

  const saved = await client.callTool({ name: 'save_attachment', arguments: { sessionRef: 'socket', attachmentId: 'movie' } });
  assert.equal(saved.isError, false);
  assert.equal(require('node:path').dirname(saved.structuredContent.path), folder);
  assert.equal(readFileSync(saved.structuredContent.path, 'utf8'), 'movie');
  const again = await client.callTool({ name: 'save_attachment', arguments: { sessionRef: 'socket', attachmentId: 'movie' } });
  assert.notEqual(again.structuredContent.path, saved.structuredContent.path, 'a second copy never overwrites the first');
});

test('local files are attached only with the files grant and only as absolute regular files', async t => {
  const directory = profile(t);
  const file = join(directory, 'report.png');
  writeFileSync(file, PNG);
  let received;
  const execute = async (command, _grant, _signal, files) => {
    received = files;
    return { ok: true, data: { message: {
      id: command.args.clientMessageId, channelId: 'chat', userId: 'me', nickname: 'Me', content: '', createdAt: 1, editedAt: null,
      deleted: false, hidden: false, isBot: false, forwarded: false, replyTo: null, reactions: [], attachments: [], pollId: null,
    } } };
  };
  const { service, store, credential } = await fixture(t, execute, ['send_messages']);
  const send = filePaths => service.run(store.get(credential.id), { tool: 'send_message', args: {
    sessionRef: 'socket', channelId: 'chat', content: '', clientMessageId: randomUUID(), filePaths,
  } }, new AbortController().signal);
  assert.deepEqual(await send([file]), { ok: false, code: 'not_authorized' });
  assert.equal(received, undefined, 'nothing is read without the files grant');

  await service.mutate({ action: 'save', connection: { id: credential.id, name: 'Personal assistant', serverIds: ['server-a'], capabilities: ['send_messages', 'files'] } });
  assert.equal((await send([file])).ok, true);
  assert.equal(received.length, 1);
  assert.equal(received[0].name, 'report.png');
  assert.equal(received[0].mime, 'image/png');
  assert.ok(Buffer.from(received[0].data).equals(PNG));
  assert.deepEqual(await send(['report.png']), { ok: false, code: 'invalid_input' });
  assert.deepEqual(await send([join(directory, 'missing.png')]), { ok: false, code: 'not_found' });
  assert.deepEqual(await send([directory]), { ok: false, code: 'invalid_input' });
});

test('direct-message attachments are read by the main process from the encrypted store', async t => {
  const reads = [];
  const files = new AutomationFiles(join(profile(t), 'saved'), (peer, messageId, fileId) => {
    reads.push([peer, messageId, fileId]);
    if (fileId !== 'photo') throw new Error('Not downloaded yet');
    return { name: 'photo.png', mime: 'image/png', data: PNG };
  });
  let executed = 0;
  const { service, store, credential } = await fixture(t, async () => { executed++; return { ok: false, code: 'failed' }; }, ['direct_messages'], files);
  const read = fileId => service.run(store.get(credential.id), { tool: 'read_dm_attachment', args: { peer: 'friend', messageId: 'm', fileId } },
    new AbortController().signal);
  const result = await read('photo');
  assert.equal(result.ok, true);
  assert.deepEqual(result.content, [{ type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' }]);
  assert.deepEqual(await read('pending'), { ok: false, code: 'not_found' });
  assert.deepEqual(reads, [['friend', 'm', 'photo'], ['friend', 'm', 'pending']]);
  assert.equal(executed, 0, 'the renderer is not involved');
  const saved = await service.run(store.get(credential.id), { tool: 'save_dm_attachment', args: { peer: 'friend', messageId: 'm', fileId: 'photo' } },
    new AbortController().signal);
  assert.deepEqual(saved, { ok: false, code: 'not_authorized' }, 'saving to disk also needs the files grant');
});

test('revocation cancels in-flight work and discards its late content', async t => {
  let complete;
  let executionSignal;
  const { service, store, credential } = await fixture(t, (_command, _grant, signal) => {
    executionSignal = signal;
    return new Promise(resolve => { complete = resolve; });
  });
  const pending = service.run(store.get(credential.id), { tool: 'get_state', args: {} }, new AbortController().signal);
  await service.mutate({ action: 'revoke', id: credential.id });
  assert.equal(executionSignal.aborted, true);
  complete({ ok: true, data: { connectedServers: 42 } });
  assert.deepEqual(await pending, { ok: false, code: 'cancelled' });
});

test('disconnecting an MCP request cancels its executor', { timeout: 5000 }, async t => {
  let started;
  const running = new Promise(resolve => { started = resolve; });
  let cancelled;
  const stopped = new Promise(resolve => { cancelled = resolve; });
  const { url, credential } = await fixture(t, (_command, _grant, signal) => new Promise(resolve => {
    signal.addEventListener('abort', () => { cancelled(); resolve({ ok: false, code: 'cancelled' }); }, { once: true });
    started();
  }));
  const client = new Client({ name: 'cancel-test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${credential.token}` } },
  }));
  const controller = new AbortController();
  const request = client.callTool({ name: 'get_state', arguments: {} }, undefined, { signal: controller.signal });
  const rejected = assert.rejects(request);
  await running;
  controller.abort();
  await rejected;
  await stopped;
});

test('invalid IPC data and unrecognized output cannot cross the boundary', async t => {
  const { service, store, credential } = await fixture(t, async () => ({ ok: true, data: { connectedServers: 1, password: 'secret' } }));
  assert.equal((await service.mutate({ action: 'enable', enabled: 'yes' })).error, 'invalid_input');
  const result = await service.run(store.get(credential.id), { tool: 'get_state', args: {} }, new AbortController().signal);
  assert.deepEqual(result, { ok: false, code: 'failed' });
  for (let index = 0; index < 105; index++) store.record({ connection: 'assistant', tool: 'get_state', destination: '', timestamp: index, result: 'completed' });
  assert.equal(store.snapshot().audit.length, 100);
  assert.equal(store.snapshot().audit[0].timestamp, 5);
});

test('profiles use independent ports and occupied ports never displace another instance', async t => {
  const a = await fixture(t);
  const b = await fixture(t);
  assert.notEqual(a.url, b.url);
  await b.service.close();
  const store = new AutomationStore(profile(t));
  store.setPort(Number(new URL(a.url).port));
  const service = new AutomationService(store, async () => ({ ok: false, code: 'not_ready' }));
  t.after(() => service.close());
  const occupied = await service.mutate({ action: 'enable', enabled: true });
  assert.equal(occupied.snapshot.url, null);
  assert.equal(occupied.snapshot.error, 'port_unavailable');
  const changed = await service.mutate({ action: 'change_port' });
  assert.ok(changed.snapshot.url);
  assert.notEqual(changed.snapshot.url, a.url);
});

test('unreadable storage does not crash startup or overwrite the previous file', t => {
  const directory = profile(t);
  const file = join(directory, 'automation.json');
  writeFileSync(file, '{broken');
  const store = new AutomationStore(directory);
  assert.equal(store.loadError, 'storage_failed');
  assert.equal(store.enabled, false);
  assert.equal(readFileSync(file, 'utf8'), '{broken');
  const failed = new AutomationStore(profile(t));
  mkdirSync(failed.file);
  assert.throws(() => failed.mutate({ action: 'enable', enabled: true }));
  assert.equal(failed.enabled, false);
});

test('IPC accepts only the main frame, correlates replies and cancels pending work on navigation', async t => {
  const { registerAutomationIpc } = loadMain('ipc/automationIpc');
  const { IpcRegistry } = loadMain('ipc/registry');
  const contents = new EventEmitter();
  contents.mainFrame = {};
  contents.isDestroyed = () => false;
  const sent = [];
  contents.send = (...args) => sent.push(args);
  const ipc = fakeIpcMain();
  const registry = new IpcRegistry(ipc, { main: () => contents });
  const service = registerAutomationIpc(registry, { webContents: contents }, profile(t));
  t.after(async () => { registry.dispose(); await service.close(); });
  const invoke = (channel, ...args) => ipc.handlers.get(channel)({ sender: contents, senderFrame: contents.mainFrame }, ...args);
  assert.throws(() => ipc.handlers.get(shared.AUTOMATION_IPC.snapshot)({ sender: contents, senderFrame: {} }));
  await invoke(shared.AUTOMATION_IPC.ready);
  await service.mutate({ action: 'enable', enabled: true });
  const created = await service.mutate({ action: 'save', connection: { name: 'IPC', serverIds: ['a'], capabilities: ['read'] } });
  const store = service.store;
  const running = service.run(store.get(created.credential.id), { tool: 'get_state', args: {} }, new AbortController().signal);
  const request = sent.find(([channel]) => channel === shared.AUTOMATION_REQUEST)[1];
  const validated = shared.automationRequestSchema.parse(request);
  assert.deepEqual(validated.grant, { serverIds: ['a'], capabilities: ['read'] });
  await invoke(shared.AUTOMATION_IPC.reply, { requestId: request.requestId, result: { ok: true, data: { connectedServers: 2 } } });
  assert.deepEqual(await running, { ok: true, data: { connectedServers: 2 } });
  const cancelled = service.run(store.get(created.credential.id), { tool: 'get_state', args: {} }, new AbortController().signal);
  contents.emit('did-start-navigation', {}, 'app://monky', false, true);
  assert.deepEqual(await cancelled, { ok: false, code: 'cancelled' });
  assert.ok(sent.some(([channel]) => channel === shared.AUTOMATION_CANCEL));
});
