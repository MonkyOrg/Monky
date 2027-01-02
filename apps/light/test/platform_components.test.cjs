const assert = require('node:assert/strict');
const { execFile, execFileSync, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { buildDirectory, nativeExecutable } = require('./native_test_paths.cjs');

function run(component, args) {
  const result = spawnSync(nativeExecutable(component), args, {
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 128 * 1024,
  });
  if (result.error) {
    throw new Error(`${component}: ${result.stderr || result.stdout}`, { cause: result.error });
  }
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stderr;
}

test('native SDK links and initializes crypto/audio processing without physical devices', () => {
  run('monky-light-sdk-check', []);
});

test('native identity persistence owns only disposable profiles', () => {
  run('monky-light-platform-test', [buildDirectory]);
});

test('native profile identity preserves device IDs and refuses inconsistent state', () => {
  run('monky-light-profile-test', [buildDirectory]);
});

test('native invitation links decode like the shared parser', () => {
  run('monky-light-invite-test', []);
});

test('opening without a command line reuses or asks for the server and never stores a password', () => {
  run('monky-light-standalone-test', []);
});

test('native application loop waits for events and enforces deadlines and queue bounds', () => {
  run('monky-light-loop-test', []);
});

test('synthetic native audio measures PCM and drains callbacks without touching hardware', () => {
  run('monky-light-audio-fixture-test', []);
});

test('native protocol session validates admission, policies, deadlines and RPC generations', () => {
  run('monky-light-session-test', []);
});

test('native media lifecycle rejects invalid devices and cancels owned work', () => {
  run('monky-light-media-lifecycle-test', []);
});

test('native P2P engines exchange decoded synthetic PCM and stop devices under mute/deafen', () => {
  const log = run('monky-light-media-loopback-test', []);
  assert.doesNotMatch(log, /ufrag|pwd:|candidate/iu, 'A call must not log addresses or ICE passwords');
});

test('native tray state follows the session and turns menu rows into core commands', () => {
  run('monky-light-tray-test', []);
});

test('a newer Light is offered only from a valid answer that carries it', () => {
  run('monky-light-update-test', []);
});

test('the version question is bounded and never holds the program', { skip: process.platform !== 'win32' }, async t => {
  const asked = [];
  const server = http.createServer((request, response) => {
    asked.push(request.url);
    if (request.url === '/silent') return;
    response.statusCode = request.url === '/refused' ? 403 : 200;
    if (request.url !== '/endless') return response.end('[]');
    const more = () => { while (!response.destroyed && response.write(Buffer.alloc(16 * 1024, 32))); };
    response.on('drain', more);
    more();
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await promisify(execFile)(nativeExecutable('monky-light-update-test'), [`http://127.0.0.1:${server.address().port}`],
    { timeout: 30_000 });
  assert.deepEqual(asked, ['/list?per_page=10', '/refused', '/endless', '/silent']);
});

test('the Windows program declares the current controls and its DPI support',
  { skip: process.platform !== 'win32' }, () => {
    const program = readFileSync(nativeExecutable('monky-light')).toString('latin1');
    // The manifest tool may reorder attributes and add namespace prefixes.
    assert.match(program, /Microsoft\.Windows\.Common-Controls/u);
    assert.match(program, /dpiAware[^>]*>true</u);
  });

test('the Windows program carries its icon, its name, and opens no console on a double click',
  { skip: process.platform !== 'win32' }, () => {
    const program = readFileSync(nativeExecutable('monky-light'));
    const icon = readFileSync(path.join(__dirname, '..', 'resources', 'monky-light.ico'));
    for (let entry = 6; entry < 6 + icon.readUInt16LE(4) * 16; entry += 16) {
      const offset = icon.readUInt32LE(entry + 12);
      assert.ok(program.includes(icon.subarray(offset, offset + icon.readUInt32LE(entry + 8))),
        `The program lacks the ${icon[entry] || 256} px icon`);
    }
    assert.ok(program.includes(Buffer.from('FileDescription\0', 'utf16le')));
    assert.ok(program.includes(Buffer.from('Monky Light\0', 'utf16le')));
    assert.match(program.toString('latin1'), /consoleAllocationPolicy[^>]*>detached</u);
  });

test('macOS transport fixtures share the production bundle network policy, not its identity',
  { skip: process.platform !== 'darwin' }, () => {
    for (const [target, identifier] of [
      ['monky-light', 'org.monky.light'],
      ['monky-light-websocket-fixture', 'org.monky.light.websocket-fixture'],
    ]) {
      const info = path.join(path.dirname(path.dirname(nativeExecutable(target))), 'Info.plist');
      const options = { encoding: 'utf8', timeout: 5000 };
      execFileSync('plutil', ['-lint', info], options);
      const value = key => execFileSync('plutil', ['-extract', key, 'raw', '-o', '-', info], options).trim();
      assert.equal(value('CFBundleExecutable'), target);
      assert.match(value('CFBundleShortVersionString'), /^\d+\.\d+\.\d+$/u);
      if (target === 'monky-light') {
        const icon = readFileSync(path.join(path.dirname(info), 'Resources', value('CFBundleIconFile')));
        assert.equal(icon.toString('ascii', 0, 4), 'icns');
      }
      assert.equal(value('CFBundleIdentifier'), identifier);
      assert.equal(value('NSAppTransportSecurity.NSAllowsArbitraryLoads'), 'true');
      assert.ok(value('NSMicrophoneUsageDescription').length > 0);
    }
  });
