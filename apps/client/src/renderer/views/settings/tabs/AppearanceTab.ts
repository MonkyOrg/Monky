import '../appearance.css';
import { ACCENT_COLORS, ACCENT_NAMES } from '@monky/client-core';
import { t } from '../../../i18n';
import { settingsStore } from '../../../stores/settingsStore';
import { bindColorSwatches, renderColorSwatch } from '../../../utils/formControls';
import { html } from '../../../utils/html';
import { renderSettingsCard, renderSettingsSection } from '../settingsLayout';

/** The interface's accent color. */
export class AppearanceTab {
  private unbind: AbortController | null = null;

  public renderHtml(): string {
    return String(renderSettingsSection({
      id: 'appearance-colors', icon: 'palette', label: t('settings.appearance'), description: t('settings.appearanceHint'),
      content: renderSettingsCard({
        icon: 'format_color_fill', title: t('settings.accentColor'), titleId: 'appearance-accent-title', description: t('settings.accentColorHint'),
        control: html`<div id="appearance-accent" class="appearance-accents" role="radiogroup" aria-labelledby="appearance-accent-title">${
          ACCENT_NAMES.map(name => renderColorSwatch({
            color: ACCENT_COLORS[name], label: t(`accent.${name}`), selected: name === settingsStore.accent, size: 'medium',
          }))}</div>`,
      }),
    }));
  }

  public attachEvents(root: HTMLElement): void {
    this.cleanup();
    const controller = new AbortController();
    this.unbind = controller;
    const swatches = root.querySelector<HTMLElement>('#appearance-accent');
    if (swatches) bindColorSwatches(swatches, (color) => {
      const accent = ACCENT_NAMES.find(name => ACCENT_COLORS[name] === color);
      if (accent) settingsStore.setAccent(accent);
    }, controller.signal);
  }

  public cleanup(): void {
    this.unbind?.abort();
    this.unbind = null;
  }
}
