// Gathers the Monky Light that CI just built and tested, so a person can run it
// without a local build, and wraps the Windows one in an installer, which beta
// releases build again with their version. Neither has a system certificate.
import { cpSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { nativeBuildPlan } from './build-light.js';

const REPOSITORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The binary links these statically, so their terms travel with it.
const LICENSES = [
  ['webrtc-NOTICE.txt', 'monky_webrtc_sdk-src', 'NOTICE'],
  ['libmediasoupclient-LICENSE.txt', 'monky_mediasoupclient-src', 'LICENSE'],
  ['libsdptransform-LICENSE.txt', 'libsdptransform-src', 'LICENSE'],
];

export function packageLight({ execute = execFileSync, ...options } = {}) {
  const { platform = process.platform } = options;
  const { sourceDirectory, buildDirectory } = nativeBuildPlan(options);
  const output = path.join(sourceDirectory, 'build', 'package');
  const program = platform === 'win32' ? 'monky-light.exe' : 'monky-light.app';
  const sources = [
    [path.join(buildDirectory, 'bin', program), path.join(output, program)],
    [path.join(options.root ?? REPOSITORY, 'LICENSE'), path.join(output, 'LICENSE')],
    ...LICENSES.map(([name, dependency, file]) =>
      [path.join(buildDirectory, '_deps', dependency, file), path.join(output, 'licenses', name)]),
  ];
  for (const [source] of sources) {
    if (!existsSync(source)) throw new Error(`Build Monky Light first; missing ${source}`);
  }
  rmSync(output, { recursive: true, force: true });
  mkdirSync(path.join(output, 'licenses'), { recursive: true });
  for (const [source, destination] of sources) cpSync(source, destination, { recursive: true, verbatimSymlinks: true });
  if (platform === 'darwin') {
    const bundle = path.join(output, program);
    // Seals the whole bundle; Apple Silicon refuses one whose signature does not match.
    execute('codesign', ['--force', '--sign', '-', bundle], { stdio: 'inherit' });
    // A workflow artifact drops the executable mode; an archive inside it does not.
    execute('ditto', ['-c', '-k', '--keepParent', bundle, path.join(output, 'monky-light.zip')], { stdio: 'inherit' });
    rmSync(bundle, { recursive: true });
  }
  return output;
}

// The makensis of the full Monky's installer: electron-builder pins its version and hash.
async function findMakensis() {
  const { NSIS_PATH, NsisTargetOptions } = createRequire(import.meta.url)('app-builder-lib/out/targets/nsis/nsisUtil');
  NsisTargetOptions.resolve({});
  return path.join(await NSIS_PATH(), 'Bin', 'makensis.exe');
}

export async function buildInstaller(output, { execute = execFileSync, makensis = findMakensis, ...options } = {}) {
  const { sourceDirectory, version } = nativeBuildPlan(options);
  const installer = path.join(output, `Monky-Light-${version}-win-x64-setup.exe`);
  const definitions = {
    VERSION: version,
    VERSION_NUMBERS: `${version.split('-')[0]}.0`,
    PACKAGE: output,
    OUTPUT: installer,
    ICON: path.join(sourceDirectory, 'resources', 'monky-light.ico'),
    SIZE_KB: Math.ceil(statSync(path.join(output, 'monky-light.exe')).size / 1024),
  };
  // A warning is a mistake in the script, such as a text missing in one language.
  execute(await makensis(), ['-WX', '-V2', '-INPUTCHARSET', 'UTF8',
    ...Object.entries(definitions).map(([name, value]) => `-D${name}=${value}`),
    path.join(sourceDirectory, 'resources', 'installer.nsi')], { stdio: 'inherit' });
  return installer;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const output = packageLight({ args });
  console.log(`Monky Light package: ${output}`);
  if (process.platform === 'win32') console.log(`Monky Light installer: ${await buildInstaller(output, { args })}`);
}
