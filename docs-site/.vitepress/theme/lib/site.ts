import { withBase } from 'vitepress';

export const WEB_APP_URL = 'https://monkyweb.vercel.app/';
export const GITHUB_URL = 'https://github.com/MonkyOrg/Monky';

export const communityInvite = (english: boolean) =>
  `https://monkyorg.github.io/Monky/${english ? 'en/' : ''}convite/#~EYmDv64PTW9ua3kgQ29tbXVuaXR5`;

/** Mesmo formato dos links do tema (`cleanUrls` desligado): `/faq#x` vira `/Monky/faq.html#x`. */
export function pageHref(link: string): string {
  if (/^https?:/.test(link)) return link;
  const [path, hash] = link.split('#');
  const page = path.endsWith('/') || /\.\w+$/.test(path) ? path : `${path}.html`;
  return withBase(page) + (hash ? `#${hash}` : '');
}

export type OsKey = 'windows' | 'mac' | 'linux' | 'android' | 'ios';

export function detectOs(): OsKey | null {
  const ua = navigator.userAgent;
  // Phones first: Android also carries "Linux" in the UA, and iPhones "Mac OS X".
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Windows|Win32|Win64/i.test(ua)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac';
  if (/Linux|X11|CrOS/i.test(ua)) return 'linux';
  return null;
}
