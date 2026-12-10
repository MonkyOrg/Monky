import { avatarFileExtension, getAvatarUrl } from '../utils/avatar';
import { downloadLightboxFile, lightboxModal } from './LightboxModal';

/** Opens someone's profile picture in the image viewer, from the member menu or the chat. */
export function openAvatarViewer(avatarUrl: string, name: string): void {
  lightboxModal.open(
    [{
      kind: 'image',
      url: getAvatarUrl(avatarUrl),
      fileName: `${name}.${avatarFileExtension(avatarUrl)}`,
      // O nome já aparece na legenda pelo nome do arquivo; repetir aqui só
      // duplicaria a informação na barra do visualizador.
      senderName: '',
      timestamp: '',
      // `source` só é lido no ramo de vídeo, para herdar o tempo e o volume
      // do player embutido; uma imagem não tem o que herdar.
      source: document.body,
    }],
    0,
    downloadLightboxFile
  );
}
