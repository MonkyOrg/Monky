<script setup lang="ts">
import { withBase } from 'vitepress';
import { communityInvite, GITHUB_URL } from '../../lib/site';
import SiteIcon from '../SiteIcon.vue';
import { useHome } from './useHome';

const { t, english, to } = useHome();
</script>

<template>
  <section id="comunidade" class="mk-band--amber mk-section">
    <div class="mk-wrap grid">
      <div data-reveal>
        <h2 class="mk-h2">{{ t.community.title }}</h2>
        <p class="mk-lead">{{ t.community.lead }}</p>
        <div class="mk-actions">
          <a class="mk-btn join" :href="communityInvite(english)">{{ t.community.join }}<SiteIcon name="arrow" /></a>
        </div>
      </div>
      <img :src="withBase('/logo-256.webp')" alt="" width="256" height="256" loading="lazy" data-reveal>
    </div>
  </section>

  <footer class="mk-wrap end">
    <nav aria-labelledby="mk-guides">
      <h2 id="mk-guides" class="mk-h3">{{ t.community.guides }}</h2>
      <ul>
        <li v-for="item in t.community.links" :key="item.link"><a :href="to(item.link)">{{ item.text }}<SiteIcon name="arrow" /></a></li>
      </ul>
    </nav>
    <div class="foot mk-note">
      <span>{{ t.community.license }}</span>
      <a :href="GITHUB_URL" target="_blank" rel="noreferrer">GitHub</a>
      <a href="https://buymeacoffee.com/monkyorg" target="_blank" rel="noreferrer">{{ t.community.donate }}</a>
    </div>
  </footer>
</template>

<style scoped>
section { scroll-margin-top: 40px; }
.grid { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 48px; align-items: center; }
.grid img { width: clamp(160px, 20vw, 256px); height: auto; }
.join { border-color: transparent; background: #261503; color: #fff; }
.join:hover { background: #40260a; }
.end { padding-top: clamp(64px, 7vw, 104px); padding-bottom: 48px; }
.end ul { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 clamp(28px, 5vw, 80px); margin-top: 24px; }
.end li { border-top: 1px solid var(--mk-line); }
.end li a { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 56px; font-weight: 600; }
.end li svg { flex-shrink: 0; color: var(--vp-c-text-2); transition: transform .25s; }
.end li a:hover svg { transform: translateX(6px); }
.end li a:hover { text-decoration: underline; text-underline-offset: 4px; }
.foot { display: flex; flex-wrap: wrap; gap: 8px 28px; max-width: none; margin-top: 56px; }
@media (max-width: 859px) { .grid { grid-template-columns: minmax(0, 1fr); } .grid img { order: -1; width: 120px; } }
@media (max-width: 639px) { .end ul { grid-template-columns: minmax(0, 1fr); } }
</style>
