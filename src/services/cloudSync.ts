import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { AnnotationItem, FolderItem, NoteFileItem, ThemeMode } from '../types';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  getPdfBlob,
  putAnnotation,
  putFile,
  putFolder,
  putPdfBlob,
} from './offlineDb';

const CHUNK_CHAR_LIMIT = 400000;
const MAX_SYNC_CHUNKS = 20;

function toMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'number') return val;
  return Date.now();
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export async function syncUserProfile(
  uid: string,
  displayName: string,
  theme: ThemeMode
): Promise<void> {
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  const safeName = (displayName || 'Notes User').slice(0, 120);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid,
        displayName: safeName,
        theme,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName: safeName,
        theme,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function syncFolderToCloud(uid: string, folder: FolderItem): Promise<void> {
  const path = `users/${uid}/folders/${folder.id}`;
  const ref = doc(db, 'users', uid, 'folders', folder.id);
  const safeName = folder.name.trim().slice(0, 120) || 'Untitled';
  const safeParent = /^[a-zA-Z0-9_\-]+$/.test(folder.parentId) ? folder.parentId : 'root';
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: folder.id,
        ownerId: uid,
        name: safeName,
        parentId: safeParent,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        name: safeName,
        parentId: safeParent,
        updatedAt: serverTimestamp(),
      });
    }
    await putFolder({ ...folder, synced: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function syncFileMetaToCloud(uid: string, file: NoteFileItem): Promise<void> {
  const path = `users/${uid}/files/${file.id}`;
  const ref = doc(db, 'users', uid, 'files', file.id);
  const safeName = file.name.trim().slice(0, 200) || 'document.pdf';
  const safeFolder = /^[a-zA-Z0-9_\-]+$/.test(file.folderId) ? file.folderId : 'root';
  const safeTags = file.tags
    .slice(0, 10)
    .map((t) => t.trim().slice(0, 32))
    .filter(Boolean);
  const safeDate = (file.dateLabel || 'Today').slice(0, 64);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: file.id,
        ownerId: uid,
        folderId: safeFolder,
        name: safeName,
        sizeBytes: Math.max(0, Math.min(524288000, file.sizeBytes)),
        pageCount: Math.max(1, Math.min(5000, Math.floor(file.pageCount || 1))),
        accessGranted: Boolean(file.accessGranted),
        offlineCached: Boolean(file.offlineCached),
        tags: safeTags,
        dateLabel: safeDate,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        name: safeName,
        folderId: safeFolder,
        updatedAt: serverTimestamp(),
      });
      await updateDoc(ref, {
        accessGranted: Boolean(file.accessGranted),
        updatedAt: serverTimestamp(),
      });
      await updateDoc(ref, {
        tags: safeTags,
        updatedAt: serverTimestamp(),
      });
    }
    await putFile({ ...file, synced: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function syncFileBinaryToCloud(uid: string, file: NoteFileItem): Promise<boolean> {
  if (!file.accessGranted) return false;
  const blob = await getPdfBlob(file.id);
  if (!blob) return false;

  const base64 = arrayBufferToBase64(blob);
  const totalChunks = Math.ceil(base64.length / CHUNK_CHAR_LIMIT);
  if (totalChunks > MAX_SYNC_CHUNKS || totalChunks === 0) {
    return false; // Exceeds bounded cloud chunk budget; stays local offline
  }

  for (let i = 0; i < totalChunks; i++) {
    const chunkId = `chunk_${i}`;
    const path = `users/${uid}/files/${file.id}/chunks/${chunkId}`;
    const ref = doc(db, 'users', uid, 'files', file.id, 'chunks', chunkId);
    try {
      const existing = await getDoc(ref);
      if (!existing.exists()) {
        const payload = base64.slice(i * CHUNK_CHAR_LIMIT, (i + 1) * CHUNK_CHAR_LIMIT);
        await setDoc(ref, {
          id: chunkId,
          ownerId: uid,
          fileId: file.id,
          index: i,
          totalChunks,
          payload,
          createdAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  await putFile({ ...file, synced: true, cloudChunksSynced: true });
  return true;
}

export async function downloadFileBinaryFromCloud(
  uid: string,
  fileId: string
): Promise<ArrayBuffer | null> {
  const path = `users/${uid}/files/${fileId}/chunks`;
  try {
    const q = query(
      collection(db, 'users', uid, 'files', fileId, 'chunks'),
      where('ownerId', '==', uid),
      orderBy('index', 'asc'),
      limit(MAX_SYNC_CHUNKS)
    );
    const snap = await getDocs(q);
    if (snap.empty) return null;
    const parts: string[] = [];
    snap.forEach((docSnap) => {
      const data = docSnap.data();
      if (typeof data.payload === 'string') {
        parts.push(data.payload);
      }
    });
    if (parts.length === 0) return null;
    const buffer = base64ToArrayBuffer(parts.join(''));
    await putPdfBlob(fileId, buffer);
    return buffer;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function syncAnnotationToCloud(
  uid: string,
  ann: AnnotationItem
): Promise<void> {
  const path = `users/${uid}/files/${ann.fileId}/annotations/${ann.id}`;
  const ref = doc(db, 'users', uid, 'files', ann.fileId, 'annotations', ann.id);
  const safePoints = ann.points.slice(0, 500).map((p) => ({
    x: Number(p.x.toFixed(4)),
    y: Number(p.y.toFixed(4)),
  }));
  const safeRects = ann.rects.slice(0, 50).map((r) => ({
    x: Number(r.x.toFixed(4)),
    y: Number(r.y.toFixed(4)),
    w: Number(r.w.toFixed(4)),
    h: Number(r.h.toFixed(4)),
  }));
  const safeNote = (ann.noteText || '').slice(0, 1000);
  const safeColor = (ann.color || '#FACC15').slice(0, 32);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: ann.id,
        ownerId: uid,
        fileId: ann.fileId,
        pageNumber: Math.max(1, Math.min(5000, Math.floor(ann.pageNumber))),
        kind: ann.kind,
        color: safeColor,
        strokeWidth: Math.max(0, Math.min(40, ann.strokeWidth)),
        opacity: Math.max(0.05, Math.min(1, ann.opacity)),
        points: safePoints,
        rects: safeRects,
        noteText: safeNote,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        noteText: safeNote,
        color: safeColor,
        points: safePoints,
        rects: safeRects,
        updatedAt: serverTimestamp(),
      });
    }
    await putAnnotation({ ...ann, synced: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteFolderInCloud(uid: string, folderId: string): Promise<void> {
  const path = `users/${uid}/folders/${folderId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'folders', folderId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function deleteFileInCloud(uid: string, fileId: string): Promise<void> {
  const path = `users/${uid}/files/${fileId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'files', fileId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function deleteAnnotationInCloud(
  uid: string,
  fileId: string,
  annotationId: string
): Promise<void> {
  const path = `users/${uid}/files/${fileId}/annotations/${annotationId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'files', fileId, 'annotations', annotationId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function pushAllToCloud(
  uid: string,
  folders: FolderItem[],
  files: NoteFileItem[],
  annotations: AnnotationItem[]
): Promise<void> {
  for (const folder of folders) {
    if (!folder.synced) {
      await syncFolderToCloud(uid, folder);
    }
  }
  for (const file of files) {
    if (!file.synced) {
      await syncFileMetaToCloud(uid, file);
    }
    if (file.accessGranted && !file.cloudChunksSynced) {
      await syncFileBinaryToCloud(uid, file);
    }
  }
  const grantedSet = new Set(files.filter((f) => f.accessGranted).map((f) => f.id));
  for (const ann of annotations) {
    if (!ann.synced && grantedSet.has(ann.fileId)) {
      await syncAnnotationToCloud(uid, ann);
    }
  }
}

export async function pullFromCloud(
  uid: string,
  localFolders: FolderItem[],
  localFiles: NoteFileItem[],
  localAnnotations: AnnotationItem[]
): Promise<{
  folders: FolderItem[];
  files: NoteFileItem[];
  annotations: AnnotationItem[];
}> {
  const foldersPath = `users/${uid}/folders`;
  const filesPath = `users/${uid}/files`;

  const folderMap = new Map<string, FolderItem>(localFolders.map((f) => [f.id, f]));
  const fileMap = new Map<string, NoteFileItem>(localFiles.map((f) => [f.id, f]));
  const annMap = new Map<string, AnnotationItem>(localAnnotations.map((a) => [a.id, a]));

  try {
    const fSnap = await getDocs(
      query(
        collection(db, 'users', uid, 'folders'),
        where('ownerId', '==', uid),
        limit(100)
      )
    );
    fSnap.forEach((docSnap) => {
      const d = docSnap.data();
      const remote: FolderItem = {
        id: d.id,
        name: d.name,
        parentId: d.parentId,
        createdAtMs: toMs(d.createdAt),
        updatedAtMs: toMs(d.updatedAt),
        synced: true,
      };
      const local = folderMap.get(remote.id);
      if (!local || (local.synced && remote.updatedAtMs >= local.updatedAtMs)) {
        folderMap.set(remote.id, remote);
        void putFolder(remote);
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, foldersPath);
  }

  try {
    const fileSnap = await getDocs(
      query(
        collection(db, 'users', uid, 'files'),
        where('ownerId', '==', uid),
        limit(100)
      )
    );
    for (const docSnap of fileSnap.docs) {
      const d = docSnap.data();
      const existingBlob = await getPdfBlob(d.id);
      const remote: NoteFileItem = {
        id: d.id,
        folderId: d.folderId,
        name: d.name,
        sizeBytes: d.sizeBytes,
        pageCount: d.pageCount,
        accessGranted: Boolean(d.accessGranted),
        offlineCached: Boolean(existingBlob),
        tags: Array.isArray(d.tags) ? d.tags : [],
        dateLabel: d.dateLabel || 'Synced',
        createdAtMs: toMs(d.createdAt),
        updatedAtMs: toMs(d.updatedAt),
        synced: true,
        cloudChunksSynced: true,
      };
      const local = fileMap.get(remote.id);
      if (!local || (local.synced && remote.updatedAtMs >= local.updatedAtMs)) {
        fileMap.set(remote.id, remote);
        await putFile(remote);
      }

      // Pull annotations for this file
      const annPath = `users/${uid}/files/${d.id}/annotations`;
      try {
        const annSnap = await getDocs(
          query(
            collection(db, 'users', uid, 'files', d.id, 'annotations'),
            where('ownerId', '==', uid),
            limit(300)
          )
        );
        annSnap.forEach((aDoc) => {
          const ad = aDoc.data();
          const remoteAnn: AnnotationItem = {
            id: ad.id,
            fileId: ad.fileId,
            pageNumber: ad.pageNumber,
            kind: ad.kind,
            color: ad.color,
            strokeWidth: ad.strokeWidth,
            opacity: ad.opacity,
            points: Array.isArray(ad.points) ? ad.points : [],
            rects: Array.isArray(ad.rects) ? ad.rects : [],
            noteText: ad.noteText || '',
            createdAtMs: toMs(ad.createdAt),
            updatedAtMs: toMs(ad.updatedAt),
            synced: true,
          };
          const localAnn = annMap.get(remoteAnn.id);
          if (!localAnn || (localAnn.synced && remoteAnn.updatedAtMs >= localAnn.updatedAtMs)) {
            annMap.set(remoteAnn.id, remoteAnn);
            void putAnnotation(remoteAnn);
          }
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, annPath);
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, filesPath);
  }

  return {
    folders: Array.from(folderMap.values()),
    files: Array.from(fileMap.values()),
    annotations: Array.from(annMap.values()),
  };
}
