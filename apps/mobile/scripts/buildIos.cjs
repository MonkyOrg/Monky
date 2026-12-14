#!/usr/bin/env node
/**
 * Builds the iPhone app, unsigned: the packages the app imports, the native project
 * (`expo prebuild`), the pods and Xcode, for real devices. The .ipa lands in apps/mobile/dist.
 *
 *   node scripts/buildIos.cjs [--clean]
 *
 * Only macOS has Xcode. The .ipa carries no Apple signature: an iPhone installs it through a
 * tool that signs it with the person's own Apple ID (AltStore, Sideloadly). TestFlight and the
 * App Store need the Apple Developer Program instead.
 */
const { execFileSync } = require('node:child_process');
const { existsSync, mkdirSync, mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MOBILE = path.resolve(__dirname, '..');
const ROOT = path.resolve(MOBILE, '..', '..');
const IOS = path.join(MOBILE, 'ios');
const DERIVED = path.join(IOS, 'build');

function run(command, args, cwd) {
  console.log(`> ${command} ${args.join(' ')}`);
  execFileSync(command, args, { cwd, stdio: 'inherit' });
}

/**
 * Expo SDK 58 needs Swift 6.3, from Xcode 26.4 on: an older Xcode fails deep in the build, either resolving
 * expo-modules-jsi's package (Xcode 16) or compiling it (Xcode 26.3).
 */
function checkXcode() {
  const version = /Swift version (\d+)\.(\d+)/.exec(execFileSync('xcrun', ['swift', '--version'], { encoding: 'utf8' }));
  if (version && Number(version[1]) * 100 + Number(version[2]) < 603) {
    throw new Error(`The iPhone app needs Xcode 26.4 or newer (Swift 6.3); this one has Swift ${version[1]}.${version[2]}. `
      + 'Select it with `sudo xcode-select -s /Applications/Xcode_26.x.app` or DEVELOPER_DIR.');
  }
}

function main() {
  if (process.platform !== 'darwin') throw new Error('The iPhone app only builds on macOS, with Xcode.');
  checkXcode();
  run('npm', ['run', 'build:mobile-deps'], ROOT);
  if (process.argv.includes('--clean') || !existsSync(IOS)) {
    run('npx', ['expo', 'prebuild', '--platform', 'ios', '--no-install', ...(existsSync(IOS) ? ['--clean'] : [])], MOBILE);
  }
  run('pod', ['install'], IOS);
  // The Swift the build really uses, for a failure to name it.
  run('xcrun', ['swift', '--version'], IOS);
  run('xcodebuild', [
    '-workspace', 'Monky.xcworkspace', '-scheme', 'Monky', '-configuration', 'Release',
    '-sdk', 'iphoneos', '-destination', 'generic/platform=iOS', '-derivedDataPath', DERIVED,
    'CODE_SIGNING_ALLOWED=NO', 'CODE_SIGNING_REQUIRED=NO', 'CODE_SIGN_IDENTITY=', 'build',
  ], IOS);

  const app = path.join(DERIVED, 'Build', 'Products', 'Release-iphoneos', 'Monky.app');
  if (!existsSync(app)) throw new Error(`Xcode finished without ${app}.`);
  const { expo } = require(path.join(MOBILE, 'app.config.js'));
  const out = path.join(MOBILE, 'dist');
  mkdirSync(out, { recursive: true });
  const target = path.join(out, `Monky-${expo.version}-ios.ipa`);
  rmSync(target, { force: true });

  // An .ipa is a zip with the app inside a Payload folder; ditto keeps the bundle's links and attributes.
  const stage = mkdtempSync(path.join(os.tmpdir(), 'monky-ipa-'));
  try {
    run('ditto', [app, path.join(stage, 'Payload', 'Monky.app')], MOBILE);
    run('zip', ['-qry', target, 'Payload'], stage);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  console.log(`IPA: ${target}`);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
