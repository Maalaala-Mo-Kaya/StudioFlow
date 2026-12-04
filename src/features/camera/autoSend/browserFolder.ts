/**
 * The laptop folder Auto-send reads, through the browser's File System Access API (Chrome and
 * Edge). It needs a secure page: plain http://<server>:8090 is allowed only after the browser
 * setting described in AutoSendPanel. The chosen folder is remembered in this browser
 * (IndexedDB); after a restart the browser asks once more before the page may use it again.
 */
import { isSendable, isUnsupported, type FolderEntry, type SendFolder } from './engine';

type Permission = 'granted' | 'denied' | 'prompt';
interface DirectoryHandle extends FileSystemDirectoryHandle {
  queryPermission(options: { mode: 'readwrite' }): Promise<Permission>;
  requestPermission(options: { mode: 'readwrite' }): Promise<Permission>;
}
type PickerWindow = Window & { showDirectoryPicker?: (options: { id?: string; mode: 'readwrite' }) => Promise<DirectoryHandle> };

/** Folders inside the chosen one that are read too (EOS can save into dated subfolders). */
const maxDepth = 2;

/** Where shots the photographer deleted on this laptop go (inside the chosen folder; never read for sending). */
export const DELETED_DIR = '_DELETED';
/** Where files Auto-send can't send (HEIF, video, a file the server refused) go when the photographer sets them aside. */
export const NOT_SENT_DIR = '_NOT SENT';

type MovableFile = FileSystemFileHandle & { move?: (dir: FileSystemDirectoryHandle, name: string) => Promise<void> };

async function fileIn(dir: FileSystemDirectoryHandle, name: string) {
  try { return await dir.getFileHandle(name); } catch { return null; }
}

/** `name`, or name_2, name_3… when taken. */
async function freeName(dir: FileSystemDirectoryHandle, name: string) {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? name : `${stem}_${n}${ext}`;
    if (!await fileIn(dir, candidate)) return candidate;
  }
  throw new Error(`No free name for ${name} in ${dir.name}.`);
}

/** A shot in the chosen folder, by its path there ("IMG_0001.JPG", "100CANON/IMG_0002.JPG"), for the page to show. */
export async function readShot(root: FileSystemDirectoryHandle, path: string): Promise<File> {
  const parts = path.split('/');
  let dir = root;
  for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
  return (await dir.getFileHandle(parts[parts.length - 1])).getFile();
}

/**
 * A camera's watch folder on the server always holds StudioFlow's own working files. Sending from
 * it would upload its photos back into itself (and then the copies again), so it is refused.
 */
const watchFolderMarks = new Set(['.studioflow-sender.json', '.studioflow-received', '.studioflow-importing']);
export const WRONG_FOLDER = 'This is a StudioFlow camera folder on the server, not the folder EOS Utility saves into on this laptop. Choose the EOS folder.';

export async function isCameraFolder(dir: FileSystemDirectoryHandle) {
  for await (const handle of (dir as DirectoryHandle).values()) {
    if (watchFolderMarks.has(handle.name)) return true;
  }
  return false;
}

export function folderAccessSupported() {
  return typeof window !== 'undefined' && typeof (window as PickerWindow).showDirectoryPicker === 'function';
}

/** Lets the photographer pick the folder. Throws AbortError when they close the picker. */
export async function pickFolder(): Promise<DirectoryHandle> {
  const picker = (window as PickerWindow).showDirectoryPicker;
  if (!picker) throw new Error('This browser cannot open a folder. Use Chrome or Edge.');
  return picker({ id: 'studioflow-auto-send', mode: 'readwrite' });
}

export async function folderPermission(handle: DirectoryHandle, ask: boolean): Promise<Permission> {
  const current = await handle.queryPermission({ mode: 'readwrite' });
  if (current === 'granted' || !ask) return current;
  return handle.requestPermission({ mode: 'readwrite' });
}

export function browserFolder(root: DirectoryHandle): SendFolder {
  // Where each listed file lives, so read/remove reach it without walking the tree again.
  let places = new Map<string, { dir: FileSystemDirectoryHandle; name: string; handle: FileSystemFileHandle }>();
  return {
    async list() {
      const next = new Map<string, { dir: FileSystemDirectoryHandle; name: string; handle: FileSystemFileHandle }>();
      const entries: FolderEntry[] = [];
      const walk = async (dir: DirectoryHandle, prefix: string, depth: number) => {
        for await (const handle of dir.values()) {
          if (watchFolderMarks.has(handle.name)) throw new Error(WRONG_FOLDER);
          if (/^[.~$]/.test(handle.name)) continue;
          if (handle.kind === 'directory') {
            if (handle.name.toUpperCase() === DELETED_DIR || handle.name.toUpperCase() === NOT_SENT_DIR) continue;
            if (depth < maxDepth) await walk(handle as unknown as DirectoryHandle, `${prefix}${handle.name}/`, depth + 1);
            continue;
          }
          // A picture StudioFlow can't use (HEIF, video…): listed by name only, so the page can say so.
          if (isUnsupported(handle.name)) {
            next.set(prefix + handle.name, { dir, name: handle.name, handle: handle as FileSystemFileHandle });
            entries.push({ path: prefix + handle.name, name: handle.name, size: 0, lastModified: 0 });
            continue;
          }
          if (!isSendable(handle.name)) continue;
          let file: File;
          try {
            file = await (handle as FileSystemFileHandle).getFile();
          } catch {
            continue; // removed or held exclusively right now: seen on a later look
          }
          const path = prefix + handle.name;
          next.set(path, { dir, name: handle.name, handle: handle as FileSystemFileHandle });
          entries.push({ path, name: handle.name, size: file.size, lastModified: file.lastModified });
        }
      };
      await walk(root, '', 0);
      places = next;
      return entries;
    },
    async read(path) {
      const place = places.get(path);
      if (!place) throw new Error('The shot is no longer in the folder.');
      // Read in full first: a file that changes or is locked fails here, not halfway through the upload.
      const file = await place.handle.getFile();
      return new Blob([await file.arrayBuffer()], { type: file.type || 'application/octet-stream' });
    },
    async remove(path) {
      const place = places.get(path);
      if (!place) return;
      await place.dir.removeEntry(place.name);
      places.delete(path);
    },
    discard: (path) => moveInto(path, DELETED_DIR),
    setAside: (path) => moveInto(path, NOT_SENT_DIR),
  };

  // Moved, never erased: by the browser's move when it has one, otherwise copied whole (size checked)
  // and then removed. A copy left from an earlier try (same name and size) is not made twice.
  async function moveInto(path: string, dirName: string) {
      const place = places.get(path);
      if (!place) return;
      const bin = await root.getDirectoryHandle(dirName, { create: true });
      const file = await place.handle.getFile();
      const earlier = await fileIn(bin, place.name);
      if (!earlier || (await earlier.getFile()).size !== file.size) {
        const name = await freeName(bin, place.name);
        const movable = place.handle as MovableFile;
        if (typeof movable.move === 'function') {
          try {
            await movable.move(bin, name);
            places.delete(path);
            return;
          } catch { /* not allowed here (or the file is open): copy instead */ }
        }
        const target = await bin.getFileHandle(name, { create: true });
        const writable = await target.createWritable();
        try {
          await writable.write(file);
          await writable.close();
          if ((await target.getFile()).size !== file.size) throw new Error(`The copy in ${dirName} is incomplete.`);
        } catch (error) {
          await writable.abort().catch(() => {});
          await bin.removeEntry(name).catch(() => {});
          throw error;
        }
      }
      await place.dir.removeEntry(place.name);
      places.delete(path);
  }
}

// --- The remembered folder (IndexedDB, this browser only) ----------------------------------------

const dbName = 'studioflow-auto-send';
const storeName = 'folders';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = work(db.transaction(storeName, mode).objectStore(storeName));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function savedFolder(): Promise<DirectoryHandle | null> {
  try { return (await withStore('readonly', (store) => store.get('folder'))) as DirectoryHandle ?? null; } catch { return null; }
}

export async function rememberFolder(handle: DirectoryHandle | null) {
  try {
    await withStore<unknown>('readwrite', (store) => (handle ? store.put(handle, 'folder') : store.delete('folder')) as IDBRequest<unknown>);
  } catch { /* remembered for this visit only */ }
}

export type { DirectoryHandle };
