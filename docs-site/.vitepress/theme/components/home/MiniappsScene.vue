<script setup lang="ts">
import { ref, watch } from 'vue';
import SiteIcon from '../SiteIcon.vue';
import { prefersReducedMotion, useSceneProgress } from '../../lib/motion';
import AppVideo from './AppVideo.vue';
import { useHome } from './useHome';

const { t, to } = useHome();
const scene = ref<HTMLElement | null>(null);
const progress = useSceneProgress(scene);
const total = t.value.miniapps.items.length;

const active = ref(0);
watch(progress, (value) => { active.value = Math.min(total - 1, Math.floor(value * total)); });

/** Rola até o trecho da cena que mostra o miniapp; sem movimento, só troca o palco. */
function show(index: number): void {
  const element = scene.value!;
  const travel = element.offsetHeight - window.innerHeight;
  if (prefersReducedMotion() || travel <= 0) {
    active.value = index;
    return;
  }
  const top = element.getBoundingClientRect().top + window.scrollY;
  window.scrollTo({ top: top + travel * ((index + 0.5) / total), behavior: 'smooth' });
}
</script>

<template>
  <section ref="scene" class="mk-scene" :style="{ '--scene': 420 }">
    <div class="mk-pin">
      <div class="mk-wrap layout">
        <div class="copy">
          <h2 class="mk-h2">{{ t.miniapps.title }}</h2>
          <p class="mk-lead">{{ t.miniapps.lead }}</p>
          <ul>
            <li v-for="(item, i) in t.miniapps.items" :key="item.key">
              <button type="button" :aria-pressed="active === i" @click="show(i)">
                <strong>{{ item.name }}</strong>
                <span class="fold"><span>{{ item.text }}</span></span>
              </button>
            </li>
          </ul>
          <p><a class="mk-link" :href="to(t.miniapps_page)">{{ t.miniapps.build }}<SiteIcon name="arrow" /></a></p>
        </div>

        <div class="stage">
          <AppVideo
            v-for="(item, i) in t.miniapps.items" :key="item.key" class="app" :class="{ on: active === i }"
            :name="item.key" :width="1280" :height="704" :alt="item.alt" :active="active === i"
          />
        </div>
        <p class="mk-note note">{{ t.miniapps.note }}</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.layout { display: grid; grid-template-columns: minmax(0, .8fr) minmax(0, 1.4fr); gap: 20px clamp(28px, 4vw, 72px); align-items: center; width: 100%; }
.mk-h2 { font-size: clamp(30px, 4vw, 58px); }
.copy > ul { margin: 24px 0 20px; border-top: 1px solid var(--mk-line); }
.copy > ul li { border-bottom: 1px solid var(--mk-line); }
.copy button { display: block; width: 100%; padding: 11px 0; font-size: 16px; line-height: 1.45; text-align: left; color: var(--vp-c-text-2); cursor: pointer; transition: color .2s; }
.copy button:hover, .copy button[aria-pressed='true'] { color: var(--vp-c-text-1); }
.copy button strong { font-weight: 600; }
.copy button[aria-pressed='true'] strong { color: var(--vp-c-brand-1); }
.fold { display: grid; grid-template-rows: 0fr; color: var(--vp-c-text-2); transition: grid-template-rows .3s; }
.fold > span { overflow: hidden; font-size: 15px; }
[aria-pressed='true'] .fold { grid-template-rows: 1fr; }
.stage { display: grid; grid-template-columns: minmax(0, 1fr); }
/* O jogo da velha foi gravado numa janela mais alta: aparece a parte de cima, com o tabuleiro. */
.app { --focus: 50% 0%; grid-area: 1 / 1; visibility: hidden; opacity: 0; }
.app.on { visibility: visible; opacity: 1; }
.note { grid-column: 1 / -1; }
@media (prefers-reduced-motion: no-preference) {
  .app { transform: scale(1.04); transition: opacity .35s, transform .5s cubic-bezier(.2, .8, .2, 1), visibility 0s .35s; }
  .app.on { transform: none; transition: opacity .35s, transform .5s cubic-bezier(.2, .8, .2, 1); }
}
@media (max-width: 959px) {
  .layout { grid-template-columns: minmax(0, 1fr); gap: 28px; }
  .stage { order: -1; }
  .app { --focus: 82% 0%; width: 100%; height: 35svh; min-height: 240px; }
  .copy > .mk-lead { display: none; }
  .copy > ul { margin: 14px 0; }
  .copy button { padding: 8px 0; font-size: 15px; }
  .note { font-size: 12px; }
}
@media (max-width: 959px) and (max-height: 760px) { .note { display: none; } }
</style>
