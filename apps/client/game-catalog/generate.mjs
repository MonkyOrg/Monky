#!/usr/bin/env node
// Regenerates games.json, the executable catalogue of the game presence. Run by
// hand by Monky developers, never by CI; the result is reviewed in a pull request.
//
//   node apps/client/game-catalog/generate.mjs            downloads the source list
//   node apps/client/game-catalog/generate.mjs --input F  reads a saved copy of it
//
// What comes from the source and why each entry is dropped is in README.md.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { LIMITS } = require('@monky/shared');

const SOURCE_URL = 'https://discord.com/api/v10/applications/detectable';
const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Executable names as the runtime compares them: lower case, forward slashes,
 * relative. `>` marks an exact-name match in the source; only the name stays.
 */
function normalizeExecutable(name) {
  return name.trim().replace(/^>/, '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
}

/** Turns the source list into `[name, executables][]`, keeping only what identifies a running game. */
export function curate(apps, curation) {
  const generic = new Set(curation.genericExecutables.map(name => name.toLowerCase()));
  const excluded = new Set(curation.excludedNames.map(name => name.toLowerCase()));

  const candidates = [];
  for (const app of apps) {
    const name = typeof app.name === 'string' ? app.name.trim().slice(0, LIMITS.MAX_ACTIVITY_NAME_LENGTH).trim() : '';
    if (!name || excluded.has(name.toLowerCase())) continue;
    const executables = new Set();
    for (const executable of app.executables ?? []) {
      // A launcher is not the game yet: the person has not started playing.
      if (executable.os !== 'win32' || executable.is_launcher || typeof executable.name !== 'string') continue;
      const normalized = normalizeExecutable(executable.name);
      if (!normalized.endsWith('.exe') || normalized.split('/').some(part => !part || part === '.' || part === '..')) continue;
      executables.add(normalized);
    }
    if (executables.size > 0) candidates.push({ name, executables });
  }

  // How many games each name and each bare file name stand for: a match that
  // could mean two games names neither.
  const owners = new Map();
  const count = (key, name) => {
    if (!owners.has(key)) owners.set(key, new Set());
    owners.get(key).add(name.toLowerCase());
  };
  for (const { name, executables } of candidates) {
    for (const executable of executables) {
      count(`path:${executable}`, name);
      count(`file:${executable.split('/').pop()}`, name);
    }
  }

  const games = new Map();
  for (const { name, executables } of candidates) {
    const kept = [...executables].filter(executable => {
      if (owners.get(`path:${executable}`).size > 1) return false;
      if (executable.includes('/')) return true;
      // A bare file name has nothing but itself to tell games apart.
      return !generic.has(executable) && owners.get(`file:${executable}`).size === 1;
    });
    if (kept.length === 0) continue;
    const merged = games.get(name) ?? new Set();
    for (const executable of kept) merged.add(executable);
    games.set(name, merged);
  }

  return [...games]
    .map(([name, executables]) => [name, [...executables].sort()])
    .sort((a, b) => a[0].localeCompare(b[0], 'en') || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

/** One game per line, so a refresh reads as a diff of games rather than of one huge line. */
export function serialize(games, generatedAt) {
  const lines = games.map(game => `    ${JSON.stringify(game)}`);
  return `{\n  "format": 1,\n  "source": ${JSON.stringify(SOURCE_URL)},\n  "generatedAt": ${JSON.stringify(generatedAt)},\n`
    + `  "games": [\n${lines.join(',\n')}\n  ]\n}\n`;
}

async function readSource(input) {
  if (input) return JSON.parse(fs.readFileSync(input, 'utf8'));
  const response = await fetch(SOURCE_URL, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`${SOURCE_URL} answered ${response.status}`);
  return response.json();
}

async function main() {
  const inputIndex = process.argv.indexOf('--input');
  const input = inputIndex >= 0 ? process.argv[inputIndex + 1] : undefined;
  const apps = await readSource(input);
  if (!Array.isArray(apps)) throw new Error('The source list is not an array.');
  const curation = JSON.parse(fs.readFileSync(path.join(here, 'curation.json'), 'utf8'));
  const games = curate(apps, curation);
  const output = path.join(here, 'games.json');
  fs.writeFileSync(`${output}.tmp`, serialize(games, new Date().toISOString().slice(0, 10)));
  fs.renameSync(`${output}.tmp`, output);
  const executables = games.reduce((total, [, list]) => total + list.length, 0);
  console.log(`games.json: ${games.length} games, ${executables} executables, from ${apps.length} source entries.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
