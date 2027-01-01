import { useCallback, useEffect, useMemo, useState } from 'react';
import { abortError } from '@monky/client-core';
import { cameraEffectEvents, followCameraEffects } from '../cameraEffects';
import { monky } from '../monky';
import { preferences } from '../preferences';
import { useBus } from '../useBus';
import { releaseTrack } from '../../platform/media';
import { openCamera } from './openCamera';

export interface CameraPreview {
  /** What the camera sends right now, effects included. */
  stream: MediaStream | null;
  /** Why there is nothing to show; choosing something else, or `retry`, tries again. */
  error: unknown;
  retry: () => void;
}

/**
 * The camera as others would see it, while `wanted`. In a call that already films it is the call's own camera,
 * never opened twice; otherwise it is opened only for this and let go as soon as it is not seen.
 */
export function useCameraPreview(wanted: boolean): CameraPreview {
  useBus(monky.bus, ['call.changed']);
  const { call } = monky;
  const shared = call?.camera ?? null;
  const opens = wanted && !shared && !call?.cameraOpening;
  const facing = call?.facing ?? 'user';
  const { quality } = preferences().voice;
  const [own, setOwn] = useState<{ track: MediaStreamTrack | null; error: unknown }>({ track: null, error: null });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(count => count + 1), []);

  useEffect(() => {
    if (!opens) return;
    let left = false;
    let failed = false;
    let track: MediaStreamTrack | null = null;
    let unfollow: (() => void) | null = null;
    const close = () => {
      unfollow?.();
      if (track) releaseTrack(track);
      unfollow = track = null;
    };
    const fail = (error: unknown) => {
      if (left) return;
      close();
      failed = true;
      setOwn({ track: null, error });
    };
    openCamera(facing, quality, () => {
      if (left) throw abortError('The preview was closed');
    }).then(opened => {
      if (left) {
        releaseTrack(opened);
        return;
      }
      track = opened;
      unfollow = followCameraEffects(opened, fail);
      setOwn({ track: opened, error: null });
    }).catch(fail);
    const offChanged = cameraEffectEvents.on('changed', () => { if (failed) retry(); });
    return () => {
      left = true;
      offChanged();
      close();
      setOwn({ track: null, error: null });
    };
  }, [opens, facing, quality, attempt, retry]);

  const track = wanted ? shared ?? own.track : null;
  const stream = useMemo(() => track ? new MediaStream([track]) : null, [track]);
  return { stream, error: opens ? own.error : null, retry };
}
