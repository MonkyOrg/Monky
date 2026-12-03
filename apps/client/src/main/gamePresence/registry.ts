import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
/** A whole subtree such as Uninstall is a few hundred KB; anything far larger is not what we asked for. */
const MAX_EXPORT_BYTES = 16 * 1024 * 1024;

export interface RegistryKey {
  /** Full path, e.g. `HKEY_LOCAL_MACHINE\SOFTWARE\...\Installs\4`. */
  path: string;
  /** Last segment of the path. */
  name: string;
  /** String values by name; `@` is the default value. Binary and numeric values are left out. */
  values: Record<string, string>;
}

/**
 * Every key under `root` with its string values, or nothing when the key is
 * missing or unreadable.
 *
 * Read through `reg export`, which writes UTF-16: `reg query` prints in the
 * console's code page, which mangles every accented game title.
 */
export async function readRegistryTree(root: string): Promise<RegistryKey[]> {
  if (process.platform !== 'win32') return [];
  const file = path.join(os.tmpdir(), `monky-registry-${randomUUID()}.reg`);
  try {
    await execFileAsync('reg', ['export', root, file, '/y'], { windowsHide: true, timeout: 10_000 });
    if (fs.statSync(file).size > MAX_EXPORT_BYTES) return [];
    return parseRegFile(fs.readFileSync(file).toString('utf16le'));
  } catch {
    return [];
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** Reads the `.reg` text format: `[key]` headers followed by `"name"="value"` lines. */
export function parseRegFile(text: string): RegistryKey[] {
  const keys: RegistryKey[] = [];
  let current: RegistryKey | null = null;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      const keyPath = header[1];
      current = { path: keyPath, name: keyPath.slice(keyPath.lastIndexOf('\\') + 1), values: {} };
      keys.push(current);
      continue;
    }
    if (!current) continue;
    const value = /^(?:"((?:[^"\\]|\\.)*)"|@)="((?:[^"\\]|\\.)*)"$/.exec(line);
    if (value) current.values[value[1] === undefined ? '@' : unescapeRegString(value[1])] = unescapeRegString(value[2]);
  }
  return keys;
}

function unescapeRegString(value: string): string {
  return value.replace(/\\(.)/g, '$1');
}
