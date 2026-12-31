import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { EventBus, fetchPhoneUpdate, type PhoneUpdate } from '@monky/client-core';
import { preferences, updatePreferences } from './preferences';

const CHECK_INTERVAL_MS = 6 * 60 * 60_000;
const RETRY_INTERVAL_MS = 30 * 60_000;

export const installedVersion = Constants.expoConfig?.version ?? '';

/** Whether a newer version of the app was published. The app never installs it: the person downloads it from the release's page. */
class AppUpdates {
  public readonly events = new EventBus<{ changed: void }>();
  public available: PhoneUpdate | null = null;
  public get checking(): boolean {
    return this.current !== null;
  }
  private nextCheck = 0;
  /** The check in progress; changing the channel drops it, and its answer with it. */
  private current: symbol | null = null;

  /** The check nobody asked for: rare, and silent when it fails. A development build has no version to compare. */
  public checkIfDue(): void {
    if (__DEV__ || this.checking || Date.now() < this.nextCheck) return;
    void this.check().catch((error: unknown) => console.warn('[AppUpdates] Could not look for a newer version', error));
  }

  public async check(): Promise<PhoneUpdate | null> {
    if (this.checking) return this.available;
    const current = Symbol('check');
    this.current = current;
    this.events.emit('changed');
    this.nextCheck = Date.now() + RETRY_INTERVAL_MS;
    try {
      const found = await fetchPhoneUpdate({
        installed: installedVersion, beta: preferences().betaUpdates, platform: Platform.OS === 'ios' ? 'ios' : 'android',
      });
      if (this.current === current) {
        this.available = found;
        this.nextCheck = Date.now() + CHECK_INTERVAL_MS;
      }
      return this.available;
    } finally {
      if (this.current === current) {
        this.current = null;
        this.events.emit('changed');
      }
    }
  }

  /** What was found followed the other channel, so the next check starts over. */
  public setBeta(beta: boolean): void {
    updatePreferences({ betaUpdates: beta });
    this.available = null;
    this.current = null;
    this.nextCheck = 0;
    this.events.emit('changed');
  }
}

export const appUpdates = new AppUpdates();
