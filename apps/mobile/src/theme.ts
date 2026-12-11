/**
 * The look of Monky on the phone: the same tokens as the desktop's
 * `apps/client/src/renderer/styles/base.css`. `test/theme.test.cjs` checks
 * that every color here matches its CSS token, so the two never drift apart.
 */
export const colors = {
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

/** `color-mix(in srgb, <color> <percent>, transparent)`, as the desktop derives translucent tones. */
export function translucent(color: string, percent: number): string {
  const alpha = Math.round((percent / 100) * 255).toString(16).padStart(2, '0');
  return `${color}${alpha}`;
}

export const radius = { sm: 4, md: 8, lg: 12, xl: 16, sheet: 24, full: 9999 } as const;

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;

/** The desktop's type scale: text from 11 to 13, titles 16 (pages) and 18 (dialogs), the largest chat heading 20. */
export const fontSize = { xs: 11, sm: 12, md: 13, lg: 14, title: 16, heading: 18, display: 20 } as const;

export const fonts = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
} as const;
