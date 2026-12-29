import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';
import DownloadPanel from './components/DownloadPanel.vue';
import AppScreenshot from './components/AppScreenshot.vue';
import HomePage from './components/HomePage.vue';
import LegacyBotLinks from './components/LegacyBotLinks.vue';
import ServerGuide from './components/ServerGuide.vue';
import Layout from './Layout.vue';
import './custom.css';

export default {
  extends: DefaultTheme,
  Layout,
  enhanceApp({ app, router, siteData }) {
    app.component('DownloadPanel', DownloadPanel);
    app.component('AppScreenshot', AppScreenshot);
    app.component('HomePage', HomePage);
    app.component('LegacyBotLinks', LegacyBotLinks);
    app.component('ServerGuide', ServerGuide);
    // Na página 404 o VitePress deixa a base do site no caminho, e o seletor de
    // idioma montava endereços como /Monky/ky/en/x.html.
    router.onAfterRouteChange = () => {
      const { data } = router.route;
      const base = siteData.value.base.slice(1);
      if (!data.isNotFound || !base || !data.relativePath.startsWith(base)) return;
      const locale = data.relativePath.startsWith(`${base}en/`) ? 'en/' : '';
      router.route.data = { ...data, relativePath: `${locale}index.md` };
    };
  },
} satisfies Theme;
