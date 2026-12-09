import { settingsStore } from '../../../stores/settingsStore';
import { t, tTouch } from '../../../i18n';
import { escapeHtml } from '../../../utils/html';
import { setSurfaceVisible } from '../../../utils/surfaceVisibility';
import { bindPttIndicators, renderPttIndicator } from '../../PttIndicator';
import { bindMicrophoneLevelMeter } from '../../../core/MicrophoneLevelMeter';
import { audioDeviceError, populateAudioDeviceSelect, selectAudioDevice, selectedAudioDevice } from '../../../core/AudioDeviceService';
import { recoverSavedMediaDevices } from '../../../core/mediaDeviceRecovery';
import { MicrophoneTest } from '../../../core/MicrophoneTest';
import { NoiseSuppressionControl } from '../NoiseSuppressionControl';
import { AudioOutputControls } from '../AudioOutputControls';
import { CameraEffectsControl } from '../CameraEffectsControl';
import { populateCameraDeviceSelect } from '../CameraDeviceSelection';
import { appEvents } from '../../../core/EventBus';
import { renderLoadingSkeleton } from '../../../utils/loadingSkeleton';
import { reportError } from '../../../utils/feedback';
import { lockedAttributes, lockedBadge } from '../../../utils/desktopOnly';
import { bindMasterVolumeControls, renderMasterVolumeControl } from '../../MasterVolumeControl';
import { audioProcessor } from '../../../core/AudioProcessor';
import { renderSwitch } from '../../../utils/formControls';
import { renderSettingsCard, renderSettingsSection } from '../settingsLayout';

export class VoiceVideoTab {
  private unbindVadMeter: (() => void) | null = null;
  private unbindPttCapture: (() => void) | null = null;
  private unbindPttInput: (() => void) | null = null;
  private isRecordingPtt = false;
  private cancelPttRecording: (() => void) | null = null;
  private unbindInputMode: Array<() => void> = [];
  private microphoneTest: MicrophoneTest | null = null;
  private noiseSuppressionControl = new NoiseSuppressionControl();
  private audioOutputControls = new AudioOutputControls();
  private cameraEffectsControl = new CameraEffectsControl();
  private devicesRequest = 0;

  public renderHtml(): string {
    return `
      <!-- Device Header with Refresh Button -->
      <div data-settings-section="input-devices" data-settings-label="${escapeHtml(t('settings.devicesSection'))}" style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px;">
        <span class="settings-group-title">
          <span class="material-symbols-outlined md-16" aria-hidden="true">settings_input_component</span>${t('settings.devicesSection')}
        </span>
        <button id="btn-refresh-devices" class="btn btn-secondary" style="gap: 4px; font-size: 12px; padding: 6px 12px;" title="${t('settings.refreshDevicesTitle')}">
          <span class="material-symbols-outlined md-16" aria-hidden="true">refresh</span>
          ${t('settings.refreshDevices')}
        </button>
      </div>

      <!-- Audio Inputs -->
      <div class="form-group">
        <label style="display: flex; align-items: center; gap: 6px;">
          <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);">mic</span>
          ${t('settings.microphone')}
        </label>
        <div data-device-loading>${renderLoadingSkeleton('lines', 1)}</div>
        <div class="voice-video-device-control" data-device-control hidden><select id="select-mic">
          <option value="">${t('settings.loadingMics')}</option>
        </select></div>
        <div id="mic-device-status" class="audio-device-status" role="status"></div>
      </div>

      <div class="form-group">
        <div class="microphone-test-row">
          <button id="btn-microphone-test" type="button" class="btn btn-secondary microphone-test-button" aria-pressed="false" aria-controls="microphone-test-meter" aria-describedby="microphone-test-hint microphone-test-status">
            ${t('settings.microphoneTestStart')}
          </button>
          <div id="microphone-test-meter" class="vad-meter microphone-test-meter" role="meter" aria-label="${t('settings.vadMeterTitle')}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
            <div class="vad-meter-fill"></div>
          </div>
        </div>
        <div id="microphone-test-hint" class="audio-device-status">${t('settings.microphoneTestHint')}</div>
        <div id="microphone-test-status" class="audio-device-status" role="status"></div>
      </div>

      <div class="form-group" data-settings-section="input-volume" data-settings-label="${escapeHtml(t('settings.inputVolume'))}">
        ${renderMasterVolumeControl('input')}
      </div>

      <!-- Input Mode Selector (#186); push-to-talk needs the desktop (#858) -->
      <div data-settings-section="input-mode" data-settings-label="${escapeHtml(t('settings.inputMode'))}" class="form-group" style="margin-top: 14px;">
        <label style="display: flex; align-items: center; gap: 6px; margin-bottom: 6px;">
          <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);">keyboard_voice</span>
          ${t('settings.inputMode')}
        </label>
        <div class="input-mode-cards" role="group" aria-label="${t('settings.inputMode')}">
          <button type="button" class="voice-mode-card input-mode-card" id="mode-card-vad" aria-pressed="${settingsStore.inputMode === 'voice_activity'}">
            <span class="input-mode-card-title"><span class="material-symbols-outlined md-18" aria-hidden="true">graphic_eq</span>${t('settings.inputModeVad')}</span>
            <span class="input-mode-card-description">${t('settings.inputModeVadDesc')}</span>
          </button>
          <button type="button" class="voice-mode-card input-mode-card" id="mode-card-ptt" aria-pressed="${settingsStore.inputMode === 'push_to_talk'}"${lockedAttributes('globalShortcuts', 'pushToTalk')}>
            <span class="input-mode-card-title"><span class="material-symbols-outlined md-18" aria-hidden="true">keyboard</span>${t('settings.inputModePtt')}${lockedBadge('globalShortcuts')}</span>
            <span class="input-mode-card-description">${t('settings.inputModePttDesc')}</span>
          </button>
        </div>
      </div>

      ${renderSettingsSection({
        id: 'speech-detection', icon: 'record_voice_over', label: t('settings.speechDetectionSection'),
        content: renderSettingsCard({
          icon: 'record_voice_over', title: t('settings.speechDetection'), titleId: 'speech-detection-title',
          description: t('settings.speechDetectionDescription'),
          control: renderSwitch({ id: 'speech-detection', labelledBy: 'speech-detection-title', checked: settingsStore.speechDetectionEnabled }),
        }),
      })}
      <!-- VAD Sensitivity Container -->
      <div id="container-vad-settings" data-settings-section="sensitivity" data-settings-label="${escapeHtml(t('settings.vadLabel'))}" class="form-group" style="display: ${settingsStore.inputMode === 'voice_activity' ? 'block' : 'none'};">
        <label style="display: flex; align-items: center; gap: 6px;">
          <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);">tune</span>
          <span id="vad-label-text">${t(settingsStore.speechDetectionEnabled ? 'settings.speechDetectionMeterLabel' : 'settings.vadLabel')}</span>
        </label>
        <div id="vad-slider-row" style="display: ${settingsStore.speechDetectionEnabled ? 'none' : 'flex'}; align-items: center; gap: 12px;">
          <input id="slider-vad" class="sb-slider" type="range" min="0" max="160" aria-describedby="vad-hint" value="${settingsStore.vadSensitivity}" style="--slider-progress: ${(Math.min(160, Math.max(0, settingsStore.vadSensitivity)) / 160) * 100}%; flex: 1;">
        </div>
        <div id="vad-meter" class="vad-meter" title="${t('settings.vadMeterTitle')}">
          <div id="vad-meter-fill" class="vad-meter-fill"></div>
          <div id="vad-meter-threshold" class="vad-meter-threshold"></div>
        </div>
        <div id="vad-hint" style="font-size: 11px; color: var(--text-muted); margin-top: 2px;">${t('settings.vadHint')}</div>
      </div>

      <!-- PTT Configuration Container (#186) -->
      <div id="container-ptt-settings"${lockedAttributes('globalShortcuts', 'pushToTalk')} data-settings-section="push-to-talk" data-settings-label="${escapeHtml(t('settings.inputModePtt'))}" style="display: ${settingsStore.inputMode === 'push_to_talk' ? 'block' : 'none'}; margin-bottom: 14px;">
        ${renderPttIndicator()}
        <!-- Shortcut Key Card -->
        <div class="form-group" style="padding: 10px 12px; background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); margin-bottom: 10px;">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px;">
            <div>
              <label style="display: flex; align-items: center; gap: 6px; margin-bottom: 2px; font-weight: 600;">
                <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);">keyboard</span>
                ${t('settings.pttShortcut')}
              </label>
              <div id="ptt-key-desc" style="font-size: 11px; color: var(--text-muted);">
                ${t('settings.pttRecordShortcut')}
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 8px;">
              <span id="ptt-key-badge" style="font-family: var(--font-mono); font-size: 12px; font-weight: 700; background: var(--bg-active); padding: 4px 10px; border-radius: var(--radius-sm); border: 1px solid var(--border-color); color: var(--text-primary); min-width: 48px; text-align: center;">
                ${settingsStore.pttKey?.display || 'V'}
              </span>
              <button id="btn-record-ptt-key" class="btn btn-secondary" style="font-size: 11px; padding: 4px 10px; height: 28px;">
                ${t('settings.pttRecordShortcut')}
              </button>
            </div>
          </div>
        </div>

        <!-- Release Delay Slider -->
        <div class="form-group" style="margin-bottom: 10px;">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px;">
            <label style="display: flex; align-items: center; gap: 6px; margin-bottom: 0;">
              <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);">timer</span>
              ${t('settings.pttReleaseDelay')}
            </label>
            <span id="ptt-delay-value" style="font-size: 11px; font-weight: 700; color: var(--accent-primary);">
              ${settingsStore.pttReleaseDelay} ms
            </span>
          </div>
          <input id="slider-ptt-delay" class="sb-slider" type="range" min="0" max="2000" step="50" value="${settingsStore.pttReleaseDelay}" style="--slider-progress: ${(Math.min(2000, Math.max(0, settingsStore.pttReleaseDelay)) / 2000) * 100}%; width: 100%;">
          <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px;">
            ${t('settings.pttReleaseDelayDesc')}
          </div>
        </div>

        <!-- Sound Cue Toggle -->
        <div class="form-group" style="padding: 10px 12px; background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md);">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px;">
            <div>
              <label style="display: flex; align-items: center; gap: 6px; margin-bottom: 2px; cursor: pointer; font-weight: 600;" for="checkbox-ptt-sound">
                <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);">volume_up</span>
                ${t('settings.pttSoundCue')}
              </label>
              <div style="font-size: 11px; color: var(--text-muted);">
                ${t('settings.pttSoundCueDesc')}
              </div>
            </div>
            <label class="toggle-switch" aria-label="${t('settings.pttSoundCue')}">
              <input id="checkbox-ptt-sound" type="checkbox" role="switch" ${settingsStore.pttSoundCue ? 'checked' : ''}>
              <span class="toggle-slider"></span>
            </label>
          </div>
        </div>
      </div>

      ${this.noiseSuppressionControl.renderHtml()}

      <!-- Audio Outputs -->
      <div class="form-group" id="group-speaker" data-settings-section="output-device" data-settings-label="${escapeHtml(t('audioOutputs.general'))}">
        <label style="display: flex; align-items: center; gap: 6px;">
          <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);">headphones</span>
          ${t('audioOutputs.general')}
        </label>
        <div data-device-loading>${renderLoadingSkeleton('lines', 1)}</div>
        <div class="voice-video-device-control" data-device-control hidden><select id="select-speaker">
          <option value="">${t('settings.loadingOutputs')}</option>
        </select></div>
        <div id="speaker-device-status" class="audio-device-status" role="status"></div>
        <div style="margin-top: 12px;">${renderMasterVolumeControl('output')}</div>
      </div>
      ${this.audioOutputControls.renderHtml()}

      <!-- Camera Inputs -->
      <div class="form-group" id="group-camera" data-settings-section="camera" data-settings-label="${escapeHtml(t('settings.camera'))}" style="border-top: 1px solid var(--border-color); padding-top: 14px; margin-top: 14px;">
        <label style="display: flex; align-items: center; gap: 6px;">
          <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);">videocam</span>
          ${t('settings.camera')}
        </label>
        <div data-device-loading>${renderLoadingSkeleton('lines', 1)}</div>
        <div class="voice-video-device-control" data-device-control hidden><select id="select-cam">
          <option value="">${t('settings.loadingCameras')}</option>
        </select></div>
        <div id="camera-device-status" class="audio-device-status" role="status"></div>
        ${this.cameraEffectsControl.renderHtml()}
      </div>

    `;
  }

  public attachEvents(container: HTMLElement): void {
    this.unbindInputMode.forEach((off) => off());
    this.unbindInputMode = [bindPttIndicators(container), bindMasterVolumeControls(container)];
    const testButton = container.querySelector<HTMLButtonElement>('#btn-microphone-test');
    const testMeter = container.querySelector<HTMLElement>('#microphone-test-meter');
    const testStatus = container.querySelector<HTMLElement>('#microphone-test-status');
    if (testButton && testMeter) {
      const microphoneTest = new MicrophoneTest(testMeter, (state) => {
        const active = state.status === 'starting' || state.status === 'playing';
        testButton.textContent = t(active ? 'settings.microphoneTestStop' : 'settings.microphoneTestStart');
        testButton.setAttribute('aria-pressed', String(active));
        if (!testStatus) return;
        if (state.status === 'error') {
          testStatus.textContent = state.error instanceof DOMException
            ? audioDeviceError(state.error) : t('settings.microphoneTestFailed');
        } else if (state.status === 'starting') testStatus.textContent = t('settings.microphoneTestStarting');
        else if (state.status === 'playing') testStatus.textContent = t('settings.microphoneTestPlaying');
        else if (state.reason === 'device-changed') testStatus.textContent = tTouch('settings.microphoneTestDeviceChanged');
        else if (state.reason === 'disconnected') testStatus.textContent = tTouch('settings.microphoneTestDisconnected');
        else testStatus.textContent = '';
      });
      this.microphoneTest = microphoneTest;
      const toggleTest = () => microphoneTest.toggle();
      testButton.addEventListener('click', toggleTest);
      this.unbindInputMode.push(() => {
        testButton.removeEventListener('click', toggleTest);
        microphoneTest.destroy();
        if (this.microphoneTest === microphoneTest) this.microphoneTest = null;
      });
    }
    const selectMic = container.querySelector<HTMLSelectElement>('#select-mic');
    const selectSpeaker = container.querySelector<HTMLSelectElement>('#select-speaker');
    const selectCam = container.querySelector<HTMLSelectElement>('#select-cam');
    const sliderVad = container.querySelector<HTMLInputElement>('#slider-vad');
    this.noiseSuppressionControl.attachEvents(container);
    this.audioOutputControls.attachEvents(container);
    this.cameraEffectsControl.attachEvents(container);
    const btnRefreshDevices = container.querySelector<HTMLButtonElement>('#btn-refresh-devices');
    const speechSwitch = container.querySelector<HTMLInputElement>('#speech-detection');
    const refreshSpeechControls = () => {
      const sliderRow = container.querySelector<HTMLElement>('#vad-slider-row');
      if (sliderRow) setSurfaceVisible(sliderRow, !settingsStore.speechDetectionEnabled, 'panel', 'flex');
      const label = container.querySelector<HTMLElement>('#vad-label-text');
      if (label) label.textContent = t(settingsStore.speechDetectionEnabled ? 'settings.speechDetectionMeterLabel' : 'settings.vadLabel');
      this.updateVadThresholdLine(container, settingsStore.vadSensitivity);
      const line = container.querySelector<HTMLElement>('#vad-meter-threshold');
      if (line) line.hidden = settingsStore.speechDetectionEnabled;
      const hint = container.querySelector<HTMLElement>('#vad-hint');
      if (hint) hint.textContent = t(settingsStore.speechDetectionEnabled ? 'settings.speechDetectionSensitivityHint' : 'settings.vadHint');
    };
    const speechAbort = new AbortController();
    const changeSpeech = async () => {
      if (!speechSwitch) return;
      const enabled = speechSwitch.checked;
      speechSwitch.disabled = true;
      try {
        await audioProcessor.setSpeechDetection(enabled, speechAbort.signal);
        if (speechAbort.signal.aborted) return;
        settingsStore.speechDetectionEnabled = enabled;
        settingsStore.save();
        refreshSpeechControls();
      } catch (error) {
        if (!speechAbort.signal.aborted) reportError(t('settings.speechDetectionFailed'), { log: 'AUDIO', error });
      } finally {
        if (!speechAbort.signal.aborted) {
          speechSwitch.checked = settingsStore.speechDetectionEnabled;
          speechSwitch.disabled = false;
        }
      }
    };
    speechSwitch?.addEventListener('change', changeSpeech);
    this.unbindInputMode.push(() => {
      speechAbort.abort();
      speechSwitch?.removeEventListener('change', changeSpeech);
    });
    refreshSpeechControls();

    // Input mode cards keep the same persisted modes without native radios.
    const containerVad = container.querySelector<HTMLElement>('#container-vad-settings');
    const containerPtt = container.querySelector<HTMLElement>('#container-ptt-settings');
    const modeCardVad = container.querySelector<HTMLElement>('#mode-card-vad');
    const modeCardPtt = container.querySelector<HTMLElement>('#mode-card-ptt');

    for (const [mode, card] of [['voice_activity', modeCardVad], ['push_to_talk', modeCardPtt]] as const) {
      const selectMode = () => {
        if (settingsStore.inputMode === mode) return;
        settingsStore.setInputMode(mode);
        if (containerVad) setSurfaceVisible(containerVad, mode === 'voice_activity', 'panel', 'block');
        if (containerPtt) setSurfaceVisible(containerPtt, mode === 'push_to_talk', 'panel', 'block');
        modeCardVad?.setAttribute('aria-pressed', String(mode === 'voice_activity'));
        modeCardPtt?.setAttribute('aria-pressed', String(mode === 'push_to_talk'));
      };
      card?.addEventListener('click', selectMode);
      this.unbindInputMode.push(() => card?.removeEventListener('click', selectMode));
    }

    // PTT Release Delay Slider: read when the key is released, so assigning it
    // applies at once; it is saved where the slider stops.
    const sliderPttDelay = container.querySelector<HTMLInputElement>('#slider-ptt-delay');
    const pttDelayValue = container.querySelector<HTMLElement>('#ptt-delay-value');
    sliderPttDelay?.addEventListener('input', () => {
      const val = parseInt(sliderPttDelay.value, 10);
      sliderPttDelay.style.setProperty('--slider-progress', `${(Math.min(2000, Math.max(0, val)) / 2000) * 100}%`);
      if (pttDelayValue) pttDelayValue.textContent = `${val} ms`;
      settingsStore.pttReleaseDelay = val;
      settingsStore.saveSoon();
    });
    sliderPttDelay?.addEventListener('change', () => settingsStore.save());

    // PTT Sound Cue Checkbox
    const checkboxPttSound = container.querySelector<HTMLInputElement>('#checkbox-ptt-sound');
    checkboxPttSound?.addEventListener('change', () => {
      settingsStore.pttSoundCue = checkboxPttSound.checked;
      settingsStore.save();
    });

    // PTT Record Key Button
    const btnRecordPtt = container.querySelector<HTMLButtonElement>('#btn-record-ptt-key');
    const pttBadge = container.querySelector<HTMLElement>('#ptt-key-badge');
    const pttDesc = container.querySelector<HTMLElement>('#ptt-key-desc');

    const stopPttRecording = (waitForKeyUp = false) => {
      this.isRecordingPtt = false;
      if (!waitForKeyUp) this.unbindPttInput?.();
      if (this.unbindPttCapture) {
        this.unbindPttCapture();
        this.unbindPttCapture = null;
      }
      if (window.api?.stopPttCapture) {
        void window.api.stopPttCapture().catch((error) => {
          console.warn('[VoiceVideoTab] Could not stop PTT capture:', error);
        });
      }
      if (btnRecordPtt) {
        btnRecordPtt.textContent = t('settings.pttRecordShortcut');
        btnRecordPtt.classList.remove('btn-primary');
      }
      if (pttDesc) {
        pttDesc.textContent = t('settings.pttRecordShortcut');
      }
      if (pttBadge) {
        pttBadge.textContent = settingsStore.pttKey?.display || 'V';
      }
    };
    this.cancelPttRecording = stopPttRecording;

    btnRecordPtt?.addEventListener('click', () => {
      if (this.isRecordingPtt) {
        stopPttRecording();
        return;
      }

      this.isRecordingPtt = true;
      btnRecordPtt.textContent = t('settings.pttRecordingPrompt');
      btnRecordPtt.classList.add('btn-primary');
      if (pttDesc) {
        pttDesc.textContent = t('settings.pttRecordingPrompt');
      }

      const failed = (error?: unknown) => {
        console.warn('[VoiceVideoTab] Native PTT capture unavailable:', error);
        stopPttRecording();
        if (pttDesc) pttDesc.textContent = t('keybinds.hookUnavailable');
      };
      if (!window.api?.startPttCapture || !window.api?.onPttCaptured) {
        failed();
        return;
      }

      this.unbindPttInput?.();
      let keyDownSeen = false;
      let keyReleased = false;
      const blockInput = (event: KeyboardEvent) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.type === 'keydown') keyDownSeen = true;
        else {
          keyReleased = keyDownSeen;
          if (!this.isRecordingPtt) unblockInput();
        }
      };
      const unblockInput = () => {
        window.removeEventListener('keydown', blockInput, true);
        window.removeEventListener('keyup', blockInput, true);
        window.removeEventListener('blur', unblockInput);
        if (this.unbindPttInput === unblockInput) this.unbindPttInput = null;
      };
      this.unbindPttInput = unblockInput;
      window.addEventListener('keydown', blockInput, true);
      window.addEventListener('keyup', blockInput, true);
      window.addEventListener('blur', unblockInput);

      // DOM codes (KeyM) are not native codes (M + keyCode); let the worker
      // finish capture instead of overwriting its result with a faster DOM event.
      const unbind = window.api.onPttCaptured((binding) => {
        if (!this.isRecordingPtt || this.unbindPttCapture !== unbind) return;
        settingsStore.pttKey = binding;
        settingsStore.save();
        // Keep Space/Enter from also activating the focused record button.
        stopPttRecording(binding.keyType === 'keyboard' && !keyReleased && document.hasFocus());
      });
      this.unbindPttCapture = unbind;
      void window.api.startPttCapture().then((ok) => {
        if (!ok && this.unbindPttCapture === unbind) failed();
      }).catch((error) => {
        if (this.unbindPttCapture === unbind) failed(error);
      });
    });

    const selectionAbort = new AbortController();
    this.unbindInputMode.push(() => selectionAbort.abort());
    this.unbindInputMode.push(appEvents.on('settings.updated', () => {
      if (!selectCam || selectCam.value === settingsStore.selectedCameraId) return;
      if (Array.from(selectCam.options).some((option) => option.value === settingsStore.selectedCameraId)) {
        selectCam.value = settingsStore.selectedCameraId;
        const status = container.querySelector<HTMLElement>('#camera-device-status');
        if (status) status.textContent = selectCam.selectedOptions[0]?.disabled ? t('audioDevices.unavailableDevice') : '';
      } else void this.refreshDevices(container);
    }));
    let displayedSpeaker = selectedAudioDevice('output');
    this.unbindInputMode.push(appEvents.on('settings.updated', () => {
      const speaker = selectedAudioDevice('output');
      if (!selectSpeaker || speaker === displayedSpeaker) return;
      displayedSpeaker = speaker;
      const value = speaker === 'default' ? '' : speaker;
      if (Array.from(selectSpeaker.options).some((option) => option.value === value)) selectSpeaker.value = value;
      else void this.refreshDevices(container);
      const status = container.querySelector<HTMLElement>('#speaker-device-status');
      if (status) status.textContent = '';
    }));
    for (const [kind, select, statusId] of [
      ['input', selectMic, '#mic-device-status'],
      ['output', selectSpeaker, '#speaker-device-status'],
    ] as const) {
      const change = async () => {
        if (!select) return;
        this.microphoneTest?.stop('device-changed');
        const status = container.querySelector<HTMLElement>(statusId);
        select.disabled = true;
        if (status) status.textContent = '';
        try {
          await selectAudioDevice(kind, select.value, selectionAbort.signal);
        } catch (error) {
          select.value = selectedAudioDevice(kind) === 'default' ? '' : selectedAudioDevice(kind);
          if (!selectionAbort.signal.aborted) reportError(audioDeviceError(error), { field: select });
        } finally {
          if (!selectionAbort.signal.aborted) select.disabled = false;
        }
      };
      select?.addEventListener('change', change);
      this.unbindInputMode.push(() => select?.removeEventListener('change', change));
    }
    const onDevices = () => { void this.refreshDevices(container); };
    navigator.mediaDevices?.addEventListener('devicechange', onDevices);
    this.unbindInputMode.push(() => navigator.mediaDevices?.removeEventListener('devicechange', onDevices));

    const changeCamera = async () => {
      if (!selectCam) return;
      const status = container.querySelector<HTMLElement>('#camera-device-status');
      selectCam.disabled = true;
      if (status) status.textContent = '';
      try {
        await this.cameraEffectsControl.changeDevice(selectCam.value);
      } finally {
        if (!selectionAbort.signal.aborted) {
          selectCam.value = settingsStore.selectedCameraId;
          selectCam.disabled = false;
        }
      }
    };
    selectCam?.addEventListener('change', changeCamera);
    this.unbindInputMode.push(() => selectCam?.removeEventListener('change', changeCamera));

    sliderVad?.addEventListener('input', () => {
      const val = parseInt(sliderVad.value, 10);
      sliderVad.style.setProperty('--slider-progress', `${(Math.min(160, Math.max(0, val)) / 160) * 100}%`);
      settingsStore.vadSensitivity = val;
      settingsStore.saveSoon();
      this.updateVadThresholdLine(container, val);
    });
    sliderVad?.addEventListener('change', () => settingsStore.save());

    btnRefreshDevices?.addEventListener('click', async () => {
      await this.refreshDevices(container);
    });

    this.updateVadThresholdLine(container, settingsStore.vadSensitivity);
  }

  public async refreshDevices(container: HTMLElement): Promise<void> {
    const request = ++this.devicesRequest;
    const isCurrent = (): boolean => request === this.devicesRequest && container.isConnected;
    const initial = !container.dataset.devicesLoaded;
    container.querySelectorAll<HTMLElement>('[data-device-control]').forEach(element => {
      element.setAttribute('aria-busy', 'true');
    });
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      // A saved device found again under a new ID is shown as chosen, not as unavailable.
      recoverSavedMediaDevices(devices);
      if (!isCurrent()) return;
      const selectMic = container.querySelector<HTMLSelectElement>('#select-mic');
      const selectSpeaker = container.querySelector<HTMLSelectElement>('#select-speaker');
      const selectCam = container.querySelector<HTMLSelectElement>('#select-cam');

      this.audioOutputControls.refreshDevices(devices);

      if (selectMic) {
        const message = populateAudioDeviceSelect(selectMic, 'input', devices);
        const status = container.querySelector<HTMLElement>('#mic-device-status');
        if (status) status.textContent = message;
      }

      if (selectSpeaker) {
        const message = populateAudioDeviceSelect(selectSpeaker, 'output', devices);
        const status = container.querySelector<HTMLElement>('#speaker-device-status');
        if (status) status.textContent = message;
      }

      if (selectCam) {
        const message = populateCameraDeviceSelect(selectCam, devices);
        const status = container.querySelector<HTMLElement>('#camera-device-status');
        if (status) status.textContent = message;
      }
      container.dataset.devicesLoaded = 'true';
      if (initial) {
        container.querySelectorAll<HTMLSelectElement>('[data-device-control] select')
          .forEach(select => { select.disabled = false; });
      }
    } catch (e) {
      if (!isCurrent()) return;
      console.warn('[VoiceVideoTab] Error enumerating devices:', e);
      if (initial) {
        container.querySelectorAll<HTMLSelectElement>('[data-device-control] select').forEach(select => {
          select.replaceChildren(new Option(t('settings.devicesUnavailable'), ''));
          select.disabled = true;
        });
      }
      for (const id of ['#mic-device-status', '#speaker-device-status', '#camera-device-status']) {
        const status = container.querySelector<HTMLElement>(id);
        if (status) status.textContent = audioDeviceError(e);
      }
    } finally {
      if (isCurrent()) {
        container.querySelectorAll<HTMLElement>('[data-device-loading]').forEach(element => { element.hidden = true; });
        container.querySelectorAll<HTMLElement>('[data-device-control]').forEach(element => {
          element.hidden = false;
          element.setAttribute('aria-busy', 'false');
        });
      }
    }
  }

  private updateVadThresholdLine(container: HTMLElement, threshold: number): void {
    const line = container.querySelector<HTMLElement>('#vad-meter-threshold');
    if (line) {
      const pct = Math.min(100, Math.max(0, (threshold / 160) * 100));
      line.style.left = `${pct}%`;
    }
  }

  public startVadMeter(container: HTMLElement): void {
    this.stopVadMeter();
    const meter = container.querySelector<HTMLElement>('#vad-meter');
    if (!meter) return;
    meter.setAttribute('aria-label', t('settings.vadMeterTitle'));
    this.unbindVadMeter = bindMicrophoneLevelMeter(meter, (error) => {
      const status = container.querySelector<HTMLElement>('#mic-device-status');
      if (status) status.textContent = error ? audioDeviceError(error) : '';
    });
  }

  public stopVadMeter(): void {
    this.unbindVadMeter?.();
    this.unbindVadMeter = null;
  }

  public stopCameraPreview(_container?: HTMLElement): void {
    this.cameraEffectsControl.stopPreview();
  }

  public activateCameraPreview(): void {
    this.cameraEffectsControl.activate();
  }

  public deactivate(): void {
    this.microphoneTest?.stop();
    this.unbindPttInput?.();
    if (this.isRecordingPtt) this.cancelPttRecording?.();
    this.stopVadMeter();
    this.cameraEffectsControl.deactivate();
  }

  public cleanup(): void {
    this.devicesRequest++;
    this.deactivate();
    this.noiseSuppressionControl.cleanup();
    this.audioOutputControls.cleanup();
    this.cameraEffectsControl.cleanup();
    this.unbindInputMode.forEach((off) => off());
    this.unbindInputMode = [];
    this.cancelPttRecording = null;
  }
}
