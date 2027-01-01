<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { clamp, prefersReducedMotion, slice, useCanvas, useSceneProgress } from '../../lib/motion';
import AppVideo from './AppVideo.vue';
import recordings from './recordings.json';
import { useHome } from './useHome';

/** Os perfis de qualidade do aplicativo, na ordem em que aparecem nele. */
const LEVELS = [
  { size: '640×360', height: 360, fps: 30 }, { size: '1280×720', height: 720, fps: 30 }, { size: '1920×1080', height: 1080, fps: 30 },
  { size: '1920×1080', height: 1080, fps: 60 }, { size: '2560×1440', height: 1440, fps: 60 }, { size: '3840×2160', height: 2160, fps: 60 },
  { size: '3840×2160', height: 2160, fps: 120 },
];
const WINDOW = { width: 1440, height: 900 };
/** A corrida pula a abertura do jogo, que não cabe no retângulo da imagem transmitida. */
const RACE: [number, number, number] = [1.2, 8.7, 1.2];
/** Quanto o botão de pausar passa da borda de baixo da janela. */
const PLAY_BUTTON = 36;

const { t, english } = useHome();
const notes = computed(() => recordings[english.value ? 'en' : 'pt']);
const scene = ref<HTMLElement | null>(null);
const pin = ref<HTMLElement | null>(null);
const shot = ref<HTMLElement | null>(null);
const race = ref<InstanceType<typeof AppVideo> | null>(null);
const stream = ref<HTMLCanvasElement | null>(null);
const progress = useSceneProgress(scene);

const level = computed(() => Math.min(LEVELS.length - 1, Math.floor(slice(progress.value, 0.05, 0.45) * LEVELS.length)));
const second = computed(() => progress.value > 0.6);
const count = computed(() => 1 + Math.min(7, Math.floor(slice(progress.value, 0.63, 0.94) * 8)));
const segment = computed<[number, number, number]>(() => {
  const marks = notes.value.telas;
  const start = marks[count.value - 1];
  // Repete depois que a grade já se ajeitou, para a tela não entrar duas vezes.
  return [start, marks[count.value] === undefined ? start + 6 : marks[count.value] - 0.08, start + 1];
});

// Sem movimento, as duas partes ficam na tela e as duas precisam poder tocar.
const both = ref(false);

/** O quanto a janela precisa crescer e andar para tomar a tela inteira. */
const full = reactive({ scale: 1, x: 0, y: 0 });
function measure(): void {
  const box = shot.value;
  const frame = pin.value;
  if (!box || !frame) return;
  let left = box.offsetWidth / 2;
  let top = box.offsetHeight / 2;
  for (let item: HTMLElement | null = box; item && item !== frame; item = item.offsetParent as HTMLElement | null) {
    left += item.offsetLeft;
    top += item.offsetTop;
  }
  const nav = 64;
  full.scale = Math.max(1, Math.min((frame.clientWidth - 40) / box.offsetWidth, (frame.clientHeight - nav - PLAY_BUTTON * 2) / box.offsetHeight));
  full.x = frame.clientWidth / 2 - left;
  full.y = (frame.clientHeight + nav) / 2 - top;
}
let observer: ResizeObserver | undefined;
onMounted(() => {
  both.value = prefersReducedMotion();
  if (both.value) return;
  observer = new ResizeObserver(measure);
  observer.observe(pin.value!);
  observer.observe(shot.value!);
});
onBeforeUnmount(() => observer?.disconnect());

const smooth = (value: number) => value * value * (3 - 2 * value);
const growth = computed(() => (both.value ? 0 : smooth(slice(progress.value, 0.06, 0.4)) - smooth(slice(progress.value, 0.5, 0.6))));
const transform = computed(() => {
  const amount = growth.value;
  return `translate(${full.x * amount}px, ${full.y * amount}px) scale(${1 + (full.scale - 1) * amount})`;
});
const copyOpacity = computed(() => (both.value ? 1 : 1 - slice(progress.value, 0.1, 0.2)));

const image = computed(() => {
  const { x, y, width, height } = notes.value.jogo.image;
  return { left: `${(x / WINDOW.width) * 100}%`, top: `${(y / WINDOW.height) * 100}%`, width: `${(width / WINDOW.width) * 100}%`, height: `${(height / WINDOW.height) * 100}%` };
});

// Só a imagem transmitida perde qualidade, como na vida real; a janela do aplicativo continua nítida.
useCanvas(stream, (context, width, height) => {
  const source = race.value?.started ? race.value.video : race.value?.image;
  const natural = source instanceof HTMLVideoElement ? source.videoWidth : source?.naturalWidth;
  if (!source || !natural) return;
  const ratio = natural / WINDOW.width;
  const { image: box, over } = notes.value.jogo;
  context.imageSmoothingQuality = 'medium';
  context.drawImage(source, box.x * ratio, box.y * ratio, box.width * ratio, box.height * ratio, 0, 0, width, height);
  for (const item of over) {
    context.clearRect(((item.x - box.x) / box.width) * width, ((item.y - box.y) / box.height) * height, (item.width / box.width) * width, (item.height / box.height) * height);
  }
}, {
  // Em proporção: a gravação cheia faz o papel do 4K, e os 60 quadros dela, o dos 120.
  scale: () => {
    const width = (race.value?.video?.videoWidth ?? 2160) * (notes.value.jogo.image.width / WINDOW.width);
    return clamp((width * (LEVELS[level.value].height / 2160)) / (stream.value?.clientWidth || 1), 0.05, 2);
  },
  fps: () => LEVELS[level.value].fps / 2,
});
</script>

<template>
  <section ref="scene" class="mk-scene" :style="{ '--scene': 480 }">
    <div ref="pin" class="mk-pin">
      <div class="mk-wrap layout">
        <div class="part first" :class="{ away: second }">
          <div class="copy" :style="{ opacity: copyOpacity }">
            <h2 class="mk-h2">{{ t.screens.title }}</h2>
            <p class="mk-lead">{{ t.screens.lead }}</p>
          </div>
          <div ref="shot" class="shot" :style="{ transform }">
            <p class="readout" aria-hidden="true">
              <strong>{{ LEVELS[level].size }}</strong><strong class="fps">{{ LEVELS[level].fps }} FPS</strong>
              <span class="name">{{ t.screens.levels[level] }}</span>
              <span class="ticks"><i v-for="(item, i) in LEVELS" :key="i" :class="{ on: i <= level }" /></span>
            </p>
            <AppVideo ref="race" name="jogo" :width="WINDOW.width" :height="WINDOW.height" :alt="t.video.race" :active="!second || both" :segment="RACE">
              <canvas v-show="level < 5 && !both" ref="stream" class="stream" :style="image" aria-hidden="true" />
            </AppVideo>
          </div>
        </div>
        <div class="part" :class="{ away: !second && !both }">
          <div class="copy">
            <h2 class="mk-h2">{{ t.screens.title2 }}</h2>
            <p class="mk-lead">{{ t.screens.lead2 }}</p>
          </div>
          <div class="shot">
            <p class="readout" aria-hidden="true">
              <strong>{{ count }} {{ count === 1 ? t.screens.one : t.screens.many }}</strong>
              <span class="ticks"><i v-for="i in 8" :key="i" :class="{ on: i <= count }" /></span>
            </p>
            <AppVideo name="telas" :width="1440" :height="810" :alt="t.video.screens" :active="second || both" :segment="segment" />
          </div>
        </div>
      </div>
      <p class="mk-wrap mk-note note" :style="{ opacity: clamp(1 - growth * 4) }">{{ t.screens.note }}</p>
    </div>
  </section>
</template>

<style scoped>
.layout { display: grid; gap: 80px; width: 100%; }
.part { display: grid; grid-template-columns: minmax(0, .62fr) minmax(0, 1fr); gap: 20px clamp(28px, 4vw, 72px); align-items: center; }
.shot { min-width: 0; }
.readout {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 20px;
  margin-bottom: 14px;
  font-family: var(--mk-font-display);
  font-stretch: 112%;
  font-size: clamp(20px, 2.1vw, 32px);
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}
.readout strong { font-weight: 800; }
.fps { color: var(--mk-readout, var(--vp-c-brand-1)); }
.name { font-size: .6em; color: var(--vp-c-text-2); }
.ticks { display: flex; flex: 1 1 90px; gap: 4px; align-self: center; justify-content: flex-end; }
.ticks i { flex: 0 1 26px; height: 6px; border-radius: 3px; background: var(--mk-line-strong); transition: background-color .2s; }
.ticks i.on { background: var(--mk-amber); }
.stream { position: absolute; }
.note { width: 100%; max-width: 1480px; margin-top: 40px; }
@media (prefers-reduced-motion: no-preference) {
  .part { grid-area: 1 / 1; }
  .first { z-index: 1; }
  .part > * { transition: opacity .35s, visibility 0s; }
  .away { pointer-events: none; }
  .away > * { visibility: hidden; opacity: 0 !important; transition-delay: 0s, .35s; }
  .note { position: absolute; right: 0; bottom: 20px; left: 0; z-index: 0; margin: 0 auto; }
}
@media (max-width: 959px) {
  .part { grid-template-columns: minmax(0, 1fr); align-content: center; gap: 28px; }
}
</style>
