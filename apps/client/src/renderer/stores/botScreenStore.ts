import { BotScreenList } from '@monky/client-core';
import type { BotScreenRemoved } from '@monky/shared';
import { appEvents, type AppEventBus } from '../core/EventBus';
import { createActiveProxy } from '../core/activeProxy';
import { emitOutsideRouting } from '../core/sessionRouting';
import { voiceStore } from './voiceStore';

export interface VoiceBotScreensUpdated {
  key: string;
  channelId: string | null;
  removed?: BotScreenRemoved;
}

export class BotScreenStore extends BotScreenList {
  public bus: AppEventBus = appEvents;
  public loadFailed = false;

  constructor(public readonly sessionKey: string | null = null) { super(); }

  override clear(): void {
    const failed = this.loadFailed;
    this.loadFailed = false;
    const version = this.version;
    super.clear();
    if (failed && version === this.version) this.bump(null);
  }

  setLoadFailed(failed: boolean): void {
    if (failed === this.loadFailed) return;
    this.loadFailed = failed;
    this.bump(null);
  }

  protected override changed(channelId: string | null, removed?: BotScreenRemoved): void {
    this.bus.emit('bot.screens_updated', { channelId });
    if (this.sessionKey && this.sessionKey === voiceStore.voiceSessionKey) {
      const update: VoiceBotScreensUpdated = {
        key: this.sessionKey, channelId, ...(removed ? { removed } : {}),
      };
      emitOutsideRouting(() => appEvents.emit('voice.bot_screens_updated', update));
    }
  }
}

let active = new BotScreenStore();
export const botScreenStore = createActiveProxy(() => active);
export const getActiveBotScreenStore = (): BotScreenStore => active;
export const setActiveBotScreenStore = (store: BotScreenStore): void => { active = store; };
