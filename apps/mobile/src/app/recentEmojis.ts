import { RecentEmojis } from '@monky/client-core';
import { keyValueStorage } from '../platform/storage';

/** The emojis this person picked last, shared by the composer and the reaction picker. */
export const recentEmojis = new RecentEmojis(() => keyValueStorage);
