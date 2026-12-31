// A watched screen floats over other apps (modules/monky-call, FloatingScreen): the app's own activity has to
// declare it, and to take the size changes of the small window itself instead of being started again.
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

const SIZE_CHANGES = ['screenSize', 'smallestScreenSize', 'screenLayout', 'orientation'];

module.exports = function withPictureInPicture(config) {
  return withAndroidManifest(config, mod => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);
    const handled = (activity.$['android:configChanges'] ?? '').split('|').filter(Boolean);
    activity.$['android:configChanges'] = [...new Set([...handled, ...SIZE_CHANGES])].join('|');
    activity.$['android:supportsPictureInPicture'] = 'true';
    return mod;
  });
};
