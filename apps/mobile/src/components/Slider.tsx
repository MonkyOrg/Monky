import { useMemo, useRef, useState } from 'react';
import { PanResponder, StyleSheet, View } from 'react-native';
import { colors, radius } from '../theme';

/** A value dragged along a line, in steps; a screen reader raises and lowers it. A vertical drag still scrolls the page. */
export function Slider({ value, min = 0, max, step = 1, label, text, disabled = false, onChange, onDone }: {
  value: number; min?: number; max: number; step?: number; label: string;
  /** The value as read aloud. */
  text?: string;
  disabled?: boolean;
  onChange: (value: number) => void;
  /** The finger left the line, with the value it left. */
  onDone?: (value: number) => void;
}) {
  const [width, setWidth] = useState(0);
  const latest = useRef({ value, min, max, step, width, disabled, onChange, onDone });
  latest.current = { value, min, max, step, width, disabled, onChange, onDone };

  const responder = useMemo(() => {
    let start = 0;
    let sent = 0;
    let dragging = false;
    const set = (x: number) => {
      const now = latest.current;
      if (now.width <= 0) return;
      const raw = now.min + Math.max(0, Math.min(1, x / now.width)) * (now.max - now.min);
      const next = Math.max(now.min, Math.min(now.max, now.min + Math.round((raw - now.min) / now.step) * now.step));
      if (next === sent) return;
      sent = next;
      now.onChange(next);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => !latest.current.disabled,
      onPanResponderGrant: event => {
        start = event.nativeEvent.locationX;
        sent = latest.current.value;
        dragging = false;
      },
      onPanResponderMove: (_event, gesture) => {
        if (!dragging && Math.abs(gesture.dx) < 4) return;
        dragging = true;
        set(start + gesture.dx);
      },
      onPanResponderTerminationRequest: () => !dragging,
      onPanResponderRelease: (_event, gesture) => {
        if (!dragging && Math.abs(gesture.dy) < 8) set(start);
        latest.current.onDone?.(sent);
      },
      onPanResponderTerminate: () => { if (dragging) latest.current.onDone?.(sent); },
    });
  }, []);

  const ratio = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
  const nudge = (direction: number) => {
    const next = Math.max(min, Math.min(max, value + direction * step));
    onChange(next);
    onDone?.(next);
  };
  return (
    <View
      {...responder.panHandlers}
      style={[styles.slider, disabled && styles.disabled]}
      onLayout={event => setWidth(event.nativeEvent.layout.width)}
      accessible accessibilityRole="adjustable" accessibilityLabel={label} accessibilityState={{ disabled }}
      accessibilityValue={{ min: Math.round(min), max: Math.round(max), now: Math.round(value), text }}
      accessibilityActions={disabled ? [] : [{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={event => nudge(event.nativeEvent.actionName === 'increment' ? 1 : -1)}
    >
      <View pointerEvents="none" style={styles.track}>
        <View style={[styles.fill, { width: `${ratio * 100}%` }]} />
      </View>
      <View pointerEvents="none" style={[styles.thumb, { left: `${ratio * 100}%` }]} />
    </View>
  );
}

const THUMB = 20;

const styles = StyleSheet.create({
  slider: { flex: 1, minWidth: 80, height: 44, justifyContent: 'center' },
  track: { height: 4, borderRadius: radius.full, backgroundColor: colors.bgActive, overflow: 'hidden' },
  fill: { height: 4, backgroundColor: colors.accentPrimary },
  thumb: {
    position: 'absolute', width: THUMB, height: THUMB, marginLeft: -THUMB / 2, borderRadius: radius.full,
    backgroundColor: colors.accentPrimary, borderWidth: 2, borderColor: colors.textPrimary,
  },
  disabled: { opacity: 0.4 },
});
