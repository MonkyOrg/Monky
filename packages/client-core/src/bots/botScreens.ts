import { BOT_SCREEN_PLATFORMS, botScreenPlatformSupport, type BotScreen, type BotScreenPlatform } from '@monky/shared';
import { coreText } from '../i18n/text';

/** Why `platform` cannot open the miniapp, or null when it can: the developer declared the others only. */
export function botScreenPlatformReason(screen: BotScreen, platform: BotScreenPlatform): string | null {
  if (screen.kind === 'browser' || botScreenPlatformSupport(screen, platform) !== 'unsupported') return null;
  // At most two names: `platform` is not among the three.
  const [first, second] = BOT_SCREEN_PLATFORMS.filter((item) => screen.platforms?.includes(item))
    .map((item) => coreText(`botScreen.platform.${item}`));
  return coreText('botScreen.platformOnly', {
    platforms: second ? coreText('botScreen.platformPair', { first, second }) : first,
  });
}
