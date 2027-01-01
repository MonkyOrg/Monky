import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAndroidSigningKey, keyAlias, keytool, signingFiles } from './create-android-signing-key.js';

const script = fileURLToPath(new URL('./create-android-signing-key.js', import.meta.url));
const repository = fileURLToPath(new URL('..', import.meta.url));
const noKeytool = spawnSync(keytool(), ['-help']).error ? 'keytool is not installed' : false;

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'monky-android-signing-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('the Android release key is created once, outside the repository, as the release signs with it', { skip: noKeytool }, t => {
  const out = path.join(temporary(t), 'signing');
  const result = spawnSync(process.execPath, [script, '--out', out], { encoding: 'utf8', timeout: 120_000 });
  assert.equal(result.status, 0, result.stderr);
  const files = Object.fromEntries(Object.entries(signingFiles).map(([key, name]) => [key, path.join(out, name)]));
  const password = fs.readFileSync(files.password, 'utf8');
  assert.match(password, /^[\w-]{32}$/u, 'A trailing newline would become part of the password secrets.');
  assert.equal(fs.readFileSync(files.base64, 'utf8'), fs.readFileSync(files.keystore).toString('base64'));
  if (process.platform !== 'win32')
    for (const file of Object.values(files)) assert.equal(fs.statSync(file).mode & 0o777, 0o600, file);

  // keytool translates its output to the system language; the checks read the English one.
  const list = spawnSync(keytool(), ['-J-Duser.language=en', '-J-Duser.country=US', '-list', '-v', '-keystore', files.keystore, '-storetype', 'PKCS12', '-alias', keyAlias,
    '-storepass:env', 'MONKY_TEST_PASSWORD'], { encoding: 'utf8', env: { ...process.env, MONKY_TEST_PASSWORD: password } });
  assert.equal(list.status, 0, `The keystore must open with its password and hold the "${keyAlias}" key: ${list.stderr}${list.stdout}`);
  assert.match(list.stdout, /PrivateKeyEntry/u);
  // "until: Tue Dec 14 19:50:00 BRT 2056": JavaScript can't read the zone, so the day is read without it.
  // Comparing only the year fails early in January: 10950 days end a week before the 30th anniversary.
  const until = /Valid from: .+ until: \w{3} (\w{3}) (\d{1,2}) [\d:]+ \S+ (\d{4})$/mu.exec(list.stdout);
  assert.ok(until, list.stdout);
  const days = (Date.parse(`${until[1]} ${until[2]}, ${until[3]} UTC`) - Date.now()) / 86_400_000;
  assert.ok(days > 10_940, `No update can change the key, so it must last 30 years: ${Math.floor(days)} days.`);
  for (const line of [`gh secret set MONKY_ANDROID_KEYSTORE_BASE64 --env release < "${files.base64}"`,
    `gh secret set MONKY_ANDROID_KEYSTORE_PASSWORD --env release < "${files.password}"`,
    `gh secret set MONKY_ANDROID_KEY_ALIAS --env release --body ${keyAlias}`])
    assert.ok(result.stdout.includes(line), `Missing "${line}" in:\n${result.stdout}`);
});

test('an existing Android key is never replaced, and the key never lands inside the repository', t => {
  const out = temporary(t);
  fs.writeFileSync(path.join(out, signingFiles.keystore), 'kept');
  assert.throws(() => createAndroidSigningKey(out), /Keep using it/u);
  assert.equal(fs.readFileSync(path.join(out, signingFiles.keystore), 'utf8'), 'kept');
  assert.throws(() => createAndroidSigningKey(path.join(repository, 'signing')), /outside the repository/u);
  assert.equal(fs.existsSync(path.join(repository, 'signing')), false);
});
