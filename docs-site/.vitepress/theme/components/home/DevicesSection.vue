<script setup lang="ts">
import { withBase } from 'vitepress';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { slice, useSceneProgress } from '../../lib/motion';
import { WEB_APP_URL } from '../../lib/site';
import SiteIcon from '../SiteIcon.vue';
import AppVideo from './AppVideo.vue';
import { useHome } from './useHome';

/** Posição (em `em` do palco), giro (em graus) e escala de um aparelho num instante da rolagem. */
interface Pose { at: number; x: number; y: number; z: number; rx: number; ry: number; s: number }
type Device = 'laptop' | 'phone' | 'browser';
const pose = (at: number, x: number, y: number, z: number, rx: number, ry: number, s: number): Pose => ({ at, x, y, z, rx, ry, s });

const WIDE: Record<Device, Pose[]> = {
  laptop: [pose(0, 0, -2, -14, -38, -34, 1), pose(0.28, 0, 9, 0, -13, 0, 1.22), pose(0.38, 0, 9, 0, -13, 0, 1.22), pose(0.56, -17, 8, -12, -13, 24, 1.12), pose(0.66, -17, 8, -12, -13, 24, 1.12), pose(0.92, -23, 9, -4, -13, 20, 0.97)],
  phone: [pose(0.34, 66, 8, 14, 14, 250, 1), pose(0.56, 23, -2, 14, -3, -20, 1.32), pose(0.66, 23, -2, 14, -3, -20, 1.32), pose(0.92, 1, 1, 22, -3, -8, 1)],
  browser: [pose(0.62, 74, -20, -60, 8, -80, 1), pose(0.92, 26, -9, -6, -2, -20, 1)],
};
const TALL: Record<Device, Pose[]> = {
  laptop: [pose(0, 4, 14, -14, -38, -34, 1.4), pose(0.28, 0, 12, 0, -13, 0, 1.4), pose(0.38, 0, 12, 0, -13, 0, 1.4), pose(0.56, -4, -14, -20, -13, 18, 1.5), pose(0.66, -4, -14, -20, -13, 18, 1.5), pose(0.92, -7, 27, -14, -13, 14, 1.4)],
  phone: [pose(0.34, 80, 30, 46, 14, 250, 1.6), pose(0.56, 10, 20, 46, -3, -18, 1.75), pose(0.66, 10, 20, 46, -3, -18, 1.75), pose(0.92, 16, 24, 50, -3, -12, 1.3)],
  browser: [pose(0.62, 120, -47, -90, 8, -80, 2.4), pose(0.92, 2, -47, -62, -2, -12, 2.4)],
};

const { t, english, to } = useHome();
const scene = ref<HTMLElement | null>(null);
const screen = ref<InstanceType<typeof AppVideo> | null>(null);
const progress = useSceneProgress(scene);
const language = computed(() => (english.value ? 'en' : 'pt'));

const tall = ref(false);
let query: MediaQueryList | undefined;
const turn = () => { tall.value = query!.matches; };
onMounted(() => {
  query = window.matchMedia('(max-aspect-ratio: 9/10)');
  query.addEventListener('change', turn);
  turn();
});
onBeforeUnmount(() => query?.removeEventListener('change', turn));

const ease = (value: number) => value * value * (3 - 2 * value);
function place(device: Device): { transform: string; visibility: 'hidden' | 'visible' } {
  const poses = (tall.value ? TALL : WIDE)[device];
  const next = poses.findIndex(item => item.at >= progress.value);
  const to = poses[next === -1 ? poses.length - 1 : next];
  const from = poses[Math.max(0, (next === -1 ? poses.length : next) - 1)];
  const amount = to.at === from.at ? 1 : ease(slice(progress.value, from.at, to.at));
  const mix = (key: Exclude<keyof Pose, 'at'>) => (from[key] + (to[key] - from[key]) * amount).toFixed(3);
  return {
    transform: `translate3d(${mix('x')}em, ${mix('y')}em, ${mix('z')}em) rotateX(${mix('rx')}deg) rotateY(${mix('ry')}deg) scale3d(${mix('s')}, ${mix('s')}, ${mix('s')})`,
    visibility: poses[0].at > 0 && progress.value <= poses[0].at ? 'hidden' : 'visible',
  };
}
const laptop = computed(() => place('laptop'));
const phone = computed(() => place('phone'));
const browser = computed(() => place('browser'));
const lid = computed(() => ({ transform: `rotateX(${-90 + 104 * ease(slice(progress.value, 0.02, 0.24))}deg)` }));

/** Quantos aparelhos já chegaram: o título acende o nome de cada um. */
const arrived = computed(() => (progress.value > 0.8 ? 3 : progress.value > 0.46 ? 2 : progress.value > 0.1 ? 1 : 0));
</script>

<template>
  <section>
    <div ref="scene" class="mk-scene" :style="{ '--scene': 340 }">
      <div class="mk-pin pin">
        <h2 class="mk-wrap mk-h2 title">
          <template v-for="([lead, name], i) in t.devices.title" :key="name">{{ lead }}<em :class="{ on: arrived > i }">{{ name }}</em></template>.
        </h2>
        <div class="stage">
          <div class="device" :style="browser">
            <div class="browser">
              <div class="bar" aria-hidden="true"><i /><i /><i /><span>{{ WEB_APP_URL.replace('https://', '').replace(/\/$/, '') }}</span></div>
              <img :src="withBase(`/videos/web-${language}.webp`)" :alt="t.devices.webAlt" width="1600" height="1000" loading="lazy">
            </div>
          </div>
          <div class="device" :style="laptop">
            <div class="base" aria-hidden="true"><div class="keys" /><div class="pad" /></div>
            <div class="edge" aria-hidden="true" />
            <div class="side left" aria-hidden="true" />
            <div class="side right" aria-hidden="true" />
            <div class="lid" :style="lid">
              <div class="cover" aria-hidden="true"><img :src="withBase('/logo-256.webp')" alt="" loading="lazy"></div>
              <div class="screen"><AppVideo ref="screen" class="app" name="topo" :width="1440" :height="800" :alt="t.devices.alt" /></div>
            </div>
          </div>
          <div class="device" :style="phone">
            <div class="phone">
              <i v-for="layer in 9" :key="layer" class="layer" :style="{ '--z': layer - 5 }" aria-hidden="true" />
              <div class="back" aria-hidden="true"><i /><img :src="withBase('/logo-256.webp')" alt="" loading="lazy"></div>
              <div class="glass"><img :src="withBase(`/screenshots/celular-${language}.webp`)" :alt="t.devices.phoneAlt" width="540" height="1200" loading="lazy"></div>
            </div>
          </div>
        </div>
        <button v-if="screen" type="button" class="pause" :aria-label="screen.wanted ? t.video.pause : t.video.play" @click="screen.wanted = !screen.wanted">
          <SiteIcon :name="screen.wanted ? 'pause' : 'play'" />
        </button>
      </div>
    </div>

    <div class="mk-wrap">
    <div class="list">
      <article data-reveal>
        <h3 class="mk-h3">{{ t.devices.computer.name }}</h3>
        <p>{{ t.devices.computer.text }}</p>
        <p class="mk-note">{{ t.devices.computer.os }}</p>
        <div class="links"><a class="mk-link" :href="to(t.download_page)"><SiteIcon name="download" />{{ t.devices.computer.action }}</a></div>
      </article>
      <article data-reveal>
        <h3 class="mk-h3">{{ t.devices.phone.name }}</h3>
        <p>{{ t.devices.phone.text }}</p>
        <p class="mk-note">{{ t.devices.phone.os }}. {{ t.devices.phone.note }}</p>
        <div class="links">
          <a class="mk-link" :href="to(t.download_page)"><SiteIcon name="android" />{{ t.devices.phone.android }}</a>
          <a class="mk-link" :href="to(t.ios_page)"><SiteIcon name="ios" />{{ t.devices.phone.ios }}</a>
        </div>
      </article>
      <article data-reveal>
        <h3 class="mk-h3">{{ t.devices.web.name }}</h3>
        <p>{{ t.devices.web.text }}</p>
        <p class="mk-note">{{ t.devices.web.os }}. {{ t.devices.web.note }}</p>
        <div class="links"><a class="mk-link" :href="WEB_APP_URL" target="_blank" rel="noreferrer"><SiteIcon name="globe" />{{ t.devices.web.action }}</a></div>
      </article>
    </div>
    </div>
  </section>
</template>

<style scoped>
.pin { display: flex; flex-direction: column; justify-content: flex-start; align-items: stretch; }
.title { width: 100%; max-width: 1480px; font-size: clamp(30px, 3.7vw, 58px); }
.title em { font-style: normal; color: var(--vp-c-text-2); transition: color .4s; }
.title em.on { color: var(--vp-c-brand-1); }

/* Todas as medidas do palco são em `em`: ele cabe em qualquer janela mudando só o tamanho da fonte. */
.stage { position: relative; flex: 1; min-height: 56em; font-size: min(1vw, 1.5svh); perspective: 150em; }
.stage, .device, .lid, .phone { transform-style: preserve-3d; }
.device { position: absolute; top: 50%; left: 50%; width: 0; height: 0; }

.lid { position: absolute; bottom: 0; left: -23em; width: 46em; height: 26.4em; transform-origin: 50% 100%; }
.screen, .cover { position: absolute; inset: 0; border-radius: 1.3em 1.3em .3em .3em; backface-visibility: hidden; }
.screen { padding: 1em 1em 1.1em; background: #07080c; box-shadow: inset 0 0 0 .12em #4a5266; transform: translateZ(.08em); }
.screen .app { width: 100%; height: 100%; border: 0; border-radius: .5em; }
.screen .app :deep(button) { display: none; }
.cover { display: grid; place-items: center; background: linear-gradient(160deg, #3b4256, #232837); transform: rotateY(180deg) translateZ(.08em); }
.cover img { width: 6em; height: 6em; object-fit: contain; }
.base { position: absolute; top: 0; left: -23em; width: 46em; height: 29em; border-radius: .15em; box-shadow: 0 0 0 .2em #343b4f; background: linear-gradient(#2a3042, #3a4155); transform: rotateX(90deg); transform-origin: 50% 0; }
.keys { position: absolute; top: 2.6em; right: 3em; left: 3em; height: 13em; border-radius: .6em; background: conic-gradient(from 90deg at .35em .35em, #11141d 90deg, #2e3447 0) 0 0 / 2.857em 2.6em; }
.pad { position: absolute; top: 17.4em; left: 15em; width: 16em; height: 9.6em; border-radius: .7em; background: #30374a; box-shadow: inset 0 0 0 .08em #59627b; }
.edge { position: absolute; top: 0; left: -23em; width: 46em; height: 1.3em; border-radius: 0 0 .15em .15em; background: linear-gradient(#6b7590, #2b3143); transform: translateZ(29em); }
.side { position: absolute; top: 0; width: 29em; height: 1.1em; background: #2b3143; transform-origin: 0 0; }
.side.left { left: -23em; transform: rotateY(-90deg); }
.side.right { left: 23em; transform: rotateY(-90deg); }

.phone { position: absolute; top: -14em; left: -6.6em; width: 13.2em; height: 28em; }
.layer, .back, .glass { position: absolute; inset: 0; border-radius: 2.2em; }
.layer { background: #4b546b; transform: translateZ(calc(var(--z) * .13em)); }
.glass { padding: .6em; background: #05060a; transform: translateZ(.6em); backface-visibility: hidden; }
.glass img { display: block; width: 100%; height: 100%; border-radius: 1.7em; object-fit: cover; }
.back { display: grid; place-items: center; background: linear-gradient(150deg, #353c50, #1c202c); transform: rotateY(180deg) translateZ(.6em); backface-visibility: hidden; }
.back i { position: absolute; top: 1.2em; left: 1.2em; width: 3.2em; height: 6em; border-radius: 1.6em; background: radial-gradient(circle at 50% 28%, #05060a 1em, transparent 1.05em), radial-gradient(circle at 50% 72%, #05060a 1em, #48506a 1.05em); }
.back img { width: 4.6em; height: 4.6em; object-fit: contain; }

.browser { position: absolute; top: -16em; left: -23em; overflow: hidden; width: 46em; border-radius: 1em; background: #dfe3ec; box-shadow: 0 0 0 .1em #59627b, 0 3em 6em -1.5em rgb(5 8 20 / 60%); }
.browser img { display: block; width: 100%; height: auto; }
.bar { display: flex; align-items: center; gap: .55em; height: 2.9em; padding: 0 1em; }
.bar i { width: .75em; height: .75em; border-radius: 50%; background: #a3abbf; }
.bar span { flex: 1; margin-left: .7em; padding: .35em 1em; border-radius: 1em; background: #fff; }
.bar span { font-size: 1.05em; line-height: 1.2; color: #2b3143; }

.pause { position: absolute; right: 24px; bottom: 24px; display: grid; place-items: center; width: 44px; height: 44px; border: 1px solid #4a546e; border-radius: 50%; background: #171b27; color: #fff; cursor: pointer; }
.pause:hover { background: #333b50; }
.pause svg { width: 16px; height: 16px; }

.list { padding-bottom: clamp(80px, 11vw, 160px); }
.list { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 40px clamp(28px, 5vw, 80px); margin-top: 40px; }
article { display: flex; flex-direction: column; gap: 12px; line-height: 1.6; }
.links { display: grid; gap: 12px; justify-items: start; margin-top: auto; padding-top: 8px; }
@media (max-aspect-ratio: 9/10) { .stage { min-height: 150em; font-size: min(1vw, .54svh); } }
@media (max-width: 859px) { .list { grid-template-columns: minmax(0, 1fr); } }
</style>
