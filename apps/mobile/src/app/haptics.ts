import * as Haptics from 'expo-haptics';
import { preferences } from './preferences';

/** How firm the touch reply is, as on the web app: a choice, a call action, leaving the call, or a failure. */
export type HapticKind = 'selection' | 'impact' | 'heavy' | 'error';

/** A short touch reply, unless the person turned them off in Settings. */
export function haptic(kind: HapticKind): void {
  if (!preferences().haptics) return;
  const reply = kind === 'selection' ? Haptics.selectionAsync()
    : kind === 'impact' ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
      : kind === 'heavy' ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy)
        : Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
  // A device without a vibrator simply stays still.
  reply.catch(() => undefined);
}
