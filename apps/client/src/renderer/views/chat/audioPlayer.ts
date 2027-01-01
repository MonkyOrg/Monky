import { t } from '../../i18n';
import { formatBytes } from '../../utils/attachment';
import { html, type SafeHtml } from '../../utils/html';

/** An audio file inside a message, in channels and direct messages; `initializeCustomMediaPlayers` adds its controls. */
export function renderAudioPlayer({ name, sizeBytes, source, download, attributes }: {
  name: string;
  sizeBytes: number;
  /** Attributes of the `<audio>`: its address, or what loads it later. */
  source: SafeHtml;
  /** Attributes the download button is found by. */
  download: SafeHtml;
  attributes?: SafeHtml;
}): string {
  return html`
    <div class="chat-audio-player" ${attributes}>
      <audio class="chat-attachment-audio" preload="metadata" ${source}></audio>
      <div class="chat-audio-meta">
        <span class="material-symbols-outlined md-24 chat-audio-icon" aria-hidden="true">audio_file</span>
        <span class="chat-audio-copy">
          <strong title="${name}">${name}</strong>
          <small>${formatBytes(sizeBytes)}</small>
        </span>
        <button type="button" class="chat-audio-download chat-attachment-download" ${download}
          title="${t('common.download')}" aria-label="${t('common.download')} ${name}">
          <span class="material-symbols-outlined md-20" aria-hidden="true">download</span>
        </button>
      </div>
    </div>
  `.toString();
}
