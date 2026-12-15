// The notification Android shows while the phone shares its screen belongs to react-native-webrtc's capture
// service, which reads its texts from these resources. The app's own resources take their place, in English
// and Portuguese. Android picks them by the phone's language.
const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('expo/config-plugins');

const TEXTS = {
  values: {
    title: 'Sharing your screen',
    text: 'Monky is sending your screen to the call.',
    channel: 'Screen sharing',
  },
  'values-pt': {
    title: 'Compartilhando a tela',
    text: 'O Monky está enviando a sua tela para a chamada.',
    channel: 'Compartilhamento de tela',
  },
};

const escape = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/'/g, "\\'");

function resources({ title, text, channel }) {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<resources>',
    `  <string name="media_projection_notification_title">${escape(title)}</string>`,
    `  <string name="media_projection_notification_text">${escape(text)}</string>`,
    `  <string name="ongoing_notification_channel_name">${escape(channel)}</string>`,
    '</resources>',
    '',
  ].join('\n');
}

module.exports = function withScreenShareNotification(config) {
  return withDangerousMod(config, ['android', async mod => {
    const res = path.join(mod.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res');
    for (const [folder, texts] of Object.entries(TEXTS)) {
      fs.mkdirSync(path.join(res, folder), { recursive: true });
      fs.writeFileSync(path.join(res, folder, 'monky_screen_share.xml'), resources(texts));
    }
    return mod;
  }]);
};
