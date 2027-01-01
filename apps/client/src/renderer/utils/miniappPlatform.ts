import type { BotScreenPlatform } from '@monky/shared';
import { platformSupports } from '../platform/capabilities';

/** Which of the platforms a miniapp may declare this renderer is: its own window, or a browser tab. */
export const MINIAPP_PLATFORM: BotScreenPlatform = platformSupports('windowControls') ? 'desktop' : 'web';
