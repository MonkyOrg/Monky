import { useEffect, useEffectEvent, useRef, useState, type ComponentProps, type ComponentRef } from 'react';
import { AppState, Platform } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { RTCView, startIOSPIP } from 'react-native-webrtc';
import MonkyCall, { type FloatingSupport } from '../../../modules/monky-call';
import type { TranslationKey } from '../../i18n';
import { preferences } from '../preferences';

type VideoProps = Pick<ComponentProps<typeof RTCView>, 'iosPIP' | 'onDimensionsChange'>;

/** Why this phone doesn't float a screen; null when it does. */
export const FLOATING_BLOCKED: Record<FloatingSupport, TranslationKey | null> = {
  ready: null, unsupported: 'floating.unsupported', blocked: 'floating.blocked',
};

/** Whether this phone floats a screen, read again on the way back from the system's settings. */
export function useFloatingSupport(): FloatingSupport {
  const [support, setSupport] = useState(() => MonkyCall.floatingSupport());
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') setSupport(MonkyCall.floatingSupport());
    });
    return () => subscription.remove();
  }, []);
  return support;
}

/**
 * The watched screen in the system's floating window (picture-in-picture). Android floats the whole app and a
 * native view draws only the video over it (FloatingScreen.kt), so it follows the stream shown here; iOS
 * floats the video view itself, through react-native-webrtc.
 */
export function useFloatingScreen({ url, watching, video, microphone }: {
  /** The stream on display; null while it connects, when a window already floating waits for it. */
  url: string | null;
  watching: boolean;
  /** The screen's announced size, until the video tells its own. */
  video?: { width: number; height: number };
  /** The microphone button of Android's window. */
  microphone: { muted: boolean; label: string; toggle(): void };
}) {
  const support = useFloatingSupport();
  const focused = useIsFocused();
  const view = useRef<ComponentRef<typeof RTCView>>(null);
  const [measured, setMeasured] = useState<{ width: number; height: number } | null>(null);
  const width = measured?.width ?? video?.width ?? 16;
  const height = measured?.height ?? video?.height ?? 9;
  const ready = support === 'ready';
  const automatic = ready && preferences().screenAutoPip;
  const shown = focused && watching;
  const { muted, label } = microphone;
  const toggle = useEffectEvent(() => microphone.toggle());

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    if (!shown) void MonkyCall.setFloatingScreen(null);
    else if (url) void MonkyCall.setFloatingScreen({ stream: url, width, height, automatic, muted, microphone: label });
  }, [shown, url, width, height, automatic, muted, label]);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const subscription = MonkyCall.addListener('onFloatingMicrophone', () => toggle());
    return () => {
      subscription.remove();
      void MonkyCall.setFloatingScreen(null);
    };
  }, []);

  const videoProps: VideoProps = {
    onDimensionsChange: ({ nativeEvent }) => {
      if (nativeEvent.width > 0 && nativeEvent.height > 0) setMeasured({ width: nativeEvent.width, height: nativeEvent.height });
    },
    iosPIP: { enabled: ready && focused, startAutomatically: automatic, stopAutomatically: true, preferredSize: { width, height } },
  };
  return {
    support,
    view,
    videoProps,
    /** Floats it now; false when the system refused. */
    float: async (): Promise<boolean> => {
      if (Platform.OS === 'android') return MonkyCall.floatScreen();
      startIOSPIP(view);
      return true;
    },
  };
}
