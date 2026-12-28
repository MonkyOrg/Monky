// Creates the key that signs the Android releases.
//
// Android installs an update over the installed app only when both carry the same signature.
// A release signed with another key (or the debug key) asks the person to uninstall first,
// losing the identity and the settings kept on the phone. So the releases always use this one
// key, made once and kept for good.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repository = fileURLToPath(new URL('..', import.meta.url));
export const keyAlias = 'monky';
export const signingFiles = {
  keystore: 'monky-android-release.keystore',
  base64: 'monky-android-release.keystore.base64',
  password: 'monky-android-keystore-password.txt',
};

/** The JDK's keytool: JAVA_HOME's when set, the one on PATH otherwise. */
export function keytool() {
  const home = process.env.JAVA_HOME;
  const fromHome = home && path.join(home, 'bin', process.platform === 'win32' ? 'keytool.exe' : 'keytool');
  return fromHome && fs.existsSync(fromHome) ? fromHome : 'keytool';
}

function run(args, env) {
  const result = spawnSync(keytool(), args, { encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env } });
  if (result.error) throw new Error(`Could not run keytool (install JDK 17 or set JAVA_HOME): ${result.error.message}`);
  if (result.status !== 0) throw new Error(`keytool ${args[0]} failed: ${(result.stderr || result.stdout).trim()}`);
}

export function createAndroidSigningKey(out) {
  const directory = path.resolve(out);
  const relative = path.relative(repository, directory);
  if (relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative))
    throw new Error(`Choose a folder outside the repository, not ${directory}, so the private key can never be committed.`);
  const targets = Object.fromEntries(Object.entries(signingFiles)
    .map(([key, name]) => [key, path.join(directory, name)]));
  const existing = Object.values(targets).filter(file => fs.existsSync(file));
  if (existing.length > 0)
    throw new Error(`Found an existing key (${existing.join(', ')}). Keep using it: a new one stops every update from installing over the app.`);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'monky-android-signing-'));
  try {
    const keystore = path.join(temporary, 'release.keystore');
    // A PKCS12 keystore has one password for the store and the key: the release passes it twice.
    const password = randomBytes(24).toString('base64url');
    // Thirty years: no update can be signed by a new key, so this one must outlive the app.
    run(['-genkeypair', '-keystore', keystore, '-storetype', 'PKCS12', '-alias', keyAlias,
      '-keyalg', 'RSA', '-keysize', '4096', '-sigalg', 'SHA256withRSA', '-validity', '10950',
      '-dname', 'CN=Monky, O=MonkyOrg', '-storepass:env', 'MONKY_SIGNING_PASSWORD', '-keypass:env', 'MONKY_SIGNING_PASSWORD'],
    { MONKY_SIGNING_PASSWORD: password });
    const bytes = fs.readFileSync(keystore);
    const write = (file, data) => fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' });
    write(targets.keystore, bytes);
    write(targets.base64, bytes.toString('base64'));
    write(targets.password, password);
    return { files: targets };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({
      options: { out: { type: 'string', default: path.join(os.homedir(), 'Monky-android-signing') } },
    });
    const { files } = createAndroidSigningKey(values.out);
    console.log([
      '[AndroidSigning] Created the Android release key:',
      `  ${files.keystore}`, '      backup of the keystore and its private key',
      `  ${files.base64}`, '      value of the MONKY_ANDROID_KEYSTORE_BASE64 secret',
      `  ${files.password}`, '      value of the MONKY_ANDROID_KEYSTORE_PASSWORD and MONKY_ANDROID_KEY_PASSWORD secrets',
      '',
      'Store the secrets in the release environment from this repository checkout:',
      `  gh secret set MONKY_ANDROID_KEYSTORE_BASE64 --env release < "${files.base64}"`,
      `  gh secret set MONKY_ANDROID_KEYSTORE_PASSWORD --env release < "${files.password}"`,
      `  gh secret set MONKY_ANDROID_KEY_PASSWORD --env release < "${files.password}"`,
      `  gh secret set MONKY_ANDROID_KEY_ALIAS --env release --body ${keyAlias}`,
      '',
      'Back up the keystore and its password in a password manager, then delete this folder.',
      'Losing them means no update installs over the app again: everyone would reinstall it.',
      'Anyone holding them can publish an APK that Android treats as an update of Monky.',
    ].join('\n'));
  } catch (error) {
    console.error(`[AndroidSigning] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
