<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { data } from '../../../download.data';
import type { ReleaseAsset, ReleaseInfo } from '../../../download.data';
import { detectOs, WEB_APP_URL, type OsKey } from '../lib/site';
import SiteIcon from './SiteIcon.vue';

const props = defineProps<{ lang?: string }>();
const isEn = computed(() => props.lang === 'en');

const t = computed(() =>
  isEn.value
    ? {
        stable: 'Stable',
        beta: 'Beta',
        stableHint: 'Recommended for everyone.',
        betaHint: 'Ships earlier, may still have rough edges.',
        version: 'Version',
        released: 'released on',
        windows: 'Windows 10/11 (64-bit)',
        mac: 'macOS',
        installer: 'Installer',
        installerHint: 'Lets you pick the folder and creates shortcuts.',
        portable: 'Portable',
        portableHint: 'Installs nothing — just run the file.',
        appleSilicon: 'Apple Silicon',
        appleSiliconHint: 'M1, M2, M3 and newer.',
        intel: 'Intel',
        intelHint: 'Macs with an Intel processor.',
        android: 'Android',
        apk: 'APK',
        apkHint: 'Android 7.0 or newer. Allow installing from this source when Android asks.',
        ios: 'iPhone and iPad',
        ipa: 'IPA (manual install)',
        ipaHint: 'No Apple signature: install it from a computer with AltStore or Sideloadly. iOS 16.4 or newer.',
        recommended: 'Detected on your system',
        web: 'In the browser',
        webBody: 'Nothing to install, also on Linux. It only joins servers with a secure connection (wss://).',
        webOpen: 'Open the web version',
        linuxTitle: 'On Linux?',
        linuxBody:
          'There is no desktop build for Linux yet, but the server runs there through the CLI below.',
        cliTitle: 'Server CLI',
        cliBody:
          'Host a server on a VPS or on a machine with no desktop app. Requires Node.js 22 or newer.',
        cliManual: 'Without the install script, or on Windows',
        copy: 'Copy',
        copied: 'Copied!',
        allFiles: 'See every file in this release',
        unavailableTitle: 'Download links unavailable',
        unavailableBody:
          'This page could not read the releases while it was built. Grab the files straight from GitHub:',
        openReleases: 'Open releases on GitHub',
      }
    : {
        stable: 'Estável',
        beta: 'Beta',
        stableHint: 'Recomendada para todo mundo.',
        betaHint: 'Sai antes, mas ainda pode ter arestas.',
        version: 'Versão',
        released: 'publicada em',
        windows: 'Windows 10/11 (64 bits)',
        mac: 'macOS',
        installer: 'Instalador',
        installerHint: 'Deixa escolher a pasta e cria atalhos.',
        portable: 'Portátil',
        portableHint: 'Não instala nada — é só executar.',
        appleSilicon: 'Apple Silicon',
        appleSiliconHint: 'M1, M2, M3 e mais novos.',
        intel: 'Intel',
        intelHint: 'Macs com processador Intel.',
        android: 'Android',
        apk: 'APK',
        apkHint: 'Android 7.0 ou mais novo. Permita instalar desta fonte quando o Android pedir.',
        ios: 'iPhone e iPad',
        ipa: 'IPA (instalação manual)',
        ipaHint: 'Sem assinatura da Apple: instale pelo computador com o AltStore ou o Sideloadly. iOS 16.4 ou mais novo.',
        recommended: 'Detectado no seu sistema',
        web: 'No navegador',
        webBody: 'Sem instalar nada, inclusive no Linux. Só entra em servidores com conexão segura (wss://).',
        webOpen: 'Abrir a versão web',
        linuxTitle: 'Está no Linux?',
        linuxBody:
          'Ainda não existe build do app para Linux, mas o servidor roda por lá através do CLI abaixo.',
        cliTitle: 'CLI do servidor',
        cliBody:
          'Para hospedar um servidor em uma VPS ou em uma máquina sem o app. Precisa do Node.js 22 ou mais novo.',
        cliManual: 'Sem o script de instalação, ou no Windows',
        copy: 'Copiar',
        copied: 'Copiado!',
        allFiles: 'Ver todos os arquivos desta release',
        unavailableTitle: 'Links de download indisponíveis',
        unavailableBody:
          'Esta página não conseguiu ler as releases enquanto foi gerada. Baixe direto do GitHub:',
        openReleases: 'Abrir as releases no GitHub',
      },
);

const channel = ref<'stable' | 'beta'>('stable');
const release = computed<ReleaseInfo | null>(() =>
  channel.value === 'beta' ? data.beta : data.stable,
);

const detectedOs = ref<OsKey | null>(null);

onMounted(() => { detectedOs.value = detectOs(); });

// macOS architecture is not exposed outside Chromium, so both Macs are always
// offered instead of guessing and sending half the users the wrong file.
const platforms = computed(() => {
  const current = release.value;
  if (!current) return [];

  return [
    {
      key: 'windows' as OsKey,
      title: t.value.windows,
      options: [
        {
          asset: current.winSetup,
          label: t.value.installer,
          hint: t.value.installerHint,
          primary: true,
        },
        {
          asset: current.winPortable,
          label: t.value.portable,
          hint: t.value.portableHint,
          primary: false,
        },
      ],
    },
    {
      key: 'mac' as OsKey,
      title: t.value.mac,
      options: [
        {
          asset: current.macArm64,
          label: t.value.appleSilicon,
          hint: t.value.appleSiliconHint,
          primary: true,
        },
        { asset: current.macX64, label: t.value.intel, hint: t.value.intelHint, primary: false },
      ],
    },
    {
      key: 'android' as OsKey,
      title: t.value.android,
      options: [{ asset: current.android, label: t.value.apk, hint: t.value.apkHint, primary: true }],
    },
    {
      key: 'ios' as OsKey,
      title: t.value.ios,
      // Not a one-tap install, so it never looks like the main way in.
      options: [{ asset: current.ios, label: t.value.ipa, hint: t.value.ipaHint, primary: false }],
    },
  ]
    .map((platform) => ({
      ...platform,
      options: platform.options.filter(
        (option): option is typeof option & { asset: ReleaseAsset } => option.asset !== null,
      ),
      detected: detectedOs.value === platform.key,
    }))
    .filter((platform) => platform.options.length > 0)
    .sort((a, b) => Number(b.detected) - Number(a.detected));
});

// The install script resolves the newest release on its own, so it never goes
// stale; the npm URL is the fallback for machines without bash.
const cliScript = computed(() =>
  channel.value === 'beta'
    ? 'curl -fsSL https://monkyorg.github.io/install.sh | bash -s -- --beta'
    : 'curl -fsSL https://monkyorg.github.io/install.sh | bash',
);

// `--allow-scripts=mediasoup` releases the postinstall that builds the SFU
// worker, which npm 12 blocks by default.
const cliNpm = computed(() =>
  release.value?.cli ? `npm install -g --allow-scripts=mediasoup ${release.value.cli.url}` : '',
);

const copied = ref('');

async function copyCommand(key: string, command: string) {
  if (!command) return;
  try {
    await navigator.clipboard.writeText(command);
    copied.value = key;
    setTimeout(() => {
      if (copied.value === key) copied.value = '';
    }, 2000);
  } catch {
    copied.value = '';
  }
}

function formatSize(asset: ReleaseAsset) {
  return `${(asset.size / 1024 / 1024).toFixed(1)} MB`;
}

// A fixed time zone keeps the server-rendered HTML identical to what the
// browser renders, which would otherwise break hydration.
function formatDate(iso: string) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString(isEn.value ? 'en-US' : 'pt-BR', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
</script>

<template>
  <div v-if="!data.stable" class="dl-unavailable">
    <strong>{{ t.unavailableTitle }}</strong>
    <p>{{ t.unavailableBody }}</p>
    <a class="dl-button dl-primary" :href="data.releasesUrl">{{ t.openReleases }}</a>
  </div>

  <template v-else>
    <div v-if="data.beta" class="dl-channels">
      <button
        type="button"
        :class="['dl-channel', { 'dl-active': channel === 'stable' }]"
        :aria-pressed="channel === 'stable'"
        @click="channel = 'stable'"
      >
        {{ t.stable }}
      </button>
      <button
        type="button"
        :class="['dl-channel', { 'dl-active': channel === 'beta' }]"
        :aria-pressed="channel === 'beta'"
        @click="channel = 'beta'"
      >
        {{ t.beta }}
      </button>
    </div>

    <p v-if="release" class="dl-meta">
      {{ channel === 'beta' ? t.betaHint : t.stableHint }}
      <span class="dl-version">
        {{ t.version }} <a :href="release.url">{{ release.tag }}</a>
        <template v-if="release.publishedAt">
          — {{ t.released }} {{ formatDate(release.publishedAt) }}</template
        >
      </span>
    </p>

    <div class="dl-grid">
      <section v-for="platform in platforms" :key="platform.key" class="dl-card" :class="{ 'dl-detected': platform.detected }">
        <header class="dl-card-head">
          <SiteIcon :name="platform.key" />
          <h3>{{ platform.title }}</h3>
          <span v-if="platform.detected" class="dl-badge">{{ t.recommended }}</span>
        </header>

        <a
          v-for="option in platform.options"
          :key="option.asset.name"
          class="dl-button"
          :class="option.primary ? 'dl-primary' : 'dl-secondary'"
          :href="option.asset.url"
        >
          <span class="dl-button-label">{{ option.label }}</span>
          <span class="dl-button-hint">{{ option.hint }} · {{ formatSize(option.asset) }}</span>
        </a>
      </section>
      <section class="dl-card">
        <header class="dl-card-head"><SiteIcon name="globe" /><h3>{{ t.web }}</h3></header>
        <a class="dl-button dl-secondary" :href="WEB_APP_URL">
          <span class="dl-button-label">{{ t.webOpen }}</span>
          <span class="dl-button-hint">{{ t.webBody }}</span>
        </a>
      </section>
    </div>

    <div v-if="detectedOs === 'linux'" class="dl-note">
      <strong>{{ t.linuxTitle }}</strong>
      <p>{{ t.linuxBody }}</p>
    </div>

    <section class="dl-cli">
      <h3>{{ t.cliTitle }}</h3>
      <p>{{ t.cliBody }}</p>
      <div class="dl-command">
        <code>{{ cliScript }}</code>
        <button type="button" class="dl-copy" @click="copyCommand('script', cliScript)">
          {{ copied === 'script' ? t.copied : t.copy }}
        </button>
      </div>

      <details v-if="cliNpm" class="dl-manual">
        <summary>{{ t.cliManual }}</summary>
        <div class="dl-command">
          <code>{{ cliNpm }}</code>
          <button type="button" class="dl-copy" @click="copyCommand('npm', cliNpm)">
            {{ copied === 'npm' ? t.copied : t.copy }}
          </button>
        </div>
      </details>
    </section>

    <p class="dl-links">
      <a :href="release?.url || data.releasesUrl">{{ t.allFiles }}</a>
    </p>
  </template>
</template>

<style scoped>
.dl-channels { display: inline-flex; gap: 4px; margin: 28px 0 14px; padding: 4px; border: 1px solid var(--mk-line-strong); border-radius: 12px; }
.dl-channel { min-height: 40px; padding: 6px 20px; border-radius: 8px; font-size: 14px; font-weight: 600; color: var(--vp-c-text-2); transition: color .2s, background-color .2s; }
.dl-channel:hover { color: var(--vp-c-text-1); }
.dl-channel.dl-active { background: var(--mk-indigo); color: #fff; }

.dl-meta { margin: 0 0 24px; font-size: 14px; color: var(--vp-c-text-2); }
.dl-version { display: block; margin-top: 2px; }

.dl-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; }
.dl-card { padding: 20px; border: 1px solid var(--vp-c-divider); border-radius: 14px; }
.dl-card.dl-detected { grid-column: 1 / -1; border-color: var(--mk-indigo); background: var(--vp-c-brand-soft); }
.dl-card-head { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 16px; }
.dl-card-head h3, .dl-cli h3 { margin: 0; padding: 0; border: 0; font-size: 18px; line-height: 1.3; }
.dl-badge { padding: 2px 10px; border-radius: 20px; background: var(--mk-amber); font-size: 12px; font-weight: 600; color: #261503; white-space: nowrap; }

.dl-button { display: block; margin-bottom: 10px; padding: 12px 16px; border: 1px solid transparent; border-radius: 10px; font-weight: 600; text-decoration: none; transition: background-color .2s, border-color .2s; }
.dl-button:last-child { margin-bottom: 0; }
.dl-button:hover { text-decoration: none; }
.dl-primary, .dl-copy { background: var(--mk-indigo); color: #fff; }
.dl-primary:hover, .dl-copy:hover { background: var(--mk-indigo-deep); color: #fff; }
.dl-secondary { border-color: var(--mk-line-strong); background: var(--vp-c-bg); color: var(--vp-c-text-1); }
.dl-secondary:hover { border-color: var(--vp-c-brand-1); color: var(--vp-c-text-1); }
.dl-button-label { display: block; font-size: 15px; }
.dl-button-hint { display: block; margin-top: 2px; font-size: 13px; font-weight: 400; line-height: 1.5; }
.dl-secondary .dl-button-hint { color: var(--vp-c-text-2); }

.dl-note, .dl-unavailable, .dl-cli { margin-top: 24px; padding: 20px; border: 1px solid var(--vp-c-divider); border-radius: 14px; background: var(--vp-c-bg-soft); }
.dl-note p, .dl-unavailable p, .dl-cli p { margin: 6px 0 14px; font-size: 14px; color: var(--vp-c-text-2); }
.dl-note p { margin-bottom: 0; }
.dl-unavailable .dl-button { max-width: 260px; text-align: center; }

.dl-command { display: flex; align-items: stretch; gap: 8px; margin-bottom: 12px; }
.dl-command code { flex: 1; overflow-x: auto; padding: 11px 14px; border-radius: 8px; background: #14171f; font-size: 13px; color: #f5c47b; white-space: nowrap; }
.dl-copy { flex-shrink: 0; min-height: 40px; padding: 0 18px; border-radius: 8px; font-size: 13px; font-weight: 600; }
.dl-manual summary { margin-bottom: 10px; cursor: pointer; font-size: 13px; color: var(--vp-c-text-2); }
.dl-links { margin-top: 24px; font-size: 14px; }

@media (min-width: 640px) {
  .dl-detected { display: grid; grid-template-columns: 1fr 1fr; gap: 0 12px; }
  .dl-detected .dl-card-head { grid-column: 1 / -1; }
  .dl-detected .dl-button { margin-bottom: 0; }
}
@media (max-width: 640px) { .dl-command { flex-direction: column; } }
</style>
