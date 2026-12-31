import { accentTones, type AccentName } from '@monky/client-core';

/**
 * The look of Monky on the phone: the same tokens as the desktop's
 * `apps/client/src/renderer/styles/base.css`. `test/theme.test.cjs` checks
 * that every color here matches its CSS token, so the two never drift apart.
 */
const standardColors = {
  bgApp: '#0b0e14',
  bgSidebar: '#11151c',
  bgPanel: '#161b22',
  bgCard: '#1c232d',
  bgCardHover: '#242c38',
  bgInput: '#0d1117',
  bgActive: '#2f3846',
  accentPrimary: '#5865f2',
  accentHover: '#4752c4',
  accentActive: '#3c45a5',
  textPrimary: '#f0f3f6',
  textSecondary: '#9da7b3',
  textMuted: '#656d76',
  textDim: '#484f58',
  borderColor: '#262c36',
  borderFocus: '#5865f2',
  success: '#23a55a',
  danger: '#f23f43',
  dangerHover: '#d83a3e',
  dangerText: '#ff7b72',
  warning: '#f0b232',
  // Highlighted code, as the desktop colors it (.hljs-* in theme.css).
  codeComment: '#7d8590',
  codeKeyword: '#ff7b72',
  codeString: '#a5d6ff',
  codeNumber: '#ffa657',
  codeTitle: '#d2a8ff',
  codeAttribute: '#79c0ff',
  codeDeletion: '#ffa198',
} as const;

type ColorToken = keyof typeof standardColors;

/** The colors every style reads; high contrast replaces some of them before any style is made. */
export const colors: Record<ColorToken, string> = { ...standardColors };

/**
 * High contrast (Accessibility), the desktop's `--contrast-*` tokens: every text
 * tone reaches 4.5:1 on the lightest surface, borders 3:1.
 */
export const contrastColors: Partial<Record<ColorToken, string>> = {
  textPrimary: '#ffffff',
  textSecondary: '#c9d1d9',
  textMuted: '#adb5bf',
  textDim: '#8b949e',
  borderColor: '#6e7681',
};

/** Switches to high contrast. Styles are made once, so this runs at startup, before any screen loads. */
export function applyHighContrast(): void {
  Object.assign(colors, contrastColors);
}

/** Draws with the chosen accent. Runs at startup, like high contrast. */
export function applyAccent(name: AccentName): void {
  const { primary, hover, active } = accentTones(name);
  Object.assign(colors, {
    accentPrimary: primary, accentHover: hover, accentActive: active, borderFocus: primary,
  } satisfies Partial<Record<ColorToken, string>>);
}

/** `color-mix(in srgb, <color> <percent>, transparent)`, as the desktop derives translucent tones. */
export function translucent(color: string, percent: number): string {
  const alpha = Math.round((percent / 100) * 255).toString(16).padStart(2, '0');
  return `${color}${alpha}`;
}

export const radius = { sm: 4, md: 8, lg: 12, xl: 16, sheet: 24, full: 9999 } as const;

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;

/** The desktop's type scale: badges 10, text from 11 to 13, titles 16 (pages) and 18 (dialogs), chat headings 20 and the compact page heading 24. */
export const fontSize = { tiny: 10, xs: 11, sm: 12, md: 13, lg: 14, title: 16, heading: 18, display: 20, hero: 24 } as const;

export const fonts = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
} as const;
