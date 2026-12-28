// Voice activity on the phone: the ring lights and the voice goes out while the person speaks, read from
// WebRTC's own measure of the microphone. Before it, the phone never lit its own ring ("a borda não fica verde").
const assert = require('node:assert/strict');
const test = require('node:test');
const {
  FLOOR_WINDOW_MS, MIN_SPEECH_LEVEL, VOICE_POLL_MS, VOICE_RELEASE_MS, VoiceActivityDetector, levelBetween, microphoneEnergy,
} = require('../src/app/call/voiceActivity.ts');
const {
  PHONE_MICROPHONE, SYSTEM_DEFAULT, deviceForMicrophone, findSavedDevice, microphoneChoice, microphoneDevices, readCallAudio,
  restoreSavedCallDevice, savedCallDevice,
} = require('../src/app/call/callAudio.ts');

/** Feeds `level` every poll for `ms`, from `start`; returns the time it ended and whether it was speaking. */
function feed(detector, level, start, ms) {
  let now = start;
  let active = false;
  for (; now < start + ms; now += VOICE_POLL_MS) active = detector.update(level, now);
  return { now, active };
}

test('the microphone level comes from the sender’s media-source stats, as squared level over time', () => {
  const stats = new Map([
    ['out', { type: 'outbound-rtp', kind: 'audio', bytesSent: 10 }],
    ['src', { type: 'media-source', kind: 'audio', totalAudioEnergy: 0.5, totalSamplesDuration: 2 }],
  ]);
  assert.deepEqual(microphoneEnergy(stats.values()), { energy: 0.5, duration: 2 });
  assert.equal(microphoneEnergy([{ type: 'media-source', kind: 'video', totalAudioEnergy: 1, totalSamplesDuration: 1 }]), null);
  assert.equal(microphoneEnergy([{ type: 'media-source', kind: 'audio' }]), null, 'a phone that doesn’t report it is not measured');
  // 0.04 squared over 50 ms: the level heard in that span.
  assert.ok(Math.abs(levelBetween({ energy: 1, duration: 10 }, { energy: 1 + 0.04 ** 2 * 0.05, duration: 10.05 }) - 0.04) < 1e-9);
  assert.equal(levelBetween({ energy: 1, duration: 10 }, { energy: 1, duration: 10 }), null, 'no time passed');
});

test('speech over a quiet room lights up at once and holds through short pauses', () => {
  const detector = new VoiceActivityDetector();
  let { now } = feed(detector, 0.002, 0, 1000);
  assert.equal(detector.update(0.002, now), false, 'room noise is not speech');
  assert.equal(detector.update(0.08, now += VOICE_POLL_MS), true, 'the first word opens it');
  assert.equal(detector.update(0.002, now += VOICE_POLL_MS), true, 'a pause between words keeps it');
  ({ now } = feed(detector, 0.002, now, VOICE_RELEASE_MS));
  assert.equal(detector.update(0.002, now), false, 'silence longer than the tail closes it');
});

test('a louder room raises the threshold, and silence never counts as speech', () => {
  const detector = new VoiceActivityDetector();
  assert.equal(feed(detector, MIN_SPEECH_LEVEL * 0.9, 0, 2000).active, false, 'below the minimum is never speech');
  const fan = new VoiceActivityDetector();
  // The fan turned on: after the floor window it is the room, not a voice.
  const { now, active } = feed(fan, 0.03, 0, FLOOR_WINDOW_MS + 1000);
  assert.equal(active, false);
  assert.equal(fan.update(0.2, now), true, 'a voice over the fan still opens it');
});

test('the call devices keep only what can carry a call, the phone’s own first, an empty id as none', () => {
  const audio = readCallAudio({
    devices: [
      { id: '7', kind: 'bluetooth', name: ' JBL Tune ', microphone: true },
      { id: '1', kind: 'speaker', name: 'Pixel 7', microphone: false },
      { id: '9', kind: 'a2dp', name: 'Speaker only' },
      { id: '', kind: 'wired', name: '' },
      { id: '2', kind: 'earpiece', name: 'Pixel 7' },
    ],
    current: '7',
    chosen: '',
  });
  assert.deepEqual(audio.devices.map(device => device.id), ['1', '2', '7']);
  assert.equal(audio.devices[2].name, 'JBL Tune');
  assert.deepEqual(audio.devices.map(device => device.microphone), [false, false, true], 'only a real true is a headset microphone');
  assert.equal(audio.current, '7');
  assert.equal(audio.chosen, null, 'iOS sends an empty id for the automatic choice');
  assert.equal(readCallAudio({ devices: [], current: '7', chosen: '7' }).current, null, 'an id must be one of the devices');
});

test('the microphone list picks the device the phone will use: a call hears and plays on one device', () => {
  const audio = readCallAudio({ devices: [
    { id: '1', kind: 'speaker', name: '', microphone: false },
    { id: '2', kind: 'earpiece', name: '', microphone: false },
    { id: '3', kind: 'wired', name: 'Headphones', microphone: false },
    { id: '4', kind: 'bluetooth', name: 'JBL', microphone: true },
  ], current: '4', chosen: '4' });
  const device = id => audio.devices.find(entry => entry.id === id);
  assert.deepEqual(microphoneDevices(audio).map(entry => entry.id), ['4'], 'headphones without a microphone are not microphones');
  assert.equal(microphoneChoice(device('4')), '4');
  assert.equal(microphoneChoice(device('3')), PHONE_MICROPHONE, 'headphones without a microphone hear with the phone');
  assert.equal(microphoneChoice(null), SYSTEM_DEFAULT);
  assert.equal(deviceForMicrophone(audio, PHONE_MICROPHONE, device('4')).id, '1', 'leaving the Bluetooth microphone moves the call to the speaker');
  assert.equal(deviceForMicrophone(audio, PHONE_MICROPHONE, device('3')).id, '3', 'headphones already hear with the phone: they stay');
  assert.equal(deviceForMicrophone(audio, PHONE_MICROPHONE, device('2')).id, '2', 'the earpiece stays');
  assert.equal(deviceForMicrophone(audio, '4', device('1')).id, '4');
  assert.equal(deviceForMicrophone(audio, SYSTEM_DEFAULT, device('4')), null);
});

test('the device picked is kept between calls by kind and name, as Android numbers it again each time', () => {
  const audio = readCallAudio({ devices: [
    { id: '11', kind: 'speaker', name: 'Pixel 7', microphone: false },
    { id: '12', kind: 'bluetooth', name: 'JBL', microphone: true },
  ], current: '11', chosen: '' });
  const bluetooth = audio.devices[1];
  assert.deepEqual(savedCallDevice(bluetooth), { kind: 'bluetooth', name: 'JBL' });
  assert.deepEqual(savedCallDevice(audio.devices[0]), { kind: 'speaker', name: '' }, 'the phone’s own devices go by kind');
  assert.equal(findSavedDevice(audio, { kind: 'bluetooth', name: 'JBL' }).id, '12');
  assert.equal(findSavedDevice(audio, { kind: 'speaker', name: '' }).id, '11');
  assert.equal(findSavedDevice(audio, { kind: 'bluetooth', name: 'Other headset' }), null, 'another headset is not the one picked');
  assert.equal(findSavedDevice(audio, null), null);
  assert.deepEqual(restoreSavedCallDevice({ kind: 'usb', name: 'Dongle' }), { kind: 'usb', name: 'Dongle' });
  assert.equal(restoreSavedCallDevice({ kind: 'a2dp', name: 'x' }), null);
  assert.equal(restoreSavedCallDevice('bluetooth'), null);
});
