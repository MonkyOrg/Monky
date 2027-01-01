<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import DefaultTheme from 'vitepress/theme';
import { useData, useRoute, withBase } from 'vitepress';
import { SERVER_INVITE_FRAGMENT_PREFIX } from '../../../packages/shared/src/serverInvites';
import NotFound from './components/NotFound.vue';
import ScrollProgress from './components/ScrollProgress.vue';
import ServerInvite from './components/ServerInvite.vue';

const DefaultLayout = DefaultTheme.Layout;
const { frontmatter, lang } = useData();
const route = useRoute();
const hash = ref('');
// The dedicated invitation page always lands here; the home only for links
// shared before that page existed.
const invitation = computed(() => frontmatter.value.invite === true || (frontmatter.value.layout === 'home'
  && hash.value.startsWith(`#${SERVER_INVITE_FRAGMENT_PREFIX}`)));
const english = computed(() => lang.value.startsWith('en'));
const updateHash = () => { hash.value = typeof window === 'undefined' ? '' : window.location.hash; };

watch(() => route.path, updateHash);
onMounted(() => {
  updateHash();
  window.addEventListener('hashchange', updateHash);
});
onBeforeUnmount(() => window.removeEventListener('hashchange', updateHash));
</script>

<template>
  <main v-if="invitation" class="invite-landing">
    <a class="brand" :href="withBase(english ? '/en/' : '/')"><img :src="withBase('/logo-256.webp')" alt="" width="72" height="72">Monky</a>
    <h1>{{ english ? 'Monky invitation' : 'Convite para o Monky' }}</h1>
    <ServerInvite :lang="english ? 'en' : 'pt-BR'" />
  </main>
  <DefaultLayout v-else>
    <template #layout-top><ScrollProgress /></template>
    <template #not-found><NotFound /></template>
  </DefaultLayout>
</template>

<style scoped>
.invite-landing { max-width: 720px; min-height: 100vh; margin: 0 auto; padding: clamp(28px, 7vh, 72px) 20px 48px; }
.brand { display: inline-flex; align-items: center; gap: 12px; font-family: var(--mk-font-display); font-stretch: 118%; font-size: 22px; font-weight: 800; color: var(--vp-c-text-1); }
.brand img { width: 52px; height: 52px; }
.brand:focus-visible { border-radius: 8px; outline: 3px solid var(--mk-focus); outline-offset: 4px; }
h1 { margin: 28px 0; font-family: var(--mk-font-display); font-stretch: 118%; font-size: clamp(30px, 6vw, 48px); font-weight: 800; line-height: 1.05; letter-spacing: -0.025em; text-wrap: balance; }
</style>
