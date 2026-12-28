import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  APP_SOUND_KEYS, LIMITS, SERVER_SOUND_EXTENSIONS, isAppSoundKey, serverSoundMimeTypeSchema,
  type AppSoundKey, type ServerSoundMimeType, type ServerSoundPack,
} from '@monky/shared';

interface StoredSound {
  hash: string;
  mimeType: ServerSoundMimeType;
  sizeBytes: number;
}

const BLOB_NAME = /^([a-f0-9]{64})\.(mp3|wav|ogg|webm)$/u;

/**
 * The app sounds this server replaced for its members (server-sound-pack).
 *
 * Each sound is a file named by its SHA-256, so its address never serves other
 * bytes and members may cache it for good. The index of which sound plays for
 * which cue is replaced atomically, and a file goes only once nothing points at it.
 */
export class ServerSoundPackService {
  private readonly root: string;
  private readonly indexPath: string;
  private sounds = new Map<AppSoundKey, StoredSound>();
  private tail: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.root = path.join(dataDir, 'server-sounds');
    this.indexPath = path.join(this.root, 'index.json');
  }

  /** Reads the index, keeps the sounds whose file is whole and removes files nothing refers to. */
  public initialize(): Promise<{ recoveredCorruptIndex: boolean }> {
    return this.serial(async () => {
      await fs.mkdir(this.root, { recursive: true });
      let recoveredCorruptIndex = false;
      const loaded = new Map<AppSoundKey, StoredSound>();
      try {
        const parsed: unknown = JSON.parse(await fs.readFile(this.indexPath, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || !('version' in parsed) || parsed.version !== 1
          || !('sounds' in parsed) || !parsed.sounds || typeof parsed.sounds !== 'object') {
          throw new Error('Invalid server sound index.');
        }
        for (const [key, value] of Object.entries(parsed.sounds)) {
          const sound = this.storedSound(value);
          if (isAppSoundKey(key) && sound) loaded.set(key, sound);
        }
      } catch (error) {
        if (!isCode(error, 'ENOENT')) {
          recoveredCorruptIndex = true;
          await fs.rename(this.indexPath, `${this.indexPath}.corrupt-${Date.now()}`).catch(() => undefined);
        }
      }
      for (const [key, sound] of loaded) {
        const stat = await fs.stat(this.blobPath(sound)).catch(() => null);
        if (!stat?.isFile() || stat.size !== sound.sizeBytes) loaded.delete(key);
      }
      this.sounds = loaded;
      await this.persist();
      await this.removeUnreferenced();
      return { recoveredCorruptIndex };
    });
  }

  /** The pack as members receive it. */
  public pack(): ServerSoundPack {
    const pack: ServerSoundPack = {};
    for (const key of APP_SOUND_KEYS) {
      const sound = this.sounds.get(key);
      if (sound) pack[key] = { url: `/server-sounds/${this.fileName(sound)}`, mimeType: sound.mimeType, sizeBytes: sound.sizeBytes };
    }
    return pack;
  }

  /** Puts `bytes` in the pack for `key`, whose type the caller already checked against the bytes. */
  public set(key: AppSoundKey, mimeType: ServerSoundMimeType, bytes: Buffer): Promise<ServerSoundPack> {
    return this.serial(async () => {
      if (bytes.length < 1 || bytes.length > LIMITS.MAX_SERVER_SOUND_SIZE) throw new RangeError('Server sound size out of range.');
      const sound: StoredSound = { hash: createHash('sha256').update(bytes).digest('hex'), mimeType, sizeBytes: bytes.length };
      const target = this.blobPath(sound);
      // The hash name only ever holds a whole file: written aside, then moved there.
      const existing = await fs.stat(target).catch(() => null);
      let created = false;
      if (!existing?.isFile() || existing.size !== bytes.length) {
        const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
        try {
          await fs.writeFile(temporary, bytes, { flag: 'wx' });
          await fs.rename(temporary, target);
        } catch (error) {
          await fs.unlink(temporary).catch(() => undefined);
          throw error;
        }
        created = true;
      }
      const previous = new Map(this.sounds);
      this.sounds.set(key, sound);
      try {
        await this.persist();
      } catch (error) {
        this.sounds = previous;
        if (created && !this.isReferenced(sound)) await fs.unlink(target).catch(() => undefined);
        throw error;
      }
      await this.removeUnreferenced();
      return this.pack();
    });
  }

  /** Takes `key` out of the pack; the app's default plays for it again. */
  public remove(key: AppSoundKey): Promise<ServerSoundPack> {
    return this.serial(async () => {
      if (!this.sounds.has(key)) return this.pack();
      const previous = new Map(this.sounds);
      this.sounds.delete(key);
      try {
        await this.persist();
      } catch (error) {
        this.sounds = previous;
        throw error;
      }
      await this.removeUnreferenced();
      return this.pack();
    });
  }

  /** The file behind a pack address, for the HTTP route; null for anything the pack does not hold. */
  public file(name: string): { filePath: string; mimeType: ServerSoundMimeType } | null {
    const match = BLOB_NAME.exec(name);
    if (!match) return null;
    for (const sound of this.sounds.values()) {
      if (this.fileName(sound) === name) return { filePath: this.blobPath(sound), mimeType: sound.mimeType };
    }
    return null;
  }

  private storedSound(value: unknown): StoredSound | null {
    if (!value || typeof value !== 'object') return null;
    const { hash, mimeType, sizeBytes } = value as Record<string, unknown>;
    const type = serverSoundMimeTypeSchema.safeParse(mimeType);
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/u.test(hash) || !type.success
      || typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes)
      || sizeBytes < 1 || sizeBytes > LIMITS.MAX_SERVER_SOUND_SIZE) return null;
    return { hash, mimeType: type.data, sizeBytes };
  }

  private fileName(sound: StoredSound): string {
    return `${sound.hash}.${SERVER_SOUND_EXTENSIONS[sound.mimeType]}`;
  }

  private blobPath(sound: StoredSound): string {
    return path.join(this.root, this.fileName(sound));
  }

  private isReferenced(sound: StoredSound): boolean {
    const name = this.fileName(sound);
    return [...this.sounds.values()].some(candidate => this.fileName(candidate) === name);
  }

  private async persist(): Promise<void> {
    const temporary = `${this.indexPath}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(temporary, JSON.stringify({ version: 1, sounds: Object.fromEntries(this.sounds) }), 'utf8');
    await fs.rename(temporary, this.indexPath);
  }

  private async removeUnreferenced(): Promise<void> {
    const kept = new Set([...this.sounds.values()].map(sound => this.fileName(sound)));
    const files = await fs.readdir(this.root, { withFileTypes: true });
    // Operations run one at a time, so a leftover `.tmp` belongs to a write that already failed.
    await Promise.all(files.filter(entry => entry.isFile() && !kept.has(entry.name)
      && (BLOB_NAME.test(entry.name) || /\.(?:mp3|wav|ogg|webm)\.\d+\.[a-f0-9-]{36}\.tmp$/u.test(entry.name)))
      .map(entry => fs.unlink(path.join(this.root, entry.name)).catch(error => {
        if (!isCode(error, 'ENOENT')) throw error;
      })));
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation, operation);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

function isCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}
