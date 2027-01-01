<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import SiteIcon, { type SiteIconName } from '../SiteIcon.vue';
import { data as releases } from '../../../../download.data';
import { communityInvite, detectOs, WEB_APP_URL, type OsKey } from '../../lib/site';
import { useCanvas } from '../../lib/motion';
import AppVideo from './AppVideo.vue';
import { drawWaves } from './drawings';
import { useHome } from './useHome';

const { t, english, to } = useHome();
const root = ref<HTMLElement | null>(null);
const waves = ref<HTMLCanvasElement | null>(null);
const pointer = { x: 0.25, y: 0, targetX: 0.25, targetY: 0 };

useCanvas(waves, (context, width, height, time) => {
  pointer.x += (pointer.targetX - pointer.x) * 0.05;
  pointer.y += (pointer.targetY - pointer.y) * 0.05;
  drawWaves(context, width, height, time, pointer);
}, { scale: () => Math.min(window.devicePixelRatio, 1.5) });

function follow(event: PointerEvent): void {
  if (event.pointerType !== 'mouse') return;
  const { left, top, width, height } = root.value!.getBoundingClientRect();
  pointer.targetX = ((event.clientX - left) / width) * 2 - 1;
  pointer.targetY = ((event.clientY - top) / height) * 2 - 1;
}

const os = ref<OsKey | null>(null);
const download = computed(() => {
  const release = releases.stable ?? releases.beta;
  const direct = { windows: release?.winSetup, android: release?.android }[os.value as string];
  return {
    text: t.value.hero.download[os.value ?? 'other'],
    href: direct?.url ?? to(os.value === 'ios' ? t.value.ios_page : t.value.download_page),
    icon: (os.value ?? 'download') as SiteIconName,
  };
});

onMounted(() => { os.value = detectOs(); });
</script>

<template>
  <header ref="root" class="hero" @pointermove="follow">
    <canvas ref="waves" class="waves" aria-hidden="true" />
    <div class="mk-wrap grid">
      <div class="copy">
        <h1>{{ t.hero.title }}</h1>
        <p class="mk-lead">{{ t.hero.lead }}</p>
        <div class="mk-actions">
          <a class="mk-btn mk-btn--primary" :href="download.href"><SiteIcon :name="download.icon" />{{ download.text }}</a>
          <a class="mk-btn" :href="WEB_APP_URL"><SiteIcon name="globe" />{{ t.hero.web }}</a>
        </div>
        <p class="more">
          <a class="mk-link" :href="to(t.server_page)">{{ t.hero.server }}<SiteIcon name="arrow" /></a>
          <a class="mk-link" :href="communityInvite(english)">{{ t.hero.community }}<SiteIcon name="arrow" /></a>
        </p>
      </div>
      <AppVideo class="app" name="topo" :width="1440" :height="800" :alt="t.video.hero" eager />
    </div>
  </header>
</template>

<style scoped>
.hero { position: relative; overflow: hidden; }
.waves { position: absolute; right: 0; bottom: 0; left: 0; width: 100%; height: 58%; mask-image: linear-gradient(transparent, rgb(0 0 0 / 35%) 40%, #000 68%, transparent); }
.grid {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.12fr);
  gap: clamp(32px, 5vw, 80px);
  align-items: center;
  min-height: calc(100svh - var(--vp-nav-height));
  padding-top: 48px;
  padding-bottom: 72px;
}
h1 {
  font-family: var(--mk-font-display);
  font-stretch: 118%;
  font-size: clamp(38px, 5.1vw, 78px);
  font-weight: 800;
  line-height: 1;
  letter-spacing: -0.03em;
  text-wrap: balance;
}
.mk-btn:not(.mk-btn--primary) { background: var(--vp-c-bg); }
.more { display: flex; flex-wrap: wrap; gap: 14px 28px; margin-top: 28px; font-size: 15px; }
/* A janela é maior que a coluna e sai pela direita da tela. */
.app { width: 150%; box-shadow: 0 40px 80px -30px rgb(0 0 0 / 65%); }
.app :deep(button) { right: calc(33.4% + 24px); }
/* Vira de lado na chegada e se endireita conforme a página rola. */
@media (prefers-reduced-motion: no-preference) {
  @supports (animation-timeline: scroll()) {
    .app { transform-origin: 20% 50%; animation: straighten linear both; animation-timeline: scroll(root); animation-range: 0 62svh; }
  }
}
@keyframes straighten {
  from { transform: perspective(1500px) rotateY(-17deg) rotateX(4deg); }
  to { transform: perspective(1500px) translateX(-9%) scale(1.04); }
}
@media (max-width: 959px) {
  .grid { grid-template-columns: minmax(0, 1fr); min-height: 0; padding-top: 40px; }
  .app { --focus: 41% 50%; width: 100%; height: 440px; }
  .app :deep(button) { right: 10px; }
}
</style>
