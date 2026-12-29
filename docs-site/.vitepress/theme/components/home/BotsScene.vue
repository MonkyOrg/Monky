<script setup lang="ts">
import { computed, ref } from 'vue';
import { withBase } from 'vitepress';
import SiteIcon from '../SiteIcon.vue';
import { slice, useSceneProgress } from '../../lib/motion';
import AppVideo from './AppVideo.vue';
import { useHome } from './useHome';

const { t, english, to } = useHome();
const scene = ref<HTMLElement | null>(null);
const progress = useSceneProgress(scene);

const code = computed(() => {
  const { code: c, slash } = t.value.bots;
  return `bot.command({
  name: '${slash[0]}',
  description: '${c.ping}',
  handler: (ctx) => {
    ctx.publish('Pong!');
  },
});

bot.command({
  name: '${slash[1]}',
  description: '${c.poll}',
  handler: async (ctx) => {
    await ctx.createSelector({
      title: '${c.question}',
      choices: [
${c.games.map((game) => `        { label: '${game}', value: '${game.toLowerCase()}' },`).join('\n')}
      ],
      presentation: 'buttons',
      responder: 'any',
      allowChange: true,
      expiresAt: Date.now() + 5 * 60_000,
      maxResponders: 50,
    });
  },
});`;
});

const COLORS: [RegExp, string][] = [
  [/^'[^']*'/, 'str'], [/^\b(?:async|await)\b/, 'key'], [/^\b\d[\d_]*\b/, 'num'], [/^\w+(?=\()/, 'fn'], [/^\w+(?=:)/, 'prop'], [/^\w+/, ''], [/^\s+/, ''], [/^[^\w\s']+/, 'sym'],
];
/** Colore por linha e guarda onde cada pedaço começa, para revelar o código aos poucos. */
const lines = computed(() => {
  let at = 0;
  return code.value.split('\n').map((line) => {
    const start = at;
    const tokens: { text: string; kind: string; start: number }[] = [];
    let rest = line;
    while (rest) {
      const [text, kind] = COLORS.map(([pattern, name]) => [pattern.exec(rest)?.[0], name] as const).find(([match]) => match)! as [string, string];
      tokens.push({ text, kind, start: at });
      at += text.length;
      rest = rest.slice(text.length);
    }
    at++;
    return { tokens, start };
  });
});
// O editor já abre com as primeiras linhas, para nunca aparecer vazio.
const START = 64;
const typed = computed(() => START + slice(progress.value, 0.02, 0.84) * (code.value.length + 1 - START));
const current = computed(() => Math.max(0, lines.value.findLastIndex((line) => line.start <= typed.value)));
const finished = computed(() => typed.value >= code.value.length);
</script>

<template>
  <section ref="scene" class="mk-scene" :style="{ '--scene': 280 }">
    <div class="mk-pin">
      <div class="mk-wrap layout">
        <div class="copy">
          <h2 class="mk-h2">{{ t.bots.title }}</h2>
          <p class="mk-lead">{{ t.bots.lead }}</p>
          <div class="mk-actions">
            <a class="mk-btn mk-btn--primary" :href="to(t.sdk_page)">{{ t.bots.build }}</a>
            <a class="mk-btn" :href="to(t.api_page)">{{ t.bots.api }}</a>
          </div>
        </div>
        <div class="demo">
          <div class="editor" aria-hidden="true">
            <p>{{ t.bots.file }}</p>
            <div class="view">
              <pre :style="{ '--line': current }"><code><span v-for="(line, i) in lines" :key="i" class="line"><span
                v-for="token in line.tokens" :key="token.start" :class="[token.kind, { off: token.start >= typed }]">{{ token.text }}</span><i v-if="i === current && !finished" class="caret" />
</span></code></pre>
            </div>
          </div>
          <AppVideo class="app" name="bots" :width="520" :height="640" :alt="t.video.bots" />
        </div>
      </div>
    </div>
  </section>

  <section class="mk-wrap monky" data-reveal>
    <div>
      <h2 class="mk-h2 small">{{ t.bots.monky.title }}</h2>
      <p class="mk-lead">{{ t.bots.monky.lead }}</p>
      <ol>
        <li v-for="step in t.bots.monky.steps" :key="step.title">
          <strong>{{ step.title }}</strong>
          <code v-if="'code' in step">{{ step.code }}</code>
          <span v-else>{{ step.text }}</span>
        </li>
      </ol>
      <a class="mk-link" :href="to(t.bots_page)">{{ t.bots.monky.link }}<SiteIcon name="arrow" /></a>
    </div>
    <img :src="withBase(`/guia/server-bots-link-${english ? 'en' : 'pt'}.webp`)" alt="" loading="lazy">
  </section>
</template>

<style scoped>
.layout { display: grid; grid-template-columns: minmax(0, .75fr) minmax(0, 1.4fr); gap: clamp(28px, 4vw, 72px); align-items: center; width: 100%; }
/* O app aparece inteiro: a altura dele, até 60% da tela, define a altura do editor. */
.demo { display: grid; grid-template-columns: minmax(0, 1fr) min(47%, 49svh); border: 1px solid #333b50; border-radius: 14px; background: #14171f; color: #eef1f6; }
.editor { display: flex; flex-direction: column; min-width: 0; border-right: 1px solid #272d3d; }
.editor > p { padding: 10px 18px; border-bottom: 1px solid #272d3d; font-size: 13px; color: #a9b2c4; }
.view { overflow: hidden; }
pre { padding: 16px 18px; font: 13px/22px var(--vp-font-family-mono); white-space: pre; }
.line { display: block; min-height: 22px; }
.str { color: #f5c47b; } .key { color: #a9b0ff; } .num { color: #f29e8e; } .fn { color: #7fd8bb; } .prop { color: #cfd6e6; } .sym { color: #8d97ad; }
.caret { display: inline-block; width: 2px; height: 16px; margin-left: 1px; vertical-align: -3px; background: #f5b95f; }
.app { align-self: center; width: 100%; border: 0; border-radius: 0 13px 13px 0; }
.off { opacity: 0; }
@media (prefers-reduced-motion: no-preference) {
  .view { flex: 1 1 0; min-height: 0; }
  pre { transform: translateY(calc(max(0, var(--line) - 10) * -22px)); transition: transform .25s; }
  .caret { animation: blink 1s steps(2) infinite; }
}
@keyframes blink { 50% { opacity: 0; } }

.monky { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: clamp(32px, 6vw, 96px); align-items: center; padding-top: 40px; padding-bottom: clamp(80px, 11vw, 160px); }
.small { font-size: clamp(28px, 3.5vw, 50px); }
ol { margin: 32px 0 28px; counter-reset: step; }
ol li { position: relative; padding: 0 0 22px 48px; counter-increment: step; }
ol li::before { position: absolute; top: -2px; left: 0; display: grid; place-items: center; width: 30px; height: 30px; border-radius: 50%; background: var(--mk-indigo); font-weight: 700; color: #fff; content: counter(step); }
ol li:not(:last-child)::after { position: absolute; top: 32px; bottom: 6px; left: 14px; width: 2px; background: var(--mk-line-strong); content: ''; }
ol strong, ol span { display: block; }
ol span { color: var(--vp-c-text-2); }
ol code { display: block; overflow-x: auto; margin-top: 8px; padding: 10px 14px; border-radius: 8px; background: #14171f; font: 13px/1.6 var(--vp-font-family-mono); white-space: nowrap; color: #f5c47b; }
.monky img { width: 100%; border: 1px solid var(--mk-line-strong); border-radius: 14px; }
@media (max-width: 1100px) {
  .monky { grid-template-columns: minmax(0, 1fr); }
  pre { padding: 14px; font-size: 11.5px; }
}
@media (max-width: 900px) {
  .layout { grid-template-columns: minmax(0, 1fr); gap: 20px; }
  .demo { grid-template-columns: minmax(0, 1fr) min(47%, 40svh); }
}
@media (max-width: 767px) {
  .demo { grid-template-columns: minmax(0, 1fr); }
  .editor { border-right: 0; border-bottom: 1px solid #272d3d; }
  pre { padding: 10px 14px; font-size: 11.5px; }
  .app { --focus: 50% 100%; height: 300px; border-radius: 0 0 13px 13px; }
  .copy .mk-actions { margin-top: 18px; }
}
@media (max-width: 767px) and (prefers-reduced-motion: no-preference) {
  .copy .mk-lead, .copy .mk-btn:last-child { display: none; }
  .view { flex: none; height: 18svh; }
  .app { height: 38svh; }
  pre { transform: translateY(calc(max(0, var(--line) - 4) * -22px)); }
}
</style>
