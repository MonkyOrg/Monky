<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { withBase } from 'vitepress';
import SiteIcon from '../SiteIcon.vue';
import { prefersReducedMotion } from '../../lib/motion';
import AppVideo from './AppVideo.vue';
import recordings from './recordings.json';
import { playNudge, playSound } from './sounds';
import { useHome } from './useHome';

const { t, english, to } = useHome();

const pressed = ref(-1);
let release = 0;
function press(index: number): void {
  playSound(index);
  pressed.value = index;
  window.clearTimeout(release);
  release = window.setTimeout(() => { pressed.value = -1; }, 420);
}
onBeforeUnmount(() => window.clearTimeout(release));

const notes = computed(() => recordings[english.value ? 'en' : 'pt']);
const friend = ref<HTMLElement | null>(null);
const notice = ref<InstanceType<typeof AppVideo> | null>(null);
const nudges = ref(0);

/** O menu de verdade, recortado do print da tela de quem chama. */
const menu = computed(() => {
  const { menu: box, item } = notes.value.chamar;
  return {
    box: { '--w': box.width, '--h': box.height, '--x': box.x, '--y': box.y, backgroundImage: `url(${withBase(`/videos/chamar-${english.value ? 'en' : 'pt'}.webp`)})` },
    item: { left: `${((item.x - box.x) / box.width) * 100}%`, top: `${((item.y - box.y) / box.height) * 100}%`, width: `${(item.width / box.width) * 100}%`, height: `${(item.height / box.height) * 100}%` },
  };
});

function nudge(): void {
  nudges.value++;
  playNudge();
  notice.value?.replay(notes.value.atencao);
  if (prefersReducedMotion()) return;
  const step = (x: number, angle: number) => ({ transform: `translate(${x}px, ${Math.abs(x) / 3}px) rotate(${angle}deg)` });
  // Uma sacudida para cada um dos três toques do som.
  friend.value?.getAnimations().forEach(animation => animation.cancel());
  for (let ring = 0; ring < 3; ring++) {
    const strength = 1 - ring * 0.3;
    friend.value?.animate(
      [step(0, 0), step(-14 * strength, -0.9 * strength), step(13 * strength, 0.8 * strength), step(-10 * strength, -0.6 * strength), step(8 * strength, 0.5 * strength), step(-4 * strength, -0.2 * strength), step(0, 0)],
      { duration: 480, delay: ring * 900, easing: 'ease-out' },
    );
  }
}
</script>

<template>
  <section class="mk-band--amber mk-section">
    <div class="mk-wrap">
      <div class="top">
        <div data-reveal>
          <h2 class="mk-h2">{{ t.sounds.title }}</h2>
          <p class="mk-lead">{{ t.sounds.lead }}</p>
          <p class="hint">{{ t.sounds.hint }}</p>
        </div>
        <div class="pads" data-reveal>
          <button v-for="(pad, i) in t.sounds.pads" :key="pad" type="button" class="pad" :class="{ on: pressed === i }" @click="press(i)">
            <SiteIcon name="volume" />{{ pad }}
          </button>
        </div>
      </div>

      <div class="nudge">
        <div class="demo" data-reveal>
          <div class="yours">
            <p class="who">{{ t.nudge.you }}</p>
            <div class="menu" :style="menu.box">
              <button type="button" :style="menu.item" :aria-label="t.nudge.call" @click="nudge" />
            </div>
          </div>
          <div class="theirs">
            <p class="who">{{ t.nudge.friend }}</p>
            <div ref="friend" class="window">
              <AppVideo ref="notice" name="atencao" :width="1024" :height="640" :alt="t.video.nudge" manual />
              <span v-if="nudges" :key="nudges" class="ring" aria-hidden="true" />
            </div>
          </div>
        </div>
        <div class="text" data-reveal>
          <h2 class="mk-h2 small">{{ t.nudge.title }}</h2>
          <p class="mk-lead">{{ t.nudge.lead }}</p>
          <div class="mk-actions">
            <button type="button" class="mk-btn dark" @click="nudge"><SiteIcon name="bell" />{{ nudges ? t.nudge.again : t.nudge.call }}</button>
          </div>
          <p class="mk-note after">{{ t.nudge.note }} <a :href="to(t.nudge_page)">{{ t.nudge.link }}</a></p>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.top { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: clamp(32px, 6vw, 96px); align-items: center; }
.nudge { display: grid; grid-template-columns: minmax(0, .55fr) minmax(0, 1fr); gap: clamp(32px, 4vw, 72px); align-items: center; }
.text { order: -1; }
.demo { position: relative; padding-left: 15%; }
.who { margin-bottom: 10px; font-size: 14px; font-weight: 600; }
.yours { position: absolute; bottom: -7%; left: 0; z-index: 1; }
/* O recorte tem o tamanho do menu no print; `--s` é a escala em que ele aparece. */
.menu {
  --s: 1px;
  position: relative;
  width: calc(var(--w) * var(--s));
  height: calc(var(--h) * var(--s));
  border-radius: 12px;
  background-position: calc(var(--x) * var(--s) * -1) calc(var(--y) * var(--s) * -1);
  background-size: calc(1280 * var(--s)) auto;
  box-shadow: 0 24px 50px rgb(38 21 3 / 50%);
}
.menu button { position: absolute; border-radius: 8px; box-shadow: 0 0 0 2px var(--mk-amber); cursor: pointer; transition: background-color .15s; }
.menu button:hover { background: rgb(255 255 255 / 12%); }
.menu button:active { background: rgb(255 255 255 / 24%); }
.yours .who { position: absolute; bottom: 100%; left: 2px; padding: 4px 10px; border-radius: 8px; background: #261503; color: #fff3df; white-space: nowrap; }
.theirs .who { text-align: right; }
.window { position: relative; }
.ring { position: absolute; inset: 0; border: 3px solid #261503; border-radius: 14px; opacity: 0; pointer-events: none; }
@media (prefers-reduced-motion: no-preference) {
  .menu button { animation: beckon 1.8s ease-out infinite; }
  .ring { animation: ring .9s ease-out 3; }
}
@keyframes beckon {
  from { box-shadow: 0 0 0 2px var(--mk-amber), 0 0 0 2px rgb(255 178 62 / 70%); }
  70%, to { box-shadow: 0 0 0 2px var(--mk-amber), 0 0 0 18px rgb(255 178 62 / 0%); }
}
@keyframes ring { from { opacity: .7; transform: scale(1); } to { opacity: 0; transform: scale(1.09); } }
.nudge { margin-top: clamp(80px, 10vw, 150px); }
.hint { margin-top: 18px; font-weight: 600; }
.pads { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.pad {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  align-items: flex-start;
  min-height: 118px;
  padding: 14px;
  border-radius: 14px;
  background: #261503;
  box-shadow: 0 7px 0 #a8742e;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.25;
  text-align: left;
  color: #fff3df;
  cursor: pointer;
  transition: transform .09s, box-shadow .09s, background-color .15s, color .15s;
}
.pad svg { width: 20px; height: 20px; color: var(--mk-amber); }
.pad:hover { background: #3a2208; }
.pad:active, .pad.on { transform: translateY(6px); box-shadow: 0 1px 0 #a8742e; }
.pad.on { background: #4650d8; color: #fff; }
.pad.on svg { color: #fff; }
.small { font-size: clamp(28px, 3.5vw, 50px); }
.dark { border-color: transparent; background: #261503; color: #fff3df; }
.dark:hover { border-color: transparent; background: #3a2208; }
.after { margin-top: 20px; }
@media (max-width: 959px) {
  .top, .nudge { grid-template-columns: minmax(0, 1fr); }
  .text { order: 0; }
  .demo { order: 1; padding-left: 0; }
  .yours { position: static; display: grid; justify-items: start; margin-bottom: 28px; }
  .yours .who { position: static; padding: 0; background: none; color: inherit; }
  .theirs .who { text-align: left; }
}
@media (max-width: 560px) {
  .pads { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .pad { min-height: 92px; }
}
</style>
