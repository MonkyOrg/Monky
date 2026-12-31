/**
 * The accent color of the interface: buttons, switches and what is selected.
 * White text reaches 4.5:1 on each of them, and each reaches 3:1 on the cards.
 */
export const ACCENT_COLORS = {
  indigo: '#5865f2',
  violet: '#7c5cf0',
  purple: '#a04cd8',
  pink: '#cf3a84',
  orange: '#b0601a',
  green: '#1e864a',
  teal: '#12847e',
  blue: '#1a79bb',
} as const;

export type AccentName = keyof typeof ACCENT_COLORS;

export const ACCENT_NAMES = Object.keys(ACCENT_COLORS) as readonly AccentName[];
export const DEFAULT_ACCENT: AccentName = 'indigo';

/** A saved choice, or the default when it is not one of the colors offered. */
export function restoreAccent(value: unknown): AccentName {
  return ACCENT_NAMES.find(name => name === value) ?? DEFAULT_ACCENT;
}

function darken(color: string, factor: number): string {
  return `#${[1, 3, 5].map(at => Math.round(Number.parseInt(color.slice(at, at + 2), 16) * factor).toString(16).padStart(2, '0')).join('')}`;
}

export interface AccentTones {
  primary: string;
  hover: string;
  active: string;
}

/** An accent with its pressed tones, as far from it as the default ones are from the default color. */
export function accentTones(name: AccentName): AccentTones {
  const primary = ACCENT_COLORS[name];
  return { primary, hover: darken(primary, 0.81), active: darken(primary, 0.682) };
}
