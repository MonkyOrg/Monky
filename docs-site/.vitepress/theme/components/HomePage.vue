<script setup lang="ts">
import { ref } from 'vue';
import { useReveal } from '../lib/motion';
import BotsScene from './home/BotsScene.vue';
import CommunitySection from './home/CommunitySection.vue';
import CompareSection from './home/CompareSection.vue';
import DevicesSection from './home/DevicesSection.vue';
import DiscordScene from './home/DiscordScene.vue';
import HeroScene from './home/HeroScene.vue';
import MiniappsScene from './home/MiniappsScene.vue';
import RulesScene from './home/RulesScene.vue';
import ScreensScene from './home/ScreensScene.vue';
import ServerSection from './home/ServerSection.vue';
import SoundsBand from './home/SoundsBand.vue';

const root = ref<HTMLElement | null>(null);
useReveal(root);
</script>

<template>
  <!-- Os ids dos spans são âncoras já publicadas da página anterior. -->
  <div ref="root" class="mk">
    <span id="um-lugar-para-o-seu-grupo" /><span id="a-place-for-your-group" />
    <HeroScene />
    <ScreensScene />
    <SoundsBand />
    <MiniappsScene />
    <BotsScene />
    <DiscordScene />
    <RulesScene />
    <CompareSection />
    <span id="como-funciona" /><span id="how-it-works" />
    <ServerSection />
    <DevicesSection />
    <span id="servidor-da-comunidade" /><span id="community-server" />
    <span id="encontre-o-que-precisa" /><span id="find-what-you-need" />
    <CommunitySection />
  </div>
</template>
