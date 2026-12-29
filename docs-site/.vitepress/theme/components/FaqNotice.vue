<script setup lang="ts">
import { computed } from 'vue';
import { useData } from 'vitepress';
import { pageHref } from '../lib/site';

interface FaqNoticeContent {
  title: string;
  details: string;
  link: string;
  linkText: string;
  hookLink: string;
  hookText: string;
}

const { frontmatter } = useData();
const notice = computed(() => frontmatter.value.faqNotice as FaqNoticeContent | undefined);
</script>

<template>
  <aside v-if="notice" class="FaqNotice" aria-labelledby="faq-notice-title">
    <h3 id="faq-notice-title" class="mk-h3">{{ notice.title }}</h3>
    <div>
      <p>{{ notice.details }}</p>
      <p class="links">
        <a class="mk-link" :href="pageHref(notice.link)">{{ notice.linkText }}</a>
        <a class="mk-link" :href="pageHref(notice.hookLink)">{{ notice.hookText }}</a>
      </p>
    </div>
  </aside>
</template>

<style scoped>
.FaqNotice { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 16px 56px; margin-top: 56px; padding-top: 32px; border-top: 1px solid var(--mk-line-strong); }
p { max-width: 70ch; line-height: 1.65; color: var(--vp-c-text-2); }
.links { display: flex; flex-wrap: wrap; gap: 12px 28px; margin-top: 16px; }
@media (max-width: 859px) { .FaqNotice { grid-template-columns: minmax(0, 1fr); } }
</style>
