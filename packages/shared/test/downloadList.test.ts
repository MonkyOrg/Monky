import assert from 'node:assert/strict';
import test from 'node:test';
import { DOWNLOAD_HISTORY_LIMIT, DOWNLOAD_PROGRESS_INTERVAL_MS, DownloadList, isRiskyDownload, type DownloadRecord } from '../src/index.js';

/** A list whose ids, clock and timers the test controls. */
function list(restored?: DownloadRecord<string>[]) {
  let id = 0;
  let now = 1000;
  const changes: boolean[] = [];
  const timers: Array<() => void> = [];
  const downloads = new DownloadList<string>({
    restored,
    newId: () => `d${++id}`,
    now: () => now,
    changed: (settled) => changes.push(settled),
    setTimer: (run, ms) => {
      assert.equal(ms, DOWNLOAD_PROGRESS_INTERVAL_MS);
      timers.push(run);
      return timers.length;
    },
    clearTimer: () => { timers.length = 0; },
  });
  return {
    downloads, changes, tick: (ms: number) => { now += ms; },
    fire: () => { for (const run of timers.splice(0)) run(); },
  };
}

test('a download tells its progress at most once per interval and ends once', () => {
  const { downloads, changes, tick, fire } = list();
  const task = downloads.start({ name: 'video.mp4', kind: 'file', fileCount: 1, place: 'C:/Downloads/video.mp4' });
  assert.deepEqual(changes, [true], 'starting is told at once');
  task.progress(10, 100);
  task.progress(40, 100);
  assert.deepEqual(changes, [true], 'progress waits for the interval');
  fire();
  assert.deepEqual(changes, [true, false]);
  assert.deepEqual([downloads.entries[0].receivedBytes, downloads.entries[0].totalBytes], [40, 100]);
  tick(500);
  task.complete();
  assert.deepEqual(changes, [true, false, true]);
  const [done] = downloads.entries;
  assert.deepEqual([done.state, done.receivedBytes, done.finishedAt], ['completed', 100, 1500]);
  task.fail(new Error('late'));
  task.progress(5, 5);
  assert.equal(downloads.entries[0].state, 'completed', 'an ended download never changes again');
  assert.equal(changes.length, 3);
});

test('cancelling aborts the download, which then ends cancelled instead of failed', () => {
  const { downloads } = list();
  const task = downloads.start({ name: 'a.zip', kind: 'zip', fileCount: 3, place: 'a.zip' });
  downloads.remove(task.id);
  assert.equal(task.signal.aborted, true);
  assert.equal(downloads.entries.length, 1, 'a running download is only cancelled by removing it');
  task.fail(new DOMException('aborted', 'AbortError'));
  assert.deepEqual([downloads.entries[0].state, downloads.entries[0].error], ['cancelled', null]);
  downloads.remove(task.id);
  assert.equal(downloads.entries.length, 0);
});

test('a download running when the app closed comes back interrupted, and only finished ones are cleared or trimmed', () => {
  const restored: DownloadRecord<string>[] = [{
    id: 'old', name: 'big.iso', kind: 'file', fileCount: 1, filesDone: 0, state: 'downloading', receivedBytes: 5,
    totalBytes: 10, startedAt: 10, finishedAt: null, error: null, place: 'big.iso',
  }];
  const { downloads } = list(restored);
  assert.deepEqual([downloads.entries[0].state, downloads.entries[0].finishedAt], ['interrupted', 10]);
  const running = downloads.start({ name: 'running.bin', kind: 'file', fileCount: 1, place: 'running.bin' });
  for (let index = 0; index < DOWNLOAD_HISTORY_LIMIT + 5; index++) downloads.record({ name: `f${index}.png`, place: `f${index}.png`, bytes: 1 });
  assert.equal(downloads.entries.length, DOWNLOAD_HISTORY_LIMIT);
  assert.ok(downloads.find(running.id), 'the running download is never trimmed');
  assert.equal(downloads.find('old'), undefined, 'the oldest finished one goes first');
  downloads.clear();
  assert.deepEqual(downloads.entries.map((entry) => entry.id), [running.id]);
});

test('files that run a program when opened are told apart', () => {
  for (const name of ['setup.exe', 'script.PS1', 'atalho.lnk', 'app.dmg']) assert.equal(isRiskyDownload(name), true, name);
  for (const name of ['foto.png', 'relatório.pdf', 'exe', 'arquivo.exe.txt']) assert.equal(isRiskyDownload(name), false, name);
});
