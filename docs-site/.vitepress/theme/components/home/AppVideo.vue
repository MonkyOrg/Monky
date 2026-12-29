<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { withBase } from 'vitepress';
import SiteIcon from '../SiteIcon.vue';
import { prefersReducedMotion, useOnScreen } from '../../lib/motion';
import { useHome } from './useHome';

/** Gravação do aplicativo de verdade, feita por `scripts/docs-videos.js`. */
const props = withDefaults(defineProps<{
  name: string;
  width: number;
  height: number;
  alt: string;
  /** Numa cena com vários vídeos, só o que está em destaque baixa e toca. */
  active?: boolean;
  /** A capa do topo entra logo, por ser a maior imagem da primeira tela. */
  eager?: boolean;
  /** Trecho em segundos: começa no primeiro valor e, ao chegar no segundo, repete a partir do terceiro. */
  segment?: [number, number, number];
  /** Fica na capa até alguém chamar `replay`, e toca uma vez só. */
  manual?: boolean;
}>(), { active: true, eager: false, manual: false });

const { t, english } = useHome();
const root = ref<HTMLElement | null>(null);
const image = ref<HTMLImageElement | null>(null);
const video = ref<HTMLVideoElement | null>(null);
const source = computed(() => withBase(`/videos/${props.name}-${english.value ? 'en' : 'pt'}`));
const visible = useOnScreen(root, 0.15);
const wanted = ref(false);
const loaded = ref(false);
const started = ref(false);
const playing = computed(() => wanted.value && visible.value && props.active);

let watching = 0;
function keepInSegment(): void {
  watching = requestAnimationFrame(keepInSegment);
  const element = video.value;
  if (!element || !props.segment || element.seeking) return;
  const [from, to, again] = props.segment;
  if (element.currentTime >= to) element.currentTime = again;
  else if (element.currentTime < from - 0.2) element.currentTime = from;
}

/** Toca do instante pedido até o fim. */
function replay(at: number): void {
  loaded.value = true;
  void nextTick(() => {
    const element = video.value!;
    element.currentTime = at;
    element.play().catch(() => {});
  });
}
defineExpose({ image, video, started, wanted, replay });

onMounted(() => {
  if (props.manual) {
    watch(visible, (on) => { if (on) loaded.value = true; else video.value?.pause(); }, { immediate: true });
    return;
  }
  wanted.value = !prefersReducedMotion();
  watch(playing, (on) => { if (on) loaded.value = true; }, { immediate: true });
  watch([playing, video], ([on, element]) => {
    if (!element) return;
    if (on) element.play().catch(() => { wanted.value = false; });
    else element.pause();
    cancelAnimationFrame(watching);
    if (on && props.segment) keepInSegment();
  }, { flush: 'post' });
  // Cada miniapp começa do início quando chega a vez dele.
  watch(() => props.active, (on) => { if (on && video.value) video.value.currentTime = props.segment?.[0] ?? 0; });
  watch(() => props.segment?.[0], (from) => { if (from !== undefined && video.value) video.value.currentTime = from; });
});
onBeforeUnmount(() => cancelAnimationFrame(watching));
</script>

<template>
  <div ref="root" class="video" :style="{ aspectRatio: `${width} / ${height}` }">
    <img
      ref="image" :src="`${source}.webp`" :alt="alt" :width="width" :height="height"
      :loading="eager ? 'eager' : 'lazy'" :fetchpriority="eager ? 'high' : undefined"
    >
    <video
      v-if="loaded" ref="video" :key="source" :class="{ on: started }" :src="`${source}.mp4`"
      muted :loop="!manual" playsinline preload="auto" aria-hidden="true" tabindex="-1" @playing="started = true"
    />
    <slot />
    <button v-if="active && !manual" type="button" :aria-label="wanted ? t.video.pause : t.video.play" @click="wanted = !wanted">
      <SiteIcon :name="wanted ? 'pause' : 'play'" />
    </button>
  </div>
</template>

<style scoped>
.video { position: relative; border: 1px solid #333b50; border-radius: 14px; background: #0b0d13; }
img, video { position: absolute; inset: 0; display: block; width: 100%; height: 100%; object-fit: cover; object-position: var(--focus, 50% 50%); border-radius: inherit; }
video { opacity: 0; }
video.on { opacity: 1; }
/* Na borda da moldura, e não sobre a imagem, para não parecer um botão do aplicativo. */
button {
  position: absolute;
  right: 22px;
  bottom: -24px;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border: 1px solid #4a546e;
  border-radius: 50%;
  background: #171b27;
  color: #fff;
  cursor: pointer;
  transition: background .2s;
}
button:hover { background: #333b50; }
button svg { width: 16px; height: 16px; }
@media (prefers-reduced-motion: no-preference) { video { transition: opacity .25s; } }
@media (pointer: coarse) { button { width: 44px; height: 44px; } }
</style>