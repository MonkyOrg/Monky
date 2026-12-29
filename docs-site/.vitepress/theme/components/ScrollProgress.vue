<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useData, withBase } from 'vitepress';
import { clamp } from '../lib/motion';

/** Pages that barely scroll don't need to say how much is left. */
const MIN_TRAVEL = 240;

const { frontmatter, page } = useData();
const home = computed(() => frontmatter.value.layout === 'home' && !page.value.isNotFound);
const progress = ref(0);
const shown = ref(false);
let frame = 0;
let resize: ResizeObserver | undefined;

const measure = () => {
  frame = 0;
  const travel = document.documentElement.scrollHeight - window.innerHeight;
  progress.value = travel > 0 ? clamp(window.scrollY / travel) : 0;
  shown.value = travel > MIN_TRAVEL && window.scrollY > 8;
};
const schedule = () => { frame ||= requestAnimationFrame(measure); };

onMounted(() => {
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  resize = new ResizeObserver(schedule);
  resize.observe(document.body);
});
onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  window.removeEventListener('scroll', schedule);
  window.removeEventListener('resize', schedule);
  resize?.disconnect();
});
</script>

<template>
  <div class="progress" :class="{ home, shown, done: progress > 0.995 }" :style="{ '--p': progress.toFixed(4) }" aria-hidden="true">
    <i />
    <span v-if="home"><img :src="withBase('/logo-256.webp')" alt="" width="28" height="28"></span>
  </div>
</template>

<style scoped>
.progress { --head: 28px; position: fixed; top: 0; right: 0; left: 0; z-index: calc(var(--vp-z-index-nav) + 1); height: 4px; opacity: 0; transition: opacity .25s; pointer-events: none; }
.progress.shown { opacity: 1; }
i { position: absolute; inset: 0; background: var(--mk-indigo); transform: scaleX(var(--p)); transform-origin: 0 50%; }
:global(.dark .progress i) { background: var(--mk-amber); }
span { position: absolute; top: 0; left: 0; width: calc(100% - var(--head)); transform: translateX(calc(var(--p) * 100%)); }
img { width: var(--head); height: var(--head); }
.done img { animation: hop .6s cubic-bezier(.3, .7, .4, 1); }
@keyframes hop {
  0%, 100% { transform: none; }
  35% { transform: translateY(9px) rotate(-14deg); }
  70% { transform: translateY(3px) rotate(10deg); }
}

/* The top bar scrolls away on narrow windows, and the home's sections change color. */
@media (max-width: 959px) {
  .home { height: 6px; background: #0c0e15; }
  .progress.home i { bottom: 2px; background: var(--mk-amber); }
}
@media (min-width: 960px) {
  .progress { top: calc(var(--vp-layout-top-height, 0px) + var(--vp-nav-height) - 4px); border-bottom: 1px solid var(--vp-nav-bg-color); }
  span { top: -11px; }
}
@media (prefers-reduced-motion: reduce) { .done img { animation: none; } }
@media print { .progress { display: none; } }
</style>
