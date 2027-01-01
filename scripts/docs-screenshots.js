/**
 * Regenerates the app screenshots of the documentation site
 * (docs-site/public/screenshots/<shot>-<pt|en>.png).
 *
 *   npm run build
 *   node scripts/docs-screenshots.js                          every shot, both languages
 *   node scripts/docs-screenshots.js --lang en                one language
 *   node scripts/docs-screenshots.js --only conversa,eventos  some shots
 *
 * Deliberately not an npm script: the root package.json is a release input,
 * and regenerating documentation images must not publish a version.
 *
 * Each language gets its own disposable server, demo bot and client profile
 * under .qa/runs, through the same isolated QA launcher as `npm run qa`; the
 * installed Monky and its profile are never touched. The client renders
 * offscreen, so no window shows up while it runs. Nina and Rafa are real
 * protocol connections and GuiaBot is a real SDK bot, so every message, event
 * and live action reaches the client the way it would from other people.
 *
 * `--hold` stops after preparing the scene (and the shots named in `--only`)
 * and keeps it running, writing the DevTools port of the client to
 * .qa/docs-screenshots.json, to explore the UI while writing a new shot.
 * `--out <dir>` writes the images elsewhere, to compare before replacing.
 *
 * The identity screen is the exception: it only exists before an identity
 * does, so it is taken from a separate throwaway profile whose window shows
 * for a few seconds.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { isolatedEnvironment, repoRoot } from './qa.js';
import { Page } from './docs-screenshots/page.js';
import { content } from './docs-screenshots/content.js';
import { closeScene, HEIGHT, makeRunDirectory, prepareScene, WIDTH } from './docs-screenshots/scene.js';
import { shots } from './docs-screenshots/shots.js';

const require = createRequire(import.meta.url);
const outputDir = path.join(repoRoot, 'docs-site', 'public', 'screenshots');

function parseArguments(args) {
  const options = { languages: ['pt-BR', 'en'], only: null, hold: false, out: outputDir };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--hold') options.hold = true;
    else if (argument === '--lang') options.languages = [args[++index]];
    else if (argument === '--only') options.only = new Set(args[++index].split(','));
    else if (argument === '--out') options.out = path.resolve(args[++index]);
    else throw new Error(`Unknown argument: ${argument}`);
  }
  for (const language of options.languages) {
    if (!content[language]) throw new Error(`Unsupported language: ${language}. Use pt-BR or en.`);
  }
  if (options.only) {
    for (const name of options.only) {
      if (name !== 'identidade' && !shots.some(shot => shot.name === name)) throw new Error(`Unknown shot: ${name}`);
    }
  }
  return options;
}

/**
 * The identity screen exists only before an identity does, and prepared QA
 * always creates one first. This launches a throwaway profile without QA,
 * captures the first screen and stops that exact process. Its window shows
 * for a few seconds; nothing else is touched.
 */
async function captureIdentity(language, file) {
  const run = await makeRunDirectory();
  const clientDir = path.join(run.root, 'client');
  const client = spawn(require('electron'), [
    path.join(repoRoot, 'apps', 'client'), `--user-data-dir=${clientDir}`,
    '--remote-debugging-port=0', `--lang=${language}`,
  ], { cwd: path.join(repoRoot, 'apps', 'client'), env: isolatedEnvironment(clientDir), stdio: 'ignore' });
  const exited = new Promise(resolve => client.once('exit', resolve));
  try {
    let devtoolsPort;
    for (let attempt = 0; attempt < 150 && !devtoolsPort; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 200));
      devtoolsPort = await fs.readFile(path.join(clientDir, 'DevToolsActivePort'), 'utf8')
        .then(contents => contents.split('\n')[0], () => undefined);
    }
    if (!devtoolsPort) throw new Error('The identity client did not start.');
    const page = await Page.attach(devtoolsPort, url => url.endsWith('/index.html'));
    await page.setViewport(WIDTH, HEIGHT);
    await page.waitUntil(`[...document.querySelectorAll('button')].filter(button => button.offsetParent).length >= 2`, 'the identity screen');
    await page.capture(file);
    page.close();
  } finally {
    client.kill();
    await exited;
    await fs.rm(run.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

async function run(options) {
  await fs.mkdir(options.out, { recursive: true });
  for (const language of options.languages) {
    const suffix = language === 'en' ? 'en' : 'pt';
    if (!options.hold && (!options.only || options.only.has('identidade'))) {
      const file = path.join(options.out, `identidade-${suffix}.png`);
      await captureIdentity(language, file);
      console.log(file);
    }
    if (options.only && [...options.only].every(name => name === 'identidade')) continue;
    const run = await makeRunDirectory();
    const scene = {};
    try {
      await prepareScene(run, language, scene);
      for (const shot of shots) {
        if (options.only ? !options.only.has(shot.name) : options.hold) continue;
        const file = path.join(options.out, `${shot.name}-${suffix}.png`);
        await shot.take(scene, file);
        console.log(file);
      }
      if (options.hold) {
        await fs.writeFile(path.join(repoRoot, '.qa', 'docs-screenshots.json'), JSON.stringify({
          devtoolsPort: scene.app.devtoolsPort, channels: scene.context.channels, manifestUrl: scene.bot.manifestUrl,
        }, null, 2));
        console.log(`Scene ready (${language}). DevTools port ${scene.app.devtoolsPort}. Press Ctrl+C to stop.`);
        await new Promise(resolve => process.once('SIGINT', resolve));
      }
    } finally {
      await closeScene(scene);
      await fs.rm(run.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }
}

await run(parseArguments(process.argv.slice(2)));
process.exit(0);
