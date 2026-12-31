import { settingsChanged, settingsStore, type SettingsUpdate } from '../stores/settingsStore';
import { applyAccent } from '../utils/accent';
import { appEvents } from './EventBus';

/** Keeps the app in the chosen accent color: from the first screen, and at once when it changes. */
export function bindAppearance(): () => void {
  applyAccent(settingsStore.accent);
  return appEvents.on('settings.updated', (update: SettingsUpdate) => {
    if (settingsChanged(update, 'accent')) applyAccent(settingsStore.accent);
  });
}
