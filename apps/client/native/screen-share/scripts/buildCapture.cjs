'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { root, execute, write, fingerprint, verify, regularFiles, withBuildLock } = require('./buildTools.cjs');
const windowsToolchain = require('./windowsToolchain.cjs');

const vendor = path.join(root, 'src', 'vendor', 'obs');
const source = path.join(root, 'src', 'capture');
// Windows helpers shared with the thumbnail host.
const shared = path.join(root, 'src', 'win');
const inputs = require(path.join(vendor, 'sources.json'));
const runtimeInputs = require(path.join(vendor, 'runtime-inputs.json'));
const additionalInputs = require(path.join(source, 'runtime-additions.json'));
const { bindGameSource, bindWindowSource, bindMonitorSource, configureWinrtSource } = require('./captureSourceBindings.cjs');
const quote = value => {
  assert.ok(typeof value === 'string' && !/["%!\r\n]/u.test(value), 'Unsupported build argument.');
  return `"${value.replace(/\\$/u, '\\\\')}"`;
};

function options(argv) {
  const result = { stock: process.env.MONKY_OBS_RUNTIME, dependencies: process.env.MONKY_OBS_DEPENDENCIES,
    buildDirectory: path.join(root, 'build', 'capture-production'), output: path.join(root, 'bin', 'win32-x64'),
    job: path.join(root, 'build', 'tools', 'monky_msvc_job.exe') };
  const seen = new Set();
  for (const argument of argv) {
    const at = argument.indexOf('='), key = argument.slice(0, at), value = argument.slice(at + 1);
    assert.ok(at > 0 && value && !seen.has(key), 'Use unique --obs-root= and --deps-root= paths.');
    seen.add(key);
    if (key === '--obs-root') result.stock = value;
    else if (key === '--deps-root') result.dependencies = value;
    else if (key === '--build-root') result.buildDirectory = value;
    else if (key === '--out') result.output = value;
    else if (key === '--job') result.job = value;
    else if (key === '--python') result.python = value;
    else if (!windowsToolchain.selectionOption(result, key, value)) throw new Error(`Unknown capture build option: ${key}`);
  }
  for (const [name, value] of Object.entries(result))
    assert.ok(value && path.isAbsolute(value), `Set an absolute ${name} input directory.`);
  return result;
}

function build(config) {
  assert.equal(process.platform, 'win32'); assert.equal(process.arch, 'x64');
  const toolchain = windowsToolchain.resolveWindowsToolchain(config);
  const env = windowsToolchain.msvcEnvironment(toolchain);
  console.log(JSON.stringify({ windowsToolchain: windowsToolchain.summary(toolchain) }));
  const stock = fs.realpathSync(config.stock), dependencies = fs.realpathSync(config.dependencies);
  const stockPath = relative => path.join(stock, ...relative.split('\\'));
  const sourceFiles = regularFiles(source).map(relative => ({ path: relative, ...fingerprint(path.join(source, relative)) }));
  const sharedSourceFiles = regularFiles(shared).map(relative => ({ path: relative, ...fingerprint(path.join(shared, relative)) }));
  for (const file of inputs.files) verify(path.join(vendor, file.path), file);
  for (const file of inputs.dependencies.files) verify(path.join(dependencies, file.path), file);
  assert.equal(additionalInputs.obsVersion, inputs.version);
  assert.equal(additionalInputs.obsRevision, inputs.revision);
  assert.equal(additionalInputs.archiveSha256, runtimeInputs.archive.sha256);
  for (const file of additionalInputs.dependencies) verify(path.join(dependencies, file.path), file);
  const compiler = toolchain.compilerDirectory;
  const crt = toolchain.crt;
  const job = config.job ?? path.join(root, 'build', 'tools', 'monky_msvc_job.exe');
  assert.ok(fs.existsSync(job), 'Build the RTC toolchain before the capture host.');
  const buildDirectory = config.buildDirectory ?? path.join(root, 'build', 'capture-production');
  fs.mkdirSync(buildDirectory, { recursive: true });
  return withBuildLock(path.join(buildDirectory, 'capture.lock'), () => {
    const commands = [];
    const run = (name, executable, args) => {
      const output = execute(executable, args, { cwd: buildDirectory, env, capture: true });
      write(path.join(buildDirectory, `${name}.log`), output + '\n');
      commands.push(name);
      return output;
    };
    const compile = (name, args) => {
      const response = path.join(buildDirectory, `${name}.rsp`);
      write(response, args.join(' ') + '\n');
      const output = run(name, job, [compiler, path.join(compiler, 'cl.exe'), `@${response}`]);
      const cleanup = JSON.parse(output.match(/^MONKY_MSVC_CLEANUP (.+)$/mu)?.[1] ?? 'null');
      assert.equal(cleanup?.msbuildExitCode, 0); assert.equal(cleanup?.remainingOwnedHelpers, 0);
    };
    const generated = path.join(buildDirectory, 'generated');
    let obsconfig = fs.readFileSync(path.join(vendor, 'libobs', 'obsconfig.h.in'), 'utf8');
    for (const [name, value] of Object.entries({
      OBS_DATA_PATH: 'data/obs-studio', OBS_PLUGIN_PATH: 'obs-plugins', OBS_PLUGIN_DESTINATION: 'obs-plugins/64bit',
    })) obsconfig = obsconfig.replace(`#cmakedefine ${name} "@${name}@"`, `#define ${name} "${value}"`);
    for (const name of ['GIO_FOUND', 'PULSEAUDIO_FOUND', 'XCB_XINPUT_FOUND', 'ENABLE_WAYLAND'])
      obsconfig = obsconfig.replace(`#cmakedefine ${name}`, `/* ${name} is not enabled. */`);
    obsconfig = obsconfig.replaceAll('@OBS_RELEASE_CANDIDATE@', '0').replaceAll('@OBS_BETA@', '0');
    assert.ok(!obsconfig.includes('@') && !obsconfig.includes('#cmakedefine'));
    write(path.join(generated, 'obsconfig.h'), obsconfig);
    const definitions = path.join(generated, 'module-defines.h');
    write(definitions, '#pragma once\n#define OBS_VERSION "32.1.1"\n' +
      '#define OBS_INSTALL_PREFIX "."\n');
    const stockFiles = [...runtimeInputs.files, ...additionalInputs.files];
    const byPath = new Map(stockFiles.map(file => [file.path, file]));
    assert.equal(byPath.size, stockFiles.length, 'Duplicate capture runtime pins.');
    const selected = new Map();
    const select = relative => {
      if (selected.has(relative)) return;
      const record = byPath.get(relative);
      assert.ok(record, `Unpinned runtime dependency: ${relative}`);
      verify(stockPath(relative), record);
      selected.set(relative, record);
    };
    const importLibraries = [];
    for (const name of ['obs', 'w32-pthreads']) {
      const relative = path.win32.join('bin', '64bit', `${name}.dll`);
      select(relative);
      const exports = execute(path.join(compiler, 'dumpbin.exe'),
        ['/nologo', '/exports', stockPath(relative)], { env, capture: true });
      const names = [...exports.matchAll(/^\s+\d+\s+[a-f0-9]+\s+[a-f0-9]+\s+([a-z_][a-z0-9_]*)(?:[ \t]+= [^\r\n]*)?[ \t]*\r?$/gmi)]
        .map(match => match[1]);
      assert.ok(names.length > 50 && new Set(names).size === names.length);
      assert.equal(names.length, Number(exports.match(/(\d+) number of names/u)?.[1]));
      const definition = path.join(generated, `${name}.def`), library = path.join(generated, `${name}.lib`);
      write(definition, `LIBRARY ${name}.dll\nEXPORTS\n${names.map(value => `  ${value}`).join('\n')}\n`);
      run(`imports-${name}`, path.join(compiler, 'lib.exe'),
        ['/nologo', '/machine:x64', `/def:${definition}`, `/out:${library}`]);
      importLibraries.push(library);
    }
    const objects = path.join(buildDirectory, 'module-objects');
    fs.mkdirSync(objects, { recursive: true });
    const names = ['app-helpers', 'audio-helpers', 'compat-helpers', 'cursor-capture', 'dc-capture', 'load-graphics-offsets',
      'monitor-capture', 'nt-stuff'];
    const specialized = [];
    for (const [name, bind] of [['game-capture', bindGameSource], ['window-capture', bindWindowSource],
      ['duplicator-monitor-capture', bindMonitorSource]]) {
      const filename = path.join(generated, `${name}-bound.c`);
      write(filename, bind(fs.readFileSync(path.join(vendor, 'plugins', 'win-capture', `${name}.c`), 'utf8')));
      specialized.push(filename);
    }
    const moduleSources = [...names.map(name => path.join(vendor, 'plugins', 'win-capture', `${name}.c`)),
      ...specialized, path.join(source, 'sourceBinding.c'), path.join(source, 'wgc-plugin-main.c'),
      path.join(vendor, 'libobs', 'util', 'windows', 'obfuscate.c'),
      path.join(vendor, 'shared', 'obs-inject-library', 'inject-library.c'),
      path.join(vendor, 'shared', 'ipc-util', 'ipc-util', 'pipe-windows.c')];
    const includes = [generated, source, path.join(vendor, 'plugins', 'win-capture'), path.join(vendor, 'libobs'),
      path.join(vendor, 'libobs-winrt'), path.join(vendor, 'deps', 'w32-pthreads'),
      ...['obs-hook-config', 'obs-inject-library', 'ipc-util', 'file-updater'].map(name => path.join(vendor, 'shared', name)),
      path.join(dependencies, 'include')];
    const module = path.join(buildDirectory, 'win-capture.dll');
    compile('module', ['/nologo', '/LD', '/TC', '/std:c17', '/O2', '/MD', '/W3', '/WX', '/utf-8',
      '/Zc:preprocessor', '/Brepro', '/DNOMINMAX', '/DUNICODE', '/D_UNICODE', '/D_WIN32_WINNT=0x0A00',
      '/DWINVER=0x0A00', '/D_CRT_SECURE_NO_WARNINGS', '/D_CRT_NONSTDC_NO_WARNINGS',
      `/FI${quote(definitions)}`, ...includes.map(value => `/I${quote(value)}`), ...moduleSources.map(quote),
      `/Fo${quote(objects + path.sep)}`, `/Fe${quote(module)}`, '/link', '/INCREMENTAL:NO', '/OPT:REF', '/OPT:ICF', '/IGNORE:4098', '/WX',
      ...importLibraries.map(quote),
      quote(path.join(dependencies, 'lib', 'jansson.lib')),
      'user32.lib', 'gdi32.lib', 'shell32.lib', 'advapi32.lib', 'kernel32.lib']);
    const moduleExports = execute(path.join(compiler, 'dumpbin.exe'), ['/nologo', '/exports', module], { env, capture: true });
    for (const name of ['monky_configure_capture_startup', 'monky_bind_window_target', 'monky_bind_monitor_target',
      'monky_invalidate_monitor_identity', 'obs_module_load', 'obs_module_unload', 'obs_module_ver'])
      assert.ok(new RegExp(`\\b${name}\\b`, 'u').test(moduleExports), `Missing capture module export: ${name}`);

    const winrtModule = path.join(buildDirectory, 'libobs-winrt.dll');
    const winrtSource = path.join(generated, 'winrt-capture-cadence.cpp');
    write(winrtSource, configureWinrtSource(fs.readFileSync(path.join(vendor, 'libobs-winrt', 'winrt-capture.cpp'), 'utf8')));
    const winrtHeaders = path.join(generated, 'winrt-build.h');
    write(winrtHeaders, ['d3d11.h', 'DispatcherQueue.h', 'dwmapi.h', 'obs-module.h', 'util/windows/ComPtr.hpp',
      'Windows.Graphics.Capture.Interop.h', 'windows.graphics.directx.direct3d11.interop.h',
      'winrt/Windows.Foundation.Metadata.h', 'winrt/Windows.Graphics.Capture.h', 'winrt/Windows.System.h']
      .map(header => `#include <${header}>`).join('\n') + '\n');
    compile('winrt-cadence', ['/nologo', '/LD', '/std:c++20', '/EHsc', '/bigobj', '/O2', '/MD', '/W3', '/WX', '/utf-8',
      '/Brepro', '/DNOMINMAX', '/DUNICODE', '/D_UNICODE', '/D_WIN32_WINNT=0x0A00', '/DWINVER=0x0A00',
      `/FI${quote(winrtHeaders)}`, ...includes.map(value => `/I${quote(value)}`), quote(winrtSource),
      quote(path.join(vendor, 'libobs-winrt', 'winrt-dispatch.cpp')),
      `/Fo${quote(objects + path.sep)}`, `/Fe${quote(winrtModule)}`, '/link', '/INCREMENTAL:NO', '/OPT:REF', '/OPT:ICF', '/WX',
      ...importLibraries.map(quote), 'windowsapp.lib', 'dwmapi.lib', 'd3d11.lib', 'CoreMessaging.lib', 'user32.lib']);

    const dlls = new Map(runtimeInputs.files.filter(file => file.path.startsWith('bin\\64bit\\'))
      .map(file => [path.win32.basename(file.path).toLowerCase(), file.path]));
    const inspected = new Set(), systemDependencies = new Set(), selectedCrt = new Map();
    const inspect = filename => {
      if (inspected.has(filename)) return;
      inspected.add(filename);
      const output = execute(path.join(compiler, 'dumpbin.exe'), ['/nologo', '/dependents', filename], { env, capture: true });
      for (const [, name] of output.matchAll(/^[ \t]+([\w.-]+\.dll)[ \t]*\r?$/gmi)) {
        const relative = dlls.get(name.toLowerCase());
        if (relative) { select(relative); inspect(stockPath(relative)); }
        else if (crt.files.has(name.toLowerCase())) {
          const filename = crt.files.get(name.toLowerCase());
          selectedCrt.set(name.toLowerCase(), filename);
          inspect(filename);
        } else {
          assert.ok(!/^(?:msvcp|vcruntime|concrt|vccorlib)\d/iu.test(name),
            `A Visual C++ runtime must be distributed app-local: ${name}`);
          assert.ok(/^api-ms-win-/iu.test(name) || fs.existsSync(path.join(process.env.SystemRoot, 'System32', name)),
            `A non-system dependency was not provisioned: ${name}`);
          systemDependencies.add(name.toLowerCase());
        }
      }
    };
    for (const relative of ['bin\\64bit\\obs.dll', 'bin\\64bit\\libobs-d3d11.dll', 'bin\\64bit\\libobs-winrt.dll',
      'bin\\64bit\\obs-amf-test.exe', 'bin\\64bit\\obs-nvenc-test.exe',
      'bin\\64bit\\obs-qsv-test.exe',
      'obs-plugins\\64bit\\obs-ffmpeg.dll', 'obs-plugins\\64bit\\obs-nvenc.dll', 'obs-plugins\\64bit\\obs-x264.dll',
      ...['32', '64'].flatMap(arch => ['graphics-hook' + arch + '.dll',
        'inject-helper' + arch + '.exe', 'get-graphics-offsets' + arch + '.exe']
        .map(name => path.win32.join('data', 'obs-plugins', 'win-capture', name)))]) {
      select(relative); inspect(stockPath(relative));
    }
    inspect(module);
    inspect(winrtModule);
    for (const file of stockFiles) {
      if (file.path.startsWith('data\\libobs\\') ||
        /^data\\obs-plugins\\(?:win-capture|obs-ffmpeg|obs-nvenc|obs-x264)\\locale\\en-US\.ini$/u.test(file.path) ||
        /^data\\obs-plugins\\win-capture\\(?:compatibility|package)\.json$/u.test(file.path) ||
        file.path.startsWith('data\\obs-plugins\\win-capture\\schema\\')) select(file.path);
    }
    selected.set('bin\\64bit\\libobs-winrt.dll', { path: 'bin\\64bit\\libobs-winrt.dll', ...fingerprint(winrtModule) });
    const runtime = [...selected.values()].sort((a, b) => a.path.localeCompare(b.path));
    const runtimeSource = relative => relative === 'bin\\64bit\\libobs-winrt.dll' ? winrtModule : stockPath(relative);
    assert.ok(runtime.every(file => !/Qt6|obs-vulkan|obs64\.exe/iu.test(file.path)),
      'GUI and global Vulkan installer files do not belong in the explicit capture runtime.');
    const modulePin = fingerprint(module);
    const av1Path = path.join(root, 'bin', 'win32-x64', 'monky_av1.dll');
    const av1Runtime = { path: 'monky_av1.dll', ...fingerprint(av1Path) };
    const captureDataDigest = createHash('sha256').update(runtime
      .filter(file => file.path.startsWith('data\\obs-plugins\\win-capture\\'))
      .map(file => `${file.path}\0${file.bytes}\0${file.sha256}`).sort().join('\n')).digest('hex');
    write(path.join(generated, 'runtime-pins.h'),
      '#pragma once\n#include <cstdint>\nnamespace monky::screen_capture {\n' +
      'struct RuntimePin { const wchar_t* relative; std::uint64_t bytes; const char* sha256; };\n' +
      `inline constexpr char kCaptureDataDigest[] = "${captureDataDigest}";\n` +
      `inline constexpr RuntimePin kCaptureModule{L"obs-plugins\\\\64bit\\\\win-capture.dll", ${modulePin.bytes}ULL, "${modulePin.sha256}"};\n` +
      `inline constexpr RuntimePin kAv1Runtime{L"monky_av1.dll", ${av1Runtime.bytes}ULL, "${av1Runtime.sha256}"};\n` +
      'inline constexpr RuntimePin kRuntimeFiles[] = {\n' +
      runtime.map(file => `  {L${JSON.stringify(file.path)}, ${file.bytes}ULL, "${file.sha256}"},`).join('\n') + '\n};\n}\n');
    const executable = path.join(buildDirectory, 'monky-screen-capture.exe');
    const tests = path.join(buildDirectory, 'capture-contract-test.exe');
    const nvencTests = path.join(buildDirectory, 'nvenc-probe-contract-test.exe');
    const softwareObject = path.join(buildDirectory, 'software-av1.obj');
    compile('software-av1', ['/nologo', '/c', '/std:c++20', '/EHsc', '/MD', '/W4', '/WX', '/O2', '/utf-8', '/Brepro',
      `/I${quote(generated)}`, `/I${quote(path.join(vendor, 'libobs'))}`,
      quote(path.join(source, 'softwareAv1.cpp')), `/Fo${quote(softwareObject)}`]);
    for (const [name, input, output] of [['host', 'host.cpp', executable], ['contracts', 'contractTest.cpp', tests],
      ['nvenc-probe-contracts', 'nvencProbeTest.cpp', nvencTests]]) {
      compile(name, ['/nologo', '/std:c++20', '/EHsc', '/MD', '/W4', '/WX', '/O2', '/utf-8', '/Brepro',
        `/I${quote(generated)}`, `/I${quote(path.join(dependencies, 'include'))}`,
        quote(path.join(source, input)), `/Fo${quote(path.join(buildDirectory, `${name}.obj`))}`,
        `/Fe${quote(output)}`, ...(name === 'host' ? [quote(softwareObject)] : []),
        '/link', '/INCREMENTAL:NO', 'bcrypt.lib', 'd3d11.lib', 'dxgi.lib', 'gdi32.lib', 'user32.lib', 'ole32.lib']);
    }
    inspect(executable);
    const contracts = JSON.parse(execute(tests, [], { env, capture: true }));
    assert.ok(contracts.deviceFree && contracts.checks >= 60 && contracts.headerBytes === 96);
    execute(process.execPath, ['--test', '--test-name-pattern=^native live pipe ',
      path.join(root, 'test', 'captureRuntime.test.cjs')], {
      env: { ...env, MONKY_CAPTURE_CONTRACT_EXE: tests }, capture: true,
    });
    contracts.delayedParentPipe = true;
    const nvencProbe = JSON.parse(execute(nvencTests, [], { env, capture: true }));
    assert.equal(nvencProbe.deviceFree, true); assert.equal(nvencProbe.modeledApi, true);
    assert.equal(nvencProbe.sdkMajor, 12); assert.equal(nvencProbe.sdkMinor, 2);
    assert.ok(nvencProbe.scenarios >= 65 && nvencProbe.checks >= 1500);
    assert.ok(nvencProbe.maximumDiagnosticBytes > 0 && nvencProbe.maximumDiagnosticBytes <= 1024);
    contracts.nvencProbe = nvencProbe;
    const platformProbe = JSON.parse(execute(tests, ['--platform-probe'], { env, capture: true }));
    assert.equal(platformProbe.deviceFree, true); assert.equal(platformProbe.synthetic, true);
    assert.equal(platformProbe.messages.length, 48);
    const protocol = require('../runtime/captureProtocol.cjs');
    for (const [index, message] of platformProbe.messages.entries()) {
      protocol.validateMessage(message);
      if (index % 4) protocol.validateProgress(platformProbe.messages[index - 1], message);
    }
    contracts.crossLanguagePlatformMessages = platformProbe.messages.length;
    const admissionProbe = JSON.parse(execute(tests, ['--admission-probe'], { env, capture: true }));
    assert.equal(admissionProbe.deviceFree, true); assert.equal(admissionProbe.synthetic, true);
    assert.equal(admissionProbe.messages.length, 4);
    for (const message of admissionProbe.messages) {
      protocol.validateMessage(message, {
        source: message.target, video: message.video, encoder: message.encoder,
        runId: message.runId, helperProcessId: message.helperProcessId,
      });
    }
    contracts.crossLanguageAdmissionMessages = admissionProbe.messages.length;
    const encoderProbe = JSON.parse(execute(tests, ['--encoder-probe-contract'], { env, capture: true }));
    assert.equal(encoderProbe.deviceFree, true); assert.equal(encoderProbe.synthetic, true);
    assert.equal(encoderProbe.messages.length, 8);
    for (const [index, message] of encoderProbe.messages.entries()) {
      protocol.validateEncoderProbeMessage(message);
      if (index % 4 === 1) protocol.validateEncoderProbeProgress(encoderProbe.messages[index - 1], message);
    }
    contracts.crossLanguageEncoderProbeMessages = encoderProbe.messages.length;
    for (const file of inputs.files) verify(path.join(vendor, file.path), file);
    for (const file of runtime) verify(runtimeSource(file.path), file);
    for (const file of sourceFiles) verify(path.join(source, file.path), file);
    for (const file of sharedSourceFiles) verify(path.join(shared, file.path), file);
    const bin = config.output ?? path.join(root, 'bin', 'win32-x64');
    for (const file of runtime) write(path.join(bin, 'obs', ...file.path.split('\\')), fs.readFileSync(runtimeSource(file.path)));
    for (const probe of ['obs-amf-test.exe', 'obs-nvenc-test.exe'])
      write(path.join(bin, probe), fs.readFileSync(path.join(stock, 'bin', '64bit', probe)));
    write(path.join(bin, 'monky-screen-capture.exe'), fs.readFileSync(executable));
    write(path.join(bin, 'obs-plugins', '64bit', 'win-capture.dll'), fs.readFileSync(module));
    write(path.join(bin, 'obs', 'COPYING'), fs.readFileSync(path.join(vendor, 'COPYING')));
    const redistributables = [];
    for (const [name, filename] of [...selectedCrt].sort(([a], [b]) => a.localeCompare(b))) {
      for (const relative of [name, path.join('obs', 'bin', '64bit', name)]) {
        write(path.join(bin, relative), fs.readFileSync(filename));
        redistributables.push({ path: relative, ...fingerprint(filename) });
      }
    }
    const report = {
      schemaVersion: 5, obsVersion: inputs.version, obsRevision: inputs.revision, runtime, av1Runtime,
      sourceFiles, sharedSourceFiles,
      sourceBindingRecipe: fingerprint(path.join(__dirname, 'captureSourceBindings.cjs')),
      crt: { version: crt.version, files: redistributables },
      host: { path: 'monky-screen-capture.exe', ...fingerprint(executable) },
      module: { path: 'obs-plugins\\64bit\\win-capture.dll', ...modulePin },
      source: fingerprint(path.join(source, 'wgc-plugin-main.c')), systemDependencies: [...systemDependencies].sort(),
      contracts, commands, configuration: {
        captureKinds: ['window', 'monitor', 'game'],
        encoders: ['h264_texture_amf', 'obs_nvenc_h264_tex', 'obs_x264', 'av1_texture_amf', 'obs_nvenc_av1_tex', 'monky_aom_av1'],
        encoderProbe: 'source-free-hardware-initialization',
        gameCaptureStartup: 'explicit-game-target-only', compatibilityUpdater: false,
        globalVulkanHook: false, hardwareQualified: false, scaleModes: ['stretch', 'fit'],
        captureDataStorage: 'pinned-profile-cache',
        wgcCadence: 'requested-half-frame-interval-when-supported',
      },
    };
    write(path.join(bin, 'capture-build.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ captureBuilt: true, checks: contracts.checks, runtimeFiles: runtime.length,
      runtimeBytes: runtime.reduce((sum, file) => sum + file.bytes, 0), host: report.host, module: report.module }));
    return report;
  });
}

module.exports = { options, build };
if (require.main === module) {
  try { build(options(process.argv.slice(2))); }
  catch (error) { console.error(error); process.exitCode = 1; }
}
