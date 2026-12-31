import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, PanResponder, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import { useReducedMotion } from '../app/motion';
import type { ViewHandle } from './Menu';
import { DOUBLE_TAP_ZOOM, NO_ZOOM, clampZoom, zoomAround, type Zoom } from '../app/zoom';

const DOUBLE_TAP_MS = 280;

/** Pinch to enlarge, drag to look around, double tap to enlarge or go back. `onZoomed` lets a pager stand still meanwhile. */
export function ZoomView({ children, onZoomed, onTap, resetKey }: {
  children: ReactNode; onZoomed?: (zoomed: boolean) => void; onTap?: () => void;
  /** Another value goes back to the picture's own size. */
  resetKey?: unknown;
}) {
  const reduced = useReducedMotion();
  const [transform] = useState(() => ({ scale: new Animated.Value(1), x: new Animated.Value(0), y: new Animated.Value(0) }));
  const box = useRef<ViewHandle>(null);
  const size = useRef({ width: 0, height: 0, pageX: 0, pageY: 0 });
  const zoom = useRef<Zoom>(NO_ZOOM);
  const callbacks = useRef({ onZoomed, onTap, reduced });
  callbacks.current = { onZoomed, onTap, reduced };

  const { apply, responder } = useMemo(() => {
    const applyZoom = (next: Zoom, animated = false) => {
      const was = zoom.current.scale > 1;
      zoom.current = next;
      for (const [value, to] of [[transform.scale, next.scale], [transform.x, next.x], [transform.y, next.y]] as const) {
        if (animated && !callbacks.current.reduced) Animated.timing(value, { toValue: to, duration: 180, useNativeDriver: false }).start();
        else { value.stopAnimation(); value.setValue(to); }
      }
      if (was !== next.scale > 1) callbacks.current.onZoomed?.(next.scale > 1);
    };
    let start: { zoom: Zoom; distance: number; x: number; y: number; touches: number } | null = null;
    let moved = false;
    let lastTap = 0;
    let tap: ReturnType<typeof setTimeout> | null = null;
    const read = (event: GestureResponderEvent) => {
      const [first, second] = event.nativeEvent.touches;
      if (!first) return null;
      const { width, height, pageX, pageY } = size.current;
      const x = (second ? (first.pageX + second.pageX) / 2 : first.pageX) - pageX - width / 2;
      const y = (second ? (first.pageY + second.pageY) / 2 : first.pageY) - pageY - height / 2;
      return { x, y, distance: second ? Math.hypot(first.pageX - second.pageX, first.pageY - second.pageY) : 0, touches: second ? 2 : 1 };
    };
    const wants = (event: GestureResponderEvent) => event.nativeEvent.touches.length > 1 || zoom.current.scale > 1;
    const pan = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponderCapture: wants,
      onPanResponderGrant: event => {
        moved = false;
        const now = read(event);
        start = now && { ...now, zoom: zoom.current };
      },
      onPanResponderMove: (event, gesture) => {
        const now = read(event);
        if (!now) return;
        // A finger more or less starts the gesture over from here, without a jump.
        if (!start || start.touches !== now.touches) { start = { ...now, zoom: zoom.current }; moved = true; return; }
        if (Math.hypot(gesture.dx, gesture.dy) > 8 || now.touches > 1) moved = true;
        const { width, height } = size.current;
        if (now.touches > 1 && start.distance > 0) {
          const grown = zoomAround(start.zoom, start.zoom.scale * (now.distance / start.distance), start, width, height);
          applyZoom(clampZoom({ scale: grown.scale, x: grown.x + now.x - start.x, y: grown.y + now.y - start.y }, width, height));
        } else if (zoom.current.scale > 1) {
          applyZoom(clampZoom({ scale: start.zoom.scale, x: start.zoom.x + now.x - start.x, y: start.zoom.y + now.y - start.y }, width, height));
        }
      },
      onPanResponderTerminationRequest: () => zoom.current.scale === 1,
      onPanResponderRelease: event => {
        if (moved) return;
        const now = Date.now();
        const { locationX, locationY } = event.nativeEvent;
        if (now - lastTap < DOUBLE_TAP_MS) {
          lastTap = 0;
          if (tap) clearTimeout(tap);
          tap = null;
          const { width, height } = size.current;
          applyZoom(zoom.current.scale > 1 ? NO_ZOOM
            : zoomAround(NO_ZOOM, DOUBLE_TAP_ZOOM, { x: locationX - width / 2, y: locationY - height / 2 }, width, height), true);
          return;
        }
        lastTap = now;
        tap = setTimeout(() => { tap = null; callbacks.current.onTap?.(); }, DOUBLE_TAP_MS);
      },
    });
    return { apply: applyZoom, responder: { handlers: pan.panHandlers, dispose: () => { if (tap) clearTimeout(tap); } } };
  }, [transform]);

  useEffect(() => { apply(NO_ZOOM); }, [apply, resetKey]);
  useEffect(() => responder.dispose, [responder]);

  return (
    <View ref={box} style={styles.box} {...responder.handlers} onLayout={() => {
      box.current?.measureInWindow((pageX, pageY, width, height) => {
        size.current = { pageX, pageY, width, height };
        apply(clampZoom(zoom.current, width, height));
      });
    }}>
      <Animated.View pointerEvents="none" style={[styles.content, {
        transform: [{ translateX: transform.x }, { translateY: transform.y }, { scale: transform.scale }],
      }]}>
        {children}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flex: 1, overflow: 'hidden' },
  content: { flex: 1 },
});
