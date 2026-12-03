import fs from 'fs';
import path from 'path';
import { LIMITS } from '@monky/shared';
import { isGameFolder } from './executables';

/** How far above the executable a game's root may be: `Game\Binaries\Win64\game.exe` is three. */
const MAX_LEVELS = 6;
const MAX_MARKER_BYTES = 2 * 1024 * 1024;

export interface MarkedGame {
  name: string;
  /** The folder holding the marker: the game's root. */
  folder: string;
}

/**
 * A game identified by a file its own installer left at the root of its
 * folder, found by walking up from the executable:
 *
 * - EA app and Origin: `__Installer\installerdata.xml`, with the title per locale.
 * - Xbox app / Game Pass (GDK games): `MicrosoftGame.config`, with the display name.
 *   Packaged UWP games carry no such file and are not recognised.
 */
export function findMarkedGame(executable: string): MarkedGame | null {
  let folder = path.win32.dirname(executable);
  for (let level = 0; level < MAX_LEVELS && isGameFolder(folder); level += 1) {
    const name = eaTitle(folder) ?? xboxTitle(folder);
    if (name) return { name, folder };
    const parent = path.win32.dirname(folder);
    if (parent === folder) break;
    folder = parent;
  }
  return null;
}

function readSmallText(file: string): string | null {
  try {
    if (fs.statSync(file).size > MAX_MARKER_BYTES) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function title(value: string | undefined): string | null {
  const decoded = value ? decodeXml(value).trim().slice(0, LIMITS.MAX_ACTIVITY_NAME_LENGTH).trim() : '';
  return decoded || null;
}

function eaTitle(folder: string): string | null {
  const xml = readSmallText(path.join(folder, '__Installer', 'installerdata.xml'));
  if (!xml) return null;
  const titles = [...xml.matchAll(/<gameTitle\b([^>]*)>([^<]+)<\/gameTitle>/g)];
  const english = titles.find(match => /\blocale="en_US"/.test(match[1]));
  return title((english ?? titles[0])?.[2]);
}

function xboxTitle(folder: string): string | null {
  const config = readSmallText(path.join(folder, 'MicrosoftGame.config'));
  if (!config) return null;
  const declared = /<ShellVisuals\b[^>]*\bDefaultDisplayName="([^"]*)"/.exec(config)?.[1];
  // `ms-resource:` points into a resource file we do not read; the folder name
  // above `Content` is the title the Xbox app installed it under.
  if (declared && !declared.startsWith('ms-resource:')) return title(declared);
  const base = path.win32.basename(folder);
  return title(base.toLowerCase() === 'content' ? path.win32.basename(path.win32.dirname(folder)) : base);
}

function decodeXml(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (entity, code: string) => {
    const lower = code.toLowerCase();
    if (lower === 'amp') return '&';
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    const point = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
    return Number.isSafeInteger(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  });
}
