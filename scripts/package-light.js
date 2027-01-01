// Gathers the Monky Light that CI just built and tested, so a person can run it
// without a local build. Not an installer: it is unsigned and never released.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { nativeBuildPlan } from './build-light.js';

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

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  console.log(`Monky Light package: ${packageLight({ args: process.argv.slice(2) })}`);
}
