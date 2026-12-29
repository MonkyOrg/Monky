<script setup lang="ts">
import { computed, ref } from 'vue';
import SiteIcon from '../SiteIcon.vue';
import { useHome } from './useHome';

const { t, english, to } = useHome();
const format = (value: number) => value.toLocaleString(english.value ? 'en-US' : 'pt-BR');

const MESSAGE = [50, 100, 200, 500, 2000, 16000, Infinity];
const FILE = [5, 25, 50, 200, 1000, Infinity];
const messageStep = ref(5);
const fileStep = ref(2);
const message = computed(() => MESSAGE[messageStep.value]);
const file = computed(() => FILE[fileStep.value]);
const messageLabel = computed(() => (message.value === Infinity ? t.value.rules.unlimited : `${format(message.value)} ${t.value.rules.messageUnit}`));
const fileLabel = computed(() => (file.value === Infinity ? t.value.rules.unlimited : file.value === 1000 ? '1 GB' : `${file.value} MB`));
const fill = (step: number, steps: number[]) => ({ '--fill': `${(step / (steps.length - 1)) * 100}%` });
</script>

<template>
  <section class="mk-section mk-wrap">
    <div data-reveal>
      <h2 class="mk-h2">{{ t.rules.title }}</h2>
      <p class="mk-lead">{{ t.rules.lead }}</p>
    </div>
    <div class="panels">
      <div class="panel" data-reveal>
        <label for="mk-message">{{ t.rules.message }}</label>
        <output for="mk-message">{{ messageLabel }}</output>
        <input id="mk-message" v-model.number="messageStep" class="mk-range" type="range" min="0" :max="MESSAGE.length - 1" step="1" :style="fill(messageStep, MESSAGE)" :aria-valuetext="messageLabel">
        <p class="mk-note">{{ t.rules.messageDefault }}</p>
        <p class="sample"><span>{{ t.rules.sample.slice(0, message) }}</span><s>{{ message === Infinity ? '' : t.rules.sample.slice(message) }}</s></p>
      </div>
      <div class="panel" data-reveal>
        <label for="mk-file">{{ t.rules.file }}</label>
        <output for="mk-file">{{ fileLabel }}</output>
        <input id="mk-file" v-model.number="fileStep" class="mk-range" type="range" min="0" :max="FILE.length - 1" step="1" :style="fill(fileStep, FILE)" :aria-valuetext="fileLabel">
        <p class="mk-note">{{ t.rules.fileDefault }}</p>
        <ul>
          <li v-for="item in t.rules.files" :key="item.name" :class="{ no: item.mb > file }">
            <span>{{ item.name }}</span><small>{{ item.mb }} MB</small>
            <b><SiteIcon :name="item.mb > file ? 'plus' : 'check'" />{{ item.mb > file ? t.rules.blocked : t.rules.fits }}</b>
          </li>
        </ul>
      </div>
    </div>
    <p class="more" data-reveal>{{ t.rules.more }} <a class="mk-link" :href="to(t.admin_page)">{{ t.rules.link }}<SiteIcon name="arrow" /></a></p>
  </section>
</template>

<style scoped>
.panels { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: clamp(40px, 7vw, 112px); margin-top: clamp(40px, 5vw, 72px); }
.panel { min-width: 0; }
label { display: block; font-weight: 600; color: var(--vp-c-text-2); }
output { display: block; margin: 4px 0 16px; font-family: var(--mk-font-display); font-stretch: 118%; font-size: clamp(26px, 3vw, 42px); font-weight: 800; font-variant-numeric: tabular-nums; line-height: 1.2; }
.panel .mk-note { margin-top: 8px; }
.sample { margin-top: 28px; padding-left: 20px; border-left: 3px solid var(--mk-indigo); line-height: 1.65; }
.sample s { color: var(--vp-c-text-2); opacity: .5; text-decoration-color: #e4482f; }
ul { margin-top: 20px; }
li { display: grid; grid-template-columns: minmax(0, 1fr) auto 132px; gap: 16px; align-items: center; padding: 13px 0; border-bottom: 1px solid var(--mk-line); }
li span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
li small { font-size: 14px; color: var(--vp-c-text-2); }
li b { display: flex; align-items: center; gap: 6px; font-size: 14px; font-weight: 600; color: var(--mk-ok, #2fc26b); }
li b svg { width: 18px; height: 18px; transition: transform .3s; }
li.no span { color: var(--vp-c-text-2); }
li.no b { color: var(--vp-c-text-2); }
li.no b svg { transform: rotate(45deg); }
:root:not(.dark) li b { --mk-ok: #137a3f; }
.more { max-width: 78ch; margin-top: 48px; color: var(--vp-c-text-2); }
@media (max-width: 859px) { .panels { grid-template-columns: minmax(0, 1fr); } li { grid-template-columns: minmax(0, 1fr) auto; } li b { grid-column: 1 / -1; } li { gap: 4px 16px; } }
</style>
