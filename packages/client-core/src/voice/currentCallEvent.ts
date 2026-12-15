export interface CallEventContext {
  /** Server the event arrived from, and the voice channel it names. */
  origin: string | null;
  channelId: string;
  /** The call this device is in now. */
  voiceSessionKey: string | null;
  currentVoiceChannelId: string | null;
}

/**
 * Whether a server event about a call is about the call this device is in
 * now: from the server hosting it, naming its channel. One that crossed a
 * channel switch, or came from another server, is dropped.
 */
export function isAboutCurrentCall(context: CallEventContext): boolean {
  return context.origin !== null && context.origin === context.voiceSessionKey &&
    context.channelId === context.currentVoiceChannelId;
}
