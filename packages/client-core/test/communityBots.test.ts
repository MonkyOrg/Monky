import assert from 'node:assert/strict';
import { test } from 'node:test';
import { communitySnapshotSchema, eventTimeInZone, type ServerEventPublic } from '@monky/shared';
import {
  communityBannerItems, communityLiveCount, communityUpcomingCount, eventSchedule, nativeFormCreatePayload, nativeFormDetailsValid,
  nativeFormFields, nativeFormFieldsValid, newNativeFormDraftField, restoreBotUserPreferences, updateBotPreferences,
  type NativeFormDraftField,
} from '../src';

const event = (id: string, status: ServerEventPublic['status'], occurrence = 10): ServerEventPublic => ({
  id, title: id, description: '', location: { kind: 'external', label: 'Praça' }, startsAt: 10, endsAt: 20, repeat: 'none',
  timeZone: 'UTC', creatorUserId: 'ana', imageUrl: null, imageUrls: [], status, revision: 1, occurrence, anchorStartsAt: 10,
  startedAt: null, endedAt: null, createdAt: 1, audience: { visibility: 'public' }, interested: false, interestedCount: 0,
});

test('an event form is checked in the order the desktop and the phone show it', () => {
  const base = { title: 'Noite de jogos', timeZone: 'UTC', starts: '2030-01-02T20:00', endDate: '2030-01-02', endTime: '21:00', isNew: true, now: 0 };
  assert.deepEqual(eventSchedule({ ...base, title: '  ' }), { ok: false, problem: 'titleRequired' });
  assert.deepEqual(eventSchedule({ ...base, timeZone: 'Lugar/Nenhum' }), { ok: false, problem: 'timeZoneInvalid' });
  assert.deepEqual(eventSchedule({ ...base, endTime: '' }), { ok: false, problem: 'endRequired' });
  assert.deepEqual(eventSchedule({ ...base, endTime: '19:00' }), { ok: false, problem: 'endAfterStart' });
  const startsAt = eventTimeInZone(base.starts, 'UTC');
  // A new event starts in the future; one already saved may keep a start that passed.
  assert.deepEqual(eventSchedule({ ...base, now: startsAt }), { ok: false, problem: 'futureRequired' });
  assert.deepEqual(eventSchedule({ ...base, now: startsAt, isNew: false }),
    { ok: true, startsAt, endsAt: eventTimeInZone('2030-01-02T21:00', 'UTC') });
});

test('a live form is published only with named questions and distinct choices', () => {
  const choice: NativeFormDraftField = { ...newNativeFormDraftField(2), label: 'Turno', type: 'dropdown', choices: ['Manhã', 'Tarde'] };
  const text: NativeFormDraftField = { ...newNativeFormDraftField(1), label: 'Apelido' };
  assert.equal(nativeFormFieldsValid([text, choice]), true);
  assert.equal(nativeFormFieldsValid([{ ...text, label: ' ' }]), false);
  assert.equal(nativeFormFieldsValid([{ ...choice, choices: ['Manhã', ' manhã '] }]), false);
  assert.equal(nativeFormFieldsValid([{ ...choice, choices: ['Manhã'] }]), false);
  // Choices typed for a choice question stay while it is a text one, and are not sent.
  assert.equal(nativeFormFieldsValid([{ ...text, choices: [] }]), true);
  assert.deepEqual(nativeFormFields([choice]), [{
    name: 'field_2', label: 'Turno', required: true, type: 'select', presentation: 'dropdown',
    choices: [{ value: 'choice_1', label: 'Manhã' }, { value: 'choice_2', label: 'Tarde' }],
  }]);
  assert.equal(nativeFormFields([{ ...choice, type: 'multi_select' }])[0]?.type, 'multi-select');
  assert.equal(nativeFormDetailsValid({ title: 'Inscrição', description: '', duration: '0', unit: 'hours' }), false);
  assert.equal(nativeFormDetailsValid({ title: 'Inscrição', description: '', duration: '31', unit: 'days' }), false);
  const payload = nativeFormCreatePayload({
    channelId: 'geral', title: ' Inscrição ', description: '  ', duration: '2', unit: 'hours', anonymous: true,
    fields: [text], audience: { visibility: 'public' },
  });
  assert.equal(payload.durationMinutes, 120);
  assert.equal(payload.form.title, 'Inscrição');
  assert.equal(payload.form.description, undefined);
  assert.equal(payload.form.anonymous, true);
});

test('the community banner shows what runs now, without what the person closed', () => {
  const snapshot = communitySnapshotSchema.parse({
    settings: { eventsEnabled: true, bannerUrl: null },
    events: [event('soon', 'scheduled'), event('live', 'active', 50), event('over', 'ended')],
    liveActions: [], polls: [], nativeForms: [],
  });
  assert.deepEqual(communityBannerItems(snapshot, new Set()).map(item => item.key), ['event:live:50']);
  assert.deepEqual(communityBannerItems(snapshot, new Set(['event:live:50'])), []);
  // The next occurrence of the same event is a new banner.
  assert.equal(communityBannerItems(snapshot, new Set(['event:live:10'])).length, 1);
  assert.equal(communityUpcomingCount(snapshot), 2);
  assert.equal(communityLiveCount(snapshot), 0);
  assert.deepEqual(communityBannerItems(null, new Set()), []);
});

test('a bot\'s personal settings and language are kept per scope and survive a restart', () => {
  const empty = { user: {}, locales: {} };
  const saved = updateBotPreferences(empty, 'scope-a', { saudacao: 'oi' }, 'en');
  assert.equal(saved.customChanged, true);
  assert.deepEqual(saved.user['scope-a'], { saudacao: 'oi' });
  assert.equal(saved.locales['scope-a'], 'en');
  const followed = updateBotPreferences(saved, 'scope-a', { saudacao: 'oi' }, 'auto');
  assert.equal(followed.customChanged, true);
  assert.equal(Object.keys(followed.locales).length, 0);
  assert.equal(updateBotPreferences(followed, 'scope-a', { saudacao: 'oi' }, 'auto').customChanged, false);
  assert.deepEqual(restoreBotUserPreferences(JSON.parse(JSON.stringify(saved.user))), saved.user);
  assert.equal(restoreBotUserPreferences(['not', 'a', 'map']), null);
});
