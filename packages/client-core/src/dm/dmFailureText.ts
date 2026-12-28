import type { DmFailure } from '@monky/shared';
import { formatBytes } from '../chat/attachments';
import { coreText } from '../i18n/text';

/** Turns a DM engine failure into a sentence in the app language; `nickname` is the friend of the conversation. */
export function dmFailureMessage(failure: DmFailure, nickname: string): string {
  const details = failure.details ?? {};
  switch (failure.code) {
    case 'file-too-large': {
      const limit = typeof details.limit === 'number' ? details.limit : 0;
      const name = typeof details.name === 'string' ? details.name : '';
      const who = typeof details.nickname === 'string' && details.nickname ? details.nickname : nickname;
      return coreText('dm.errorFileTooLarge', { nickname: who, size: formatBytes(limit), name });
    }
    case 'too-many-files':
      return coreText('dm.errorTooManyFiles', { count: typeof details.limit === 'number' ? details.limit : 10 });
    case 'message-too-long':
      return coreText('dm.errorMessageTooLong', { count: typeof details.limit === 'number' ? details.limit : 4000 });
    case 'not-friend':
      return coreText('dm.errorNotFriend');
    case 'blocked':
      return coreText('dm.errorBlocked');
    case 'empty-message':
      return coreText('dm.errorEmpty');
    case 'not-found':
      return coreText('dm.errorNotFound');
    default:
      return coreText('dm.errorGeneric');
  }
}
