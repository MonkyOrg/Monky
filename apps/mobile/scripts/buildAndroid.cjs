#!/usr/bin/env node
/**
 * Builds the Android APK: the packages the app imports, the native project
 * (`expo prebuild`) and Gradle. The APK lands in apps/mobile/dist.
 *
 *   node scripts/buildAndroid.cjs [--arch=arm64-v8a,x86_64] [--debug] [--clean]
 *
 * Signing: with MONKY_ANDROID_KEYSTORE (path), MONKY_ANDROID_KEYSTORE_PASSWORD,
 * MONKY_ANDROID_KEY_ALIAS and MONKY_ANDROID_KEY_PASSWORD the release APK is signed
 * with that key; without them it carries the debug key, fine to test, not to publish.
 */
const { execFileSync } = require('node:child_process');
const { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MOBILE = path.resolve(__dirname, '..');
const ROOT = path.resolve(MOBILE, '..', '..');
const ANDROID = path.join(MOBILE, 'android');
const DEFAULT_ARCHS = 'arm64-v8a,armeabi-v7a,x86_64';
const SIGNING_ENV = ['MONKY_ANDROID_KEYSTORE', 'MONKY_ANDROID_KEYSTORE_PASSWORD', 'MONKY_ANDROID_KEY_ALIAS', 'MONKY_ANDROID_KEY_PASSWORD'];

function option(name) {
  const prefix = `--${name}=`;
  return process.argv.find(arg => arg.startsWith(prefix))?.slice(prefix.length);
}

function run(command, args, cwd, secret = []) {
  console.log(`> ${command} ${args.join(' ')}${secret.length ? ' (+ signing key)' : ''}`);
  // .cmd and .bat files only start through a shell on Windows.
  execFileSync(command, [...args, ...secret], { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
}

function sdkRoot() {
  const fromEnv = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (fromEnv) return fromEnv;
  const fallback = process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk')
    : path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk');
  if (existsSync(fallback)) return fallback;
  throw new Error('Android SDK not found: set ANDROID_HOME.');
}

/**
 * The newest CMake of the SDK from 3.31 on. The 3.22 one Gradle picks by default
 * brings ninja 1.10, which fails on Windows paths over 260 characters, and the
 * React Native native build reaches them.
 */
function modernCmake(sdk) {
  const dir = path.join(sdk, 'cmake');
  if (!existsSync(dir)) return null;
  const versions = readdirSync(dir)
    .map(name => ({ name, parts: name.split('.').map(Number) }))
    .filter(({ parts }) => parts.length >= 2 && parts.every(Number.isFinite) && (parts[0] > 3 || (parts[0] === 3 && parts[1] >= 31)))
    .sort((a, b) => b.parts[0] - a.parts[0] || b.parts[1] - a.parts[1] || (b.parts[2] ?? 0) - (a.parts[2] ?? 0));
  return versions[0] ? path.join(dir, versions[0].name) : null;
}

function localProperties(sdk) {
  // Backslashes and the drive colon are escaped in a .properties file.
  const escape = value => value.replace(/\\/g, '\\\\').replace(/:/g, '\\:');
  const lines = [`sdk.dir=${escape(sdk)}`];
  const cmake = process.platform === 'win32' ? modernCmake(sdk) : null;
  if (process.platform === 'win32' && !cmake) {
    console.warn('No CMake 3.31+ in the Android SDK: the native build may fail on long paths. Install it with the SDK manager (cmake;3.31.6).');
  }
  if (cmake) lines.push(`cmake.dir=${escape(cmake)}`);
  writeFileSync(path.join(ANDROID, 'local.properties'), `${lines.join('\n')}\n`);
}

function signingArgs() {
  const present = SIGNING_ENV.filter(name => process.env[name]);
  if (present.length === 0) {
    console.warn('No signing key in the environment: the APK is signed with the debug key (testing only).');
    return [];
  }
  if (present.length !== SIGNING_ENV.length) {
    throw new Error(`Signing needs all of ${SIGNING_ENV.join(', ')}.`);
  }
  return [
    `-Pandroid.injected.signing.store.file=${path.resolve(process.env.MONKY_ANDROID_KEYSTORE)}`,
    `-Pandroid.injected.signing.store.password=${process.env.MONKY_ANDROID_KEYSTORE_PASSWORD}`,
    `-Pandroid.injected.signing.key.alias=${process.env.MONKY_ANDROID_KEY_ALIAS}`,
    `-Pandroid.injected.signing.key.password=${process.env.MONKY_ANDROID_KEY_PASSWORD}`,
  ];
}

function main() {
  const debug = process.argv.includes('--debug');
  const archs = option('arch') || DEFAULT_ARCHS;
  const variant = debug ? 'Debug' : 'Release';

  run('npm', ['run', 'build:mobile-deps'], ROOT);
  if (process.argv.includes('--clean') || !existsSync(ANDROID)) {
    run('npx', ['expo', 'prebuild', '--platform', 'android', '--no-install', ...(existsSync(ANDROID) ? ['--clean'] : [])], MOBILE);
  }
  const sdk = sdkRoot();
  localProperties(sdk);

  // Gradle checks only this app's own files before bundling the JavaScript, not the repository's
  // packages Metro bundles with them: after a change there alone, it would ship the previous bundle.
  // Without its outputs, the bundle is always made again.
  if (!debug) {
    for (const output of ['generated/assets/react', 'generated/res/react', 'generated/sourcemaps/react', 'intermediates/sourcemaps/react']) {
      rmSync(path.join(ANDROID, 'app', 'build', ...output.split('/')), { recursive: true, force: true });
    }
  }
  const gradle = process.platform === 'win32' ? 'gradlew.bat' : './gradlew';
  run(gradle, [`assemble${variant}`, `-PreactNativeArchitectures=${archs}`], ANDROID, debug ? [] : signingArgs());

  const built = path.join(ANDROID, 'app', 'build', 'outputs', 'apk', variant.toLowerCase(), `app-${variant.toLowerCase()}.apk`);
  const { expo } = require(path.join(MOBILE, 'app.config.js'));
  const out = path.join(MOBILE, 'dist');
  mkdirSync(out, { recursive: true });
  const target = path.join(out, `Monky-${expo.version}-android${debug ? '-debug' : ''}.apk`);
  copyFileSync(built, target);
  console.log(`APK: ${target}`);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
