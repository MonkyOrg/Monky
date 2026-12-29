import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** Records what the page paints, with the real time of every frame, and leaves a constant frame rate video. */
export class Recorder {
  constructor(page, directory, ffmpeg) {
    Object.assign(this, { page, directory, ffmpeg });
  }

  async start() {
    await fs.rm(this.directory, { recursive: true, force: true });
    await fs.mkdir(this.directory, { recursive: true });
    this.frames = [];
    this.writes = [];
    this.skipped = 0;
    this.skipping = null;
    this.listener = ({ data, metadata, sessionId }) => {
      void this.page.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
      const file = path.join(this.directory, `${String(this.frames.length).padStart(5, '0')}.jpg`);
      const image = Buffer.from(data, 'base64');
      if (this.skipping) {
        this.skipping.image = image;
        return;
      }
      this.frames.push({ file, time: metadata.timestamp - this.skipped });
      this.writes.push(fs.writeFile(file, image));
    };
    const listeners = this.page.listeners.get('Page.screencastFrame') ?? [];
    this.page.listeners.set('Page.screencastFrame', [...listeners, this.listener]);
    await this.page.send('Page.startScreencast', { format: 'jpeg', quality: 95, everyNthFrame: 1 });
  }

  /** Where the video is right now, in seconds. */
  time() {
    return this.frames.length ? Date.now() / 1000 - this.skipped - this.frames[0].time : 0;
  }

  /** Leaves a wait out of the video, which goes on from how the page looks after it. */
  async skip(milliseconds) {
    const start = Date.now() / 1000;
    this.skipping = { image: null };
    await new Promise(resolve => setTimeout(resolve, milliseconds));
    const { image } = this.skipping;
    this.skipping = null;
    if (image) {
      const file = path.join(this.directory, `${String(this.frames.length).padStart(5, '0')}.jpg`);
      this.frames.push({ file, time: start - this.skipped });
      this.writes.push(fs.writeFile(file, image));
    }
    this.skipped += Date.now() / 1000 - start;
  }

  /** Stops and encodes a near-lossless master, `speed` times faster; `file` keeps the size the page was painted at. */
  async stop(file, { fps = 30, speed = 1 } = {}) {
    const end = Date.now() / 1000 - this.skipped;
    await this.page.send('Page.stopScreencast');
    this.page.listeners.set('Page.screencastFrame', this.page.listeners.get('Page.screencastFrame').filter(item => item !== this.listener));
    await Promise.all(this.writes);
    if (this.frames.length < 2) throw new Error('The page painted nothing while recording.');
    const lines = this.frames.flatMap((frame, index) => {
      const next = this.frames[index + 1]?.time ?? Math.max(end, frame.time + 0.04);
      return [`file '${frame.file.replaceAll('\\', '/')}'`, `duration ${Math.max(0.001, (next - frame.time) / speed).toFixed(4)}`];
    });
    const list = path.join(this.directory, 'frames.txt');
    await fs.writeFile(list, `${lines.join('\n')}\nfile '${this.frames.at(-1).file.replaceAll('\\', '/')}'\n`);
    const result = spawnSync(this.ffmpeg, ['-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list,
      '-vf', `fps=${fps},scale=trunc(iw/2)*2:trunc(ih/2)*2`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.stderr}`);
    const seconds = (this.frames.at(-1).time - this.frames[0].time) / speed;
    const count = this.frames.length;
    await fs.rm(this.directory, { recursive: true, force: true });
    return { seconds, frames: count };
  }
}
