import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Animated, PanResponder, type ScrollView } from 'react-native';
import { serverAddressKey, type RailItem, type RailNode } from '@monky/client-core';
import { haptic } from '../../app/haptics';
import { monky } from '../../app/monky';
import { applyRailDrop, railDropAt, type RailDrop, type RailSlot } from '../../app/railDrop';
import { measureAnchor, type AnchorRect, type ViewHandle } from '../Menu';

/** How far the finger goes, after holding an item, before it is being dragged instead of opening its menu. */
const DRAG_START = 6;
/** Distance from the rail's ends where it scrolls by itself during a drag, and how much each step scrolls. */
const SCROLL_EDGE = 48;
const SCROLL_STEP = 6;

const itemKey = (item: RailItem): string => 'folderId' in item ? item.folderId : serverAddressKey(item.server);

type RailPlace = Omit<RailSlot, 'top' | 'height'>;

/** What a rail item needs to be held: its handlers, and how it looks during a drag. */
export interface RailHold {
  register: (view: ViewHandle | null) => void;
  onLongPress: () => void;
  onPressOut: () => void;
  dragged: boolean;
  /** Letting go now would join the dragged item to this one. */
  target: boolean;
}

/**
 * Holding an item of the rail picks it up: letting go in place opens its menu, and moving drags it.
 * Every move is also in that menu, for whoever does not drag.
 */
export function useRailDrag({ locked, onMenu, bottomInset }: {
  /** A server is being joined: menus still open, but nothing moves. */
  locked: boolean;
  onMenu: (item: RailItem, anchor: AnchorRect) => void;
  /** The end of the rail that something else covers: scrolling by itself starts above it. */
  bottomInset: number;
}) {
  const [held, setHeld] = useState<RailItem | null>(null);
  const [dragging, setDragging] = useState(false);
  const [drop, setDrop] = useState<RailDrop | null>(null);
  const container = useRef<ViewHandle>(null);
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const position = useRef(new Animated.Value(0)).current;
  const views = useRef(new Map<string, RailPlace & { view: ViewHandle }>()).current;
  const latest = useRef({ locked, onMenu, bottomInset });
  latest.current = { locked, onMenu, bottomInset };

  const drag = useMemo(() => {
    let item: RailItem | null = null;
    let moving = false;
    let layout: readonly RailNode[] = [];
    let slots: RailSlot[] = [];
    let railTop = 0;
    let railHeight = 0;
    let scrollY = 0;
    let contentHeight = 0;
    let fingerY = 0;
    let current: RailDrop | null = null;
    let scrolling: ReturnType<typeof setInterval> | null = null;

    const update = () => {
      if (!item) return;
      const next = railDropAt(layout, slots, item, fingerY - railTop + scrollY);
      if (JSON.stringify(next) === JSON.stringify(current)) return;
      if (next) haptic('selection');
      current = next;
      setDrop(next);
    };
    const autoScroll = () => {
      const y = fingerY - railTop;
      const step = y < SCROLL_EDGE ? -SCROLL_STEP : y > railHeight - latest.current.bottomInset - SCROLL_EDGE ? SCROLL_STEP : 0;
      const next = Math.max(0, Math.min(contentHeight - railHeight, scrollY + step));
      if (!step || next === scrollY) return;
      scrollY = next;
      scroller.current?.scrollTo({ y: next, animated: false });
      update();
    };
    const end = () => {
      if (scrolling) clearInterval(scrolling);
      scrolling = null;
      item = null;
      moving = false;
      current = null;
      slots = [];
      setHeld(null);
      setDragging(false);
      setDrop(null);
    };
    const pick = (picked: RailItem) => {
      end();
      item = picked;
      setHeld(picked);
      haptic('impact');
      if (latest.current.locked) return;
      layout = monky.rail.layout;
      container.current?.measure((_x, _y, _width, height, _pageX, pageY) => {
        if (item !== picked) return;
        railTop = pageY;
        railHeight = height;
        for (const { view, ...place } of views.values()) {
          view.measure((_vx, _vy, _vw, slotHeight, _vPageX, slotY) => {
            if (item !== picked) return;
            slots = [...slots, { ...place, top: slotY - pageY + scrollY, height: slotHeight }].sort((a, b) => a.top - b.top);
          });
        }
      });
    };
    const responder = PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_event, gesture) => {
        if (!item || latest.current.locked || Math.hypot(gesture.dx, gesture.dy) < DRAG_START) return false;
        // Known before the pressed item loses the touch, so its release does not open the menu.
        moving = true;
        return true;
      },
      onPanResponderGrant: (_event, gesture) => {
        fingerY = gesture.moveY;
        position.setValue(fingerY - railTop);
        setDragging(true);
        scrolling = setInterval(autoScroll, 16);
      },
      onPanResponderMove: (_event, gesture) => {
        fingerY = gesture.moveY;
        position.setValue(fingerY - railTop);
        update();
      },
      onPanResponderTerminationRequest: () => false,
      onPanResponderRelease: () => {
        const dropped = item;
        const chosen = current;
        const unchanged = monky.rail.layout === layout;
        end();
        // The rail changed underneath (a server was added or removed): the places measured are no longer these.
        if (dropped && chosen && unchanged) monky.rail.update(before => applyRailDrop(before, dropped, chosen));
      },
      onPanResponderTerminate: end,
    });
    return {
      panHandlers: responder.panHandlers,
      pick,
      release: () => {
        if (!item || moving) return;
        const released = item;
        const view = views.get(itemKey(released))?.view;
        end();
        measureAnchor(view, anchor => latest.current.onMenu(released, anchor));
      },
      onScroll: (y: number) => { if (!moving) scrollY = y; },
      onContentHeight: (height: number) => { contentHeight = height; },
      dispose: () => { if (scrolling) clearInterval(scrolling); },
    };
  }, [position, views]);
  useEffect(() => drag.dispose, [drag]);

  const hold = (place: RailPlace): RailHold => {
    const key = itemKey(place.item);
    return {
      register: view => {
        if (view) views.set(key, { ...place, view });
        else views.delete(key);
      },
      onLongPress: () => drag.pick(place.item),
      onPressOut: drag.release,
      dragged: dragging && !!held && itemKey(held) === key,
      target: drop?.kind === 'group' ? serverAddressKey(drop.server) === key : drop?.kind === 'join' && drop.folderId === key,
    };
  };

  return {
    container, scroller, position, hold,
    /** The item under the finger, once it moves. */
    dragged: dragging ? held : null,
    /** Where the item would land between two others. */
    line: drop?.kind === 'place' ? drop.line : null,
    /** The page stops scrolling by touch while an item is held, or it would take the drag for itself. */
    scrollEnabled: !held,
    panHandlers: drag.panHandlers,
    onScroll: drag.onScroll,
    onContentHeight: drag.onContentHeight,
  };
}