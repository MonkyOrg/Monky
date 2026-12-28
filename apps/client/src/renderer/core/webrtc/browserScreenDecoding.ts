import type { ScreenDecodingProbe } from '@monky/client-core';

/** The browser's own answer on whether it decodes a screen in real time (WebRTC decoding info). */
export const browserDecodesScreen: ScreenDecodingProbe = async query => {
  if (!navigator.mediaCapabilities?.decodingInfo) return false;
  return (await navigator.mediaCapabilities.decodingInfo(query)).supported;
};
