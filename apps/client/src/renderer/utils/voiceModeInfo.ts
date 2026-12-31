import { CapacityEstimator, type HostSpecs, type VoiceMode } from '@monky/shared';
import { t } from '../i18n';
import { announce } from './a11y';
import { isDisclosureOpen, renderDisclosureCard, setDisclosureOpen } from './disclosure';
import { renderChoiceCards } from './formControls';
import { html, type SafeHtml } from './html';
import { setSurfaceVisible } from './surfaceVisibility';

/** The P2P or SFU choice: the same cards when a server is created and in its settings. */
export function renderVoiceModeCards(id: string, selected: VoiceMode): SafeHtml {
  return renderChoiceCards({
    id, label: t('serverSettings.voiceModeLabel'), attribute: 'data-mode', selected,
    choices: [
      { value: 'sfu', icon: 'hub', title: t('serverSettings.voiceModeSfuTitle'), description: t('serverSettings.voiceModeSfuDesc') },
      { value: 'p2p', icon: 'wifi_tethering', title: t('serverSettings.voiceModeP2pTitle'), description: t('serverSettings.voiceModeP2pDesc') },
    ],
  });
}

export function renderWhatPassesWhereTableHtml(): string {
  return `
    <details style="font-size: var(--font-option-hint); color: var(--text-muted); cursor: pointer; margin-top: 10px;">
      <summary style="font-weight: 600; color: var(--text-secondary); margin-bottom: 8px;">
        ${t('serverSettings.whatPassesWhereTitle')}
      </summary>
      <div style="overflow-x: auto; background: var(--bg-tertiary); border-radius: var(--radius-sm); border: 1px solid var(--border-color); padding: 6px;">
        <table style="width: 100%; border-collapse: collapse; font-size: var(--font-option-hint); text-align: left;">
          <thead>
            <tr style="border-bottom: 1px solid var(--border-color); color: var(--text-primary);">
              <th style="padding: 6px 8px; font-weight: 600;">${t('voiceMode.tableDataCol')}</th>
              <th style="padding: 6px 8px; font-weight: 600;">${t('voiceMode.tableP2pCol')}</th>
              <th style="padding: 6px 8px; font-weight: 600;">${t('voiceMode.tableSfuCol')}</th>
            </tr>
          </thead>
          <tbody>
            <tr style="border-bottom: 1px solid rgba(255, 255, 255, 0.05);">
              <td style="padding: 6px 8px; font-weight: 500; color: var(--text-secondary);">🎤 ${t('voiceMode.rowAudio')}</td>
              <td style="padding: 6px 8px; color: var(--text-muted);">${t('voiceMode.directPeers')}</td>
              <td style="padding: 6px 8px; color: var(--accent-primary); font-weight: 500;">${t('voiceMode.viaServer')}</td>
            </tr>
            <tr style="border-bottom: 1px solid rgba(255, 255, 255, 0.05);">
              <td style="padding: 6px 8px; font-weight: 500; color: var(--text-secondary);">📹 ${t('voiceMode.rowVideo')}</td>
              <td style="padding: 6px 8px; color: var(--text-muted);">${t('voiceMode.directPeers')}</td>
              <td style="padding: 6px 8px; color: var(--accent-primary); font-weight: 500;">${t('voiceMode.viaServer')}</td>
            </tr>
            <tr style="border-bottom: 1px solid rgba(255, 255, 255, 0.05);">
              <td style="padding: 6px 8px; font-weight: 500; color: var(--text-secondary);">🖥️ ${t('voiceMode.rowScreen')}</td>
              <td style="padding: 6px 8px; color: var(--text-muted);">${t('voiceMode.directPeers')}</td>
              <td style="padding: 6px 8px; color: var(--accent-primary); font-weight: 500;">${t('voiceMode.viaServer')}</td>
            </tr>
            <tr style="border-bottom: 1px solid rgba(255, 255, 255, 0.05);">
              <td style="padding: 6px 8px; font-weight: 500; color: var(--text-secondary);">💬 ${t('voiceMode.rowChat')}</td>
              <td style="padding: 6px 8px; color: var(--text-muted);">${t('voiceMode.viaServer')}</td>
              <td style="padding: 6px 8px; color: var(--text-muted);">${t('voiceMode.viaServer')}</td>
            </tr>
            <tr style="border-bottom: 1px solid rgba(255, 255, 255, 0.05);">
              <td style="padding: 6px 8px; font-weight: 500; color: var(--text-secondary);">📎 ${t('voiceMode.rowAttachments')}</td>
              <td style="padding: 6px 8px; color: var(--text-muted);">${t('voiceMode.storedServer')}</td>
              <td style="padding: 6px 8px; color: var(--text-muted);">${t('voiceMode.storedServer')}</td>
            </tr>
            <tr style="border-bottom: 1px solid rgba(255, 255, 255, 0.05);">
              <td style="padding: 6px 8px; font-weight: 500; color: var(--text-secondary);">🔗 ${t('voiceMode.rowSignaling')}</td>
              <td style="padding: 6px 8px; color: var(--text-muted);">${t('voiceMode.viaServer')}</td>
              <td style="padding: 6px 8px; color: var(--text-muted);">${t('voiceMode.viaServer')}</td>
            </tr>
            <tr style="border-bottom: 1px solid rgba(255, 255, 255, 0.05);">
              <td style="padding: 6px 8px; font-weight: 500; color: var(--text-secondary);">👤 ${t('voiceMode.rowProfiles')}</td>
              <td style="padding: 6px 8px; color: var(--text-muted);">${t('voiceMode.storedServer')}</td>
              <td style="padding: 6px 8px; color: var(--text-muted);">${t('voiceMode.storedServer')}</td>
            </tr>
            <tr style="border-bottom: 1px solid rgba(255, 255, 255, 0.05);">
              <td style="padding: 6px 8px; font-weight: 500; color: var(--text-secondary);">⚙️ ${t('voiceMode.rowConfig')}</td>
              <td style="padding: 6px 8px; color: var(--text-muted);">${t('voiceMode.storedServer')}</td>
              <td style="padding: 6px 8px; color: var(--text-muted);">${t('voiceMode.storedServer')}</td>
            </tr>
            <tr>
              <td style="padding: 6px 8px; font-weight: 500; color: var(--text-secondary);">🟢 ${t('voiceMode.rowPresence')}</td>
              <td style="padding: 6px 8px; color: var(--text-muted);">${t('voiceMode.viaServer')}</td>
              <td style="padding: 6px 8px; color: var(--text-muted);">${t('voiceMode.viaServer')}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
  `;
}

/** Upload speeds offered as answers, in Mbps. */
const UPLOAD_CHOICES = [10, 50, 100, 300, 500, 1000] as const;

/**
 * "How many people can it hold?": one question about the host's upload, then
 * the answer in plain words. Only the SFU sends everyone's media through the
 * host, so the whole block is hidden while the mode is P2P.
 */
export function renderCapacityEstimatorHtml(prefix: string, mode: VoiceMode): SafeHtml {
  const id = `${prefix}-capacity`;
  return html`<div id="${id}" class="capacity-estimator"${mode === 'sfu' ? null : html` hidden`}>
    ${renderDisclosureCard({
      id: `${id}-toggle`, controls: `${id}-panel`, icon: 'groups',
      title: t('capacity.title'), description: t('capacity.description'),
    })}
    <div id="${id}-panel" class="capacity-panel" role="group" aria-labelledby="${id}-toggle" hidden>
      <div class="channel-privacy-info">
        <span id="${id}-question" class="channel-privacy-title">${t('capacity.question')}</span>
        <span id="${id}-hint" class="channel-privacy-desc">${t('capacity.questionHint')}</span>
      </div>
      <select id="${id}-upload" class="input-field" aria-labelledby="${id}-question" aria-describedby="${id}-hint">
        <option value="" disabled hidden selected>${t('capacity.choose')}</option>
        ${UPLOAD_CHOICES.map(mbps => html`<option value="${mbps}">${mbps >= 1000 ? `${mbps / 1000} Gbps` : `${mbps} Mbps`}</option>`)}
      </select>
      <div id="${id}-result" class="capacity-result" hidden></div>
    </div>
  </div>`;
}

/** Shows the estimator only for the mode it describes. */
export function setCapacityEstimatorMode(root: ParentNode, prefix: string, mode: VoiceMode): void {
  const estimator = root.querySelector<HTMLElement>(`#${prefix}-capacity`);
  if (estimator) setSurfaceVisible(estimator, mode === 'sfu');
}

/**
 * @param hostSpecs CPU and RAM reported by the server that will run the SFU.
 *   Falls back to `navigator` only when the server did not send them, which
 *   describes the local machine and is therefore right just while hosting
 *   locally, and even then RAM is capped at 8 GB by the Device Memory
 *   spec, so the reading is flagged as approximate (#515).
 */
export function attachCapacityEstimatorEvents(root: ParentNode, prefix: string, hostSpecs?: HostSpecs | null): () => void {
  const id = `${prefix}-capacity`;
  const toggle = root.querySelector<HTMLElement>(`#${id}-toggle`);
  const panel = root.querySelector<HTMLElement>(`#${id}-panel`);
  const upload = root.querySelector<HTMLSelectElement>(`#${id}-upload`);
  const result = root.querySelector<HTMLElement>(`#${id}-result`);
  if (!toggle || !panel || !upload || !result) return () => {};

  const local: Navigator & { deviceMemory?: number } = navigator;
  const cores = hostSpecs?.cpuCores ?? (local.hardwareConcurrency || 4);
  const ramGb = hostSpecs?.ramTotalGb ?? (local.deviceMemory || 8);
  const events = new AbortController();

  toggle.addEventListener('click', () => setDisclosureOpen(toggle, panel, !isDisclosureOpen(toggle)), { signal: events.signal });
  upload.addEventListener('change', () => {
    const estimate = CapacityEstimator.estimate(Number(upload.value), cores, ramGb);
    const headline = t('capacity.recommended', { count: String(estimate.recommendedMaxUsers) });
    const voice = t('capacity.upTo', { count: String(estimate.maxAudioParticipants) });
    const screen = t('capacity.upTo', { count: String(estimate.maxScreenShareParticipants) });
    result.innerHTML = html`<strong class="capacity-headline">${headline}</strong>
      <div class="capacity-line">
        <span class="material-symbols-outlined md-18" aria-hidden="true">call</span>
        <span>${t('capacity.voiceOnly')}</span><strong>${voice}</strong>
      </div>
      <div class="capacity-line">
        <span class="material-symbols-outlined md-18" aria-hidden="true">screen_share</span>
        <span>${t('capacity.withScreen')}</span><strong>${screen}</strong>
      </div>
      <span class="channel-privacy-desc">${t(hostSpecs ? 'capacity.sourceServer' : 'capacity.sourceLocal', {
        cores: String(cores), ram: String(ramGb),
      })}</span>`.toString();
    setSurfaceVisible(result, true);
    announce(`${headline}. ${t('capacity.voiceOnly')}: ${voice}. ${t('capacity.withScreen')}: ${screen}.`);
  }, { signal: events.signal });

  return () => events.abort();
}
