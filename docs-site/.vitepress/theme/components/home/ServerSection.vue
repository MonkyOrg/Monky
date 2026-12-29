<script setup lang="ts">
import FaqNotice from '../FaqNotice.vue';
import ServerGuide from '../ServerGuide.vue';
import { useHome } from './useHome';

const { t } = useHome();
</script>

<template>
  <section id="meu-servidor" class="mk-section mk-band--indigo">
    <div class="mk-wrap">
      <div class="head" data-reveal>
        <h2 class="mk-h2">{{ t.guide.title }}</h2>
        <p class="mk-lead">{{ t.guide.lead }}</p>
      </div>
      <ServerGuide class="guide" />
      <FaqNotice />
    </div>
  </section>
</template>

<style scoped>
section { scroll-margin-top: 40px; }
.head { margin-bottom: clamp(28px, 3vw, 44px); }
.guide.server-guide {
  --guide-line: #8f98ff;
  --guide-soft: rgb(255 255 255 / 12%);
  --guide-on: #fff;
  --guide-on-text: #2a3190;
}
</style>
