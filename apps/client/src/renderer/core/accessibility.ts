import { appEvents } from './EventBus';
import { settingsChanged, settingsStore, type SettingsUpdate } from '../stores/settingsStore';
import { steppedUiScale } from '../utils/accessibilityPreferences';
import { onReducedMotionChange, prefersReducedMotion, setReducedMotionForced } from '../utils/motionPreference';
import { platformSupports } from '../platform/capabilities';
import { announce, prepareAnnouncements } from '../utils/a11y';
import { setStillImages } from '../utils/stillImages';
import { t } from '../i18n';

/**
 * Puts the Accessibility settings to work: the interface size (the window's
 * zoom), reduced motion, high contrast, paused animated images, underlined
 * links and status shapes. The CSS reads them from attributes of <html>, so
 * every screen follows without knowing about them.
 */
export function bindAccessibility(): () => void {
  let appliedZoom: number | null = null;
  const root = document.documentElement;
  const apply = (): void => {
    const preferences = settingsStore.accessibility;
    root.toggleAttribute('data-high-contrast', preferences.contrast === 'high');
    root.toggleAttribute('data-underline-links', preferences.underlineLinks);
    root.toggleAttribute('data-status-shapes', preferences.statusShapes);
    setStillImages(preferences.animatedImages === 'hover');
    setReducedMotionForced(preferences.motion === 'reduce');
    const zoom = preferences.uiScale / 100;
    if (zoom !== appliedZoom && platformSupports('interfaceZoom')) {
      appliedZoom = zoom;
      void window.api?.setWindowZoom?.(zoom).catch(() => { appliedZoom = null; });
    }
  };
  const showReducedMotion = (reduced: boolean): void => { root.toggleAttribute('data-reduce-motion', reduced); };

  // Ctrl and + / - / 0 change the interface size, as in a browser.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented || !platformSupports('interfaceZoom')) return;
    const step = event.key === '=' || event.key === '+' ? 1 : event.key === '-' || event.key === '_' ? -1 : event.key === '0' ? 0 : null;
    if (step === null) return;
    event.preventDefault();
    const current = settingsStore.accessibility.uiScale;
    const next = steppedUiScale(current, step);
    if (next !== current) settingsStore.setAccessibility({ uiScale: next });
    announce(t('a11y.interfaceSizeAnnounce', { percent: next }));
  };

  apply();
  prepareAnnouncements();
  showReducedMotion(prefersReducedMotion());
  const unbind = [
    appEvents.on('settings.updated', (update: SettingsUpdate) => { if (settingsChanged(update, 'accessibility')) apply(); }),
    onReducedMotionChange(showReducedMotion),
  ];
  window.addEventListener('keydown', onKeyDown);
  return () => {
    window.removeEventListener('keydown', onKeyDown);
    unbind.forEach(off => off());
  };
}
