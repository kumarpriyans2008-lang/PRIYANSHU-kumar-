import type { AnnotationItem, FolderItem, NoteFileItem } from '../types';

const DB_NAME = 'notes_vault_db';
const DB_VERSION = 1;

const STORES = {
  folders: 'folders',
  files: 'files',
  blobs: 'blobs',
  annotations: 'annotations',
  settings: 'settings',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORES.folders)) {
        db.createObjectStore(STORES.folders, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.files)) {
        db.createObjectStore(STORES.files, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.blobs)) {
        db.createObjectStore(STORES.blobs, { keyPath: 'fileId' });
      }
      if (!db.objectStoreNames.contains(STORES.annotations)) {
        const annStore = db.createObjectStore(STORES.annotations, { keyPath: 'id' });
        annStore.createIndex('fileId', 'fileId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.settings)) {
        db.createObjectStore(STORES.settings, { keyPath: 'key' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

function runTx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = fn(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      })
  );
}

export async function getSetting<T>(key: string): Promise<T | undefined> {
  const row = await runTx<{ key: string; value: T } | undefined>(
    STORES.settings,
    'readonly',
    (s) => s.get(key)
  );
  return row?.value;
}

export async function setSetting<T>(key: string, value: T): Promise<void> {
  await runTx(STORES.settings, 'readwrite', (s) => s.put({ key, value }));
}

export async function getAllFolders(): Promise<FolderItem[]> {
  return runTx<FolderItem[]>(STORES.folders, 'readonly', (s) => s.getAll());
}

export async function putFolder(folder: FolderItem): Promise<void> {
  await runTx(STORES.folders, 'readwrite', (s) => s.put(folder));
}

export async function deleteFolderLocal(id: string): Promise<void> {
  await runTx(STORES.folders, 'readwrite', (s) => s.delete(id));
}

export async function getAllFiles(): Promise<NoteFileItem[]> {
  return runTx<NoteFileItem[]>(STORES.files, 'readonly', (s) => s.getAll());
}

export async function putFile(file: NoteFileItem): Promise<void> {
  await runTx(STORES.files, 'readwrite', (s) => s.put(file));
}

export async function deleteFileLocal(id: string): Promise<void> {
  await runTx(STORES.files, 'readwrite', (s) => s.delete(id));
  await runTx(STORES.blobs, 'readwrite', (s) => s.delete(id));
  const anns = await getAnnotationsForFile(id);
  for (const ann of anns) {
    await deleteAnnotationLocal(ann.id);
  }
}

export async function putPdfBlob(fileId: string, buffer: ArrayBuffer): Promise<void> {
  await runTx(STORES.blobs, 'readwrite', (s) => s.put({ fileId, buffer }));
}

export async function getPdfBlob(fileId: string): Promise<ArrayBuffer | null> {
  const row = await runTx<{ fileId: string; buffer: ArrayBuffer } | undefined>(
    STORES.blobs,
    'readonly',
    (s) => s.get(fileId)
  );
  return row?.buffer ?? null;
}

export async function deletePdfBlob(fileId: string): Promise<void> {
  await runTx(STORES.blobs, 'readwrite', (s) => s.delete(fileId));
}

export async function getAllAnnotations(): Promise<AnnotationItem[]> {
  return runTx<AnnotationItem[]>(STORES.annotations, 'readonly', (s) => s.getAll());
}

export async function getAnnotationsForFile(fileId: string): Promise<AnnotationItem[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.annotations, 'readonly');
    const store = tx.objectStore(STORES.annotations);
    const index = store.index('fileId');
    const req = index.getAll(IDBKeyRange.only(fileId));
    req.onsuccess = () => resolve(req.result as AnnotationItem[]);
    req.onerror = () => reject(req.error);
  });
}

export async function putAnnotation(ann: AnnotationItem): Promise<void> {
  await runTx(STORES.annotations, 'readwrite', (s) => s.put(ann));
}

export async function deleteAnnotationLocal(id: string): Promise<void> {
  await runTx(STORES.annotations, 'readwrite', (s) => s.delete(id));
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDateLabel(ms: number): string {
  const date = new Date(ms);
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
  });
}

export function sanitizeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 9);
  return `${prefix}_${Date.now().toString(36)}_${rand}`.replace(/[^a-zA-Z0-9_\-]/g, '_');
}
