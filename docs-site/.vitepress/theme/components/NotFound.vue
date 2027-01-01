<script setup lang="ts">
import { withBase } from 'vitepress';
import { onBeforeUnmount, ref } from 'vue';
import SiteIcon from './SiteIcon.vue';
import { playNudge, playSound } from './home/sounds';
import { useHome } from './home/useHome';

const { t, to } = useHome();

// Som do soundboard que acompanha algumas respostas: grilos e "deu ruim".
const REPLY_SOUND: Record<number, number> = { 2: 5, 5: 4 };

const step = ref(0);
const shaking = ref(false);
let timer = 0;
function call(): void {
  playNudge(1);
  window.clearTimeout(timer);
  shaking.value = true;
  timer = window.setTimeout(() => {
    shaking.value = false;
    step.value = step.value % (t.value.missing.says.length - 1) + 1;
    const sound = REPLY_SOUND[step.value];
    if (sound !== undefined) playSound(sound);
  }, 620);
}
onBeforeUnmount(() => window.clearTimeout(timer));
</script>

<template>
  <div class="mk missing">
    <div class="room" :class="{ shaking }">
      <p class="says" role="status"><span :key="step">{{ shaking ? t.missing.calling : t.missing.says[step] }}</span></p>
      <div class="tiles" aria-hidden="true">
        <div class="tile"><b>4</b><span class="name"><SiteIcon name="micOff" />{{ t.missing.names[0] }}</span></div>
        <div class="tile monkey" :class="`pose-${step}`">
          <img :src="withBase('/logo-256.webp')" alt="" width="256" height="256">
          <span class="name"><SiteIcon name="mic" />Monky</span>
        </div>
        <div class="tile"><b>4</b><span class="name"><SiteIcon name="micOff" />{{ t.missing.names[1] }}</span></div>
      </div>
    </div>

    <h1 class="mk-h2">{{ t.missing.title }}</h1>
    <p class="mk-lead">{{ t.missing.lead }}</p>
    <div class="mk-actions">
      <a class="mk-btn mk-btn--primary" :href="to('/')">{{ t.missing.home }}</a>
      <button type="button" class="mk-btn" @click="call"><SiteIcon name="bell" />{{ t.missing.call }}</button>
    </div>
    <p class="links">
      {{ t.missing.looking }}
      <a v-for="link in t.missing.links" :key="link.to" class="mk-link" :href="to(link.to)">{{ link.text }}</a>
    </p>
  </div>
</template>

<style scoped>
.missing { display: flex; flex-direction: column; align-items: center; padding: clamp(24px, 5vh, 56px) 20px 72px; text-align: center; }
.room { width: min(100%, 820px, 92svh); }
.says { display: grid; justify-items: center; margin-bottom: 18px; font-size: clamp(17px, 2vw, 21px); font-weight: 600; line-height: 1.35; }
.says span { position: relative; padding: 12px 20px; border-radius: 16px; background: var(--vp-c-text-1); color: var(--vp-c-bg); }
.says span::after { content: ''; position: absolute; top: 100%; left: 50%; border: 9px solid transparent; border-top-color: var(--vp-c-text-1); border-bottom: 0; translate: -50% -1px; }
.tiles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: clamp(8px, 1.6vw, 16px); }
.tile { position: relative; display: grid; place-items: center; aspect-ratio: 1; border-radius: clamp(14px, 2.4vw, 24px); overflow: hidden; background: var(--mk-indigo-deep); color: #fff; container-type: inline-size; }
.tile b { font-family: var(--mk-font-display); font-stretch: 118%; font-size: 78cqw; font-weight: 800; line-height: 1; translate: 0 -4cqw; }
.monkey { background: var(--mk-amber); box-shadow: 0 0 0 4px var(--vp-c-bg), 0 0 0 7px #2fc26b; }
.monkey img { width: 74%; height: auto; }
.name { position: absolute; bottom: 5cqw; left: 5cqw; display: inline-flex; align-items: center; gap: 5px; max-width: 90cqw; padding: 4px 9px; border-radius: 8px; background: rgb(12 14 21 / 82%); font-size: clamp(11px, 5.4cqw, 14px); font-weight: 600; line-height: 1.4; white-space: nowrap; color: #fff; }
.name svg { font-size: 1.15em; color: #ff8b83; }
.monkey .name svg { color: #4fdc8b; }
h1 { margin-top: clamp(28px, 4vh, 44px); font-size: clamp(30px, 4vw, 52px); max-width: 22ch; }
.mk-lead { margin-top: 14px; }
.mk-actions { justify-content: center; margin-top: 26px; }
.links { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px 20px; margin-top: 28px; font-size: 15px; color: var(--vp-c-text-2); }

/* A cara do macaquinho é uma imagem só: o humor vem da posição dele no quadro. */
.pose-1 img { transform: rotate(-9deg); }
.pose-2 img { transform: translateX(12%) rotate(14deg); }
.pose-3 img { transform: scale(1.32); }
.pose-4 img { transform: translateY(50%); }
.pose-4 .name { visibility: hidden; }
.pose-5 img { transform: rotate(180deg); }

@media (prefers-reduced-motion: no-preference) {
  .monkey img { transition: transform .55s cubic-bezier(.2, 1.3, .35, 1); }
  .tile { animation: join .55s cubic-bezier(.2, .8, .2, 1) backwards; }
  .tile:nth-child(3) { animation-delay: .12s; }
  .monkey { animation-delay: .3s; }
  .pose-0 img { animation: peek 1s .55s cubic-bezier(.2, 1.2, .35, 1) backwards; }
  .says span { animation: say .3s cubic-bezier(.2, .8, .2, 1) backwards; }
  .shaking .tiles { animation: shake .55s ease-out; }
}
@keyframes join { from { opacity: 0; transform: scale(.82); } }
@keyframes peek { from { transform: translateY(110%); } 45%, 60% { transform: translateY(52%) rotate(-6deg); } }
@keyframes say { from { opacity: 0; transform: translateY(8px) scale(.96); } }
@keyframes shake { 0%, 100% { transform: none; } 15% { transform: translate(-10px, 3px) rotate(-1deg); } 32% { transform: translate(10px, -3px) rotate(1deg); } 50% { transform: translate(-7px, 1px); } 68% { transform: translate(6px, -1px); } 85% { transform: translateX(-2px); } }
@media (max-width: 639px) {
  .mk-actions { width: 100%; }
  .tile { padding-bottom: 32px; aspect-ratio: 1 / 1.28; }
}
</style>