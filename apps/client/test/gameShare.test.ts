import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { UserActivity } from '@monky/shared';
import {
  canAskToWatchGame, gameSessionKey, shouldSuggestGameShare, type AskToWatchContext, type SuggestShareContext,
} from '../src/renderer/core/gameShareEligibility';
import { GameWindowFollower, gameWindowIds, nextGameWindowId, type ListedWindow } from '../src/main/gameWindows';

const game: UserActivity = { source: 'steam', appId: 606150, name: 'Moonlighter', startedAt: 1 };

function context(overrides: Partial<AskToWatchContext> = {}): AskToWatchContext {
  return {
    isSelf: false,
    activity: game,
    features: ['game-activity', 'game-share-request'],
    myVoiceChannelId: 'voice-1',
    targetVoiceStates: [{ channelId: 'voice-1', isScreenSharing: false }],
    ...overrides,
  };
}

test('the ask shows only for a playing person in the same call who is not on screen yet (#763)', () => {
  assert.equal(canAskToWatchGame(context()), true);
  assert.equal(canAskToWatchGame(context({ isSelf: true })), false);
  assert.equal(canAskToWatchGame(context({ activity: null })), false);
  assert.equal(canAskToWatchGame(context({ features: ['game-activity'] })), false, 'server without the feature');
  assert.equal(canAskToWatchGame(context({ myVoiceChannelId: null })), false, 'asker not in a call');
  assert.equal(canAskToWatchGame(context({ targetVoiceStates: [{ channelId: 'voice-2', isScreenSharing: false }] })), false);
  assert.equal(canAskToWatchGame(context({ targetVoiceStates: [] })), false, 'player not in a call');
  // Already sharing anything, on any device: watching is enough, there is nothing to ask.
  assert.equal(canAskToWatchGame(context({ targetVoiceStates: [
    { channelId: 'voice-1', isScreenSharing: false }, { channelId: 'voice-1', isScreenSharing: true },
  ] })), false);
});

function suggestion(overrides: Partial<SuggestShareContext> = {}): SuggestShareContext {
  return { enabled: true, activity: game, inVoiceChannel: true, isScreenSharing: false, ...overrides };
}

test('the voice panel offers to stream the game only in a call and off screen (#763)', () => {
  assert.equal(shouldSuggestGameShare(suggestion()), true);
  assert.equal(shouldSuggestGameShare(suggestion({ enabled: false })), false, 'turned off in the settings');
  assert.equal(shouldSuggestGameShare(suggestion({ activity: null })), false, 'no game, nothing to suggest');
  assert.equal(shouldSuggestGameShare(suggestion({ inVoiceChannel: false })), false, 'nobody to share with outside a call');
  assert.equal(shouldSuggestGameShare(suggestion({ isScreenSharing: true })), false, 'already on screen');
  // The same game opened again is a new launch, so the row is rebuilt for it.
  assert.notEqual(gameSessionKey({ ...game, startedAt: 2 }), gameSessionKey(game));
});

function listed(id: string, processPath: string, flags: Partial<ListedWindow['window']> = {}): ListedWindow {
  return { id, window: { processPath, isVisible: true, isIconic: false, isCloaked: false, isToolWindow: false, ...flags } };
}

test('game windows are the ones whose executable lives under the install folder (#763)', () => {
  const folder = 'C:/Program Files (x86)/Steam/steamapps/common/Moonlighter';
  const windows = [
    listed('game', 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Moonlighter\\Moonlighter.exe'),
    listed('nested', 'c:\\program files (x86)\\steam\\steamapps\\common\\moonlighter\\bin\\x64\\Helper.exe'),
    listed('sibling', 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Moonlighter Tools\\Editor.exe'),
    listed('browser', 'C:\\Program Files\\Browser\\browser.exe'),
    listed('minimized', 'D:\\Games\\SteamLibrary\\steamapps\\common\\Moonlighter\\Moonlighter.exe', { isVisible: false, isIconic: true }),
    listed('hidden', 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Moonlighter\\Crash.exe', { isVisible: false }),
    listed('cloaked', 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Moonlighter\\Moonlighter.exe', { isCloaked: true }),
    listed('tool', 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Moonlighter\\Moonlighter.exe', { isToolWindow: true }),
  ];
  const steam = (...folders: string[]) => ({ folders, executables: [] });
  assert.deepEqual(gameWindowIds(windows, steam(folder)), ['game', 'nested']);
  assert.deepEqual(gameWindowIds(windows, steam(folder, 'D:\\Games\\SteamLibrary\\steamapps\\common\\Moonlighter\\')),
    ['game', 'nested', 'minimized']);
  assert.deepEqual(gameWindowIds(windows, steam()), [], 'no folder never means every window');
});

test('a game found outside Steam shares only the program that was recognised, not its neighbours', () => {
  const windows = [
    listed('game', 'C:\\Program Files\\Epic Games\\rocketleague\\Binaries\\Win64\\RocketLeague.exe'),
    listed('launcher', 'C:\\Program Files\\Epic Games\\rocketleague\\Binaries\\Win64\\Launcher.exe'),
  ];
  assert.deepEqual(gameWindowIds(windows, {
    folders: [], executables: ['c:/program files/epic games/rocketleague/binaries/win64/rocketleague.exe'],
  }), ['game']);
});

test('a store game shares any program in its folder, on screen first, but never a helper beside it (#812)', () => {
  const folder = 'D:\\games\\Riot Games\\League of Legends';
  const windows = [
    listed('client-minimized', `${folder}\\LeagueClientUx.exe`, { isIconic: true }),
    listed('crash', `${folder}\\LeagueCrashHandler64.exe`),
    listed('match', `${folder}\\Game\\League of Legends.exe`),
  ];
  assert.deepEqual(gameWindowIds(windows, { folders: [folder], executables: [] }), ['match', 'client-minimized']);
});

test('a live game share moves only when the game swapped windows, never on an alt-tab (#812)', () => {
  const folder = 'D:\\games\\Riot Games\\League of Legends';
  const target = { folders: [folder], executables: [] };
  const client = (flags: Partial<ListedWindow['window']> = {}) =>
    listed('client', `${folder}\\LeagueClientUx.exe`, { processCreationTime100ns: '100', ...flags });
  const match = (flags: Partial<ListedWindow['window']> = {}) =>
    listed('match', `${folder}\\Game\\League of Legends.exe`, { processCreationTime100ns: '200', ...flags });

  assert.equal(nextGameWindowId([client(), match()], target, 'client'), null, 'the captured window is still on screen');
  // The match opens and the client hides (a hidden window is not listed) or minimizes under it.
  assert.equal(nextGameWindowId([match()], target, 'client'), 'match');
  assert.equal(nextGameWindowId([client({ isIconic: true }), match()], target, 'client'), 'match');
  // Alt-tab out of the match beside an open client: the client is older, so the share stays.
  assert.equal(nextGameWindowId([client(), match({ isIconic: true })], target, 'match'), null);
  // The match ends: its window is gone and the client is back.
  assert.equal(nextGameWindowId([client()], target, 'match'), 'client');
  assert.equal(nextGameWindowId([client({ isIconic: true })], target, 'match'), null, 'nothing of the game on screen yet');
  assert.equal(nextGameWindowId([match({ processCreationTime100ns: null }), client({ isIconic: true })], target, 'client'), null,
    'an unknown start time is never newer');
  assert.equal(nextGameWindowId([listed('other', 'C:\\Apps\\Browser.exe')], target, 'match'), null, 'only the same game');
});

test('a live game share stays with the game it started on, whatever is being played later (#812)', () => {
  const folder = 'D:\\games\\Riot Games\\League of Legends';
  const client = listed('client', `${folder}\\LeagueClientUx.exe`);
  const match = listed('match', `${folder}\\Game\\League of Legends.exe`);
  const other = listed('other', 'D:\\games\\Other\\other.exe');
  const follower = new GameWindowFollower();
  assert.equal(follower.next([client], 'match'), null, 'a window never offered as the game is not followed');
  assert.deepEqual(follower.find([match], { folders: [folder], executables: [] }), ['match']);
  // Meanwhile another game becomes the one being played.
  assert.deepEqual(follower.find([other], { folders: ['D:\\games\\Other'], executables: [] }), ['other']);
  assert.equal(follower.next([other], 'match'), null, 'never another game, which nobody agreed to stream');
  assert.equal(follower.next([other, client], 'match'), 'client');
  assert.equal(follower.next([other, match], 'client'), 'match', 'and on to the following match');
});
