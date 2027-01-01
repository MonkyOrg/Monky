import { useData } from 'vitepress';
import { computed } from 'vue';
import { pageHref } from '../../lib/site';
import { homeText } from './content';

/** Textos no idioma da página e links já apontando para a versão desse idioma. */
export function useHome() {
  const { lang } = useData();
  const english = computed(() => lang.value.startsWith('en'));
  const t = computed(() => homeText(english.value));
  const to = (link: string) => pageHref(english.value ? `/en${link}` : link);
  return { t, english, to };
}
