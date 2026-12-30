/**
 * Whether the room can see this phone's camera. iOS stops every camera while
 * the app is in the background or the phone is locked, and resumes it by itself
 * when the app returns. Android keeps it: the call's service holds the camera.
 */
export function isCameraSeen(on: boolean, os: string, appState: string | null | undefined): boolean {
  return on && !(os === 'ios' && appState === 'background');
}

/** Whether the phone has to let go of the camera now: the person wants it only with Monky on screen. */
export function leavesCamera(inBackground: boolean, os: string, appState: string | null | undefined): boolean {
  return os === 'android' && !inBackground && appState === 'background';
}
