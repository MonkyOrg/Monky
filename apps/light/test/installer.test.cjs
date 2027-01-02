// Installs, updates and removes the packaged Light for real. It writes to the
// Start menu and the registry of whoever runs it, so it runs only in CI.
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const packaged = path.join(__dirname, '..', 'build', 'package');
const UNINSTALL = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\MonkyLight';
const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';

function registry(key, name) {
  const result = spawnSync('reg', ['query', key, '/v', name], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.match(/REG_\w+\s+(.*?)\r?\n/u)[1] : null;
}

const startWithSystem = value => execFileSync('reg', ['add', RUN, '/v', 'Monky Light', '/d', value, '/f']);

// NSIS reads a folder only as the last argument and without quotes.
const run = (program, folder) => spawnSync(program, ['/S', folder],
  { argv0: `"${program}"`, windowsVerbatimArguments: true, timeout: 60_000 }).status;

test('the Windows installer adds, updates and removes only the Light', {
  skip: process.platform !== 'win32' || !process.env.CI ? 'changes the Start menu and registry' : false, timeout: 180_000,
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'monky light installer '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const setup = path.join(packaged, fs.readdirSync(packaged).find(name => name.endsWith('-setup.exe')));
  const folder = path.join(root, 'Monky Light');
  const program = path.join(folder, 'monky-light.exe');
  const shortcut = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Monky Light.lnk');
  const install = () => run(setup, `/D=${folder}`);
  // What the uninstaller does by itself, but without waiting: run from a copy,
  // since a running program cannot be deleted. _? names the installed folder.
  const uninstall = () => {
    const copy = path.join(root, 'uninstall.exe');
    fs.copyFileSync(path.join(folder, 'uninstall.exe'), copy);
    return run(copy, `_?=${folder}`);
  };

  assert.equal(registry(UNINSTALL, 'DisplayName'), null, 'The test needs a system without the Light');
  assert.equal(install(), 0);
  assert.deepEqual(fs.readFileSync(program), fs.readFileSync(path.join(packaged, 'monky-light.exe')),
    'What is installed must be the program that was tested');
  assert.deepEqual(fs.readdirSync(path.join(folder, 'licenses')).sort(), fs.readdirSync(path.join(packaged, 'licenses')).sort());
  assert.ok(fs.existsSync(path.join(folder, 'LICENSE')) && fs.existsSync(shortcut));
  assert.equal(registry(UNINSTALL, 'DisplayName'), 'Monky Light');
  assert.ok(path.basename(setup).includes(`-${registry(UNINSTALL, 'DisplayVersion')}-`));

  // Replacing a running Light would cut a call, so both refuse and change nothing.
  const light = spawn(program, [], { env: { ...process.env, MONKY_LIGHT_PROFILE: path.join(root, 'profile') }, stdio: 'ignore' });
  const closed = once(light, 'exit');
  await once(light, 'spawn');
  assert.equal(install(), 2, 'The installer replaced a running Light');
  assert.equal(uninstall(), 2, 'The uninstaller removed a running Light');
  assert.ok(fs.existsSync(program) && fs.existsSync(shortcut));
  assert.equal(light.exitCode, null, 'The Light did not stay open');
  light.kill();
  await closed;

  // An update over an old program; a file of someone else stays after removal.
  fs.writeFileSync(program, 'older version');
  fs.writeFileSync(path.join(folder, 'notes.txt'), 'kept');
  assert.equal(install(), 0);
  assert.deepEqual(fs.readFileSync(program), fs.readFileSync(path.join(packaged, 'monky-light.exe')));

  t.after(() => spawnSync('reg', ['delete', RUN, '/v', 'Monky Light', '/f']));
  const elsewhere = '"C:\\Elsewhere\\monky-light.exe" --background';
  startWithSystem(elsewhere);
  assert.equal(uninstall(), 0);
  assert.equal(registry(RUN, 'Monky Light'), elsewhere, 'The registration of another copy was removed');
  assert.equal(registry(UNINSTALL, 'DisplayName'), null);
  assert.ok(!fs.existsSync(shortcut));
  assert.deepEqual(fs.readdirSync(folder), ['notes.txt']);

  assert.equal(install(), 0);
  startWithSystem(`"${program}" --background`);
  assert.equal(registry(RUN, 'Monky Light'), `"${program}" --background`);
  assert.equal(uninstall(), 0);
  assert.equal(registry(RUN, 'Monky Light'), null, 'The removed Light would still be opened at sign-in');
});
