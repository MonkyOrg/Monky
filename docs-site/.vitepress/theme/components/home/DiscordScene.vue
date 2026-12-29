<script setup lang="ts">
import AppVideo from './AppVideo.vue';
import { useHome } from './useHome';

const { t } = useHome();
</script>

<template>
  <section class="mk-section mk-wrap grid">
    <div data-reveal>
      <h2 class="mk-h2">{{ t.discord.title }}</h2>
      <p class="mk-lead">{{ t.discord.lead }}</p>
      <p class="mk-note">{{ t.discord.note }}</p>
    </div>
    <AppVideo class="app" name="discord" :width="1440" :height="810" :alt="t.video.discord" data-reveal />
  </section>
</template>

<style scoped>
.grid { display: grid; grid-template-columns: minmax(0, .8fr) minmax(0, 1.4fr); gap: clamp(32px, 5vw, 80px); align-items: center; }
.mk-h2 { font-size: clamp(30px, 4vw, 58px); }
.mk-note { margin-top: 24px; }
/* Levanta da página e chega de frente quando passa pelo meio da tela. */
@media (prefers-reduced-motion: no-preference) {
  @supports (animation-timeline: view()) {
    .app { transform-origin: 50% 100%; animation: rise linear both; animation-timeline: view(); animation-range: entry 0% cover 48%; }
  }
}
@keyframes rise { from { transform: perspective(1300px) rotateX(38deg) scale(.8); } }
@media (max-width: 959px) { .grid { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 767px) { .app { --focus: 30% 50%; width: 100%; height: 300px; } }
</style>