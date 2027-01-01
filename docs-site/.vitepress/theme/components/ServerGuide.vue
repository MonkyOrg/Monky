<script setup lang="ts">
import { useRoute, withBase } from 'vitepress';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { prefersReducedMotion, useOnScreen } from '../lib/motion';
import { useHome } from './home/useHome';
import SiteIcon from './SiteIcon.vue';

const { t, english, to } = useHome();
const route = useRoute();
const STEP_MS = 6000;

const root = ref<HTMLElement | null>(null);
const visible = useOnScreen(root, 0.4);
const methodIndex = ref(0);
const stepIndex = ref(0);
const playing = ref(false);
const forward = ref(true);

const method = computed(() => t.value.guide.methods[methodIndex.value]);
const steps = computed(() => method.value.steps);
const step = computed(() => steps.value[stepIndex.value]);
const image = computed(() => withBase(`/guia/${step.value.image}-${english.value ? 'en' : 'pt'}.webp`));
const last = computed(() => stepIndex.value === steps.value.length - 1);
const running = computed(() => playing.value && visible.value);

let timer: ReturnType<typeof setTimeout> | undefined;
watch([running, stepIndex, methodIndex], () => {
  clearTimeout(timer);
  if (!running.value) return;
  timer = setTimeout(() => {
    if (last.value) { playing.value = false; return; }
    forward.value = true;
    stepIndex.value += 1;
  }, STEP_MS);
});
onMounted(() => { playing.value = !prefersReducedMotion(); });
onBeforeUnmount(() => clearTimeout(timer));

function chooseMethod(index: number) {
  forward.value = true;
  methodIndex.value = index;
  stepIndex.value = 0;
  playing.value = !prefersReducedMotion();
}
// Escolher um passo é parar para ler: daí em diante quem manda no ritmo é a pessoa.
function goTo(index: number) {
  playing.value = false;
  forward.value = index > stepIndex.value;
  stepIndex.value = index;
}
function togglePlay() {
  if (!playing.value && last.value) stepIndex.value = 0;
  playing.value = !playing.value;
}
</script>

<template>
  <div ref="root" class="server-guide" :style="{ '--step-ms': `${STEP_MS}ms` }">
    <div class="methods" role="group" :aria-label="t.guide.lead">
      <button v-for="(option, index) in t.guide.methods" :key="option.key" type="button" :aria-pressed="index === methodIndex" @click="chooseMethod(index)">
        <strong>{{ option.name }}</strong><span>{{ option.text }}</span>
      </button>
    </div>

    <div class="stage">
      <ol>
        <li v-for="(item, index) in steps" :key="`${method.key}-${index}`" :class="{ done: index < stepIndex, now: index === stepIndex }">
          <button type="button" :aria-current="index === stepIndex ? 'step' : undefined" @click="goTo(index)">
            <span class="number" aria-hidden="true">{{ index + 1 }}</span>
            <span class="title">{{ item.title }}</span>
          </button>
          <div class="body" :inert="index !== stepIndex">
            <div>
              <code v-if="item.text.startsWith('curl')">{{ item.text }}</code>
              <p v-else>{{ item.text }}</p>
              <span class="time" aria-hidden="true"><i v-if="index === stepIndex && running" /></span>
            </div>
          </div>
        </li>
      </ol>

      <div class="view">
        <div class="screen">
          <Transition :name="forward ? 'next' : 'back'">
            <img :key="`${method.key}-${stepIndex}`" :src="image" :alt="step.title">
          </Transition>
        </div>
        <div class="controls">
          <button type="button" class="play" @click="togglePlay"><SiteIcon :name="playing ? 'pause' : 'play'" />{{ playing ? t.guide.pause : t.guide.play }}</button>
          <span class="count">{{ t.guide.step }} {{ stepIndex + 1 }} {{ t.guide.of }} {{ steps.length }}</span>
          <button type="button" class="turn back" :disabled="stepIndex === 0" :aria-label="t.guide.previous" @click="goTo(stepIndex - 1)"><SiteIcon name="arrow" /></button>
          <button type="button" class="turn" :disabled="last" :aria-label="t.guide.next" @click="goTo(stepIndex + 1)"><SiteIcon name="arrow" /></button>
        </div>
      </div>
    </div>
    <a v-if="!to(method.link).startsWith(route.path)" class="full" :href="to(method.link)">{{ t.guide.fullGuide }}<SiteIcon name="arrow" /></a>
  </div>
</template>

<style scoped>
.server-guide {
  --guide-line: var(--mk-line-strong);
  --guide-soft: var(--vp-c-bg-soft);
  --guide-on: var(--mk-indigo-deep);
  --guide-on-text: #fff;
  container-type: inline-size;
}
.server-guide :is(button, a):focus-visible { outline: 3px solid var(--mk-focus); outline-offset: 3px; }

.methods { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.methods button { display: grid; gap: 4px; align-content: start; padding: 16px 18px; border: 1px solid var(--guide-line); border-radius: 12px; font-size: 14px; line-height: 1.45; text-align: left; color: var(--vp-c-text-1); transition: background-color .25s, color .25s; }
.methods strong { font-size: 16px; font-weight: 700; }
.methods span { color: var(--vp-c-text-2); }
.methods button:hover { background: var(--guide-soft); }
.methods button[aria-pressed='true'] { border-color: transparent; background: var(--guide-on); color: var(--guide-on-text); }
.methods button[aria-pressed='true'] span { color: inherit; opacity: .9; }

.stage { display: grid; grid-template-columns: minmax(0, 1fr); gap: 24px; margin-top: 28px; }
ol { margin: 0; padding: 0; list-style: none; }
li { margin: 0; padding: 0; }
li > button { display: grid; grid-template-columns: 36px minmax(0, 1fr); gap: 14px; align-items: center; width: 100%; min-height: 56px; text-align: left; color: var(--vp-c-text-2); }
li > button:hover .title { text-decoration: underline; text-underline-offset: 4px; }
.number { display: grid; place-items: center; width: 36px; height: 36px; border: 1px solid var(--guide-line); border-radius: 50%; font-weight: 700; font-variant-numeric: tabular-nums; transition: background-color .3s, color .3s; }
.title { font-size: 17px; font-weight: 600; line-height: 1.35; }
.done .number, .now .number { border-color: transparent; background: var(--guide-on); color: var(--guide-on-text); }
.now > button { color: var(--vp-c-text-1); }
.now .title { font-weight: 700; }
.body { display: grid; grid-template-rows: 0fr; padding-left: 50px; opacity: 0; transition: grid-template-rows .4s cubic-bezier(.2, .7, .2, 1), opacity .3s; }
.now .body { grid-template-rows: 1fr; opacity: 1; }
.body > div { min-height: 0; overflow: hidden; }
.body p { margin: 0; line-height: 1.55; color: var(--vp-c-text-2); }
.body code { display: block; padding: 12px 14px; overflow-x: auto; border-radius: 8px; background: #11141e; color: #e6e9f5; font-family: var(--vp-font-family-mono); font-size: 13px; white-space: nowrap; }
.time { display: block; height: 3px; margin: 16px 0 14px; overflow: hidden; border-radius: 2px; background: var(--guide-line); }
.time i { display: block; height: 100%; background: var(--mk-amber); transform-origin: left; animation: fill var(--step-ms) linear both; }
@keyframes fill { from { transform: scaleX(0); } }

.view { min-width: 0; }
.screen { position: relative; display: grid; place-items: center; height: clamp(250px, 58cqw, 520px); overflow: hidden; border-radius: 16px; background: #0e1119; }
.screen img { grid-area: 1 / 1; max-width: calc(100% - 32px); max-height: calc(100% - 32px); margin: 0; border-radius: 10px; object-fit: contain; }
.next-enter-active, .next-leave-active, .back-enter-active, .back-leave-active { transition: opacity .35s, transform .45s cubic-bezier(.2, .7, .2, 1); }
.next-enter-from, .back-leave-to { opacity: 0; transform: translateX(56px); }
.next-leave-to, .back-enter-from { opacity: 0; transform: translateX(-56px); }
.controls { display: flex; align-items: center; gap: 8px; margin-top: 12px; font-size: 14px; }
.controls button { display: inline-flex; align-items: center; gap: 8px; min-width: 44px; min-height: 44px; justify-content: center; border-radius: 10px; font-weight: 600; color: var(--vp-c-text-1); }
.controls button:hover:not(:disabled) { background: var(--guide-soft); }
.controls button:disabled { opacity: .4; }
.controls svg { width: 20px; height: 20px; }
.play { padding: 0 12px; margin-left: -12px; }
.count { margin-left: auto; margin-right: 8px; font-variant-numeric: tabular-nums; color: var(--vp-c-text-2); }
.turn.back svg { transform: rotate(180deg); }
.full { display: inline-flex; align-items: center; gap: 8px; margin-top: 24px; font-weight: 600; color: var(--vp-c-text-1); text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 4px; }
.full svg { width: 20px; height: 20px; }

@container (min-width: 560px) { .methods { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@container (min-width: 960px) {
  .methods { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
  .stage { grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 56px; align-items: start; margin-top: 48px; }
  .stage ol { min-height: 440px; }
}

@media (prefers-reduced-motion: reduce) {
  .body, .next-enter-active, .next-leave-active, .back-enter-active, .back-leave-active { transition: none; }
}
</style>
