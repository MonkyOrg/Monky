import { videoService, type CameraPreviewLease, type CameraState } from '../../core/VideoService';
import { cameraEffectsStore } from '../../stores/cameraEffectsStore';
import { CAMERA_EFFECT_RANGES, cameraEffectPanels } from '@monky/client-core';
import {
  CAMERA_EFFECT_MODES, CAMERA_FRAMING_KEYS, CAMERA_PERSON_FOCUS, CameraEffectError, DEFAULT_CAMERA_EFFECT_SETTINGS,
  backgroundImageRect, isCameraEffectMode, isCameraOperationCancelled, moveBackground, needsBackgroundImage,
  needsPersonSegmentation, zoomBackgroundAt, type CameraBackgroundFraming, type CameraEffectMode, type CameraEffectSettings,
  type CameraPersonFocus,
} from '../../utils/cameraEffects';
import { CameraPreferenceError, cameraDeviceSelectionError, selectCameraDevice } from './CameraDeviceSelection';
import { hasWebglAcceleration } from '../../core/cameraEffects/webglAcceleration';
import { ColorPicker } from '../ColorPicker';
import { escapeHtml } from '../../utils/html';
import { t, type TranslationKey } from '../../i18n';
import licenseUrl from '../../assets/camera-effects/LICENSE?url';
import rvmLicenseUrl from '../../assets/camera-effects/RVM-LICENSE?url';
import sourcesUrl from '../../assets/camera-effects/SOURCES.json?url&no-inline';
import { openFileInputPicker } from '../../utils/buttonLoading';
import { setSurfaceVisible } from '../../utils/surfaceVisibility';
import { isShowingStream, showInlineStream } from '../../utils/inlineVideo';
import './cameraEffects.css';

const modeLabels: Record<CameraEffectMode, TranslationKey> = {
  off: 'cameraEffects.modeOff',
  blur: 'cameraEffects.modeBlur',
  color: 'cameraEffects.modeColor',
  image: 'cameraEffects.modeImage',
  chroma: 'cameraEffects.modeChroma',
};

/** Names short enough for the five background cards to share one row. */
const quickModeLabels: Record<CameraEffectMode, TranslationKey> = {
  ...modeLabels,
  color: 'cameraEffects.quickColor',
  image: 'cameraEffects.quickImage',
};

const modeDescriptions: Record<CameraEffectMode, TranslationKey> = {
  off: 'cameraEffects.offDescription',
  blur: 'cameraEffects.blurDescription',
  color: 'cameraEffects.colorDescription',
  image: 'cameraEffects.imageDescription',
  chroma: 'cameraEffects.chromaDescription',
};

const icons: Record<CameraEffectMode, string> = {
  off: 'videocam', blur: 'blur_on', color: 'palette', image: 'image', chroma: 'filter_center_focus',
};

const ranges = [
  { setting: 'blurRadius', label: 'cameraEffects.blurStrength', help: 'cameraEffects.blurStrengthHelp', unit: 'cameraEffects.pixels' },
  { setting: 'keyTolerance', label: 'cameraEffects.keyTolerance', help: 'cameraEffects.keyToleranceHelp', unit: 'cameraEffects.percentage' },
  { setting: 'keySoftness', label: 'cameraEffects.keySoftness', help: 'cameraEffects.keySoftnessHelp', unit: 'cameraEffects.percentage' },
  { setting: 'spillReduction', label: 'cameraEffects.spillReduction', help: 'cameraEffects.spillReductionHelp', unit: 'cameraEffects.percentage' },
  {
    setting: 'backgroundZoom', label: 'cameraEffects.backgroundZoom', help: 'cameraEffects.backgroundZoomHelp',
    unit: 'cameraEffects.percentage',
  },
] as const;

const focusChoices: ReadonlyArray<{ value: CameraPersonFocus; label: TranslationKey; icon: string }> = [
  { value: 'all', label: 'cameraEffects.focusAll', icon: 'groups' },
  { value: 'main', label: 'cameraEffects.focusMain', icon: 'person' },
];

/** Keyboard nudges and wheel zooms of the framing are saved together once they rest. */
const FRAMING_COMMIT_DELAY_MS = 500;
const FRAMING_KEY_STEP = 2;
const FRAMING_KEY_STEP_LARGE = 10;
/** Zoom change per wheel pixel: one mouse notch (~100 px) zooms about 20%. */
const FRAMING_WHEEL_RATE = 0.002;
const FRAMING_WHEEL_LINE_PX = 16;

function isCameraPersonFocus(value: unknown): value is CameraPersonFocus {
  return CAMERA_PERSON_FOCUS.some((focus) => focus === value);
}

function clampPosition(value: number): number {
  return Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;
}

/** Which adjustment panels the chosen effect uses. */
function visiblePanels(settings: CameraEffectSettings, hasImage: boolean): Record<string, boolean> {
  return {
    ...cameraEffectPanels(settings),
    tuning: settings.mode === 'chroma' || (needsBackgroundImage(settings) && hasImage),
  };
}

export class CameraEffectsControl {
  private root: HTMLElement | null = null;
  private unbind: Array<() => void> = [];
  private generation = 0;
  private busy = false;
  private activeActions = 0;
  private failure: unknown = null;
  private previewWanted = false;
  private previewEnabled = false;
  /** The preview was on when the background turned out to have no image; it returns with one. */
  private previewAwaitsImage = false;
  private active = false;
  private intersecting = false;
  private previewGeneration = 0;
  private previewPlaybackGeneration = 0;
  private previewAbort: AbortController | null = null;
  private previewLease: CameraPreviewLease | null = null;
  private thumbnailUrl: string | null = null;
  private thumbnailId: string | null = null;
  /** Framing shown while it is dragged, zoomed or nudged, before it is saved. */
  private framingDraft: Partial<CameraBackgroundFraming> | null = null;
  private framingTimer: ReturnType<typeof setTimeout> | null = null;
  private framingDrag: {
    pointerId: number; startX: number; startY: number;
    frameWidth: number; frameHeight: number; imageWidth: number; imageHeight: number; framing: CameraBackgroundFraming;
  } | null = null;
  private readonly colorPickers: Record<'keyColor' | 'backgroundColor', ColorPicker>;
  private tuningOpen = false;
  /** Without a GPU the effects that find the person stay visible, disabled and explained. */
  private readonly accelerated = hasWebglAcceleration(
    (attributes) => document.createElement('canvas').getContext('webgl2', attributes));

  /** `quick` is the compact menu beside the camera button; `full` is the settings tab. */
  public constructor(private readonly prefix = '', private readonly layout: 'full' | 'quick' = 'full') {
    this.colorPickers = {
      keyColor: new ColorPicker({
        id: this.id('camera-effect-keyColor'), name: 'keyColor', label: 'cameraEffects.keyColor',
        describedBy: this.id('camera-effect-keyColor-help'),
        presets: ['#00ff00', '#0000ff', '#ff0000', '#00ffff', '#ff00ff', '#ffff00'],
      }),
      backgroundColor: new ColorPicker({
        id: this.id('camera-effect-backgroundColor'), name: 'backgroundColor', label: 'cameraEffects.backgroundColor',
        describedBy: this.id('camera-effect-backgroundColor-help'),
      }),
    };
  }

  private id(name: string): string {
    return this.prefix ? `${this.prefix}-${name}` : name;
  }

  private element<T extends Element>(id: string): T | null {
    return this.root?.querySelector<T>(`#${CSS.escape(this.id(id))}`) ?? null;
  }

  public renderHtml(): string {
    return this.layout === 'quick' ? this.renderQuickHtml() : this.renderFullHtml();
  }

  private helpId(setting: string): string {
    return this.id(`camera-effect-${setting}-help`);
  }

  private renderHelp(setting: string, label: TranslationKey, text: string): string {
    return this.renderHelpHtml(setting, label, escapeHtml(text));
  }

  private renderHelpHtml(setting: string, label: TranslationKey, html: string): string {
    return `
      <button type="button" class="camera-effects-help" data-camera-help="${setting}"
        data-tooltip-source="${this.helpId(setting)}" aria-label="${escapeHtml(t('cameraEffects.adjustmentHelp', { name: t(label) }))}">
        <span aria-hidden="true">?</span>
      </button>
      <span id="${this.helpId(setting)}" hidden>${html}</span>`;
  }

  private renderRange(setting: typeof ranges[number]['setting'], label?: TranslationKey): string {
    const field = ranges.find((entry) => entry.setting === setting);
    if (!field) throw new Error('Camera range definition is missing');
    const value = cameraEffectsStore.snapshot.settings[field.setting];
    const name = label ?? field.label;
    const id = this.id(`camera-effect-${field.setting}`);
    return `<div class="camera-effects-field">
        <div class="camera-effects-field-heading">
          <span class="camera-effects-label">
            <label for="${id}">${t(name)}</label>${this.renderHelp(field.setting, name, t(field.help))}
          </span>
          <output id="${id}-value" for="${id}">${t(field.unit, { value })}</output>
        </div>
        <input id="${id}" data-camera-setting="${field.setting}" class="sb-slider" type="range"
          min="${CAMERA_EFFECT_RANGES[field.setting].min}" max="${CAMERA_EFFECT_RANGES[field.setting].max}" step="1" value="${value}" aria-describedby="${this.helpId(field.setting)} ${this.id('camera-effects-status')}">
      </div>`;
  }

  private renderPreviewFrame(overlay = ''): string {
    return `
    <div id="${this.id('camera-effects-preview-frame')}" class="camera-effects-preview-frame" data-camera-preview-frame>
      <video id="${this.id('camera-effects-preview')}" class="camera-effects-preview" autoplay playsinline muted hidden aria-label="${escapeHtml(t('settings.previewCamera'))}"></video>
      <div class="camera-effects-preview-placeholder" data-camera-preview-placeholder>${t('cameraEffects.previewOff')}</div>${overlay}
    </div>`;
  }

  private renderPreviewToggle(): string {
    return `
      <button type="button" class="camera-effects-switch camera-effects-preview-toggle" data-camera-preview-toggle role="switch" aria-checked="false"
        aria-labelledby="${this.id('camera-effects-preview-label')}" aria-controls="${this.id('camera-effects-preview-frame')}"
        aria-describedby="${this.id('camera-effects-preview-hint')} ${this.id('camera-effects-status')}"><span aria-hidden="true"></span></button>`;
  }

  private renderErrorActions(): string {
    return `
    <div class="camera-effects-actions" data-camera-error-actions hidden>
      <button type="button" class="btn btn-secondary" data-camera-retry>${t('cameraEffects.retryPreview')}</button>
      <button type="button" class="btn btn-secondary" data-camera-disable>${t('cameraEffects.disableEffect')}</button>
    </div>`;
  }

  private renderMirrorSwitch(settings: CameraEffectSettings): string {
    return `
    <button id="${this.id('camera-effect-mirror')}" type="button" class="camera-effects-switch"
      data-camera-setting="mirror" data-camera-mirror role="switch" aria-checked="${settings.mirror}"
      aria-labelledby="${this.id('camera-effect-mirror-label')}"
      aria-describedby="${this.helpId('mirror')} ${this.id('camera-effects-status')}"><span aria-hidden="true"></span></button>`;
  }

  private renderModeCards(settings: CameraEffectSettings, labels: Record<CameraEffectMode, TranslationKey>): string {
    return CAMERA_EFFECT_MODES.map((mode) => `
      <button class="voice-mode-card camera-effect-card" type="button" data-camera-mode="${mode}" aria-pressed="${settings.mode === mode}">
        <span class="material-symbols-outlined md-20" aria-hidden="true">${icons[mode]}</span>
        <span>${t(labels[mode])}</span>
      </button>`).join('');
  }

  private renderAccelerationHint(): string {
    return this.accelerated ? '' : `
        <p id="${this.id('camera-effects-acceleration')}" class="camera-effects-hint" data-camera-acceleration>${t('cameraEffects.accelerationHint')}</p>`;
  }

  private modeAvailable(mode: string | undefined): boolean {
    return this.accelerated || !isCameraEffectMode(mode) || !needsPersonSegmentation(mode);
  }

  private renderFocusCards(settings: CameraEffectSettings): string {
    return focusChoices.map((choice) => `
      <button type="button" class="voice-mode-card camera-effect-card" data-camera-focus="${choice.value}" aria-pressed="${settings.personFocus === choice.value}">
        <span class="material-symbols-outlined md-20" aria-hidden="true">${choice.icon}</span>
        <span>${t(choice.label)}</span>
      </button>`).join('');
  }

  private renderFileInput(): string {
    return `<input id="${this.id('camera-effects-file')}" type="file" accept="image/png,image/jpeg,image/webp" hidden>`;
  }

  private renderFramingEditor(): string {
    return `
    <div class="camera-effects-field-heading">
      <span class="camera-effects-label">
        <span id="${this.id('camera-effects-framing-label')}">${t('cameraEffects.framing')}</span>
        ${this.renderHelp('backgroundFraming', 'cameraEffects.framing', t('cameraEffects.framingHelp'))}
      </span>
      <output id="${this.id('camera-effects-framing-value')}"></output>
    </div>
    <div id="${this.id('camera-effects-framing-frame')}" class="camera-effects-framing-frame" data-camera-framing-frame
      tabindex="0" role="group" aria-labelledby="${this.id('camera-effects-framing-label')}"
      aria-describedby="${this.id('camera-effects-framing-value')} ${this.helpId('backgroundFraming')}">
      <img id="${this.id('camera-effects-image-preview')}" data-camera-thumbnail alt="${escapeHtml(t('cameraEffects.imagePreview'))}" draggable="false" hidden>
      <span class="material-symbols-outlined md-18 camera-effects-framing-move" aria-hidden="true">open_with</span>
    </div>
    ${this.renderRange('backgroundZoom')}`;
  }

  private renderFullHtml(): string {
    const { settings, image } = cameraEffectsStore.snapshot;
    // Rendered as they are; only later changes unfold or fold with motion.
    const visible = visiblePanels(settings, !!image);
    const shown = (panel: string): string => visible[panel] ? '' : 'hidden';
    return `
      <section id="${this.id('camera-effects')}" class="camera-effects">
        <div class="camera-effects-preview-controls">
          <span id="${this.id('camera-effects-preview-label')}">${t('cameraEffects.showPreview')}</span>
          ${this.renderPreviewToggle()}
        </div>
        ${this.renderPreviewFrame()}
        <p id="${this.id('camera-effects-preview-hint')}" class="camera-effects-hint">${t('cameraEffects.previewHint')}</p>
        <div id="${this.id('camera-effects-status')}" class="camera-effects-status" role="status" aria-live="polite"></div>
        ${this.renderErrorActions()}
        <div data-settings-section="camera-effects" data-settings-label="${escapeHtml(t('cameraEffects.title'))}">
        <h3 class="settings-group-title"><span class="material-symbols-outlined md-16" aria-hidden="true">auto_awesome</span>${t('cameraEffects.title')}</h3>
        <p class="camera-effects-hint" id="${this.id('camera-effects-local')}">${t('cameraEffects.localOnly')}</p>
        <div class="camera-effects-field-heading camera-effects-mirror-row">
          <span class="camera-effects-label">
            <span id="${this.id('camera-effect-mirror-label')}">${t('cameraEffects.mirror')}</span>
            ${this.renderHelp('mirror', 'cameraEffects.mirror', t('cameraEffects.mirrorHelp'))}
          </span>
          ${this.renderMirrorSwitch(settings)}
        </div>
        <div class="camera-effects-cards" role="group" aria-label="${escapeHtml(t('cameraEffects.title'))}" aria-describedby="${this.id('camera-effects-local')} ${this.id('camera-effects-description')}">
          ${this.renderModeCards(settings, modeLabels)}
        </div>${this.renderAccelerationHint()}
        <p id="${this.id('camera-effects-description')}" class="camera-effects-hint">${t(modeDescriptions[settings.mode])}</p>
        <div data-camera-panel="blur" ${shown('blur')}>${this.renderRange('blurRadius')}</div>
        <div data-camera-panel="person" ${shown('person')}>
          <div class="camera-effects-field-heading">
            <span class="camera-effects-label">
              <span id="${this.id('camera-effects-focus-label')}">${t('cameraEffects.personFocus')}</span>
              ${this.renderHelp('personFocus', 'cameraEffects.personFocus', t('cameraEffects.personFocusHelp'))}
            </span>
          </div>
          <div class="camera-effects-cards camera-effects-pair" role="group"
            aria-labelledby="${this.id('camera-effects-focus-label')}" aria-describedby="${this.helpId('personFocus')}">
            ${this.renderFocusCards(settings)}
          </div>
          <p class="camera-effects-hint">${t('cameraEffects.focusMainHint')}</p>
          <p class="camera-effects-hint">${t('cameraEffects.mattingHint')}</p>
          <p class="camera-effects-hint">${t('cameraEffects.approximation')}</p>
        </div>
        <div data-camera-panel="chroma" ${shown('chroma')}>
          <div class="camera-effects-color-row">
            <span class="camera-effects-label">
              <label for="${this.id('camera-effect-keyColor')}">${t('cameraEffects.keyColor')}</label>
              ${this.renderHelp('keyColor', 'cameraEffects.keyColor', t('cameraEffects.keyColorHelp'))}
            </span>
            ${this.colorPickers.keyColor.renderHtml(settings.keyColor)}
          </div>
          ${this.renderRange('keyTolerance')}${this.renderRange('keySoftness')}${this.renderRange('spillReduction')}
          <div class="camera-effects-field-heading">
            <span class="camera-effects-label">
              <span id="${this.id('camera-effects-replacement-label')}">${t('cameraEffects.chromaReplacement')}</span>
              ${this.renderHelp('backgroundSource', 'cameraEffects.chromaReplacement', t('cameraEffects.chromaReplacementHelp'))}
            </span>
          </div>
          <div class="camera-effects-cards camera-effects-background-cards" role="group"
            aria-labelledby="${this.id('camera-effects-replacement-label')}" aria-describedby="${this.helpId('backgroundSource')}">
            <button type="button" class="voice-mode-card camera-effect-card" data-camera-background="color" aria-pressed="${settings.backgroundSource === 'color'}">${t('cameraEffects.replacementColor')}</button>
            <button type="button" class="voice-mode-card camera-effect-card" data-camera-background="image" aria-pressed="${settings.backgroundSource === 'image'}">${t('cameraEffects.replacementImage')}</button>
          </div>
          <p class="camera-effects-hint">${t('cameraEffects.chromaCompositeHint')}</p>
        </div>
        <div data-camera-panel="color" class="camera-effects-color-row" ${shown('color')}>
          <span class="camera-effects-label">
            <label for="${this.id('camera-effect-backgroundColor')}">${t('cameraEffects.backgroundColor')}</label>
            ${this.renderHelp('backgroundColor', 'cameraEffects.backgroundColor', t('cameraEffects.backgroundColorHelp'))}
          </span>
          ${this.colorPickers.backgroundColor.renderHtml(settings.backgroundColor)}
        </div>
        <div data-camera-panel="image" ${shown('image')}>
          <div class="camera-effects-field-heading">
            <span class="camera-effects-label">
              <span>${t('cameraEffects.modeImage')}</span>
              ${this.renderHelp('backgroundImage', 'cameraEffects.modeImage', t('cameraEffects.imageHelp'))}
            </span>
          </div>
          <div class="camera-effects-image-row">
            <span id="${this.id('camera-effects-image-name')}" class="camera-effects-hint"></span>
          </div>
          <div class="camera-effects-actions">
            <button type="button" class="btn btn-secondary" data-camera-pick-image aria-controls="${this.id('camera-effects-file')}" aria-describedby="${this.helpId('backgroundImage')}">${t('cameraEffects.chooseImage')}</button>
            <button type="button" class="btn btn-secondary" data-camera-remove-image aria-describedby="${this.helpId('backgroundImage')}">${t('cameraEffects.removeImage')}</button>
          </div>
          ${this.renderFileInput()}
          <p class="camera-effects-hint">${t('cameraEffects.imageHint')}</p>
          <div class="camera-effects-framing" data-camera-framing ${image ? '' : 'hidden'}>
            ${this.renderFramingEditor()}
            <div class="camera-effects-actions">
              <button type="button" class="btn btn-secondary" data-camera-framing-reset>${t('cameraEffects.resetFraming')}</button>
            </div>
          </div>
        </div>
        <div class="camera-effects-notices">
          <a href="${escapeHtml(rvmLicenseUrl)}" download="RVM-LICENSE.txt">${t('cameraEffects.license')} (RVM)</a>
          <a href="${escapeHtml(licenseUrl)}" download="TensorFlow-LICENSE.txt">${t('cameraEffects.license')} (TensorFlow.js)</a>
          <a href="${escapeHtml(sourcesUrl)}" download="camera-effects-sources.json">${t('cameraEffects.sources')}</a>
        </div>
        </div>
      </section>`;
  }

  /**
   * Everything the settings tab offers, one glance tall: explanations move behind the
   * question marks, and what is rarely touched waits under "fine-tuning".
   */
  private renderQuickHtml(): string {
    const { settings, image } = cameraEffectsStore.snapshot;
    const visible = visiblePanels(settings, !!image);
    const shown = (panel: string): string => visible[panel] ? '' : 'hidden';
    const texts = (...keys: TranslationKey[]): string => keys.map((key) => t(key)).join(' ');
    const title = (label: string, help: string): string => `
      <div class="camera-effects-title"><span class="camera-effects-label">${label}${help}</span></div>`;
    const backgroundLabel = this.id('camera-effects-background-label');
    const focusLabel = this.id('camera-effects-focus-label');
    const replacementLabel = this.id('camera-effects-replacement-label');
    const tuning = this.id('camera-effects-tuning');
    return `
      <section id="${this.id('camera-effects')}" class="camera-effects camera-effects--quick">
        ${this.renderPreviewFrame('<span class="camera-effects-preview-badge" data-camera-preview-badge hidden></span>')}
        <span id="${this.id('camera-effects-preview-hint')}" hidden>${t('cameraEffects.previewHint')}</span>
        <div data-camera-device-slot></div>
        <div class="camera-effects-toggles">
          <div class="camera-effects-toggle">
            <span class="camera-effects-label">
              <span id="${this.id('camera-effect-mirror-label')}">${t('cameraEffects.quickMirror')}</span>
              ${this.renderHelp('mirror', 'cameraEffects.mirror', t('cameraEffects.mirrorHelp'))}
            </span>
            ${this.renderMirrorSwitch(settings)}
          </div>
          <div class="camera-effects-toggle">
            <span class="camera-effects-label" id="${this.id('camera-effects-preview-label')}">${t('cameraEffects.quickPreview')}</span>
            ${this.renderPreviewToggle()}
          </div>
        </div>
        <div id="${this.id('camera-effects-status')}" class="camera-effects-status" role="status" aria-live="polite"></div>
        ${this.renderErrorActions()}
        ${title(`<span id="${backgroundLabel}">${t('cameraEffects.quickBackground')}</span>`, this.renderHelpHtml('mode', 'cameraEffects.quickBackground',
          `<span id="${this.id('camera-effects-local')}">${t('cameraEffects.localOnly')}</span> <span id="${this.id('camera-effects-description')}">${t(modeDescriptions[settings.mode])}</span>`))}
        <div class="camera-effects-cards camera-effects-modes" role="group" aria-labelledby="${backgroundLabel}" aria-describedby="${this.helpId('mode')}">
          ${this.renderModeCards(settings, quickModeLabels)}
        </div>${this.renderAccelerationHint()}
        <div data-camera-panel="blur" ${shown('blur')}>${this.renderRange('blurRadius')}</div>
        <div data-camera-panel="chroma" ${shown('chroma')}>
          <div class="camera-effects-color-row">
            <span class="camera-effects-label">
              <label for="${this.id('camera-effect-keyColor')}">${t('cameraEffects.keyColor')}</label>
              ${this.renderHelp('keyColor', 'cameraEffects.keyColor', t('cameraEffects.keyColorHelp'))}
            </span>
            ${this.colorPickers.keyColor.renderHtml(settings.keyColor)}
          </div>
          ${this.renderRange('keyTolerance', 'cameraEffects.quickTolerance')}
        </div>
        <div data-camera-panel="color" class="camera-effects-color-row" ${shown('color')}>
          <span class="camera-effects-label">
            <label for="${this.id('camera-effect-backgroundColor')}">${t('cameraEffects.backgroundColor')}</label>
            ${this.renderHelp('backgroundColor', 'cameraEffects.backgroundColor', t('cameraEffects.backgroundColorHelp'))}
          </span>
          ${this.colorPickers.backgroundColor.renderHtml(settings.backgroundColor)}
        </div>
        <div data-camera-panel="image" ${shown('image')}>
          ${title(`<span>${t('cameraEffects.quickYourImage')}</span>`,
            this.renderHelp('backgroundImage', 'cameraEffects.quickYourImage', texts('cameraEffects.imageHelp', 'cameraEffects.imageHint')))}
          <div class="camera-effects-image-card">
            <span class="camera-effects-thumbnail">
              <span class="material-symbols-outlined md-18" aria-hidden="true">image</span>
              <img data-camera-thumbnail alt="" draggable="false" hidden>
            </span>
            <span id="${this.id('camera-effects-image-name')}" class="camera-effects-image-name"></span>
            <button type="button" class="camera-effects-image-pick" data-camera-pick-image
              aria-controls="${this.id('camera-effects-file')}" aria-describedby="${this.id('camera-effects-image-name')} ${this.helpId('backgroundImage')}"></button>
          </div>
          ${this.renderFileInput()}
        </div>
        <div data-camera-panel="person" ${shown('person')}>
          ${title(`<span id="${focusLabel}">${t('cameraEffects.personFocus')}</span>`, this.renderHelp('personFocus', 'cameraEffects.personFocus',
            texts('cameraEffects.personFocusHelp', 'cameraEffects.focusMainHint', 'cameraEffects.approximation')))}
          <div class="camera-effects-cards camera-effects-pair" role="group" aria-labelledby="${focusLabel}" aria-describedby="${this.helpId('personFocus')}">
            ${this.renderFocusCards(settings)}
          </div>
        </div>
        <div data-camera-panel="tuning" ${shown('tuning')}>
          <button type="button" class="camera-effects-tuning-toggle" data-camera-tuning-toggle aria-expanded="${this.tuningOpen}" aria-controls="${tuning}">
            <span class="material-symbols-outlined md-18" aria-hidden="true">tune</span>
            <span class="camera-effects-tuning-text">${t('cameraEffects.quickTuning')} <small data-camera-tuning-summary></small></span>
            <span class="material-symbols-outlined md-18" data-camera-tuning-icon aria-hidden="true">expand_more</span>
          </button>
          <div id="${tuning}" class="camera-effects-tuning" ${this.tuningOpen ? '' : 'hidden'}>
            <div data-camera-panel="chroma" ${shown('chroma')}>
              ${this.renderRange('keySoftness', 'cameraEffects.quickSoftness')}${this.renderRange('spillReduction')}
              ${title(`<span id="${replacementLabel}">${t('cameraEffects.quickReplacement')}</span>`,
                this.renderHelp('backgroundSource', 'cameraEffects.quickReplacement', t('cameraEffects.chromaReplacementHelp')))}
              <div class="camera-effects-cards camera-effects-pair" role="group" aria-labelledby="${replacementLabel}" aria-describedby="${this.helpId('backgroundSource')}">
                ${(['color', 'image'] as const).map((source) => `
                  <button type="button" class="voice-mode-card camera-effect-card" data-camera-background="${source}" aria-pressed="${settings.backgroundSource === source}">
                    <span class="material-symbols-outlined md-20" aria-hidden="true">${icons[source]}</span>
                    <span>${t(quickModeLabels[source])}</span>
                  </button>`).join('')}
              </div>
            </div>
            <div data-camera-panel="image" ${shown('image')}>
              <div class="camera-effects-framing" data-camera-framing ${image ? '' : 'hidden'}>
                ${this.renderFramingEditor()}
                <div class="camera-effects-actions">
                  <button type="button" class="btn btn-secondary" data-camera-framing-reset>${t('cameraEffects.resetFraming')}</button>
                  <button type="button" class="btn btn-secondary" data-camera-remove-image aria-describedby="${this.helpId('backgroundImage')}">${t('cameraEffects.removeImage')}</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>`;
  }

  public attachEvents(container: HTMLElement): void {
    this.cleanup();
    const root = container.querySelector<HTMLElement>(`#${CSS.escape(this.id('camera-effects'))}`);
    if (!root) throw new Error('Camera effect controls are missing');
    this.root = root;
    const generation = this.generation;
    const bind = (element: Element, event: string, listener: EventListener) => {
      element.addEventListener(event, listener);
      this.unbind.push(() => element.removeEventListener(event, listener));
    };
    for (const card of root.querySelectorAll<HTMLButtonElement>('[data-camera-mode]')) {
      bind(card, 'click', () => {
        void this.apply(async () => {
          const mode = card.dataset.cameraMode;
          if (!isCameraEffectMode(mode)) {
            videoService.stopCamera();
            throw new CameraEffectError('settings');
          }
          await this.changeEffects({ mode });
        });
      });
    }
    const tuningToggle = root.querySelector<HTMLButtonElement>('[data-camera-tuning-toggle]');
    if (tuningToggle) {
      bind(tuningToggle, 'click', () => {
        this.tuningOpen = !this.tuningOpen;
        this.renderTuning();
      });
    }
    for (const card of root.querySelectorAll<HTMLButtonElement>('[data-camera-background]')) {
      bind(card, 'click', () => {
        void this.apply(async () => {
          const backgroundSource = card.dataset.cameraBackground;
          if (backgroundSource !== 'color' && backgroundSource !== 'image') {
            videoService.stopCamera();
            throw new CameraEffectError('settings');
          }
          await this.changeEffects({ backgroundSource });
        });
      });
    }
    for (const card of root.querySelectorAll<HTMLButtonElement>('[data-camera-focus]')) {
      bind(card, 'click', () => {
        void this.apply(async () => {
          const personFocus = card.dataset.cameraFocus;
          if (!isCameraPersonFocus(personFocus)) {
            videoService.stopCamera();
            throw new CameraEffectError('settings');
          }
          await videoService.setCameraEffects({ personFocus });
        });
      });
    }
    for (const field of ranges) {
      const input = this.element<HTMLInputElement>(`camera-effect-${field.setting}`);
      if (!input) continue;
      bind(input, 'input', () => {
        const value = Number(input.value);
        this.showRangeValue(field.setting, value);
        if (field.setting === 'backgroundZoom') this.draftFraming({ backgroundZoom: value });
      });
      bind(input, 'change', () => {
        if (field.setting === 'backgroundZoom') {
          this.draftFraming({ backgroundZoom: Number(input.value) });
          this.commitFraming();
          return;
        }
        const patch: Partial<CameraEffectSettings> = { [field.setting]: Number(input.value) };
        void this.apply(() => videoService.setCameraEffects(patch));
      });
    }
    for (const setting of ['backgroundColor', 'keyColor'] as const) {
      this.colorPickers[setting].attachEvents(root, color => {
        void this.apply(() => videoService.setCameraEffects({ [setting]: color }));
      });
    }
    const onClick = (selector: string, listener: () => void) => {
      const button = root.querySelector<HTMLButtonElement>(selector);
      if (button) bind(button, 'click', listener);
    };
    const fileInput = this.element<HTMLInputElement>('camera-effects-file');
    onClick('[data-camera-mirror]', () => {
      void this.apply(() => videoService.setCameraEffects({ mirror: !cameraEffectsStore.snapshot.settings.mirror }));
    });
    onClick('[data-camera-framing-reset]', () => {
      this.draftFraming({
        backgroundZoom: DEFAULT_CAMERA_EFFECT_SETTINGS.backgroundZoom,
        backgroundPositionX: DEFAULT_CAMERA_EFFECT_SETTINGS.backgroundPositionX,
        backgroundPositionY: DEFAULT_CAMERA_EFFECT_SETTINGS.backgroundPositionY,
      });
      this.commitFraming();
    });
    this.bindFraming(bind);
    const imagePicker = root.querySelector<HTMLButtonElement>('[data-camera-pick-image]');
    onClick('[data-camera-pick-image]', () => openFileInputPicker(fileInput, imagePicker));
    onClick('[data-camera-remove-image]', () => { void this.apply(() => videoService.removeCameraBackgroundImage()); });
    onClick('[data-camera-preview-toggle]', () => {
      if (this.previewEnabled) this.stopPreview();
      else this.showPreview();
    });
    onClick('[data-camera-retry]', () => this.showPreview());
    onClick('[data-camera-disable]', () => {
      void this.apply(async () => {
        videoService.stopCamera();
        await videoService.setCameraEffects({ mode: 'off' });
      });
    });
    if (fileInput) bind(fileInput, 'change', () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      // A confirmed preference change outlives this UI; closing it only cancels its preview lease.
      if (file) void this.apply(() => videoService.setCameraBackgroundImage(file));
    });
    const observer = new IntersectionObserver(([entry]) => {
      if (generation !== this.generation || !entry) return;
      this.intersecting = entry.isIntersecting;
      this.updatePreviewVisibility();
    });
    observer.observe(root);
    const visibility = () => this.updatePreviewVisibility();
    document.addEventListener('visibilitychange', visibility);
    this.unbind.push(() => observer.disconnect(), () => document.removeEventListener('visibilitychange', visibility));
    this.unbind.push(videoService.subscribeCameraState((state) => this.cameraStateChanged(state)));
    void cameraEffectsStore.load().then(() => {
      if (generation === this.generation) {
        this.refresh();
        this.updatePreviewVisibility();
      }
    }).catch((error: unknown) => {
      if (generation === this.generation) {
        this.failure = error;
        this.refresh();
      }
    });
    this.refresh();
  }

  public async changeDevice(deviceId: string): Promise<void> {
    await this.apply(() => selectCameraDevice(deviceId));
  }

  private get missingBackground(): boolean {
    const { settings, image } = cameraEffectsStore.snapshot;
    return cameraEffectsStore.isLoaded && needsBackgroundImage(settings) && !image;
  }

  private async changeEffects(patch: Partial<CameraEffectSettings>): Promise<void> {
    const { settings, image } = cameraEffectsStore.snapshot;
    if (needsBackgroundImage({ ...settings, ...patch }) && !image) {
      // An unfinished preference is editable, not a failed camera operation.
      this.holdPreviewForImage();
      this.releasePreview();
      videoService.stopCamera();
    }
    await videoService.setCameraEffects(patch);
  }

  /** Saved settings with the framing being edited on top. */
  private framingSettings(): CameraEffectSettings {
    return { ...cameraEffectsStore.snapshot.settings, ...this.framingDraft };
  }

  /** The image's place in the camera frame, in the camera profile's pixels. */
  private framingGeometry(): { frameWidth: number; frameHeight: number; rect: ReturnType<typeof backgroundImageRect> } | null {
    const image = this.element<HTMLImageElement>('camera-effects-image-preview');
    if (!image || image.hidden || !image.naturalWidth || !image.naturalHeight) return null;
    const { cameraWidth, cameraHeight } = videoService.getProfile();
    return {
      frameWidth: cameraWidth,
      frameHeight: cameraHeight,
      rect: backgroundImageRect(cameraWidth, cameraHeight, image.naturalWidth, image.naturalHeight, this.framingSettings()),
    };
  }

  private framingEditable(): boolean {
    return !this.busy && cameraEffectsStore.isLoaded && !!cameraEffectsStore.snapshot.image && this.framingGeometry() !== null;
  }

  private draftFraming(patch: Partial<CameraBackgroundFraming>): void {
    this.framingDraft = { ...this.framingDraft, ...patch };
    this.renderFraming();
  }

  private cancelFramingCommit(): void {
    if (this.framingTimer !== null) clearTimeout(this.framingTimer);
    this.framingTimer = null;
  }

  /** What the draft changes from the saved framing. */
  private framingChanges(): Partial<CameraBackgroundFraming> | null {
    const draft = this.framingDraft;
    if (!draft) return null;
    const saved = cameraEffectsStore.snapshot.settings;
    const changes: Partial<CameraBackgroundFraming> = {};
    for (const key of CAMERA_FRAMING_KEYS) {
      const value = draft[key];
      if (value !== undefined && value !== saved[key]) changes[key] = value;
    }
    return Object.keys(changes).length > 0 ? changes : null;
  }

  /**
   * A gesture is saved once, when it ends. Framing reaches the running camera without
   * reconfiguring it, so saving never marks the control busy: that would flash the editor.
   */
  private commitFraming(): void {
    this.cancelFramingCommit();
    const draft = this.framingDraft;
    const changes = this.framingChanges();
    if (!changes) {
      this.framingDraft = null;
      this.refresh();
      return;
    }
    const generation = this.generation;
    void videoService.setCameraEffects(changes).catch((error: unknown) => {
      if (!isCameraOperationCancelled(error) && generation === this.generation) this.failure = error;
    }).finally(() => {
      if (generation !== this.generation) return;
      if (this.framingDraft === draft) this.framingDraft = null;
      this.refresh();
    });
  }

  private bindFraming(bind: (element: Element, event: string, listener: EventListener) => void): void {
    const frame = this.element<HTMLElement>('camera-effects-framing-frame');
    const image = this.element<HTMLImageElement>('camera-effects-image-preview');
    if (!frame || !image) return;
    bind(image, 'load', () => this.renderFraming());
    bind(frame, 'pointerdown', (event) => {
      if (!(event instanceof PointerEvent) || event.button !== 0 || !this.framingEditable()) return;
      const box = frame.getBoundingClientRect();
      if (!this.framingGeometry() || box.width <= 0 || box.height <= 0) return;
      event.preventDefault();
      this.cancelFramingCommit();
      this.framingDrag = {
        pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
        frameWidth: box.width, frameHeight: box.height,
        imageWidth: image.naturalWidth, imageHeight: image.naturalHeight, framing: this.framingSettings(),
      };
      frame.setPointerCapture(event.pointerId);
      frame.focus({ preventScroll: true });
      frame.classList.add('is-dragging');
    });
    bind(frame, 'pointermove', (event) => {
      const drag = this.framingDrag;
      if (!(event instanceof PointerEvent) || !drag || event.pointerId !== drag.pointerId) return;
      const moved = moveBackground(
        drag.frameWidth, drag.frameHeight, drag.imageWidth, drag.imageHeight, drag.framing,
        event.clientX - drag.startX, event.clientY - drag.startY,
      );
      this.draftFraming({
        backgroundPositionX: clampPosition(moved.backgroundPositionX),
        backgroundPositionY: clampPosition(moved.backgroundPositionY),
      });
    });
    const end = (event: Event) => {
      const drag = this.framingDrag;
      if (!(event instanceof PointerEvent) || !drag || event.pointerId !== drag.pointerId) return;
      this.framingDrag = null;
      frame.classList.remove('is-dragging');
      if (event.type !== 'pointercancel') {
        this.commitFraming();
        return;
      }
      this.framingDraft = null;
      this.refresh();
    };
    bind(frame, 'pointerup', end);
    bind(frame, 'pointercancel', end);
    bind(frame, 'lostpointercapture', end);
    bind(frame, 'keydown', (event) => {
      if (event instanceof KeyboardEvent) this.nudgeFraming(event);
    });
    bind(frame, 'wheel', (event) => {
      if (event instanceof WheelEvent) this.zoomFraming(event, frame);
    });
    bind(frame, 'blur', () => {
      if (this.framingTimer !== null) this.commitFraming();
    });
  }

  /** Arrows move the image the way a drag in that direction would. */
  private nudgeFraming(event: KeyboardEvent): void {
    const step = event.shiftKey ? FRAMING_KEY_STEP_LARGE : FRAMING_KEY_STEP;
    const moves: Partial<Record<string, readonly [number, number]>> = {
      ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step],
    };
    const move = moves[event.key];
    if (!move || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const geometry = this.framingGeometry();
    if (!geometry || this.framingDrag || !this.framingEditable()) return;
    const current = this.framingSettings();
    const { rect, frameWidth, frameHeight } = geometry;
    this.draftFraming({
      backgroundPositionX: rect.width - frameWidth > 0.5 ? clampPosition(current.backgroundPositionX + move[0]) : current.backgroundPositionX,
      backgroundPositionY: rect.height - frameHeight > 0.5 ? clampPosition(current.backgroundPositionY + move[1]) : current.backgroundPositionY,
    });
    this.cancelFramingCommit();
    this.framingTimer = setTimeout(() => this.commitFraming(), FRAMING_COMMIT_DELAY_MS);
  }

  /** The wheel zooms around the pointer; over an editable frame it never scrolls the page. */
  private zoomFraming(event: WheelEvent, frame: HTMLElement): void {
    if (event.deltaY === 0 || this.framingDrag || !this.framingEditable()) return;
    const geometry = this.framingGeometry();
    const image = this.element<HTMLImageElement>('camera-effects-image-preview');
    const box = frame.getBoundingClientRect();
    if (!geometry || !image || box.width <= 0 || box.height <= 0) return;
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? FRAMING_WHEEL_LINE_PX
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? box.height : 1;
    const current = this.framingSettings();
    let zoom = Math.round(current.backgroundZoom * Math.exp(-event.deltaY * unit * FRAMING_WHEEL_RATE));
    // Touchpads send tiny deltas; each one still moves the zoom by at least a step.
    if (zoom === current.backgroundZoom) zoom -= Math.sign(event.deltaY);
    const { frameWidth, frameHeight } = geometry;
    const next = zoomBackgroundAt(
      frameWidth, frameHeight, image.naturalWidth, image.naturalHeight, current, zoom,
      (event.clientX - box.left) / box.width * frameWidth, (event.clientY - box.top) / box.height * frameHeight,
    );
    if (next.backgroundZoom === current.backgroundZoom) return;
    this.draftFraming({
      backgroundZoom: next.backgroundZoom,
      backgroundPositionX: clampPosition(next.backgroundPositionX),
      backgroundPositionY: clampPosition(next.backgroundPositionY),
    });
    this.cancelFramingCommit();
    this.framingTimer = setTimeout(() => this.commitFraming(), FRAMING_COMMIT_DELAY_MS);
  }

  private renderFraming(): void {
    const frame = this.element<HTMLElement>('camera-effects-framing-frame');
    const image = this.element<HTMLImageElement>('camera-effects-image-preview');
    if (!frame || !image) return;
    const settings = this.framingSettings();
    const { cameraWidth, cameraHeight } = videoService.getProfile();
    frame.style.aspectRatio = `${cameraWidth} / ${cameraHeight}`;
    frame.setAttribute('aria-disabled', String(!this.framingEditable()));
    const zoomInput = this.element<HTMLInputElement>('camera-effect-backgroundZoom');
    if (zoomInput && zoomInput.value !== String(settings.backgroundZoom)) zoomInput.value = String(settings.backgroundZoom);
    this.showRangeValue('backgroundZoom', settings.backgroundZoom);
    const value = this.element<HTMLOutputElement>('camera-effects-framing-value');
    if (value) {
      value.value = t('cameraEffects.framingPosition', {
        x: Math.round(settings.backgroundPositionX), y: Math.round(settings.backgroundPositionY),
      });
    }
    const geometry = this.framingGeometry();
    if (!geometry) return;
    const { rect, frameWidth, frameHeight } = geometry;
    image.style.left = `${rect.x / frameWidth * 100}%`;
    image.style.top = `${rect.y / frameHeight * 100}%`;
    image.style.width = `${rect.width / frameWidth * 100}%`;
    image.style.height = `${rect.height / frameHeight * 100}%`;
    frame.classList.toggle('is-movable', rect.width - frameWidth > 0.5 || rect.height - frameHeight > 0.5);
  }

  public activate(): void {
    if (this.active) return;
    this.showPreview();
  }

  public deactivate(): void {
    this.active = false;
    this.previewEnabled = false;
    this.previewAwaitsImage = false;
    this.releasePreview();
  }

  private showPreview(): void {
    this.active = true;
    this.previewEnabled = true;
    this.updatePreviewVisibility();
  }

  private previewIsVisible(): boolean {
    return cameraEffectsStore.isLoaded && !this.missingBackground
      && this.active && this.previewEnabled && this.intersecting && document.visibilityState === 'visible'
      && !!this.root?.isConnected && this.root.checkVisibility({ checkVisibilityCSS: true });
  }

  private updatePreviewVisibility(): void {
    if (this.missingBackground) this.holdPreviewForImage();
    else if (this.previewAwaitsImage) {
      this.previewAwaitsImage = false;
      this.previewEnabled = true;
    }
    if (!this.previewIsVisible()) this.releasePreview();
    else if (!this.previewWanted) void this.startPreview();
    this.refreshStatus();
  }

  private holdPreviewForImage(): void {
    this.previewAwaitsImage ||= this.previewEnabled;
    this.previewEnabled = false;
  }

  public stopPreview(): void {
    this.previewEnabled = false;
    this.releasePreview();
  }

  private releasePreview(): void {
    this.previewGeneration++;
    this.previewWanted = false;
    this.previewAbort?.abort();
    this.previewAbort = null;
    this.previewLease?.release();
    this.previewLease = null;
    this.setPreviewStream(null);
    this.refreshStatus();
  }

  public cleanup(): void {
    this.generation++;
    const pending = this.framingTimer !== null ? this.framingChanges() : null;
    this.cancelFramingCommit();
    // Closing keeps the nudges already shown; a failure surfaces through the camera state.
    if (pending) void videoService.setCameraEffects(pending).catch(() => undefined);
    this.framingDraft = null;
    this.framingDrag = null;
    this.deactivate();
    this.previewEnabled = false;
    this.intersecting = false;
    this.unbind.forEach((off) => off());
    this.unbind = [];
    for (const picker of Object.values(this.colorPickers)) picker.cleanup();
    this.releaseThumbnail();
    this.root = null;
    this.busy = false;
    this.activeActions = 0;
    this.failure = null;
  }

  private async apply(action: () => Promise<void>): Promise<void> {
    const generation = this.generation;
    this.activeActions++;
    this.busy = true;
    this.failure = null;
    this.refresh();
    try {
      await action();
    } catch (error) {
      if (!isCameraOperationCancelled(error) && generation === this.generation) this.failure = error;
    } finally {
      if (generation === this.generation) {
        this.activeActions--;
        this.busy = this.activeActions > 0;
        this.refresh();
        if (this.previewAwaitsImage && !this.missingBackground && !this.failure) this.updatePreviewVisibility();
      }
    }
  }

  private async startPreview(): Promise<void> {
    if (!this.previewIsVisible()) return;
    this.releasePreview();
    this.failure = null;
    this.previewWanted = true;
    this.previewAbort = new AbortController();
    const generation = this.previewGeneration;
    this.refreshStatus();
    try {
      const lease = await videoService.acquireCameraPreview(this.previewAbort.signal);
      if (generation !== this.previewGeneration || !this.previewIsVisible()) {
        lease.release();
        return;
      }
      this.previewLease = lease;
      this.setPreviewStream(lease.stream);
      this.refreshStatus();
    } catch (error) {
      if (generation !== this.previewGeneration) return;
      this.stopPreview();
      if (!isCameraOperationCancelled(error)) this.failure = error;
      this.refreshStatus();
    }
  }

  private cameraStateChanged(state: CameraState): void {
    if (state.error) this.failure = state.error;
    else if (state.status === 'ready') this.failure = null;
    if (this.previewWanted) {
      if (state.status === 'idle' || state.status === 'error') this.stopPreview();
      else this.setPreviewStream(state.stream);
    }
    this.refresh();
  }

  private setPreviewStream(stream: MediaStream | null): void {
    const video = this.element<HTMLVideoElement>('camera-effects-preview');
    if (!video || isShowingStream(video, stream)) return;
    const playback = ++this.previewPlaybackGeneration;
    const started = showInlineStream(video, stream);
    video.hidden = !stream;
    if (stream) {
      const generation = this.previewGeneration;
      void started.catch((error: unknown) => {
        if (generation === this.previewGeneration && playback === this.previewPlaybackGeneration && this.previewWanted) {
          this.stopPreview();
          this.failure = error;
          this.refreshStatus();
        }
      });
    } else {
      video.removeAttribute('src');
      video.load();
    }
  }

  private refresh(): void {
    const root = this.root;
    if (!root) return;
    const { settings, image } = cameraEffectsStore.snapshot;
    const loaded = cameraEffectsStore.isLoaded;
    for (const button of root.querySelectorAll<HTMLButtonElement>('button')) {
      if (button.closest('.color-picker')) continue;
      // Reading help, unfolding and choosing the device (its own row owns that state) never wait for an effect.
      if (button.matches('[data-camera-tuning-toggle], .audio-device-current')) continue;
      button.disabled = !button.hasAttribute('data-camera-help') && (this.busy || (!loaded && !this.failure));
    }
    for (const input of root.querySelectorAll<HTMLInputElement>('input')) {
      if (!input.closest('.color-picker')) input.disabled = this.busy || !loaded;
    }
    for (const card of root.querySelectorAll<HTMLButtonElement>('[data-camera-mode]')) {
      card.setAttribute('aria-pressed', String(card.dataset.cameraMode === settings.mode));
      if (!this.modeAvailable(card.dataset.cameraMode)) {
        card.disabled = true;
        card.setAttribute('aria-describedby', this.id('camera-effects-acceleration'));
      }
    }
    for (const card of root.querySelectorAll<HTMLButtonElement>('[data-camera-background]')) {
      card.setAttribute('aria-pressed', String(card.dataset.cameraBackground === settings.backgroundSource));
    }
    for (const card of root.querySelectorAll<HTMLButtonElement>('[data-camera-focus]')) {
      card.setAttribute('aria-pressed', String(card.dataset.cameraFocus === settings.personFocus));
    }
    root.querySelector('[data-camera-mirror]')?.setAttribute('aria-checked', String(settings.mirror));
    const description = this.element<HTMLElement>('camera-effects-description');
    if (description) description.textContent = t(modeDescriptions[settings.mode]);
    const visible = visiblePanels(settings, !!image);
    for (const panel of root.querySelectorAll<HTMLElement>('[data-camera-panel]')) {
      setSurfaceVisible(panel, visible[panel.dataset.cameraPanel ?? ''] === true, 'panel');
    }
    const framing = this.framingSettings();
    for (const field of ranges) {
      const input = this.element<HTMLInputElement>(`camera-effect-${field.setting}`);
      if (input) input.value = String(framing[field.setting]);
      this.showRangeValue(field.setting, framing[field.setting]);
    }
    for (const setting of ['backgroundColor', 'keyColor'] as const) {
      const picker = this.colorPickers[setting];
      picker.setValue(settings[setting], this.busy);
      picker.setDisabled(!loaded || (this.busy && !picker.isOpen));
    }
    this.renderTuning();
    const imageName = this.element<HTMLElement>('camera-effects-image-name');
    if (imageName) {
      imageName.textContent = image?.name || t('cameraEffects.noImage');
      if (this.layout === 'quick') imageName.title = image?.name ?? '';
    }
    const pick = root.querySelector<HTMLButtonElement>('[data-camera-pick-image]');
    if (pick && this.layout === 'quick') pick.textContent = t(image ? 'cameraEffects.quickChange' : 'cameraEffects.quickChoose');
    const remove = root.querySelector<HTMLButtonElement>('[data-camera-remove-image]');
    if (remove) remove.disabled = this.busy || !image;
    if (this.thumbnailId !== (image?.id ?? null)) {
      this.releaseThumbnail();
      if (image) {
        this.thumbnailUrl = URL.createObjectURL(image.blob);
        this.thumbnailId = image.id;
        for (const thumbnail of this.thumbnails()) {
          thumbnail.src = this.thumbnailUrl;
          thumbnail.hidden = false;
        }
      }
    }
    const framingPanel = root.querySelector<HTMLElement>('[data-camera-framing]');
    if (framingPanel) setSurfaceVisible(framingPanel, !!image, 'panel');
    const reset = root.querySelector<HTMLButtonElement>('[data-camera-framing-reset]');
    if (reset) {
      reset.disabled = this.busy || !image
        || CAMERA_FRAMING_KEYS.every((key) => framing[key] === DEFAULT_CAMERA_EFFECT_SETTINGS[key]);
    }
    this.renderFraming();
    this.refreshStatus();
  }

  /** The framing editor's image and, in the quick menu, the small one beside its name. */
  private thumbnails(): HTMLImageElement[] {
    return Array.from(this.root?.querySelectorAll<HTMLImageElement>('[data-camera-thumbnail]') ?? []);
  }

  private renderTuning(): void {
    const toggle = this.root?.querySelector<HTMLButtonElement>('[data-camera-tuning-toggle]');
    const region = this.element<HTMLElement>('camera-effects-tuning');
    if (!toggle || !region) return;
    toggle.setAttribute('aria-expanded', String(this.tuningOpen));
    const icon = toggle.querySelector<HTMLElement>('[data-camera-tuning-icon]');
    if (icon) icon.textContent = this.tuningOpen ? 'expand_less' : 'expand_more';
    const summary = toggle.querySelector<HTMLElement>('[data-camera-tuning-summary]');
    if (summary) {
      summary.textContent = this.tuningOpen ? '' : t(cameraEffectsStore.snapshot.settings.mode === 'chroma'
        ? 'cameraEffects.quickTuningChroma' : 'cameraEffects.quickTuningImage');
    }
    setSurfaceVisible(region, this.tuningOpen, 'panel');
  }

  private showRangeValue(setting: typeof ranges[number]['setting'], value: number): void {
    const field = ranges.find((entry) => entry.setting === setting);
    if (!field || !this.root) return;
    const output = this.element<HTMLOutputElement>(`camera-effect-${setting}-value`);
    const input = this.element<HTMLInputElement>(`camera-effect-${setting}`);
    if (output) output.value = t(field.unit, { value });
    input?.setAttribute('aria-valuetext', t(field.unit, { value }));
    const { min, max } = CAMERA_EFFECT_RANGES[setting];
    input?.style.setProperty('--slider-progress', `${(value - min) / (max - min) * 100}%`);
  }

  private refreshStatus(): void {
    if (!this.root) return;
    const missingBackground = this.missingBackground;
    if (missingBackground) this.holdPreviewForImage();
    const state = videoService.getCameraState();
    const status = this.element<HTMLElement>('camera-effects-status');
    if (status) {
      status.textContent = missingBackground ? t('cameraEffects.errorImageMissing')
        : this.failure ? cameraDeviceSelectionError(this.failure)
        : this.busy ? t('cameraEffects.applying')
          : !cameraEffectsStore.isLoaded ? t('cameraEffects.loading')
            : this.previewWanted ? t(state.status === 'ready' ? 'cameraEffects.previewActive' : 'cameraEffects.previewStarting')
              : '';
      const failed = missingBackground || !!this.failure;
      status.classList.toggle('is-error', failed);
      // The quick menu shows progress on the preview itself, so its controls never jump under the pointer.
      if (this.layout === 'quick') status.classList.toggle('sr-only', !failed);
    }
    const badge = this.root.querySelector<HTMLElement>('[data-camera-preview-badge]');
    if (badge) {
      badge.hidden = !this.busy && !this.element<HTMLVideoElement>('camera-effects-preview')?.srcObject;
      badge.textContent = t(this.busy ? 'cameraEffects.quickApplying' : 'cameraEffects.quickBadge');
    }
    const toggle = this.root.querySelector<HTMLButtonElement>('[data-camera-preview-toggle]');
    if (toggle) {
      toggle.setAttribute('aria-checked', String(this.previewEnabled));
      toggle.disabled = missingBackground || (!this.previewEnabled && (this.busy || !cameraEffectsStore.isLoaded));
    }
    const placeholder = this.root.querySelector<HTMLElement>('[data-camera-preview-placeholder]');
    if (placeholder) {
      placeholder.hidden = !!this.element<HTMLVideoElement>('camera-effects-preview')?.srcObject;
      placeholder.textContent = t(this.previewEnabled && this.active && !this.failure
        ? 'cameraEffects.previewStarting' : 'cameraEffects.previewOff');
    }
    const actions = this.root.querySelector<HTMLElement>('[data-camera-error-actions]');
    if (actions) actions.hidden = missingBackground || !this.failure || this.failure instanceof CameraPreferenceError;
  }

  private releaseThumbnail(): void {
    for (const thumbnail of this.thumbnails()) {
      thumbnail.removeAttribute('src');
      thumbnail.hidden = true;
    }
    if (this.thumbnailUrl) URL.revokeObjectURL(this.thumbnailUrl);
    this.thumbnailUrl = null;
    this.thumbnailId = null;
  }
}
