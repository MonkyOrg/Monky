/**
 * Records the app videos of the home page
 * (docs-site/public/videos/<scene>-<pt|en>.mp4 and its .webp cover).
 *
 *   npm run build && npm run build:web --workspace=apps/client
 *   node scripts/docs-videos.js --media <dir> --monkybot <dir>
 *   node scripts/docs-videos.js ... --lang en --only bots,telas
 *
 * `--media` holds what gets shared or played on the call (recordings of free
 * games and films, and `nova.nes`): the files each scene names in
 * docs-screenshots/videos.js. `--monkybot` is a built checkout of MonkyBot,
 * which runs from here with disposable registrations. Without it, the scenes
 * with its miniapps are skipped. ffmpeg comes from the PATH or MONKY_FFMPEG.
 * `--masters <dir>` keeps the near-lossless recordings, and `--encode` only
 * encodes the ones already there.
 * What the pages need to know about the recordings (when a step starts, where a
 * button is) goes to recordings.json, beside the components that play them.
 *
 * Nothing on screen is drawn: it is the desktop client, real web clients and
 * real bots over a disposable server. Not an npm script, for the same reason
 * as docs-screenshots.js.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { repoRoot } from './qa.js';
import { hideGameSuggestion } from './docs-screenshots/shots.js';
import { closeScene, freePort, makeRunDirectory, prepareScene } from './docs-screenshots/scene.js';
import { linkBot, SCALE, startExampleBot, Studio, videos } from './docs-screenshots/videos.js';
import { startWebMembers } from './docs-screenshots/web-members.js';

const FFMPEG = process.env.MONKY_FFMPEG ?? 'ffmpeg';
/**
 * What each scene needs besides the people, in recording order: `bots` goes first, since other bots would
 * crowd its command list, and the scenes that share screens go last, since the browser does not open after them.
 */
const NEEDS = {
  bots: 'example', atencao: null, navegador: 'monkybot', painel: 'guide', velha: 'monkybot',
  nes: 'monkybot', doom: 'monkybot', telas: null, topo: null, jogo: null, discord: null,
};
/** Up to twice the width the site shows it at, quality and the moment the cover is taken; negative counts from the end. */
const ENCODING = {
  topo: { width: 1920, crf: 26, cover: 4 }, jogo: { width: 2160, crf: 26, cover: 4 }, telas: { width: 2160, crf: 26, cover: -1 },
  discord: { width: 1920, crf: 23, cover: 3 }, bots: { width: 1040, crf: 22, cover: -1 }, atencao: { width: 1536, crf: 22, cover: 0.3 },
  painel: { width: 1920, crf: 23, cover: -1 }, velha: { width: 1920, crf: 23, cover: -1 }, doom: { width: 1920, crf: 26, cover: 4 },
  nes: { width: 1920, crf: 24, cover: 4 }, navegador: { width: 1920, crf: 23, cover: -1 },
};
/** Pictures some scenes take on the way: from which one, and the width. */
const STILLS = { web: { scene: 'topo', width: 1600 }, chamar: { scene: 'atencao', width: 2560 } };
/** What the scenes write down about themselves, read by the pages. */
const NOTES = { jogo: 'jogo', telas: 'telas', chamar: 'atencao', atencao: 'atencao' };
const NOTES_FILE = path.join(repoRoot, 'docs-site', '.vitepress', 'theme', 'components', 'home', 'recordings.json');

function parseArguments(args) {
  const options = { languages: ['pt-BR', 'en'], only: Object.keys(NEEDS), out: path.join(repoRoot, 'docs-site', 'public', 'videos'), encode: false };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--encode') options.encode = true;
    else if (argument === '--lang') options.languages = [args[++index]];
    else if (argument === '--only') options.only = args[++index].split(',');
    else if (['--media', '--monkybot', '--masters', '--out'].includes(argument)) options[argument.slice(2)] = path.resolve(args[++index]);
    else throw new Error(`Unknown argument: ${argument}`);
  }
  const unknown = options.only.filter(name => !(name in NEEDS));
  if (unknown.length) throw new Error(`Unknown scene: ${unknown.join(', ')}`);
  if (!options.media && !options.encode) throw new Error('Pass --media with the recordings to share.');
  if (options.encode && !options.masters) throw new Error('--encode needs --masters.');
  return options;
}

function ffmpeg(args) {
  const result = spawnSync(FFMPEG, ['-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.error?.message ?? result.stderr}`);
}

const readNote = async (masters, name) => JSON.parse(await fs.readFile(path.join(masters, `${name}.json`), 'utf8'));

async function encode(name, masters, out, suffix) {
  const master = path.join(masters, `${name}.mp4`);
  const { width, crf, cover } = ENCODING[name];
  const filter = `scale=${width}:-2:flags=lanczos`;
  const base = path.join(out, `${name}-${suffix}`);
  // The master keeps the full colour range of the frames, which browsers would show too dark.
  const colour = 'in_range=full:in_color_matrix=bt601:out_range=tv:out_color_matrix=bt709,format=yuv420p';
  ffmpeg(['-i', master, '-an', '-vf', `${filter}:${colour}`, '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'slow',
    '-crf', String(crf), '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    // The page jumps to the start of each step, which has to be a whole frame.
    ...(name === 'telas' ? ['-force_key_frames', (await readNote(masters, name)).join(',')] : []),
    '-movflags', '+faststart', `${base}.mp4`]);
  ffmpeg([...(cover < 0 ? ['-sseof', String(cover)] : ['-ss', String(cover)]), '-i', master, '-frames:v', '1',
    '-vf', filter, '-quality', '78', `${base}.webp`]);
  for (const [still, { scene, width: size }] of Object.entries(STILLS)) {
    if (scene === name) ffmpeg(['-i', path.join(masters, `${still}.png`), '-vf', `scale=${size}:-2:flags=lanczos`, '-quality', '82', path.join(out, `${still}-${suffix}.webp`)]);
  }
  const notes = await fs.readFile(NOTES_FILE, 'utf8').then(JSON.parse, () => ({}));
  for (const [note, scene] of Object.entries(NOTES)) {
    if (scene === name) (notes[suffix] ??= {})[note] = await readNote(masters, note);
  }
  await fs.writeFile(NOTES_FILE, `${JSON.stringify(notes, null, 2)}\n`);
  const [video, image] = await Promise.all([fs.stat(`${base}.mp4`), fs.stat(`${base}.webp`)]);
  console.log(`${base}.mp4 ${Math.round(video.size / 1024)} KB, cover ${Math.round(image.size / 1024)} KB`);
}

async function startMonkyBot(directory, data, language, gamesPort) {
  await fs.mkdir(data, { recursive: true });
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(directory, 'dist', 'index.js')], {
    cwd: data, stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env, MONKY_LANG: language, MONKY_SERVE: 'true', MONKY_SERVE_PORT: String(port), MONKY_SERVE_HOST: '127.0.0.1',
      MONKY_SERVE_PUBLIC_HOST: '127.0.0.1', MONKY_BOT_REGISTRATION_FILE: path.join(data, 'registrations.json'),
      MONKY_GAMES_HOST: '127.0.0.1', MONKY_GAMES_PORT: String(gamesPort), MONKY_GAMES_PUBLIC_URL: `http://127.0.0.1:${gamesPort}`,
    },
  });
  const exited = once(child, 'exit');
  const manifestUrl = `http://127.0.0.1:${port}/manifest`;
  for (let attempt = 0; ; attempt++) {
    if (await fetch(manifestUrl).then(response => response.ok, () => false)) break;
    if (attempt === 60 || child.exitCode !== null) {
      child.kill();
      throw new Error('MonkyBot did not start.');
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  return { manifestUrl, async close() { child.kill(); await exited; } };
}

async function record(language, options, masters) {
  const names = Object.keys(NEEDS).filter(name => options.only.includes(name) && (NEEDS[name] !== 'monkybot' || options.monkybot));
  const run = await makeRunDirectory();
  const scene = {};
  const open = [];
  try {
    await prepareScene(run, language, scene);
    const gamesPort = await freePort();
    const web = await startWebMembers(run, scene, language, options.media, { gamesPort, scale: SCALE });
    open.push(web);
    await hideGameSuggestion(scene.page);
    const bots = {
      example: () => startExampleBot(run.root, language),
      guide: async () => ({ manifestUrl: scene.bot.manifestUrl }),
      monkybot: () => startMonkyBot(options.monkybot, path.join(run.root, 'monkybot'), language, gamesPort),
    };
    const link = async kind => {
      if (!kind || !bots[kind]) return;
      const bot = await bots[kind]();
      delete bots[kind];
      if (bot.close) open.push(bot);
      await linkBot(scene.page, bot.manifestUrl);
    };
    const studio = new Studio({ scene, web, language, output: masters, scratch: run.root, ffmpeg: FFMPEG, media: options.media });
    await studio.size(studio.marina, 1280, 800);
    if (names[0] === 'bots') {
      await link('example');
      await videos.bots(studio);
      names.shift();
    }
    for (const member of [web.members.nina, web.members.rafa]) await member.joinVoice();
    await studio.stage(scene.page);
    for (const name of names) {
      await link(NEEDS[name]);
      try {
        await videos[name](studio);
      } catch (error) {
        const pages = { marina: scene.page, nina: web.members.nina.page, rafa: web.members.rafa.page };
        for (const [who, page] of Object.entries(pages)) await page.capture(path.join(masters, `failed-${name}-${who}.png`)).catch(() => {});
        throw error;
      }
    }
  } finally {
    for (const item of open.reverse()) await item.close().catch(error => console.error(error.message));
    await closeScene(scene);
    await fs.rm(run.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

const options = parseArguments(process.argv.slice(2));
await fs.mkdir(options.out, { recursive: true });
for (const language of options.languages) {
  const suffix = language === 'en' ? 'en' : 'pt';
  const masters = options.masters ? path.join(options.masters, suffix) : await fs.mkdtemp(path.join(repoRoot, '.qa', 'masters-'));
  await fs.mkdir(masters, { recursive: true });
  if (!options.encode) await record(language, options, masters);
  for (const name of options.only) {
    const master = path.join(masters, `${name}.mp4`);
    if (await fs.stat(master).then(() => true, () => false)) await encode(name, masters, options.out, suffix);
  }
  if (!options.masters) await fs.rm(masters, { recursive: true, force: true });
}
process.exit(0);
