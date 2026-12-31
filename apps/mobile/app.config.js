// The phone app's native configuration: `expo prebuild` generates android/ and ios/ from it.
const { readFileSync } = require('node:fs');
const path = require('node:path');

/** The release pipeline writes the version into the desktop's package.json before building (release.yml). */
function releaseVersion() {
  if (process.env.MONKY_VERSION) return process.env.MONKY_VERSION.replace(/^v/, '');
  const client = JSON.parse(readFileSync(path.join(__dirname, '..', 'client', 'package.json'), 'utf8'));
  return client.version;
}

/** Android needs an increasing integer: 3.4.12 → 3_004_012. Betas share their stable's number. */
function versionCode(version) {
  const [major, minor, patch] = version.split(/[.-]/).map(part => Number.parseInt(part, 10) || 0);
  return major * 1_000_000 + minor * 1_000 + patch;
}

const version = releaseVersion();
const BACKGROUND = '#0b0e14';

module.exports = {
  expo: {
    name: 'Monky',
    slug: 'monky',
    scheme: 'monky',
    version,
    orientation: 'default',
    icon: './assets/icon.png',
    userInterfaceStyle: 'dark',
    backgroundColor: BACKGROUND,
    ios: {
      bundleIdentifier: 'com.monky.app',
      buildNumber: String(versionCode(version)),
      supportsTablet: true,
      infoPlist: {
        NSMicrophoneUsageDescription: 'O Monky usa o microfone nas chamadas de voz. / Monky uses the microphone in voice calls.',
        NSCameraUsageDescription: 'O Monky usa a câmera quando você a liga numa chamada. / Monky uses the camera when you turn it on in a call.',
        UIBackgroundModes: ['audio', 'voip'],
        ITSAppUsesNonExemptEncryption: false,
      },
    },
    android: {
      package: 'com.monky.app',
      versionCode: versionCode(version),
      adaptiveIcon: { foregroundImage: './assets/adaptive-icon.png', backgroundColor: BACKGROUND },
      permissions: [
        'android.permission.INTERNET',
        'android.permission.ACCESS_NETWORK_STATE',
        'android.permission.RECORD_AUDIO',
        'android.permission.MODIFY_AUDIO_SETTINGS',
        'android.permission.CAMERA',
        'android.permission.BLUETOOTH_CONNECT',
        'android.permission.WAKE_LOCK',
        'android.permission.POST_NOTIFICATIONS',
        'android.permission.FOREGROUND_SERVICE',
        'android.permission.FOREGROUND_SERVICE_MICROPHONE',
        'android.permission.FOREGROUND_SERVICE_CAMERA',
        'android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION',
      ],
      predictiveBackGestureEnabled: true,
    },
    plugins: [
      // Monky servers are often reached by IP on a home network, over plain ws:// as on the desktop.
      ['expo-build-properties', { android: { usesCleartextTraffic: true } }],
      '@config-plugins/react-native-webrtc',
      './plugins/withScreenShareNotification',
      './plugins/withPictureInPicture',
      'react-native-quick-crypto',
      'expo-secure-store',
      'expo-localization',
      // The microphone and camera texts stay the ones above: `false` here would block the call permissions.
      ['expo-image-picker', {
        photosPermission: 'O Monky abre suas fotos quando você escolhe uma para enviar ou usar de avatar. / Monky opens your photos when you pick one to send or use as your avatar.',
        cameraPermission: 'O Monky usa a câmera quando você a liga numa chamada ou tira uma foto para enviar. / Monky uses the camera when you turn it on in a call or take a photo to send.',
      }],
      // Videos play inside the chat. No options: `false` here would drop the background audio calls need on iOS.
      'expo-video',
      ['expo-audio', { enableBackgroundPlayback: false }],
      ['expo-splash-screen', { image: './assets/splash-icon.png', imageWidth: 160, backgroundColor: BACKGROUND }],
    ],
  },
};
