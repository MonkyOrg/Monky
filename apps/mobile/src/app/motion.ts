import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import { useBus } from './useBus';
import { preferenceEvents, preferences } from './preferences';

/**
 * Whether motion should be reduced: the system asks for it, or the person chose
 * "Always reduce" in Accessibility. Follows both while the screen is open.
 */
export function useReducedMotion(): boolean {
  const [system, setSystem] = useState(false);
  useBus(preferenceEvents, ['changed']);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (active) setSystem(value); });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setSystem);
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  return system || preferences().accessibility.motion === 'reduce';
}
