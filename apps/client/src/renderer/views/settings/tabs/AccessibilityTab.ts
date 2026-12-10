import '../accessibility.css';
import { settingsChanged, settingsStore, type SettingsUpdate } from '../../../stores/settingsStore';
import { appEvents } from '../../../core/EventBus';
import { t, type TranslationKey } from '../../../i18n';
import { html, trustedHtml, type SafeHtml } from '../../../utils/html';
import { renderChoiceCards, renderSwitch, selectChoiceCard } from '../../../utils/formControls';
import { lockedBlock } from '../../../utils/desktopOnly';
import {
  ANIMATED_IMAGE_PREFERENCES, MOTION_PREFERENCES, UI_SCALES,
  type AccessibilityPreferences, type AnimatedImagePreference, type MotionPreference,
} from '../../../utils/accessibilityPreferences';
import { renderSettingsCard, renderSettingsSection } from '../settingsLayout';

type Switches = 'contrast' | 'underlineLinks' | 'statusShapes' | 'announceMessages' | 'announceCalls';

/** The switches of the tab: their key, how they read and write the setting, and their words. */
const SWITCHES: ReadonlyArray<{
  key: Switches; icon: string; title: TranslationKey; description: TranslationKey;
  read: (preferences: AccessibilityPreferences) => boolean;
  write: (on: boolean) => Partial<AccessibilityPreferences>;
}> = [
  { key: 'contrast', icon: 'contrast', title: 'a11y.highContrast', description: 'a11y.highContrastDesc',
    read: p => p.contrast === 'high', write: on => ({ contrast: on ? 'high' : 'standard' }) },
  { key: 'underlineLinks', icon: 'format_underlined', title: 'a11y.underlineLinks', description: 'a11y.underlineLinksDesc',
    read: p => p.underlineLinks, write: on => ({ underlineLinks: on }) },
  { key: 'statusShapes', icon: 'interests', title: 'a11y.statusShapes', description: 'a11y.statusShapesDesc',
    read: p => p.statusShapes, write: on => ({ statusShapes: on }) },
  { key: 'announceMessages', icon: 'chat', title: 'a11y.announceMessages', description: 'a11y.announceMessagesDesc',
    read: p => p.announceMessages, write: on => ({ announceMessages: on }) },
  { key: 'announceCalls', icon: 'call', title: 'a11y.announceCalls', description: 'a11y.announceCallsDesc',
    read: p => p.announceCalls, write: on => ({ announceCalls: on }) },
];

/** The keyboard's ways around the app, listed so they can be found. */
const SHORTCUTS: ReadonlyArray<{ keys: string[][]; label: TranslationKey }> = [
  { keys: [['Tab'], ['Shift', 'Tab']], label: 'a11y.keyTab' },
  { keys: [['↑'], ['↓'], ['Home'], ['End']], label: 'a11y.keyArrows' },
  { keys: [['Enter']], label: 'a11y.keyEnter' },
  { keys: [['Shift', 'F10']], label: 'a11y.keyMenu' },
  { keys: [['Alt', '↑'], ['Alt', '↓']], label: 'a11y.keyChannels' },
  { keys: [['Alt', 'Shift', '↑'], ['Alt', 'Shift', '↓']], label: 'a11y.keyUnread' },
  { keys: [['F6'], ['Shift', 'F6']], label: 'a11y.keyRegions' },
  { keys: [['Esc']], label: 'a11y.keyEscape' },
  { keys: [['Ctrl', '+'], ['Ctrl', '−'], ['Ctrl', '0']], label: 'a11y.keyZoom' },
];

function shortcutKeys(keys: string[][]): SafeHtml {
  return html`<span class="a11y-shortcut-keys">${keys.map((combo, index) => html`${index ? html`<span class="a11y-shortcut-or">${t('a11y.or')}</span>` : null}${
    combo.map((key, at) => html`${at ? '+' : null}<kbd>${key}</kbd>`)}`)}</span>`;
}

/** Interface size, contrast, motion, animated images, screen reader announcements and the keyboard. */
export class AccessibilityTab {
  private unbind: AbortController | null = null;

  public renderHtml(): string {
    const preferences = settingsStore.accessibility;
    const switchCard = (key: Switches) => {
      const entry = SWITCHES.find(item => item.key === key);
      if (!entry) return null;
      const titleId = `a11y-${key}-title`;
      return renderSettingsCard({
        icon: entry.icon, title: t(entry.title), titleId, description: t(entry.description),
        control: renderSwitch({ id: `a11y-${key}`, labelledBy: titleId, checked: entry.read(preferences), attributes: html`data-a11y-switch="${key}"` }),
      });
    };
    const scale = renderSettingsCard({
      icon: 'format_size', title: t('a11y.interfaceSize'), titleId: 'a11y-ui-scale-title', description: t('a11y.interfaceSizeDesc'),
      control: html`<select id="a11y-ui-scale" aria-labelledby="a11y-ui-scale-title">${UI_SCALES.map(value => html`
        <option value="${value}"${value === preferences.uiScale ? html` selected` : null}>${
          value === 100 ? t('a11y.interfaceSizeDefault', { percent: value }) : `${value}%`}</option>`)}</select>`,
    });
    return String(html`
      ${renderSettingsSection({
        id: 'a11y-reading', icon: 'visibility', label: t('a11y.sectionReading'), description: t('a11y.sectionReadingDesc'),
        content: html`${trustedHtml(lockedBlock('interfaceZoom', 'interfaceZoom', String(scale)))}${switchCard('contrast')}${switchCard('underlineLinks')}${switchCard('statusShapes')}`,
      })}
      ${renderSettingsSection({
        id: 'a11y-motion', icon: 'animation', label: t('a11y.sectionMotion'), description: t('a11y.sectionMotionDesc'),
        content: html`
          <div class="a11y-choice">
            <span class="a11y-choice-title">${t('a11y.motion')}</span>
            ${renderChoiceCards<MotionPreference>({
              id: 'a11y-motion-choice', label: t('a11y.motion'), attribute: 'data-a11y-motion', selected: preferences.motion,
              choices: MOTION_PREFERENCES.map(value => ({
                value, icon: value === 'system' ? 'computer' : 'motion_photos_paused',
                title: t(value === 'system' ? 'a11y.motionSystem' : 'a11y.motionReduce'),
                description: t(value === 'system' ? 'a11y.motionSystemDesc' : 'a11y.motionReduceDesc'),
              })),
            })}
          </div>
          <div class="a11y-choice">
            <span class="a11y-choice-title">${t('a11y.animatedImages')}</span>
            ${renderChoiceCards<AnimatedImagePreference>({
              id: 'a11y-images-choice', label: t('a11y.animatedImages'), attribute: 'data-a11y-images', selected: preferences.animatedImages,
              choices: ANIMATED_IMAGE_PREFERENCES.map(value => ({
                value, icon: value === 'play' ? 'gif_box' : 'pause_circle',
                title: t(value === 'play' ? 'a11y.imagesPlay' : 'a11y.imagesHover'),
                description: t(value === 'play' ? 'a11y.imagesPlayDesc' : 'a11y.imagesHoverDesc'),
              })),
            })}
          </div>`,
      })}
      ${renderSettingsSection({
        id: 'a11y-screen-reader', icon: 'record_voice_over', label: t('a11y.sectionScreenReader'), description: t('a11y.sectionScreenReaderDesc'),
        content: html`${renderSettingsCard({
          icon: 'hearing', title: t('a11y.screenReaderStatus'), titleId: 'a11y-screen-reader-status-title',
          description: html`<span id="a11y-screen-reader-status" role="status">${t('a11y.screenReaderChecking')}</span>`,
        })}${switchCard('announceMessages')}${switchCard('announceCalls')}`,
      })}
      ${renderSettingsSection({
        id: 'a11y-keyboard', icon: 'keyboard', label: t('a11y.sectionKeyboard'), description: t('a11y.sectionKeyboardDesc'),
        content: html`<div class="a11y-shortcuts">${SHORTCUTS.map(shortcut => renderSettingsCard({
          icon: 'keyboard_command_key', title: t(shortcut.label), item: true, control: shortcutKeys(shortcut.keys),
        }))}</div>`,
      })}
    `);
  }

  public attachEvents(root: HTMLElement): void {
    this.cleanup();
    const controller = new AbortController();
    this.unbind = controller;
    const { signal } = controller;
    const scaleSelect = root.querySelector<HTMLSelectElement>('#a11y-ui-scale');
    scaleSelect?.addEventListener('change', () => {
      const uiScale = UI_SCALES.find(scale => String(scale) === scaleSelect.value);
      if (uiScale !== undefined) settingsStore.setAccessibility({ uiScale });
    }, { signal });
    // Ctrl and + or - change the size while the tab is open: its select follows.
    const offSettings = appEvents.on('settings.updated', (update: SettingsUpdate) => {
      if (!settingsChanged(update, 'accessibility') || !scaleSelect) return;
      const value = String(settingsStore.accessibility.uiScale);
      if (scaleSelect.value !== value) scaleSelect.value = value;
    });
    signal.addEventListener('abort', offSettings, { once: true });
    // Whether the announcements below can be heard now: a screen reader must be reading the app.
    const status = root.querySelector<HTMLElement>('#a11y-screen-reader-status');
    const showStatus = (active: boolean | null) => {
      if (!status || signal.aborted) return;
      status.textContent = t(active === null ? 'a11y.screenReaderUnknown' : active ? 'a11y.screenReaderOn' : 'a11y.screenReaderOff');
    };
    void (window.api?.getScreenReaderActive?.() ?? Promise.resolve(null)).then(showStatus, () => showStatus(null));
    const offScreenReader = window.api?.onScreenReaderChanged?.(showStatus);
    if (offScreenReader) signal.addEventListener('abort', offScreenReader, { once: true });
    for (const input of root.querySelectorAll<HTMLInputElement>('input[data-a11y-switch]')) {
      input.addEventListener('change', () => {
        const entry = SWITCHES.find(item => item.key === input.dataset.a11ySwitch);
        if (entry) settingsStore.setAccessibility(entry.write(input.checked));
      }, { signal });
    }
    root.querySelector('#a11y-motion-choice')?.addEventListener('click', event => {
      const card = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-a11y-motion]') : null;
      const value = MOTION_PREFERENCES.find(item => item === card?.dataset.a11yMotion);
      if (!card || !value) return;
      selectChoiceCard(root, 'data-a11y-motion', value);
      settingsStore.setAccessibility({ motion: value });
    }, { signal });
    root.querySelector('#a11y-images-choice')?.addEventListener('click', event => {
      const card = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-a11y-images]') : null;
      const value = ANIMATED_IMAGE_PREFERENCES.find(item => item === card?.dataset.a11yImages);
      if (!card || !value) return;
      selectChoiceCard(root, 'data-a11y-images', value);
      settingsStore.setAccessibility({ animatedImages: value });
    }, { signal });
  }

  public cleanup(): void {
    this.unbind?.abort();
    this.unbind = null;
  }
}
