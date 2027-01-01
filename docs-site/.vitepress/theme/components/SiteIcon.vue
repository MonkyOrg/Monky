<script lang="ts">
const paths = {
  windows: 'M3 5.5 10.5 4.4V11.4H3zM12 4.2 21 3V11.4H12zM3 12.8H10.5V19.7L3 18.6zM12 12.8H21V21L12 19.8z',
  mac: 'M4 5.5h16v10.5H4zM2 19h20',
  linux: 'M3 4.5h18v15H3zM7 9l3 3-3 3M12.5 15H17',
  android: 'M7 3h10a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 17 21H7a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 7 3zM10.5 18h3',
  ios: 'M7 3h10a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 17 21H7a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 7 3zM10 5.5h4',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c5 5 5 13 0 18M12 3c-5 5-5 13 0 18',
  download: 'M12 3.5v11.5M7 10.5l5 5 5-5M4.5 20h15',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  mic: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3',
  micOff: 'M9 9.5V11a3 3 0 0 0 4.6 2.5M15 10.5V6a3 3 0 0 0-5.7-1.3M5.5 11.5a6.5 6.5 0 0 0 10.4 5.2M18.3 13a6.5 6.5 0 0 0 .2-1.5M12 18v3M4 4l16 16',
  headphones: 'M4 15v-2.5a8 8 0 0 1 16 0V15M4 14h3v6H5.5A1.5 1.5 0 0 1 4 18.5zM20 14h-3v6h1.5a1.5 1.5 0 0 0 1.5-1.5z',
  screen: 'M3 4.5h18v12H3zM8.5 20.5h7M12 16.5v4',
  camera: 'M3 7h12v10H3zM15 11l6-3.5v9L15 13',
  bell: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15zM10 21h4',
  music: 'M9 18V5.5l11-2V16M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM20 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  play: 'M7 4.5v15l12-7.5z',
  pause: 'M8 5v14M16 5v14',
  plus: 'M12 5v14M5 12h14',
  server: 'M4 4.5h16v6H4zM4 13.5h16v6H4zM7.5 7.5h.01M7.5 16.5h.01',
  volume: 'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11',
  github: 'M9 19c-4 1.3-4-2-6-2.5M15 21.5v-3.3c0-1 .1-1.4-.5-2 2.9-.3 5.9-1.4 5.9-6.4a5 5 0 0 0-1.4-3.5 4.6 4.6 0 0 0-.1-3.5s-1.1-.3-3.6 1.4a12.3 12.3 0 0 0-6.5 0C6.3 2.5 5.2 2.8 5.2 2.8a4.6 4.6 0 0 0-.1 3.5A5 5 0 0 0 3.7 9.8c0 5 3 6.1 5.9 6.4-.6.6-.6 1.2-.5 2v3.3',
} as const;
export type SiteIconName = keyof typeof paths;
</script>

<script setup lang="ts">
defineProps<{ name: SiteIconName }>();
</script>

<template>
  <svg
    class="site-icon" viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true"
    :fill="name === 'windows' ? 'currentColor' : 'none'" :stroke="name === 'windows' ? 'none' : 'currentColor'"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
  ><path :d="paths[name]" /></svg>
</template>

<style scoped>
.site-icon { flex: none; font-size: 1.25em; }
</style>
