import { accentTones, DEFAULT_ACCENT, type AccentName } from '@monky/client-core';

const TOKENS = ['--accent-primary', '--accent-hover', '--accent-active', '--border-focus'] as const;

/** Draws the page with an accent color; the default one is what base.css already says. */
export function applyAccent(name: AccentName, root: HTMLElement = document.documentElement): void {
  if (name === DEFAULT_ACCENT) {
    for (const token of TOKENS) root.style.removeProperty(token);
    return;
  }
  const { primary, hover, active } = accentTones(name);
  const values: Record<typeof TOKENS[number], string> = {
    '--accent-primary': primary, '--accent-hover': hover, '--accent-active': active, '--border-focus': primary,
  };
  for (const token of TOKENS) root.style.setProperty(token, values[token]);
}
