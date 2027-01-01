<script setup lang="ts">
import { GITHUB_URL } from '../../lib/site';
import SiteIcon from '../SiteIcon.vue';
import { compareSources } from './content';
import { useHome } from './useHome';

const { t, to } = useHome();
</script>

<template>
  <section class="mk-section mk-wrap">
    <div data-reveal>
      <h2 id="mk-compare" class="mk-h2">{{ t.compare.title }}</h2>
      <p class="mk-lead">{{ t.compare.lead }}</p>
    </div>
    <table aria-labelledby="mk-compare" data-reveal>
      <thead>
        <tr>
          <td />
          <th v-for="name in t.compare.head.slice(1)" :key="name" scope="col">{{ name }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in t.compare.rows" :key="row[0]">
          <th scope="row">{{ row[0] }}</th>
          <td v-for="(cell, index) in row.slice(1)" :key="index" :data-label="t.compare.head[index + 1]">{{ cell }}</td>
        </tr>
      </tbody>
    </table>
    <p class="mk-note sources">
      {{ t.compare.defaults }} {{ t.compare.note }}
      <template v-for="(source, index) in t.compare.sources" :key="source"><a :href="compareSources[index]" target="_blank" rel="noreferrer">{{ source }}</a>{{ index < t.compare.sources.length - 1 ? ', ' : '.' }}</template>
    </p>
    <div class="trade" data-reveal>
      <p>{{ t.compare.trade }}</p>
      <a class="mk-btn" :href="GITHUB_URL" target="_blank" rel="noreferrer"><SiteIcon name="github" />{{ t.compare.github }}</a>
    </div>

    <div class="extras">
      <h3 class="mk-h3" data-reveal>{{ t.extras.title }}</h3>
      <ul>
        <li v-for="item in t.extras.items" :key="item.name" data-reveal><strong>{{ item.name }}</strong><span>{{ item.text }}</span></li>
      </ul>
      <a class="mk-link" :href="to(t.features_page)">{{ t.extras.link }}<SiteIcon name="arrow" /></a>
    </div>
  </section>
</template>

<style scoped>
table { width: 100%; margin-top: clamp(40px, 5vw, 72px); border-collapse: collapse; table-layout: fixed; }
th, td { padding: 18px 20px; text-align: left; vertical-align: top; border-bottom: 1px solid var(--mk-line); line-height: 1.45; }
thead th { padding-bottom: 14px; border-bottom: 0; font-family: var(--mk-font-display); font-stretch: 118%; font-size: 18px; font-weight: 700; }
thead td { border-bottom: 0; }
tbody th { padding-left: 0; font-weight: 600; }
td { color: var(--vp-c-text-2); }
/* A coluna do Monky é um bloco só, de cima a baixo. */
tr > :nth-child(2) { border-bottom-color: rgb(255 255 255 / 18%); background: var(--mk-indigo-deep); color: #fff; }
tbody tr > :nth-child(2) { font-weight: 600; }
thead th:first-of-type { border-radius: 14px 14px 0 0; }
tbody tr:last-child > :nth-child(2) { border-bottom: 0; border-radius: 0 0 14px 14px; }
tbody tr:last-child > * { border-bottom: 0; }
.sources { margin-top: 24px; }
.trade { display: flex; align-items: center; justify-content: space-between; gap: 24px 48px; margin-top: 40px; }
.trade p { max-width: 62ch; line-height: 1.6; }
.trade a { flex-shrink: 0; }
.extras { margin-top: clamp(72px, 9vw, 120px); }
ul { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0 clamp(24px, 4vw, 64px); margin: 24px 0 36px; }
li { display: grid; gap: 4px; align-content: start; padding: 20px 0; border-top: 1px solid var(--mk-line); line-height: 1.5; }
li span { color: var(--vp-c-text-2); }

@media (max-width: 859px) {
  thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  table, tbody, tr { display: block; }
  tr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 12px; padding: 24px 0; border-top: 1px solid var(--mk-line); }
  tr > :nth-child(n) { padding: 6px 0; border: 0; }
  tr > th, tr > td:nth-child(2) { grid-column: 1 / -1; }
  tbody th { font-size: 17px; }
  tbody tr > td:nth-child(n + 2) { border-radius: 10px; }
  tbody tr > td:nth-child(2) { margin: 6px 0; padding: 12px 14px; }
  td::before { content: attr(data-label); display: block; font-size: 13px; font-weight: 500; opacity: .85; }
  .trade { flex-direction: column; align-items: flex-start; }
  ul { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 539px) { ul { grid-template-columns: minmax(0, 1fr); } li { padding: 14px 0; } }
</style>
