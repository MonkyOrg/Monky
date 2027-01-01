import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import { nativeBuildPlan } from './build-light.js';
import { buildInstaller, packageLight } from './package-light.js';

const base = { root: path.resolve('fixture-repository'), nodeExecutable: process.execPath, jobs: 2 };

test('Windows builds use the existing Visual Studio toolchain and an isolated x64 directory', () => {
  const plan = nativeBuildPlan({ ...base, platform: 'win32', architecture: 'x64' });
  assert.equal(plan.buildDirectory, path.join(base.root, 'apps', 'light', 'build', 'windows-x64'));
  assert.deepEqual(plan.configure.slice(-4), ['-G', 'Visual Studio 17 2022', '-A', 'x64']);
  assert.ok(plan.configure.includes('-DMONKY_LIGHT_TARGET_ARCH:STRING=x64'));
  assert.deepEqual(plan.build, ['--build', plan.buildDirectory, '--config', 'Release', '--parallel', '2']);
});

test('macOS Intel and Apple Silicon builds do not share CMake caches', () => {
  const intel = nativeBuildPlan({ ...base, platform: 'darwin', architecture: 'x64' });
  const silicon = nativeBuildPlan({ ...base, platform: 'darwin', architecture: 'x64', args: ['--arch', 'arm64'] });
  assert.notEqual(intel.buildDirectory, silicon.buildDirectory);
  assert.ok(intel.configure.includes('-DCMAKE_OSX_ARCHITECTURES=x86_64'));
  assert.ok(silicon.configure.includes('-DCMAKE_OSX_ARCHITECTURES=arm64'));
});

test('requested CMake targets are passed as separate process arguments', () => {
  const plan = nativeBuildPlan({
    ...base, platform: 'win32', architecture: 'x64',
    args: ['--target', 'monky-light-platform-test'],
  });
  assert.deepEqual(plan.build.slice(-2), ['--target', 'monky-light-platform-test']);
  assert.ok(plan.configure.includes(`-DMONKY_NODE_EXECUTABLE:FILEPATH=${process.execPath}`));
});

test('only a version given to this build marks it as a release', () => {
  const configure = (...args) => nativeBuildPlan({ ...base, platform: 'win32', architecture: 'x64', args }).configure;
  assert.ok(configure().includes('-DMONKY_LIGHT_VERSION:STRING=0.0.0'));
  assert.ok(configure('--version', '4.12.3-beta').includes('-DMONKY_LIGHT_VERSION:STRING=4.12.3-beta'));
  for (const version of ['v1.2.3', '1.2', '1.2.3;x', '1.2.70000']) {
    assert.throws(() => configure('--version', version), /Invalid Monky Light version/u);
  }
});

test('unsupported platforms, architectures and malformed arguments fail instead of selecting a fallback', () => {
  assert.throws(() => nativeBuildPlan({ ...base, platform: 'linux', architecture: 'x64' }), /initial Monky Light targets/);
  assert.throws(() => nativeBuildPlan({ ...base, platform: 'win32', architecture: 'arm64' }), /Unsupported/);
  assert.throws(() => nativeBuildPlan({ ...base, platform: 'darwin', architecture: 'ia32' }), /Unsupported/);
  for (const args of [['--unknown', 'x64'], ['--arch'], ['--arch', '--target'], ['--arch', 'x64', '--arch', 'arm64'], ['--target', 'a;b']]) {
    assert.throws(() => nativeBuildPlan({ ...base, platform: 'darwin', architecture: 'arm64', args }));
  }
  assert.throws(() => nativeBuildPlan({ ...base, platform: 'darwin', architecture: 'arm64', jobs: 0 }), /parallelism/);
});

test('the package carries the built program with the licenses of what it links, and nothing else', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'monky-light-package-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'LICENSE'), 'license');
  for (const [platform, arch, program] of [['win32', 'x64', ['monky-light.exe']],
    ['darwin', 'arm64', ['monky-light.app', 'Contents', 'MacOS', 'monky-light']]]) {
    const options = { ...base, root, platform, architecture: arch };
    const { buildDirectory } = nativeBuildPlan(options);
    const write = (...parts) => {
      const file = path.join(buildDirectory, ...parts);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, parts.join('/'));
    };
    write('bin', ...program);
    write('bin', 'monky-light-fixture');
    write('_deps', 'monky_webrtc_sdk-src', 'NOTICE');
    write('_deps', 'monky_mediasoupclient-src', 'LICENSE');
    const calls = [];
    const execute = (command, args) => {
      calls.push(command);
      // ditto archives the signed copy, which must still be complete.
      if (command !== 'ditto') return;
      assert.ok(fs.existsSync(path.join(args.at(-2), ...program.slice(1))));
      fs.writeFileSync(args.at(-1), 'archive');
    };
    assert.throws(() => packageLight({ ...options, execute }), /missing .*libsdptransform/u,
      'A program must not be packaged without every license.');
    write('_deps', 'libsdptransform-src', 'LICENSE');
    const output = packageLight({ ...options, execute });
    assert.deepEqual(fs.readdirSync(output).sort(),
      ['LICENSE', 'licenses', platform === 'win32' ? 'monky-light.exe' : 'monky-light.zip']);
    assert.deepEqual(fs.readdirSync(path.join(output, 'licenses')).sort(),
      ['libmediasoupclient-LICENSE.txt', 'libsdptransform-LICENSE.txt', 'webrtc-NOTICE.txt']);
    assert.deepEqual(calls, platform === 'win32' ? [] : ['codesign', 'ditto']);
  }
});

test('the Windows installer wraps the packaged program under its own name and version', async t => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'monky-light-installer-'));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));
  fs.writeFileSync(path.join(output, 'monky-light.exe'), Buffer.alloc(1025));
  const calls = [];
  const installer = await buildInstaller(output, { ...base, platform: 'win32', architecture: 'x64',
    args: ['--version', '43.22.8-beta'], makensis: () => 'makensis', execute: (...call) => calls.push(call) });
  assert.equal(installer, path.join(output, 'Monky-Light-43.22.8-beta-win-x64-setup.exe'));
  const [[program, args]] = calls;
  assert.equal(program, 'makensis');
  assert.ok(args.includes('-WX'));
  for (const definition of ['VERSION=43.22.8-beta', 'VERSION_NUMBERS=43.22.8.0', 'SIZE_KB=2', `PACKAGE=${output}`, `OUTPUT=${installer}`]) {
    assert.ok(args.includes(`-D${definition}`), definition);
  }
  assert.equal(args.at(-1), path.join(base.root, 'apps', 'light', 'resources', 'installer.nsi'));
});
