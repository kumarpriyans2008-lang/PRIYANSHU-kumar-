export type ThemeMode = 'dark' | 'light';

export type AnnotationKind = 'pen' | 'highlighter' | 'text-highlight' | 'note';

export type ToolMode = 'hand' | 'text-highlight' | 'pen' | 'highlighter' | 'note' | 'eraser';

export interface NormalizedPoint {
  x: number; // 0..1 relative to page width
  y: number; // 0..1 relative to page height
}

export interface NormalizedRect {
  x: number; // 0..1
  y: number; // 0..1
  w: number; // 0..1
  h: number; // 0..1
}

export interface FolderItem {
  id: string;
  name: string;
  parentId: string; // 'root' or parent folder id
  createdAtMs: number;
  updatedAtMs: number;
  synced: boolean;
}

export interface NoteFileItem {
  id: string;
  folderId: string; // 'root' or folder id
  name: string;
  sizeBytes: number;
  pageCount: number;
  accessGranted: boolean;
  offlineCached: boolean;
  tags: string[];
  dateLabel: string;
  createdAtMs: number;
  updatedAtMs: number;
  synced: boolean;
  cloudChunksSynced?: boolean;
}

export interface AnnotationItem {
  id: string;
  fileId: string;
  pageNumber: number; // 1-indexed
  kind: AnnotationKind;
  color: string;
  strokeWidth: number;
  opacity: number;
  points: NormalizedPoint[];
  rects: NormalizedRect[];
  noteText: string;
  createdAtMs: number;
  updatedAtMs: number;
  synced: boolean;
}

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'offline' | 'error';

export type OpenWithAppId =
  | 'documents-preview'
  | 'files-google'
  | 'chatgpt'
  | 'drive-viewer'
  | 'gemini'
  | 'notes-reader'
  | 'export-annotated'
  | 'download-link';
