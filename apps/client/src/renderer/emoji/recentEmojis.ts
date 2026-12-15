import { RecentEmojis } from '@monky/client-core';
import { accountStorage } from '../utils/accountStorage';

/** The desktop's recent emojis, kept per account. */
export const recentEmojis = new RecentEmojis(() => (typeof localStorage === 'undefined' ? undefined : accountStorage));
