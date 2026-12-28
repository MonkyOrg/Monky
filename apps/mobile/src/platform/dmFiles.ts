import { Directory, File, FileMode, Paths } from 'expo-file-system';
import type { DmFileReader, DmFileStore } from '@monky/dm';

/**
 * The DM store of one identity, as files on the phone (#743). The engine
 * seals every document before it reaches here, so the files hold nothing
 * readable. Writes go to a temporary file first and replace the document in
 * one move: either the new bytes or the old ones remain.
 */
export class MobileDmFileStore implements DmFileStore {
  constructor(private readonly root: Directory) {
    ensureDirectory(root);
  }

  /** The store of the identity `id` names, under the app's documents. */
  static forIdentity(id: string): MobileDmFileStore {
    return new MobileDmFileStore(new Directory(Paths.document, 'dm', id));
  }

  /** Every identity's DMs: what signing out erases. */
  static wipeAll(): void {
    const all = new Directory(Paths.document, 'dm');
    if (all.exists) all.delete();
  }

  read(name: string): Uint8Array | null {
    const file = this.file(name);
    return file.exists ? file.bytesSync() : null;
  }

  exists(name: string): boolean {
    return this.file(name).exists;
  }

  write(name: string, data: Uint8Array | Iterable<Uint8Array>): void {
    const target = this.file(name);
    ensureDirectory(target.parentDirectory);
    const temporary = this.file(`${name}.tmp`);
    let first = true;
    for (const piece of data instanceof Uint8Array ? [data] : data) {
      temporary.writeSync(piece, first ? undefined : { append: true });
      first = false;
    }
    if (first) temporary.writeSync(new Uint8Array(0));
    temporary.moveSync(target, { overwrite: true });
  }

  remove(name: string): void {
    const file = this.file(name);
    if (file.exists) file.delete();
  }

  rename(name: string, aside: string): void {
    const file = this.file(name);
    if (!file.exists) return;
    const destination = this.file(aside);
    ensureDirectory(destination.parentDirectory);
    file.moveSync(destination, { overwrite: true });
  }

  list(folder: string): string[] {
    const directory = new Directory(this.root, folder);
    return directory.exists ? directory.list().map(entry => entry.name) : [];
  }

  append(name: string, data: Uint8Array): void {
    const file = this.file(name);
    if (!file.exists) {
      this.write(name, data);
      return;
    }
    const before = file.size;
    try {
      file.writeSync(data, { append: true });
    } catch (error) {
      // A failed append leaves the document as it was.
      this.truncate(name, before);
      throw error;
    }
  }

  size(name: string): number | null {
    const file = this.file(name);
    return file.exists ? file.size : null;
  }

  truncate(name: string, length: number): void {
    const data = this.read(name);
    if (data && data.length > length) this.write(name, data.slice(0, length));
  }

  openReader(name: string): DmFileReader | null {
    const file = this.file(name);
    if (!file.exists) return null;
    const handle = file.open(FileMode.ReadOnly);
    return {
      read(offset, length) {
        handle.offset = offset;
        return handle.readBytesSync(length);
      },
      close: () => handle.close(),
    };
  }

  private file(name: string): File {
    return new File(this.root, name);
  }
}

function ensureDirectory(directory: Directory): void {
  if (!directory.exists) directory.create({ intermediates: true });
}
