/**
 * The call's hold on the Android headless task "MonkyCallKeepAlive": while it
 * is pending, React Native keeps the JavaScript timers running in the
 * background. The native call module starts the task; it ends with the call.
 */
let release: (() => void) | null = null;
let held: Promise<void> | null = null;

export function holdCallKeepAlive(): void {
  held ??= new Promise(resolve => { release = resolve; });
}

export function releaseCallKeepAlive(): void {
  release?.();
  release = null;
  held = null;
}

/** The task itself: it lasts as long as the call. */
export function callKeepAliveTask(): Promise<void> {
  return held ?? Promise.resolve();
}