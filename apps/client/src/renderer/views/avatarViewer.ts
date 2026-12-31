import { avatarFileExtension, getAvatarUrl } from '../utils/avatar';
import { downloadLightboxFile, lightboxModal } from './LightboxModal';

/** Opens a single picture large, such as a server's photo or banner. `url` must already be absolute. */
export function openPictureViewer(url: string, name: string): void {
  lightboxModal.open([{
    kind: 'image',
    url,
    // The file name is also the caption, so there is no sender line to repeat it.
    fileName: `${name}.${avatarFileExtension(url)}`,
    senderName: '',
    timestamp: '',
  }], 0, downloadLightboxFile);
}

/** Opens someone's profile picture in the image viewer, from the member menu or the chat. */
export function openAvatarViewer(avatarUrl: string, name: string): void {
  openPictureViewer(getAvatarUrl(avatarUrl), name);
}
