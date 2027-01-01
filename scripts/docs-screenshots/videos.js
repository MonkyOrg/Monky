/**
 * The recordings of the site, one function per scene of the home page. Every
 * one is the real Monky: Marina on the desktop client, Nina and Rafa on real
 * web clients, and real bots. Elements are found by id or class, never by
 * translated text, so the same steps record both languages.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';
import { repoRoot } from '../qa.js';
import { Page } from './page.js';
import { Recorder } from './recorder.js';
import { closeModals, openServerSettings, openTextChannel, openUserSettings, tag } from './shots.js';

const require = createRequire(import.meta.url);
/** Device pixels per CSS pixel of everything on camera. */
export const SCALE = 2;
/** For the scenes full of moving pictures: fewer pixels to capture, more frames a second. */
const MOVING_SCALE = 1.5;
/** The game is shared this many times slower and the recording sped back up, for all of its frames. */
const JOGO_SLOWDOWN = 2;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const text = {
  'pt-BR': {
    race: ['bora, última volta', 'cuidado com a curva 👀', 'que ultrapassagem!!'],
    question: 'O que jogamos hoje?', games: ['Corrida', 'Terror', 'Cartas'],
    // The site's own example, so the chat beside the code is that code running.
    bot: { name: 'SeuBot', poll: 'votar', ping: 'Responde com pong', pollText: 'Abre uma votação' },
    ticTacToe: 'jogo-da-velha', panel: 'panel',
    map: { url: 'openstreetmap.org/#map=13/-22.9550/-43.1900' },
  },
  en: {
    race: ['come on, last lap', 'watch that corner 👀', 'what an overtake!!'],
    question: 'What are we playing tonight?', games: ['Racing', 'Horror', 'Cards'],
    bot: { name: 'YourBot', poll: 'poll', ping: 'Replies with pong', pollText: 'Opens a poll' },
    ticTacToe: 'tic-tac-toe', panel: 'panel',
    map: { url: 'openstreetmap.org/#map=13/37.7850/-122.4400' },
  },
};

/** Runs the example of the home page (docs-site `BotsScene.vue`), as anyone following the site would. */
export async function startExampleBot(directory, language) {
  const sdk = require(path.join(repoRoot, 'packages', 'bot-sdk', 'dist', 'index.js'));
  const t = text[language];
  const bot = new sdk.BotClient({
    requestedCapabilities: ['commands', 'send_messages', 'selectors'], name: t.bot.name,
    publicKey: generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('hex'),
    registrationFile: path.join(directory, 'example-registrations.json'),
  });
  bot.on('error', error => console.error(`[${t.bot.name}]`, error.message));
  bot.command({ name: 'ping', description: t.bot.ping, handler: ctx => { ctx.publish('Pong!'); } });
  bot.command({
    name: t.bot.poll,
    description: t.bot.pollText,
    handler: async ctx => {
      await ctx.createSelector({
        title: t.question,
        choices: t.games.map(game => ({ label: game, value: game.toLowerCase() })),
        presentation: 'buttons', responder: 'any', allowChange: true, expiresAt: Date.now() + 5 * 60_000, maxResponders: 50,
      });
    },
  });
  const server = await bot.serve({ name: t.bot.name, description: t.bot.ping, port: 0, host: '127.0.0.1', publicHost: '127.0.0.1' });
  return { manifestUrl: `http://127.0.0.1:${server.address().port}/manifest`, close: () => bot.close() };
}

/** Links a bot by URL and approves what it asks for, as the owner does. */
export async function linkBot(page, manifestUrl) {
  await openServerSettings(page, 'bots');
  await page.fill('#bot-manifest-url', manifestUrl);
  await page.click('#btn-install-bot');
  await page.waitFor('#bot-install-all', { visible: false });
  await page.click(await tag(page, `document.querySelector('#bot-install-all').closest('label')`, 'approve-all'));
  await page.click(await tag(page, `(() => {
    let scope = document.querySelector('#bot-install-all');
    while (scope && !scope.querySelector('.btn-primary')) scope = scope.parentElement;
    return scope?.querySelector('.btn-primary');
  })()`, 'confirm-bot'));
  await page.waitUntil(`!document.querySelector('#bot-install-all')`, 'the bot to be linked', 20_000);
  await delay(1500);
  await closeModals(page);
}

/** Everything the scenes share: who is on screen, and how to act on it. */
export class Studio {
  constructor({ scene, web, language, output, scratch, ffmpeg, media }) {
    const { nina, rafa } = web.members;
    Object.assign(this, { scene, language, output, scratch, ffmpeg, media, nina, rafa, marina: scene.page, text: text[language], context: scene.context });
    this.recordings = 0;
  }

  /**
   * The recorder ignores an emulated pixel density, and text would come out soft.
   * The browser was started at `SCALE`; the desktop app gets there through its own
   * interface zoom, in a window that many times bigger.
   */
  async size(page, width, height, scale = SCALE) {
    const zoom = page === this.marina ? scale : 1;
    if (zoom !== 1) await page.eval(`window.api.setWindowZoom(${zoom})`);
    await page.send('Emulation.setDeviceMetricsOverride', { width: width * zoom, height: height * zoom, deviceScaleFactor: scale / zoom, mobile: false });
    await delay(600);
  }

  pointer(page, x, y) {
    return page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  }

  /** A sharp picture of the window as it is, encoded like the covers. */
  async still(name, page) {
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(this.output, `${name}.png`), Buffer.from(data, 'base64'));
  }

  /** What the site needs to know about a recording: when each step starts, where something is. */
  note(name, value) {
    return fs.writeFile(path.join(this.output, `${name}.json`), JSON.stringify(value));
  }

  async record(name, page, steps, options) {
    const file = path.join(this.output, `${name}.mp4`);
    const recorder = new Recorder(page, path.join(this.scratch, `frames-${this.recordings++}`), this.ffmpeg);
    if (page === this.marina) await this.pointer(page, 640, 40);
    await delay(300);
    await recorder.start();
    try {
      await steps(recorder);
    } finally {
      const { seconds, frames } = await recorder.stop(file, options);
      console.log(`${name}: ${seconds.toFixed(1)} s, ${frames} frames`);
    }
    return file;
  }

  /** Shows or hides a side list of the desktop window. */
  async sidebar(page, side, open) {
    const probe = side === 'navigation' ? '.channel-item' : '.member-item, .members-list, .member-row';
    const shown = await page.eval(`(() => {
      const box = document.querySelector('${probe}')?.getBoundingClientRect();
      return !!box && box.width > 40 && box.left >= 0 && box.right <= innerWidth + 1;
    })()`);
    if (shown === open) return;
    await page.eval(`[...document.querySelectorAll('[data-sidebar-toggle="${side}"]')].find(item => item.offsetParent)?.click()`);
    await delay(700);
  }

  async stage(page) {
    await page.eval(`document.querySelector('.channel-item[data-channel-id="${this.context.channels.voice.id}"]').click()`);
    await page.waitFor('#stage-participants-area');
    await delay(800);
  }

  async typeSlowly(page, value, pause = 45) {
    for (const character of value) {
      await page.type(character);
      await delay(pause);
    }
  }

  async command(page, name, bot = '') {
    await page.click('#chat-message-input');
    await this.typeSlowly(page, `/${name}`, 80);
    await delay(500);
    await page.click(await tag(page, `[...document.querySelectorAll('.command-row')].find(row => row.innerText.includes(${JSON.stringify(bot)}))`, 'command'));
    await delay(400);
    await page.key('Enter', 'Enter', 13);
  }

  /** Opens the miniapp of the call, accepting the notice of the first time. */
  async openMiniapp(page) {
    await page.click('.voice-mini-watch:not(.voice-mini-share)');
    const opened = '.bot-screen-frame, .miniapp-browser-tile, .miniapp-browser-viewer';
    await page.waitUntil(`!!document.querySelector('${opened}, .modal-card .btn-primary')`, 'the miniapp');
    await delay(500);
    if (await page.eval(`!!document.querySelector('.modal-card .btn-primary')`)) await page.click('.modal-card .btn-primary');
    await page.waitFor(opened);
  }

  /** The miniapp's own page, a separate DevTools target; the one that just closed may still be listed. */
  async frame(page, selector = 'body') {
    const port = page === this.marina ? this.scene.app.devtoolsPort : new URL(page.ws.url).port;
    for (let attempt = 0; attempt < 20; attempt++) {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      for (const target of targets.filter(item => item.type === 'iframe').reverse()) {
        const frame = new Page(target.webSocketDebuggerUrl);
        await frame.opened;
        if (await frame.eval(`!!document.querySelector('${selector}')`).catch(() => false)) return frame;
        frame.ws.close();
      }
      await delay(500);
    }
    throw new Error(`No miniapp frame has ${selector}.`);
  }

  /** Nina and Rafa share one browser, so both miniapps are targets of it. */
  async webFrames() {
    const targets = await (await fetch(`http://127.0.0.1:${new URL(this.rafa.page.ws.url).port}/json/list`)).json();
    return Promise.all(targets.filter(item => item.type === 'iframe').map(async target => {
      const frame = new Page(target.webSocketDebuggerUrl);
      await frame.opened;
      return frame;
    }));
  }

  async hold(frame, code, ms) {
    const [key, keyCode] = {
      ArrowLeft: ['ArrowLeft', 37], ArrowUp: ['ArrowUp', 38], ArrowRight: ['ArrowRight', 39], ArrowDown: ['ArrowDown', 40],
      Space: [' ', 32], Enter: ['Enter', 13],
    }[code] ?? [code.slice(3).toLowerCase(), code.charCodeAt(3)];
    const event = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
    await frame.send('Input.dispatchKeyEvent', { type: 'keyDown', ...event });
    await delay(ms);
    await frame.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
  }

  /** Doom only listens to its canvas, so its keys are sent there. */
  async press(frame, codes, ms) {
    const send = type => frame.eval(`${JSON.stringify([codes].flat())}.forEach(code => document.querySelector('#canvas')
      .dispatchEvent(new KeyboardEvent('${type}', { code, key: code, bubbles: true, cancelable: true })))`);
    await send('keydown');
    await delay(ms);
    await send('keyup');
  }

  /** Starts a miniapp from the chat, as the person who called the command. */
  async startMiniapp(name) {
    const { marina } = this;
    await this.endMiniapp();
    await this.sidebar(marina, 'members', false);
    await openTextChannel(this.scene, 'planning');
    await marina.click('#chat-message-input');
    await marina.type(`/${name}`);
    await marina.click('.command-row');
    await delay(500);
    if (await marina.eval(`!!document.querySelector('#chat-message-input')?.value`)) await marina.key('Enter', 'Enter', 13);
    await delay(1500);
    await this.openMiniapp(marina);
  }

  async endMiniapp() {
    const { marina } = this;
    for (let attempt = 0; attempt < 4; attempt++) {
      const found = await marina.eval(`(() => {
        const button = [...document.querySelectorAll('button')]
          .find(item => item.offsetParent && /(Encerrar|End|Close) (miniapp|agora|now)/.test(item.textContent));
        button?.click();
        return !!button;
      })()`);
      if (!found) {
        await marina.waitUntil(`!document.querySelector('.voice-mini-watch:not(.voice-mini-share)')`, 'the last miniapp to leave');
        return;
      }
      await delay(900);
      await marina.eval(`(document.querySelector('.modal-card .btn-danger') || document.querySelector('.modal-card .btn-primary'))?.click()`);
      await delay(1500);
    }
  }

  /** The app goes back by itself to the screen of someone it was already watching. */
  async watch(page) {
    const button = '.stage-watch-btn[data-watch-session]';
    await page.waitFor(`${button}, .stage-viewers-summary`);
    if (await page.eval(`!!document.querySelector('${button}')`)) await page.click(button);
  }

  async stopShares(member) {
    const { page } = member;
    for (let attempt = 0; attempt < 12; attempt++) {
      if (!await page.eval(`!!document.querySelector('.screen-share-chooser[data-purpose=stop]')`)) {
        const more = await page.eval(`(() => {
          const button = [...document.querySelectorAll('#stage-btn-stop-share')].find(item => item.offsetParent && !item.hidden);
          button?.click();
          return !!button;
        })()`);
        if (!more) return;
        await delay(700);
      }
      await page.eval(`document.querySelector('.screen-share-chooser[data-purpose=stop] .screen-share-choice[data-share-id], .dialog-card .btn-danger, .dialog-card .btn-primary')?.click()`);
      await delay(700);
    }
  }
}

export const videos = {
  /** The top of the page: a race on the call, with the call's chat beside it. */
  async topo(studio) {
    const { marina, nina, rafa } = studio;
    const chat = '.voice-channel-chat-panel .cm-content';
    await studio.size(marina, 1440, 800, MOVING_SCALE);
    await studio.sidebar(marina, 'navigation', true);
    await nina.share({ file: 'race-hacienda.mp4', label: 'SuperTuxKart', start: 4 });
    await studio.stage(marina);
    await studio.watch(marina);
    // The same call from the browser, for the picture of the web version.
    await studio.size(rafa.page, 1280, 800);
    await studio.watch(rafa.page);
    await rafa.page.waitUntil(`document.querySelector('.stage-video-element.screen-share')?.readyState >= 2
      && ![...document.querySelectorAll('.stage-loading-overlay')].some(item => item.offsetParent)`, 'the shared screen in the browser', 60_000);
    await delay(4000);
    await studio.still('web', rafa.page);
    for (const page of [marina, nina.page, rafa.page]) {
      await page.click('#stage-btn-chat');
      await page.waitFor(chat);
    }
    const say = async (page, message) => {
      await page.eval(`document.querySelector('${chat}').focus()`);
      await page.type(message);
      await delay(120);
      await page.key('Enter', 'Enter', 13);
    };
    await studio.pointer(marina, 1000, 120);
    await delay(1500);
    await studio.record('topo', marina, async () => {
      await delay(1500);
      await say(nina.page, studio.text.race[0]);
      await delay(1800);
      await say(rafa.page, studio.text.race[1]);
      await delay(1200);
      await marina.eval(`document.querySelector('${chat}').focus()`);
      await studio.typeSlowly(marina, studio.text.race[2]);
      await marina.key('Enter', 'Enter', 13);
      await delay(4500);
    }, { fps: 60 });
    for (const page of [marina, nina.page, rafa.page]) await page.eval(`document.querySelector('.voice-chat-close')?.click()`);
    await studio.stopShares(nina);
  },

  /** One screen taking the whole window, for the scene where the scroll goes from 360p to 4K. */
  async jogo(studio) {
    const { marina, nina } = studio;
    await studio.size(marina, 1440, 900, MOVING_SCALE);
    await nina.share({ file: 'race-candela_city.mp4', label: 'SuperTuxKart', start: 6, rate: 1 / JOGO_SLOWDOWN });
    await studio.stage(marina);
    await studio.watch(marina);
    await studio.sidebar(marina, 'navigation', false);
    await studio.sidebar(marina, 'members', false);
    await studio.pointer(marina, 1439, 60);
    // The stream starts low and climbs to its full quality.
    await delay(12_000);
    await studio.record('jogo', marina, () => delay(9000 * JOGO_SLOWDOWN), { fps: 60, speed: JOGO_SLOWDOWN });
    const box = await marina.eval(`(() => {
      const video = [...document.querySelectorAll('video')].filter(item => item.offsetParent).sort((a, b) => b.offsetWidth - a.offsetWidth)[0];
      const { x, y, width, height } = video.getBoundingClientRect();
      const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
      const image = { width: video.videoWidth * scale, height: video.videoHeight * scale };
      Object.assign(image, { x: x + (width - image.width) / 2, y: y + (height - image.height) / 2 });
      // What the app draws over the shared screen: it stays sharp whatever the quality of the stream.
      const over = [...document.querySelectorAll('#stage-participants-area *')]
        .filter(item => !item.contains(video) && item !== video && getComputedStyle(item).position === 'absolute')
        .map(item => item.getBoundingClientRect())
        .filter(box => box.width && box.width < image.width * 0.5 && box.height < image.height * 0.3 && box.right > image.x && box.left < image.x + image.width)
        .map(({ x, y, width, height }) => ({ x, y, width, height }));
      return { image, over };
    })()`);
    await studio.note('jogo', box);
    await studio.stopShares(nina);
    await studio.sidebar(marina, 'navigation', true);
    await studio.sidebar(marina, 'members', true);
  },

  /** Eight screens at once, the grid filling up one by one. The site jumps to each step as the page scrolls. */
  async telas(studio) {
    const { marina, nina, rafa } = studio;
    await studio.size(marina, 1440, 810, MOVING_SCALE);
    await studio.stage(marina);
    const shares = () => marina.eval(`document.querySelectorAll('.stage-watch-btn').length`);
    let expected = await shares();
    for (const [member, file, label, start] of [
      [nina, 'film-bunny', 'Big Buck Bunny', 4], [nina, 'light-race-hacienda', 'SuperTuxKart', 24],
      [nina, 'light-freedoom', 'Freedoom', 4], [nina, 'light-race-candela_city', 'SuperTuxKart', 4],
      [rafa, 'light-race-snowmountain', 'SuperTuxKart', 4], [rafa, 'light-nova', 'Nova the Squirrel', 4],
      [rafa, 'light-film-sintel', 'Sintel', 12], [rafa, 'light-race-hacienda', 'SuperTuxKart', 4],
    ]) {
      await member.share({ file: `${file}.mp4`, label, start });
      expected++;
      await marina.waitUntil(`document.querySelectorAll('.stage-watch-btn').length === ${expected}`, `screen ${expected}`, 30_000);
      await delay(400);
    }
    for (; expected > 0; expected--) {
      await marina.eval(`document.querySelector('.stage-watch-btn').click()`);
      await delay(1600);
    }
    await studio.sidebar(marina, 'navigation', false);
    await studio.sidebar(marina, 'members', false);
    const add = () => marina.eval(`(() => {
      const card = [...document.querySelectorAll('.stage-mini-card')]
        .find(item => /Tela|Screen/.test(item.innerText) && !/focus|active|selected/.test(item.className));
      card?.click();
      return !!card;
    })()`);
    await studio.pointer(marina, 1439, 60);
    await delay(3000);
    const steps = [0];
    await studio.record('telas', marina, async recorder => {
      await delay(2400);
      for (;;) {
        const time = recorder.time();
        if (!await add()) break;
        steps.push(time);
        await delay(2400);
      }
      await delay(5000);
    });
    await studio.note('telas', steps);
    await studio.stopShares(nina);
    await studio.stopShares(rafa);
    await studio.sidebar(marina, 'navigation', true);
    await studio.sidebar(marina, 'members', true);
  },

  /** Discord inside Monky, on its sign-in page: no account, no one's conversations. */
  async discord(studio) {
    const { marina } = studio;
    await studio.size(marina, 1440, 810);
    await studio.sidebar(marina, 'navigation', true);
    await openTextChannel(studio.scene);
    await marina.click('#server-rail-discord');
    if (await marina.eval(`new Promise(resolve => setTimeout(() => resolve(!!document.querySelector('.dialog-card .btn-primary')), 900))`)) {
      await marina.click('.dialog-card .btn-primary');
    }
    await marina.waitFor('.discord-web__canvas');
    await delay(9000);
    await marina.click('#server-rail-discord');
    await delay(1500);
    await studio.record('discord', marina, async recorder => {
      await delay(1600);
      await marina.click('#server-rail-discord');
      await recorder.skip(8000);
      await delay(3000);
      await marina.click('#server-rail-discord');
      await delay(1600);
    });
  },

  /** The site's example bot answering for real, and everybody voting. */
  async bots(studio) {
    const { nina, rafa, marina } = studio;
    const { page } = rafa;
    const channel = studio.context.channels.planning.id;
    for (const member of [marina, nina.page, page]) {
      await member.eval(`document.querySelector('[data-channel-id="${channel}"][data-channel-type="TEXT"]').click()`);
      await member.waitFor('#chat-message-input');
    }
    await studio.size(page, 520, 640);
    const vote = (member, index) => member.eval(`(() => {
      const label = ${JSON.stringify(studio.text.games)}[${index}];
      const button = [...document.querySelectorAll('button')].filter(item => item.offsetParent && item.innerText.includes(label)).at(-1);
      button?.click();
      return !!button;
    })()`);
    await studio.record('bots', page, async () => {
      await delay(800);
      await studio.command(page, 'ping', studio.text.bot.name);
      await delay(1500);
      await studio.command(page, studio.text.bot.poll, studio.text.bot.name);
      await page.waitUntil(`document.body.innerText.includes(${JSON.stringify(studio.text.question)})`, 'the poll');
      await delay(1200);
      for (const [member, index] of [[nina.page, 0], [marina, 2], [page, 0]]) {
        if (!await vote(member, index)) throw new Error('The poll buttons were not found.');
        await delay(900);
      }
      await delay(2500);
    });
    await studio.size(page, 1280, 800);
  },

  /** Someone calls Marina, muted, and she turns the microphone on from the notice. */
  async atencao(studio) {
    const { marina, nina } = studio;
    await openTextChannel(studio.scene);
    await studio.size(marina, 1024, 640);
    await studio.sidebar(marina, 'navigation', true);
    await studio.size(nina.page, 1280, 800);
    await studio.stage(nina.page);
    const point = await nina.page.eval(`(() => {
      const card = [...document.querySelectorAll('[data-user-id]')].find(item => item.offsetParent && item.innerText.includes('Marina'));
      const box = card.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    const click = { ...point, button: 'right', clickCount: 1 };
    await nina.page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...click });
    await nina.page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...click });
    await nina.page.waitFor('[data-action="call-attention"]');
    await delay(600);
    await studio.still('chamar', nina.page);
    await studio.note('chamar', await nina.page.eval(`(() => {
      const box = element => { const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height }; };
      const item = document.querySelector('[data-action="call-attention"]');
      let menu = item;
      while (getComputedStyle(menu).position !== 'fixed' && menu.parentElement) menu = menu.parentElement;
      return { item: box(item), menu: box(menu) };
    })()`));
    await studio.record('atencao', marina, async recorder => {
      await delay(700);
      await nina.page.click('[data-action="call-attention"]');
      await marina.waitFor('.chat-copy-toast--attention button');
      await studio.note('atencao', recorder.time());
      await delay(2600);
      await marina.click('.chat-copy-toast--attention button:not([class*=close])');
      await delay(2200);
    });
  },

  /** A bot's own panel on the call, with votes arriving from everybody. */
  async painel(studio) {
    const { marina, nina, rafa } = studio;
    await studio.size(marina, 1280, 704);
    await studio.startMiniapp(studio.text.panel);
    await delay(2500);
    for (const member of [nina, rafa]) await studio.openMiniapp(member.page);
    await delay(3000);
    const marinaPanel = await studio.frame(marina);
    const [ninaPanel, webPanel] = await studio.webFrames();
    const vote = (panel, option) => panel.click(`#choices button:nth-child(${option + 1})`);
    await studio.record('painel', marina, async () => {
      await delay(1200);
      for (const [panel, option] of [[webPanel, 1], [marinaPanel, 1], [ninaPanel, 0], [webPanel, 0], [marinaPanel, 2]]) {
        await vote(panel, option);
        await delay(1100);
      }
      await delay(1200);
    });
    await studio.endMiniapp();
  },

  /** Doom in the browser of everyone on the call, two of them playing. */
  async doom(studio) {
    const { marina, rafa } = studio;
    await studio.size(marina, 1280, 704);
    await studio.startMiniapp('doom');
    await studio.openMiniapp(rafa.page);
    await delay(9000);
    const host = await studio.frame(marina), guest = await studio.frame(rafa.page, '#join');
    await guest.click('#join');
    await delay(1500);
    // Whoever joined before comes back ready.
    if (await guest.eval(`!!document.querySelector('#ready')?.offsetParent`)) await guest.click('#ready');
    await delay(1500);
    await host.click('#start');
    await delay(9000);
    await studio.record('doom', marina, async () => {
      const lead = (async () => {
        await studio.press(guest, 'KeyD', 250);
        await studio.press(guest, 'KeyW', 2600);
        await studio.press(guest, 'ArrowRight', 400);
        await studio.press(guest, 'Space', 900);
        await studio.press(guest, 'KeyW', 1500);
        await studio.press(guest, 'Space', 900);
      })();
      await delay(1500);
      await studio.press(host, 'KeyW', 1700);
      await studio.press(host, 'Space', 900);
      await studio.press(host, 'ArrowRight', 350);
      await studio.press(host, 'KeyW', 1500);
      await studio.press(host, 'ArrowLeft', 350);
      await studio.press(host, ['KeyW', 'Space'], 1500);
      await lead;
    }, { fps: 60 });
    await studio.endMiniapp();
  },

  /** A free NES game, loaded from the person's own file. */
  async nes(studio) {
    const { marina } = studio;
    await studio.size(marina, 1280, 704);
    await studio.startMiniapp('nes');
    await delay(3000);
    const frame = await studio.frame(marina, '#rom');
    // Chosen before the game connects, the file is ignored.
    await frame.waitUntil(`!document.querySelector('#rom').disabled`, 'the game to connect', 20_000);
    await delay(1500);
    await frame.send('DOM.enable');
    const { root } = await frame.send('DOM.getDocument');
    const { nodeId } = await frame.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#rom' });
    await frame.send('DOM.setFileInputFiles', { nodeId, files: [path.join(studio.media, 'nova.nes')] });
    await frame.waitUntil(`!document.querySelector('#start').disabled`, 'the game to load', 20_000);
    await frame.click('#start');
    await delay(6000);
    for (const [code, wait] of [['Enter', 2500], ['Enter', 2500], ['KeyX', 2500], ['ArrowDown', 500], ['KeyX', 3500]]) {
      await studio.hold(frame, code, 90);
      await delay(wait);
    }
    await studio.record('nes', marina, async () => {
      for (let jump = 0; jump < 9; jump++) {
        await studio.hold(frame, 'ArrowRight', 500);
        await Promise.all([studio.hold(frame, 'ArrowRight', 420), studio.hold(frame, 'KeyX', 420)]);
      }
    }, { fps: 60 });
    await studio.endMiniapp();
  },

  async velha(studio) {
    const { marina, rafa } = studio;
    await studio.size(marina, 1280, 860);
    await studio.startMiniapp(studio.text.ticTacToe);
    await studio.openMiniapp(rafa.page);
    await delay(6000);
    const host = await studio.frame(marina), guest = await studio.frame(rafa.page, '#join');
    await guest.click('#join');
    await delay(2500);
    await studio.record('velha', marina, async () => {
      await delay(800);
      for (const [player, square] of [[host, 4], [guest, 0], [host, 2], [guest, 6], [host, 3], [guest, 1], [host, 5]]) {
        await player.eval(`document.querySelectorAll('#board button')[${square}].click()`);
        await delay(900);
      }
      await delay(1800);
    });
    await studio.endMiniapp();
  },

  /** The shared browser. Marina's is a native view the recorder cannot see, so Rafa's screen is recorded. */
  async navegador(studio) {
    const { marina, rafa } = studio;
    await studio.size(marina, 1360, 815);
    await studio.size(rafa.page, 1280, 704);
    await studio.startMiniapp('browser');
    await studio.openMiniapp(rafa.page);
    await delay(7000);
    const port = studio.scene.app.devtoolsPort;
    const target = async match => {
      const deadline = Date.now() + 40_000;
      let found;
      while (!found) {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        found = list.find(item => match.test(item.url));
        if (!found && Date.now() > deadline) throw new Error(`The browser never opened ${match}`);
        await delay(500);
      }
      const page = new Page(found.webSocketDebuggerUrl);
      await page.opened;
      return page;
    };
    const bar = await target(/miniappBrowser\.html/);
    // The address only opens once the broadcast is up.
    await bar.waitFor('input:not(:disabled)');
    await bar.eval(`(() => {
      document.querySelector('input').value = ${JSON.stringify(studio.text.map.url)};
      document.querySelector('form').requestSubmit();
    })()`);
    const site = await target(/openstreetmap\.org/);
    await delay(8000);
    // The welcome box of the map covers half of it.
    await site.eval(`document.querySelector('.welcome .btn-close').click()`);
    await studio.pointer(rafa.page, 5, 5);
    await delay(3000);
    await studio.record('navegador', rafa.page, async () => {
      await delay(1000);
      const mouse = (type, x, y, more = {}) => site.send('Input.dispatchMouseEvent', { type, x, y, ...more });
      const drag = async (fromX, fromY, toX, toY) => {
        await mouse('mousePressed', fromX, fromY, { button: 'left', buttons: 1, clickCount: 1 });
        for (let step = 1; step <= 30; step++) {
          const t = step / 30;
          await mouse('mouseMoved', fromX + (toX - fromX) * t, fromY + (toY - fromY) * t, { button: 'left', buttons: 1 });
          await delay(30);
        }
        await delay(200);
        await mouse('mouseReleased', toX, toY, { button: 'left', clickCount: 1 });
      };
      await drag(520, 200, 380, 300);
      await delay(1000);
      await mouse('mouseWheel', 520, 260, { deltaX: 0, deltaY: -120 });
      await delay(1600);
      await drag(420, 320, 600, 210);
      await delay(3000);
    });
    await studio.endMiniapp();
  },
};
