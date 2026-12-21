import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { PDFDocument } from 'pdf-lib';
import {
  ArrowLeft,
  ArrowUpDown,
  Bookmark,
  Check,
  ChevronRight,
  Cloud,
  CloudOff,
  Download,
  ExternalLink,
  FilePlus2,
  FolderInput,
  FolderPlus,
  HardDriveDownload,
  Link2,
  Lock,
  LogOut,
  Moon,
  MoreVertical,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  Sun,
  Tag,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { FolderIcon } from './components/FolderIcon';
import { OpenWithSheet } from './components/OpenWithSheet';
import { PdfFileIcon } from './components/PdfFileIcon';
// The PDF engine (pdf.js) is large, so the viewer is loaded on demand and prefetched while the app is idle.
const loadPdfViewer = () => import('./components/PdfViewer');
const PdfViewer = lazy(() => loadPdfViewer().then((m) => ({ default: m.PdfViewer })));
import {
  AccessVaultModal,
  ImportPermissionModal,
  type PendingImportCandidate,
} from './components/SelectiveAccessModal';
import { useOnlineStatus, usePWAInstall } from './hooks/usePWAInstall';
import {
  deleteAnnotationInCloud,
  deleteFileInCloud,
  deleteFolderInCloud,
  downloadFileBinaryFromCloud,
  pullFromCloud,
  pushAllToCloud,
  syncAnnotationToCloud,
  syncFileBinaryToCloud,
  syncFileMetaToCloud,
  syncFolderToCloud,
  syncUserProfile,
} from './services/cloudSync';
import { auth, signInWithGoogle, signOutUser } from './services/firebase';
import {
  deleteAnnotationLocal,
  deleteFileLocal,
  deleteFolderLocal,
  formatDateLabel,
  formatFileSize,
  getAllAnnotations,
  getAllFiles,
  getAllFolders,
  getPdfBlob,
  getSetting,
  putAnnotation,
  putFile,
  putFolder,
  putPdfBlob,
  sanitizeId,
  setSetting,
} from './services/offlineDb';
import {
  buildAnnotatedPdfBytes,
  createPdfBlobUrl,
  extractPdfText,
  sharePdfFile,
  triggerBlobDownload,
} from './services/pdfExport';
import { ensureStarterWorkspaceLocal } from './services/samplePdfFactory';
import {
  FOLDER_THEME_LIST,
  resolveChapterTheme,
  type FolderThemeId,
} from './constants/folderThemes';
import type {
  AnnotationItem,
  FolderItem,
  NoteFileItem,
  OpenWithAppId,
  SyncStatus,
  ThemeMode,
  ToolMode,
} from './types';

type SidebarFilter = 'browse' | 'offline' | 'restricted';
type FileSortMode = 'asc' | 'desc' | 'recent';

function tokenizeForNaturalSort(rawName: string): Array<string | number> {
  const cleaned = rawName
    .replace(/\.pdf$/i, '')
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim();
  const parts = cleaned.split(/(\d+)/);
  const tokens: Array<string | number> = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (/^\d+$/.test(trimmed)) {
      tokens.push(Number(trimmed));
    } else {
      tokens.push(trimmed);
    }
  }
  return tokens;
}

function compareNaturalNamesAscending(nameA: string, nameB: string): number {
  const tokensA = tokenizeForNaturalSort(nameA);
  const tokensB = tokenizeForNaturalSort(nameB);
  const minLen = Math.min(tokensA.length, tokensB.length);

  for (let i = 0; i < minLen; i++) {
    const a = tokensA[i];
    const b = tokensB[i];
    if (typeof a === 'number' && typeof b === 'number') {
      if (a !== b) return a - b;
    } else if (typeof a === 'number' && typeof b === 'string') {
      return -1;
    } else if (typeof a === 'string' && typeof b === 'number') {
      return 1;
    } else {
      const cmp = String(a).localeCompare(String(b));
      if (cmp !== 0) return cmp;
    }
  }

  if (tokensA.length !== tokensB.length) {
    return tokensA.length - tokensB.length;
  }
  return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: 'base' });
}

export default function App() {
  const isOnline = useOnlineStatus();
  const { isInstallable, install: installPWA } = usePWAInstall();

  const [theme, setTheme] = useState<ThemeMode>('dark');
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('idle');

  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [files, setFiles] = useState<NoteFileItem[]>([]);
  const [annotations, setAnnotations] = useState<AnnotationItem[]>([]);
  const [loadingLocal, setLoadingLocal] = useState(true);

  // Navigation & filtering
  const [currentFolderId, setCurrentFolderId] = useState<string>('folder_maths');
  const [sidebarFilter, setSidebarFilter] = useState<SidebarFilter>('browse');
  const [fileSortMode, setFileSortMode] = useState<FileSortMode>('asc');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Multi-select mode
  const [selectedFileIds, setSelectedFileIds] = useState<Set<string>>(new Set());

  // Menus & Modals
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [bottomMoreOpen, setBottomMoreOpen] = useState(false);
  const [appLinkOpen, setAppLinkOpen] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderTheme, setNewFolderTheme] = useState<FolderThemeId>('indigo');
  const [folderThemes, setFolderThemes] = useState<Record<string, FolderThemeId>>({});
  const [vaultModalOpen, setVaultModalOpen] = useState(false);
  const [importCandidates, setImportCandidates] = useState<PendingImportCandidate[]>([]);
  const [openWithFile, setOpenWithFile] = useState<NoteFileItem | null>(null);
  const [tagModalFileIds, setTagModalFileIds] = useState<string[] | null>(null);
  const [tagInput, setTagInput] = useState('');
  const [moveModalFileIds, setMoveModalFileIds] = useState<string[] | null>(null);
  const [lockedFilePrompt, setLockedFilePrompt] = useState<NoteFileItem | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Warm up the PDF viewer chunk once the file list is on screen so the first open is instant
  useEffect(() => {
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (w.requestIdleCallback) w.requestIdleCallback(() => void loadPdfViewer(), { timeout: 4000 });
    else setTimeout(() => void loadPdfViewer(), 1500);
  }, []);

  // Active PDF Reader / Quick Preview
  const [activeViewer, setActiveViewer] = useState<{
    file: NoteFileItem;
    buffer: ArrayBuffer;
    previewOnly: boolean;
    viewerLabel?: string;
    initialTool: ToolMode;
  } | null>(null);
  const [handoffModal, setHandoffModal] = useState<{
    appName: string;
    appUrl: string;
    file: NoteFileItem;
    extractedText: string;
    buffer: ArrayBuffer;
    blobUrl: string;
  } | null>(null);
  const [downloadSheet, setDownloadSheet] = useState<{
    title?: string;
    filename: string;
    blobUrl: string;
    sizeBytes: number;
    bytes: Uint8Array | ArrayBuffer;
    subtitle: string;
    externalAppLabel?: string;
    externalAppUrl?: string;
    sourceFile?: NoteFileItem;
    sourceBuffer?: ArrayBuffer;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
  }, []);

  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 2800);
    return () => clearTimeout(t);
  }, [toastMsg]);

  // Apply theme to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#000000' : '#ffffff');
    }
    void setSetting('theme', theme);
  }, [theme]);

  // Initial local IndexedDB hydration (works 100% offline)
  useEffect(() => {
    let active = true;
    async function init() {
      const savedTheme = await getSetting<ThemeMode>('theme');
      if (savedTheme && active) setTheme(savedTheme);

      const savedFolderThemes = await getSetting<Record<string, FolderThemeId>>('folderThemes');
      if (savedFolderThemes && active) setFolderThemes(savedFolderThemes);

      const savedSortMode = await getSetting<FileSortMode>('fileSortMode');
      if (savedSortMode && active) setFileSortMode(savedSortMode);

      await ensureStarterWorkspaceLocal();
      const [localFolders, localFiles, localAnns] = await Promise.all([
        getAllFolders(),
        getAllFiles(),
        getAllAnnotations(),
      ]);

      if (!active) return;
      setFolders(localFolders);
      setFiles(localFiles);
      setAnnotations(localAnns);

      // Default into MATHS folder if present, else root
      const hasMaths = localFolders.some((f) => f.id === 'folder_maths');
      if (!hasMaths) setCurrentFolderId('root');
      setLoadingLocal(false);
    }
    init().catch(() => setLoadingLocal(false));
    return () => {
      active = false;
    };
  }, []);

  // Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  // Cloud Sync helper
  const runCloudSync = useCallback(
    async (silent = false) => {
      if (!user || !user.emailVerified) return;
      if (!navigator.onLine) {
        setSyncStatus('offline');
        if (!silent) showToast('Offline — changes saved locally.');
        return;
      }

      setSyncStatus('syncing');
      try {
        await syncUserProfile(user.uid, user.displayName || user.email || 'Notes User', theme);
        const [localFolders, localFiles, localAnns] = await Promise.all([
          getAllFolders(),
          getAllFiles(),
          getAllAnnotations(),
        ]);
        await pushAllToCloud(user.uid, localFolders, localFiles, localAnns);
        const merged = await pullFromCloud(
          user.uid,
          await getAllFolders(),
          await getAllFiles(),
          await getAllAnnotations()
        );
        setFolders(merged.folders);
        setFiles(merged.files);
        setAnnotations(merged.annotations);
        setSyncStatus('synced');
        if (!silent) showToast('Synced folders, files & annotations to cloud.');
      } catch {
        setSyncStatus('error');
        if (!silent) showToast('Sync paused — saved safely offline.');
      }
    },
    [user, theme, showToast]
  );

  // Trigger sync when coming online or signing in
  useEffect(() => {
    if (!isOnline) {
      setSyncStatus('offline');
      return;
    }
    if (authReady && user && !loadingLocal) {
      void runCloudSync(true);
    }
  }, [isOnline, authReady, user, loadingLocal, runCloudSync]);

  // Derived folders & breadcrumbs
  const folderMap = useMemo(
    () => new Map(folders.map((f) => [f.id, f])),
    [folders]
  );

  const breadcrumbs = useMemo(() => {
    const trail: FolderItem[] = [];
    let cursor = folderMap.get(currentFolderId);
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      trail.unshift(cursor);
      cursor = cursor.parentId !== 'root' ? folderMap.get(cursor.parentId) : undefined;
    }
    return trail;
  }, [currentFolderId, folderMap]);

  const currentFolder = folderMap.get(currentFolderId);

  const getFolderItemCount = useCallback(
    (folderId: string) => {
      const directSubfolders = folders.filter((f) => f.parentId === folderId).length;
      const directFiles = files.filter((f) => f.folderId === folderId).length;
      // Also count nested items when folder acts as parent category like MATHS
      if (directSubfolders > 0 && directFiles === 0) {
        return directSubfolders;
      }
      return directSubfolders + directFiles;
    },
    [folders, files]
  );

  const visibleFolders = useMemo(() => {
    if (sidebarFilter !== 'browse') return [];
    const q = searchQuery.trim().toLowerCase();
    return folders
      .filter((f) => f.parentId === currentFolderId)
      .filter((f) => (!q ? true : f.name.toLowerCase().includes(q)))
      .sort((a, b) => compareNaturalNamesAscending(a.name, b.name));
  }, [folders, currentFolderId, searchQuery, sidebarFilter]);

  const visibleFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let list = files;
    if (sidebarFilter === 'offline') {
      list = files.filter((f) => f.offlineCached);
    } else if (sidebarFilter === 'restricted') {
      list = files.filter((f) => !f.accessGranted);
    } else if (!q) {
      list = files.filter((f) => f.folderId === currentFolderId);
    }

    if (q) {
      list = files.filter(
        (f) =>
          f.name.toLowerCase().includes(q) ||
          f.tags.some((t) => t.toLowerCase().includes(q))
      );
    }

    return [...list].sort((a, b) => {
      if (fileSortMode === 'recent') {
        return b.createdAtMs - a.createdAtMs;
      }
      if (fileSortMode === 'desc') {
        return compareNaturalNamesAscending(b.name, a.name) || b.createdAtMs - a.createdAtMs;
      }
      return compareNaturalNamesAscending(a.name, b.name) || a.createdAtMs - b.createdAtMs;
    });
  }, [files, currentFolderId, searchQuery, sidebarFilter, fileSortMode]);

  const totalItemsInCurrentView = visibleFolders.length + visibleFiles.length;
  const selectionMode = selectedFileIds.size > 0;

  const toggleFileSelection = (fileId: string) => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });
  };

  const handleSelectAll = () => {
    if (selectedFileIds.size === visibleFiles.length) {
      setSelectedFileIds(new Set());
    } else {
      setSelectedFileIds(new Set(visibleFiles.map((f) => f.id)));
    }
  };

  // Selective File Picker Import
  const triggerFilePicker = async () => {
    setAddMenuOpen(false);
    const win = window as unknown as {
      showOpenFilePicker?: (opts: unknown) => Promise<Array<{ getFile: () => Promise<File> }>>;
    };

    if (typeof win.showOpenFilePicker === 'function') {
      try {
        const handles = await win.showOpenFilePicker({
          multiple: true,
          types: [
            {
              description: 'PDF Documents',
              accept: { 'application/pdf': ['.pdf'] },
            },
          ],
        });
        const pickedFiles = await Promise.all(handles.map((h) => h.getFile()));
        if (pickedFiles.length > 0) {
          setImportCandidates(
            pickedFiles.map((file, idx) => ({
              tempId: `cand_${Date.now()}_${idx}`,
              file,
              selected: true,
            }))
          );
        }
        return;
      } catch {
        // User cancelled or iframe blocked File System Access API; fall back to <input type="file">
      }
    }

    fileInputRef.current?.click();
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files || []).filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    e.target.value = '';
    if (picked.length === 0) return;

    setImportCandidates(
      picked.map((file, idx) => ({
        tempId: `cand_${Date.now()}_${idx}`,
        file,
        selected: true,
      }))
    );
  };

  const handleConfirmImport = async (approvedFiles: File[]) => {
    setImportCandidates([]);
    const targetFolder =
      sidebarFilter === 'browse' ? currentFolderId : 'root';
    const created: NoteFileItem[] = [];

    for (const rawFile of approvedFiles) {
      const ab = await rawFile.arrayBuffer();
      let pageCount = 1;
      try {
        const pdfDoc = await PDFDocument.load(ab, { ignoreEncryption: true });
        pageCount = Math.max(1, pdfDoc.getPageCount());
      } catch {
        pageCount = 1;
      }

      const id = sanitizeId('file');
      const now = Date.now();
      const item: NoteFileItem = {
        id,
        folderId: targetFolder,
        name: rawFile.name.slice(0, 200),
        sizeBytes: ab.byteLength,
        pageCount,
        accessGranted: true,
        offlineCached: true,
        tags: [],
        dateLabel: formatDateLabel(now),
        createdAtMs: now,
        updatedAtMs: now,
        synced: false,
        cloudChunksSynced: false,
      };
      await putPdfBlob(id, ab);
      await putFile(item);
      created.push(item);

      if (user && user.emailVerified && navigator.onLine) {
        void syncFileMetaToCloud(user.uid, item).then(() =>
          syncFileBinaryToCloud(user.uid, item)
        );
      }
    }

    setFiles((prev) => [...created, ...prev]);
    showToast(`Granted access to ${created.length} PDF ${created.length === 1 ? 'file' : 'files'}.`);
  };

  const handleSetFolderTheme = async (folderId: string, themeId: FolderThemeId) => {
    const next = { ...folderThemes, [folderId]: themeId };
    setFolderThemes(next);
    await setSetting('folderThemes', next);
    const label = FOLDER_THEME_LIST.find((t) => t.id === themeId)?.label || themeId;
    showToast(`Chapter theme set to ${label}`);
  };

  // Create Folder
  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFolderName.trim().slice(0, 120);
    if (!trimmed) return;
    const now = Date.now();
    const id = sanitizeId('folder');
    const folder: FolderItem = {
      id,
      name: trimmed,
      parentId: sidebarFilter === 'browse' ? currentFolderId : 'root',
      createdAtMs: now,
      updatedAtMs: now,
      synced: false,
    };
    await putFolder(folder);
    const nextThemes = { ...folderThemes, [id]: newFolderTheme };
    setFolderThemes(nextThemes);
    await setSetting('folderThemes', nextThemes);

    setFolders((prev) => [...prev, folder]);
    setNewFolderName('');
    setNewFolderOpen(false);
    if (user && user.emailVerified && navigator.onLine) {
      void syncFolderToCloud(user.uid, folder);
    }
  };

  // Toggle Selective Permission
  const handleToggleFilePermission = async (file: NoteFileItem) => {
    const updated: NoteFileItem = {
      ...file,
      accessGranted: !file.accessGranted,
      updatedAtMs: Date.now(),
      synced: false,
    };
    await putFile(updated);
    setFiles((prev) => prev.map((f) => (f.id === file.id ? updated : f)));
    if (user && user.emailVerified && navigator.onLine) {
      void syncFileMetaToCloud(user.uid, updated);
    }
    showToast(
      updated.accessGranted
        ? `Access granted for ${file.name}`
        : `Access revoked for ${file.name}`
    );
  };

  // Load PDF buffer (from IndexedDB offline cache or pull chunks from Firestore)
  const resolveFileBuffer = async (file: NoteFileItem): Promise<ArrayBuffer | null> => {
    const localBlob = await getPdfBlob(file.id);
    if (localBlob) return localBlob;

    if (user && user.emailVerified && navigator.onLine) {
      showToast('Downloading cached PDF from cloud...');
      const cloudBlob = await downloadFileBinaryFromCloud(user.uid, file.id);
      if (cloudBlob) {
        const updated: NoteFileItem = { ...file, offlineCached: true };
        await putFile(updated);
        setFiles((prev) => prev.map((f) => (f.id === file.id ? updated : f)));
        return cloudBlob;
      }
    }
    return null;
  };

  // Open file (respecting selective access gate; always starts in Read mode)
  const openFileInViewer = async (file: NoteFileItem, previewOnly = false) => {
    if (!file.accessGranted) {
      setLockedFilePrompt(file);
      return;
    }
    const buf = await resolveFileBuffer(file);
    if (!buf) {
      showToast('Offline binary not cached yet. Connect to sync or re-import.');
      return;
    }
    setActiveViewer({ file, buffer: buf, previewOnly, initialTool: 'hand' });
  };

  const openDownloadLinkSheet = useCallback(
    (
      filename: string,
      bytes: Uint8Array | ArrayBuffer,
      subtitle: string,
      extra?: {
        title?: string;
        externalAppLabel?: string;
        externalAppUrl?: string;
        sourceFile?: NoteFileItem;
        sourceBuffer?: ArrayBuffer;
      }
    ) => {
      setDownloadSheet((prev) => {
        if (prev?.blobUrl) URL.revokeObjectURL(prev.blobUrl);
        const blobUrl = createPdfBlobUrl(bytes);
        return {
          title: extra?.title,
          filename: filename.endsWith('.pdf') ? filename : `${filename}.pdf`,
          blobUrl,
          sizeBytes: bytes.byteLength,
          bytes,
          subtitle,
          externalAppLabel: extra?.externalAppLabel,
          externalAppUrl: extra?.externalAppUrl,
          sourceFile: extra?.sourceFile,
          sourceBuffer: extra?.sourceBuffer,
        };
      });
    },
    []
  );

  const closeDownloadLinkSheet = useCallback(() => {
    setDownloadSheet((prev) => {
      if (prev?.blobUrl) URL.revokeObjectURL(prev.blobUrl);
      return null;
    });
  }, []);

  // Handle "Open with" Sheet selection
  const handleOpenWithSelection = async (appId: OpenWithAppId, file: NoteFileItem) => {
    setOpenWithFile(null);
    if (!file.accessGranted) {
      setLockedFilePrompt(file);
      return;
    }

    try {
      const buf = await resolveFileBuffer(file);
      if (!buf) {
        showToast('PDF content not available offline yet.');
        return;
      }

      switch (appId) {
        case 'notes-reader':
          setActiveViewer({
            file,
            buffer: buf,
            previewOnly: false,
            viewerLabel: 'Notes Reader',
            initialTool: 'hand',
          });
          break;
        case 'documents-preview': {
          const res = await sharePdfFile(file.name, buf, { fallbackDownload: false });
          if (res === 'shared') {
            showToast('Opened in external app chooser.');
          } else if (res === 'unsupported') {
            openDownloadLinkSheet(
              file.name,
              buf,
              'Tap Open in Another App to hand this PDF directly to Documents, Files, or your phone’s PDF viewer, or open it in a new browser tab.',
              {
                title: 'Open with Documents Preview',
                sourceFile: file,
                sourceBuffer: buf,
              }
            );
          }
          break;
        }
        case 'drive-viewer': {
          const res = await sharePdfFile(file.name, buf, { fallbackDownload: false });
          if (res === 'shared') {
            showToast('Opened app chooser — select Google Drive.');
          } else if (res === 'unsupported') {
            openDownloadLinkSheet(
              file.name,
              buf,
              'Tap Open in Another App and pick Google Drive from your phone’s share sheet, or open the Drive app directly below.',
              {
                title: 'Open with Google Drive',
                externalAppLabel: 'Open Drive App',
                externalAppUrl: 'https://drive.google.com/drive/my-drive',
                sourceFile: file,
                sourceBuffer: buf,
              }
            );
          }
          break;
        }
        case 'files-google':
          triggerBlobDownload(file.name, buf);
          openDownloadLinkSheet(file.name, buf, 'Ready to save via Files or open in browser');
          break;
        case 'download-link':
          openDownloadLinkSheet(file.name, buf, 'Direct PDF download & browser open link');
          break;
        case 'export-annotated': {
          const fileAnns = annotations.filter((a) => a.fileId === file.id);
          const bytes = await buildAnnotatedPdfBytes(buf, fileAnns);
          const outName = file.name.replace(/\.pdf$/i, '') + '-annotated.pdf';
          triggerBlobDownload(outName, bytes);
          openDownloadLinkSheet(
            outName,
            bytes,
            `Includes ${fileAnns.length} ${fileAnns.length === 1 ? 'annotation' : 'annotations'}`
          );
          break;
        }
        case 'chatgpt':
        case 'gemini': {
          const appName = appId === 'chatgpt' ? 'ChatGPT' : 'Gemini';
          const appUrl =
            appId === 'chatgpt' ? 'https://chatgpt.com/' : 'https://gemini.google.com/app';
          let extractedText = '';
          try {
            extractedText = await extractPdfText(buf);
          } catch {
            extractedText = '';
          }
          if (extractedText && navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(extractedText).catch(() => {});
          }
          const blobUrl = createPdfBlobUrl(buf);
          setHandoffModal((prev) => {
            if (prev?.blobUrl) URL.revokeObjectURL(prev.blobUrl);
            return { appName, appUrl, file, extractedText, buffer: buf, blobUrl };
          });
          break;
        }
      }
    } catch {
      showToast('Could not open file with that app. Try Download Link.');
    }
  };

  // Annotation handlers
  const handleAddAnnotation = async (ann: AnnotationItem) => {
    await putAnnotation(ann);
    setAnnotations((prev) => [...prev, ann]);
    if (user && user.emailVerified && navigator.onLine) {
      void syncAnnotationToCloud(user.uid, ann);
    }
  };

  const handleUpdateAnnotation = async (ann: AnnotationItem) => {
    await putAnnotation(ann);
    setAnnotations((prev) => prev.map((a) => (a.id === ann.id ? ann : a)));
    if (user && user.emailVerified && navigator.onLine) {
      void syncAnnotationToCloud(user.uid, ann);
    }
  };

  const handleDeleteAnnotation = async (id: string) => {
    const target = annotations.find((a) => a.id === id);
    await deleteAnnotationLocal(id);
    setAnnotations((prev) => prev.filter((a) => a.id !== id));
    if (target && user && user.emailVerified && navigator.onLine) {
      void deleteAnnotationInCloud(user.uid, target.fileId, id);
    }
  };

  // Bulk Actions on Selected Files
  const handleDeleteSelected = async () => {
    const ids = Array.from(selectedFileIds);
    for (const id of ids) {
      await deleteFileLocal(id);
      if (user && user.emailVerified && navigator.onLine) {
        void deleteFileInCloud(user.uid, id);
      }
    }
    setFiles((prev) => prev.filter((f) => !selectedFileIds.has(f.id)));
    setAnnotations((prev) => prev.filter((a) => !selectedFileIds.has(a.fileId)));
    setSelectedFileIds(new Set());
    showToast(`Deleted ${ids.length} ${ids.length === 1 ? 'file' : 'files'}.`);
  };

  const handleDeleteFolder = async (folder: FolderItem) => {
    const childFolders = folders.filter((f) => f.parentId === folder.id);
    const childFiles = files.filter((f) => f.folderId === folder.id);
    if (childFolders.length > 0 || childFiles.length > 0) {
      showToast('Move or delete items inside folder first.');
      return;
    }
    await deleteFolderLocal(folder.id);
    setFolders((prev) => prev.filter((f) => f.id !== folder.id));
    if (user && user.emailVerified && navigator.onLine) {
      void deleteFolderInCloud(user.uid, folder.id);
    }
  };

  const handleShareSelected = async () => {
    const firstId = Array.from(selectedFileIds)[0];
    const target = files.find((f) => f.id === firstId);
    if (!target) return;
    if (!target.accessGranted) {
      setLockedFilePrompt(target);
      return;
    }
    const buf = await resolveFileBuffer(target);
    if (!buf) {
      showToast('File not cached locally.');
      return;
    }
    const res = await sharePdfFile(target.name, buf);
    showToast(res === 'shared' ? 'Shared PDF.' : `Saved ${target.name} to device.`);
  };

  const handleSaveTags = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tagModalFileIds) return;
    const tag = tagInput.trim().slice(0, 32);
    if (!tag) return;

    const nextFiles: NoteFileItem[] = [];
    for (const file of files) {
      if (tagModalFileIds.includes(file.id)) {
        const mergedTags = Array.from(new Set([...file.tags, tag])).slice(0, 10);
        const updated: NoteFileItem = {
          ...file,
          tags: mergedTags,
          updatedAtMs: Date.now(),
          synced: false,
        };
        await putFile(updated);
        if (user && user.emailVerified && navigator.onLine) {
          void syncFileMetaToCloud(user.uid, updated);
        }
        nextFiles.push(updated);
      } else {
        nextFiles.push(file);
      }
    }
    setFiles(nextFiles);
    setTagInput('');
    setTagModalFileIds(null);
    setSelectedFileIds(new Set());
    showToast(`Added tag "${tag}".`);
  };

  const handleMoveFilesToFolder = async (destFolderId: string) => {
    if (!moveModalFileIds) return;
    const nextFiles: NoteFileItem[] = [];
    for (const file of files) {
      if (moveModalFileIds.includes(file.id)) {
        const updated: NoteFileItem = {
          ...file,
          folderId: destFolderId,
          updatedAtMs: Date.now(),
          synced: false,
        };
        await putFile(updated);
        if (user && user.emailVerified && navigator.onLine) {
          void syncFileMetaToCloud(user.uid, updated);
        }
        nextFiles.push(updated);
      } else {
        nextFiles.push(file);
      }
    }
    setFiles(nextFiles);
    setMoveModalFileIds(null);
    setSelectedFileIds(new Set());
    showToast('Moved selected files.');
  };

  const handleBackNavigation = () => {
    if (sidebarFilter !== 'browse') {
      setSidebarFilter('browse');
      return;
    }
    if (currentFolder && currentFolder.parentId) {
      setCurrentFolderId(currentFolder.parentId);
      setSelectedFileIds(new Set());
    }
  };

  const activeChapterTheme = useMemo(() => {
    if (sidebarFilter !== 'browse' || currentFolderId === 'root') {
      return resolveChapterTheme('root', folderThemes);
    }
    return resolveChapterTheme(currentFolderId, folderThemes);
  }, [sidebarFilter, currentFolderId, folderThemes]);

  const headerTitle =
    sidebarFilter === 'offline'
      ? 'Offline Ready'
      : sidebarFilter === 'restricted'
      ? 'Restricted Files'
      : currentFolder?.name || 'Notes';

  const permittedCount = files.filter((f) => f.accessGranted).length;
  const offlineCount = files.filter((f) => f.offlineCached).length;

  return (
    <div
      className={`min-h-screen ${activeChapterTheme.lightCanvasWash} ${activeChapterTheme.darkCanvasWash} text-slate-900 dark:text-white flex transition-colors duration-200`}
    >
      {/* Hidden File Input for Selective Import */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,application/pdf"
        multiple
        onChange={handleFileInputChange}
        className="hidden"
      />

      {/* Desktop Sidebar (1024px+) */}
      <aside className="hidden lg:flex w-68 shrink-0 flex-col justify-between border-r border-slate-200 dark:border-zinc-900 bg-white dark:bg-[#09090B] p-5">
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <span className="text-xl font-bold tracking-tight font-display">Notes</span>
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              className="p-2 rounded-xl text-slate-500 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-900 transition-colors"
              aria-label="Toggle Dark Mode"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>

          <div className="space-y-1">
            <button
              type="button"
              onClick={() => {
                setSidebarFilter('browse');
                setCurrentFolderId('root');
              }}
              className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                sidebarFilter === 'browse' && currentFolderId === 'root'
                  ? 'bg-sky-500/12 text-sky-600 dark:text-sky-400'
                  : 'text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-900'
              }`}
            >
              <span>All Folders</span>
              <span className="text-xs font-mono text-slate-400 dark:text-zinc-500">
                {folders.filter((f) => f.parentId === 'root').length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setSidebarFilter('offline')}
              className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                sidebarFilter === 'offline'
                  ? 'bg-sky-500/12 text-sky-600 dark:text-sky-400'
                  : 'text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-900'
              }`}
            >
              <span className="flex items-center gap-2">
                <HardDriveDownload className="w-4 h-4" />
                Offline Ready
              </span>
              <span className="text-xs font-mono text-slate-400 dark:text-zinc-500">
                {offlineCount}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setVaultModalOpen(true)}
              className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-900 transition-colors"
            >
              <span className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-sky-500" />
                File Access Vault
              </span>
              <span className="text-xs font-mono text-slate-400 dark:text-zinc-500">
                {permittedCount}/{files.length}
              </span>
            </button>
          </div>

          <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-zinc-900">
            <div className="flex items-center justify-between px-2">
              <span className="text-xs font-medium text-slate-500 dark:text-zinc-500">
                Folders
              </span>
              <button
                type="button"
                onClick={() => {
                  const nextCycle = FOLDER_THEME_LIST[(folders.length % (FOLDER_THEME_LIST.length - 1)) + 1];
                  setNewFolderTheme(nextCycle.id);
                  setNewFolderOpen(true);
                }}
                className="p-1 rounded-lg text-slate-500 hover:text-sky-500 hover:bg-slate-100 dark:hover:bg-zinc-900"
                title="New folder"
              >
                <FolderPlus className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-0.5 max-h-64 overflow-y-auto">
              {folders.map((folder) => {
                const active = sidebarFilter === 'browse' && currentFolderId === folder.id;
                const isChild = folder.parentId !== 'root';
                const fTheme = resolveChapterTheme(folder.id, folderThemes);
                return (
                  <button
                    key={folder.id}
                    type="button"
                    onClick={() => {
                      setSidebarFilter('browse');
                      setCurrentFolderId(folder.id);
                      setSelectedFileIds(new Set());
                    }}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-sm transition-colors ${
                      isChild ? 'pl-6' : ''
                    } ${
                      active
                        ? `${fTheme.darkBadgeBg} ${fTheme.lightAccentText} ${fTheme.darkAccentText} font-medium`
                        : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-900'
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: fTheme.frontFill }}
                      />
                      <span className="truncate font-bold">{folder.name}</span>
                    </span>
                    <span className="text-xs opacity-60 tabular-nums">
                      {getFolderItemCount(folder.id)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Cloud Sync & Install Footer */}
        <div className="space-y-3 pt-4 border-t border-slate-200 dark:border-zinc-900">
          <button
            type="button"
            onClick={() => {
              if (isInstallable) {
                void installPWA();
              } else {
                setAppLinkOpen(true);
              }
            }}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-800 text-xs font-medium hover:bg-slate-100 dark:hover:bg-zinc-900 transition-colors"
          >
            <Download className="w-3.5 h-3.5 text-sky-500" />
            {isInstallable ? 'Install Offline App' : 'App Link & Install'}
          </button>

          {user ? (
            <div className="p-3 rounded-2xl bg-slate-100 dark:bg-zinc-900/90 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold truncate">
                    {user.displayName || user.email}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 flex items-center gap-1">
                    {!isOnline ? (
                      <>
                        <CloudOff className="w-3 h-3 text-amber-500" />
                        Offline Mode
                      </>
                    ) : syncStatus === 'syncing' ? (
                      <>
                        <RefreshCw className="w-3 h-3 animate-spin text-sky-500" />
                        Syncing...
                      </>
                    ) : (
                      <>
                        <Cloud className="w-3 h-3 text-emerald-500" />
                        Cloud Synced
                      </>
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => signOutUser()}
                  title="Sign out"
                  className="p-1.5 rounded-lg text-slate-500 hover:text-red-500 hover:bg-white dark:hover:bg-zinc-800"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
              <button
                type="button"
                onClick={() => runCloudSync(false)}
                disabled={!isOnline || syncStatus === 'syncing'}
                className="w-full py-1.5 rounded-xl bg-sky-500 text-white text-xs font-medium hover:bg-sky-600 disabled:opacity-40 transition-colors"
              >
                Sync Now
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => signInWithGoogle()}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-sky-500 text-white text-xs font-medium hover:bg-sky-600 transition-colors"
            >
              <Cloud className="w-4 h-4" />
              Sign in for Cloud Sync
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar: Switches cleanly between Selection Bar (Screenshot 2) and Normal Bar (Screenshot 1) */}
        {selectionMode ? (
          <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 flex items-center justify-between bg-white/95 dark:bg-black/95 backdrop-blur-md">
            <button
              type="button"
              onClick={() => setSelectedFileIds(new Set())}
              className="text-[17px] font-normal text-[#0A84FF] dark:text-[#2F80ED] min-h-[44px] px-1"
            >
              Cancel
            </button>
            <span className="text-[18px] font-normal tabular-nums">
              {selectedFileIds.size} selected
            </span>
            <button
              type="button"
              onClick={handleSelectAll}
              className="text-[17px] font-normal text-[#0A84FF] dark:text-[#2F80ED] min-h-[44px] px-1"
            >
              {selectedFileIds.size === visibleFiles.length ? 'Clear' : 'Select all'}
            </button>
          </header>
        ) : (
          <header className="sticky top-0 z-30 px-4 sm:px-6 py-3.5 flex items-center justify-between gap-3 bg-transparent backdrop-blur-md">
            <div className="flex items-center gap-3.5 min-w-0">
              {(currentFolderId !== 'root' || sidebarFilter !== 'browse') && (
                <button
                  type="button"
                  onClick={handleBackNavigation}
                  className="p-2 -ml-2 rounded-xl hover:bg-slate-200/70 dark:hover:bg-zinc-900 min-w-[44px] min-h-[44px] flex items-center justify-center shrink-0"
                  aria-label="Go back"
                >
                  <ArrowLeft className="w-[22px] h-[22px] stroke-[1.6]" />
                </button>
              )}
              <div className="min-w-0">
                <h1 className="text-[25px] sm:text-[26px] font-extrabold tracking-tight truncate leading-[1.15] text-slate-900 dark:text-white">
                  {headerTitle}
                </h1>
                <p className="text-[13.5px] text-slate-500 dark:text-zinc-400 font-medium leading-tight mt-0.5 tabular-nums">
                  {totalItemsInCurrentView} {totalItemsInCurrentView === 1 ? 'item' : 'items'} in total
                  {!isOnline ? ' · Offline' : ''}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {/* + Add Button */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setAddMenuOpen((v) => !v);
                  }}
                  className="p-2 rounded-xl hover:bg-slate-200/70 dark:hover:bg-zinc-900 min-w-[44px] min-h-[44px] flex items-center justify-center"
                  aria-label="Add file or folder"
                >
                  <svg className="w-[22px] h-[22px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55">
                    <path strokeLinecap="round" d="M12 4.5v15M4.5 12h15" />
                  </svg>
                </button>

                {addMenuOpen && (
                  <div
                    className="absolute right-0 mt-1 w-56 rounded-2xl bg-white dark:bg-[#1C1C20] border border-slate-200 dark:border-zinc-800 shadow-xl py-1.5 z-40"
                    onMouseLeave={() => setAddMenuOpen(false)}
                  >
                    <button
                      type="button"
                      onClick={triggerFilePicker}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-100 dark:hover:bg-zinc-800/80 text-left"
                    >
                      <FilePlus2 className="w-4 h-4 text-sky-500" />
                      <span>Add PDF Files</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddMenuOpen(false);
                        const nextCycle = FOLDER_THEME_LIST[(folders.length % (FOLDER_THEME_LIST.length - 1)) + 1];
                        setNewFolderTheme(nextCycle.id);
                        setNewFolderOpen(true);
                      }}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-100 dark:hover:bg-zinc-800/80 text-left"
                    >
                      <FolderPlus className="w-4 h-4 text-sky-500" />
                      <span>New Folder</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Search Toggle */}
              <button
                type="button"
                onClick={() => {
                  setSearchOpen((v) => !v);
                  if (searchOpen) setSearchQuery('');
                }}
                className="p-2 rounded-xl hover:bg-slate-200/70 dark:hover:bg-zinc-900 min-w-[44px] min-h-[44px] flex items-center justify-center"
                aria-label="Search files"
              >
                <Search className="w-[21px] h-[21px] stroke-[1.6]" />
              </button>

              {/* More Menu (⋮) */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setAddMenuOpen(false);
                    setMoreMenuOpen((v) => !v);
                  }}
                  className="p-2 rounded-xl hover:bg-slate-200/70 dark:hover:bg-zinc-900 min-w-[44px] min-h-[44px] flex items-center justify-center"
                  aria-label="More options"
                >
                  <MoreVertical className="w-[21px] h-[21px] stroke-[1.6]" />
                </button>

                {moreMenuOpen && (
                  <div
                    className="absolute right-0 mt-1 w-64 rounded-2xl bg-white dark:bg-[#1C1C20] border border-slate-200 dark:border-zinc-800 shadow-xl py-1.5 z-40"
                    onMouseLeave={() => setMoreMenuOpen(false)}
                  >
                    {sidebarFilter === 'browse' && currentFolderId !== 'root' && (
                      <div className="px-4 py-3 border-b border-slate-100 dark:border-zinc-800">
                        <p className="text-[11px] text-slate-500 dark:text-zinc-400 mb-2.5">
                          Chapter Folder Theme
                        </p>
                        <div className="grid grid-cols-6 gap-2.5">
                          {FOLDER_THEME_LIST.map((t) => {
                            const selected = activeChapterTheme.id === t.id;
                            return (
                              <button
                                key={t.id}
                                type="button"
                                title={t.label}
                                aria-label={`Set folder theme to ${t.label}`}
                                onClick={() => {
                                  void handleSetFolderTheme(currentFolderId, t.id);
                                }}
                                className={`w-6 h-6 rounded-full transition-transform ${
                                  selected
                                    ? 'scale-110 ring-2 ring-slate-900 dark:ring-white ring-offset-2 ring-offset-white dark:ring-offset-[#1C1C20]'
                                    : 'hover:scale-105'
                                }`}
                                style={{ backgroundColor: t.frontFill }}
                              />
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {visibleFiles.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          setSelectedFileIds(new Set([visibleFiles[0].id]));
                        }}
                        className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-100 dark:hover:bg-zinc-800/80 text-left"
                      >
                        <Check className="w-4 h-4 text-sky-500" />
                        <span>Select Files</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        const nextMode: FileSortMode =
                          fileSortMode === 'asc'
                            ? 'desc'
                            : fileSortMode === 'desc'
                            ? 'recent'
                            : 'asc';
                        setFileSortMode(nextMode);
                        void setSetting('fileSortMode', nextMode);
                        setMoreMenuOpen(false);
                        showToast(
                          nextMode === 'asc'
                            ? 'Sorted by File No. (Ascending)'
                            : nextMode === 'desc'
                            ? 'Sorted by File No. (Descending)'
                            : 'Sorted by Newest Added'
                        );
                      }}
                      className="w-full flex items-center justify-between gap-3 px-4 py-2.5 text-sm hover:bg-slate-100 dark:hover:bg-zinc-800/80 text-left"
                    >
                      <span className="flex items-center gap-3">
                        <ArrowUpDown className="w-4 h-4 text-sky-500" />
                        <span>
                          {fileSortMode === 'asc'
                            ? 'Order: Ascending (1 → 9)'
                            : fileSortMode === 'desc'
                            ? 'Order: Descending (9 → 1)'
                            : 'Order: Newest Added'}
                        </span>
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setVaultModalOpen(true);
                      }}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-100 dark:hover:bg-zinc-800/80 text-left"
                    >
                      <ShieldCheck className="w-4 h-4 text-sky-500" />
                      <span>Manage File Permissions</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
                      }}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-100 dark:hover:bg-zinc-800/80 text-left"
                    >
                      {theme === 'dark' ? (
                        <Sun className="w-4 h-4 text-amber-400" />
                      ) : (
                        <Moon className="w-4 h-4 text-slate-600" />
                      )}
                      <span>{theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}</span>
                    </button>

                    {user ? (
                      <button
                        type="button"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          void runCloudSync(false);
                        }}
                        className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-100 dark:hover:bg-zinc-800/80 text-left"
                      >
                        <RefreshCw className="w-4 h-4 text-emerald-500" />
                        <span>Sync Cloud Now</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          void signInWithGoogle();
                        }}
                        className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-100 dark:hover:bg-zinc-800/80 text-left"
                      >
                        <Cloud className="w-4 h-4 text-sky-500" />
                        <span>Sign in for Cloud Sync</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        if (isInstallable) {
                          void installPWA();
                        } else {
                          setAppLinkOpen(true);
                        }
                      }}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-100 dark:hover:bg-zinc-800/80 text-left"
                    >
                      <Download className="w-4 h-4 text-sky-500" />
                      <span>{isInstallable ? 'Install Offline App' : 'App Link & Install'}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </header>
        )}

        {/* Expandable Search Input */}
        {searchOpen && !selectionMode && (
          <div className="px-4 sm:px-6 pb-3">
            <div className="relative flex items-center">
              <Search className="w-4 h-4 absolute left-3.5 text-slate-400" />
              <input
                autoFocus
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search authorized PDFs, folders, or tags..."
                className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-3 p-1 text-slate-400 hover:text-slate-600"
                  aria-label="Clear search"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Breadcrumb Trail (only shown when inside a chapter or viewing PDFs) */}
        {sidebarFilter === 'browse' && (breadcrumbs.length > 1 || visibleFiles.length > 0) && breadcrumbs.length > 0 && (
          <nav
            aria-label="Breadcrumb"
            className="px-4 sm:px-6 py-2 flex items-center gap-2 text-[14px] font-bold tracking-wide overflow-x-auto whitespace-nowrap"
          >
            {breadcrumbs.map((crumb, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              return (
                <React.Fragment key={crumb.id}>
                  {idx > 0 && (
                    <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500 shrink-0" />
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setCurrentFolderId(crumb.id);
                      setSelectedFileIds(new Set());
                    }}
                    className={`font-extrabold transition-colors ${
                      isLast
                        ? `${activeChapterTheme.lightAccentText} ${activeChapterTheme.darkAccentText}`
                        : 'text-slate-600 dark:text-zinc-200 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {crumb.name}
                  </button>
                </React.Fragment>
              );
            })}
          </nav>
        )}

        {/* Main Scrollable File Manager Canvas */}
        <main className="flex-1 px-4 sm:px-6 pt-3 pb-28 max-w-6xl w-full">
          {loadingLocal ? (
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-6 py-6">
              {[1, 2, 3].map((n) => (
                <div key={n} className="flex flex-col items-center gap-2 animate-pulse">
                  <div className="w-20 h-16 rounded-2xl bg-slate-200 dark:bg-zinc-900" />
                  <div className="w-16 h-3 rounded bg-slate-200 dark:bg-zinc-900" />
                </div>
              ))}
            </div>
          ) : (
            <>
              {/* Animated Folder Grid (matching Screenshot 1 & Chapter Themes) */}
              {visibleFolders.length > 0 && (
                <section aria-label="Folders" className="mb-6">
                  <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-x-2 gap-y-5">
                    {visibleFolders.map((folder) => {
                      const count = getFolderItemCount(folder.id);
                      // Keep MATHS root view clean Sky Blue like screenshot unless customized;
                      // inside deeper chapters, folders inherit that chapter's theme or their custom theme.
                      const iconTheme: FolderThemeId =
                        folderThemes[folder.id] ||
                        (currentFolderId === 'folder_maths' || currentFolderId === 'root'
                          ? 'sky'
                          : activeChapterTheme.id);

                      return (
                        <div key={folder.id} className="group relative flex flex-col items-center">
                          <button
                            type="button"
                            onClick={() => {
                              setCurrentFolderId(folder.id);
                              setSelectedFileIds(new Set());
                            }}
                            className="folder-card-group flex flex-col items-center text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 rounded-2xl p-1.5 w-full"
                          >
                            <FolderIcon
                              className="w-[82px] h-[66px] mb-2"
                              hasFiles={count > 0}
                              themeId={iconTheme}
                            />
                            <span className="text-[15px] font-extrabold tracking-[-0.01em] text-slate-900 dark:text-white leading-[1.25] line-clamp-2 max-w-[116px]">
                              {folder.name}
                            </span>
                            <span className="mt-1 text-[12.5px] text-slate-500 dark:text-zinc-400 font-medium tabular-nums">
                              {count} {count === 1 ? 'item' : 'items'}
                            </span>
                          </button>

                          {count === 0 && (
                            <button
                              type="button"
                              onClick={() => handleDeleteFolder(folder)}
                              title="Delete empty folder"
                              className="opacity-0 group-hover:opacity-100 absolute top-1 right-1 p-1.5 rounded-lg text-slate-400 hover:text-red-500 hover:bg-slate-200/70 dark:hover:bg-zinc-900 transition-opacity"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* PDF File Rows (matching Screenshot 2) */}
              {visibleFiles.length > 0 ? (
                <section aria-label="PDF Files" className="divide-y divide-slate-200/70 dark:divide-zinc-900/80">
                  {visibleFiles.map((file) => {
                    const checked = selectedFileIds.has(file.id);
                    const fileAnnCount = annotations.filter((a) => a.fileId === file.id).length;

                    const startLongPress = () => {
                      longPressTriggeredRef.current = false;
                      if (longPressTimerRef.current) {
                        window.clearTimeout(longPressTimerRef.current);
                      }
                      longPressTimerRef.current = window.setTimeout(() => {
                        longPressTriggeredRef.current = true;
                        setSelectedFileIds((prev) => {
                          const next = new Set(prev);
                          next.add(file.id);
                          return next;
                        });
                      }, 420);
                    };

                    const cancelLongPress = () => {
                      if (longPressTimerRef.current) {
                        window.clearTimeout(longPressTimerRef.current);
                        longPressTimerRef.current = null;
                      }
                    };

                    return (
                      <div
                        key={file.id}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setSelectedFileIds((prev) => {
                            const next = new Set(prev);
                            next.add(file.id);
                            return next;
                          });
                        }}
                        className={`flex items-center justify-between gap-2 py-3.5 px-2 -mx-2 rounded-2xl transition-colors select-none ${
                          checked
                            ? 'bg-sky-500/8 dark:bg-sky-500/10'
                            : 'hover:bg-white dark:hover:bg-zinc-950'
                        }`}
                      >
                        <button
                          type="button"
                          onPointerDown={startLongPress}
                          onPointerUp={cancelLongPress}
                          onPointerCancel={cancelLongPress}
                          onPointerMove={cancelLongPress}
                          onClick={() => {
                            if (longPressTriggeredRef.current) {
                              longPressTriggeredRef.current = false;
                              return;
                            }
                            if (selectionMode) {
                              toggleFileSelection(file.id);
                            } else {
                              void openFileInViewer(file, false);
                            }
                          }}
                          className="flex items-center gap-4 min-w-0 flex-1 text-left focus:outline-none min-h-[48px]"
                        >
                          <PdfFileIcon locked={!file.accessGranted} className="w-11 h-[52px]" />
                          <div className="min-w-0 flex-1">
                            <p className="text-[17px] font-bold tracking-[-0.01em] text-slate-900 dark:text-white leading-snug truncate">
                              {file.name}
                            </p>
                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] text-slate-500 dark:text-zinc-400 font-medium">
                              <span className="tabular-nums">{formatFileSize(file.sizeBytes)}</span>
                              <span aria-hidden="true" className="text-slate-400 dark:text-zinc-600">·</span>
                              <span>{file.dateLabel}</span>
                              {!file.accessGranted && (
                                <span className="text-[12px] font-semibold text-amber-600 dark:text-amber-400">
                                  Restricted
                                </span>
                              )}
                              {fileAnnCount > 0 && (
                                <span className={`text-[12px] font-semibold ${activeChapterTheme.lightAccentText} ${activeChapterTheme.darkAccentText}`}>
                                  {fileAnnCount} {fileAnnCount === 1 ? 'note' : 'notes'}
                                </span>
                              )}
                              {file.tags.length > 0 && (
                                <span className="text-[12px] font-semibold text-slate-600 dark:text-zinc-300">
                                  {file.tags.join(', ')}
                                </span>
                              )}
                            </div>
                          </div>
                        </button>

                        <div className="flex items-center gap-1 shrink-0">
                          {!selectionMode ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenWithFile(file);
                              }}
                              aria-label={`Open ${file.name} with`}
                              className="px-3.5 py-2 rounded-xl text-[12.5px] font-semibold text-slate-800 dark:text-zinc-100 bg-slate-200/80 dark:bg-zinc-900/90 border border-slate-300/60 dark:border-white/10 hover:bg-sky-500/15 hover:text-sky-600 dark:hover:text-sky-300 transition-colors whitespace-nowrap min-h-[38px]"
                            >
                              Open with
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => toggleFileSelection(file.id)}
                              aria-label={checked ? `Deselect ${file.name}` : `Select ${file.name}`}
                              className="p-2 min-w-[44px] min-h-[44px] flex items-center justify-center"
                            >
                              <span
                                className={`w-5 h-5 rounded-[6px] flex items-center justify-center border transition-colors ${
                                  checked
                                    ? 'bg-[#0A84FF] border-[#0A84FF] text-white'
                                    : 'border-slate-300 dark:border-[#48484A]'
                                }`}
                              >
                                {checked && <Check className="w-3.5 h-3.5 stroke-[2.6]" />}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </section>
              ) : (
                visibleFolders.length === 0 && (
                  <div className="py-20 text-center space-y-4">
                    <div className="mx-auto w-20 h-16 opacity-85">
                      <FolderIcon className="w-20 h-16" hasFiles={false} themeId={activeChapterTheme.id} />
                    </div>
                    <div className="space-y-1">
                      <p className="text-sm font-medium text-slate-700 dark:text-zinc-300">
                        {searchQuery ? 'No matching files found' : 'This folder is empty'}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-zinc-500 max-w-xs mx-auto">
                        Only PDFs you explicitly grant permission to are added here for offline reading and annotation.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={triggerFilePicker}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-sky-500 text-white text-xs font-medium hover:bg-sky-600 transition-colors"
                    >
                      <FilePlus2 className="w-4 h-4" />
                      Add Permitted PDFs
                    </button>
                  </div>
                )
              )}
            </>
          )}
        </main>

        {/* Bottom Selection Action Bar (Share | Tag | Move | Delete | More) */}
        {selectionMode && (
          <div className="fixed bottom-0 left-0 right-0 lg:left-68 z-30 bg-[#F4F5F7]/95 dark:bg-[#141416]/95 backdrop-blur-md border-t border-slate-200 dark:border-zinc-900 px-2 py-1.5">
            {bottomMoreOpen && (
              <div className="absolute bottom-full right-3 mb-2 w-56 rounded-2xl bg-white dark:bg-[#1C1C20] border border-slate-200 dark:border-zinc-800 shadow-2xl py-1.5 z-40">
                <button
                  type="button"
                  onClick={() => {
                    setBottomMoreOpen(false);
                    const firstId = Array.from(selectedFileIds)[0];
                    const target = files.find((f) => f.id === firstId);
                    if (target) setOpenWithFile(target);
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-100 dark:hover:bg-zinc-800/80 text-left"
                >
                  <ExternalLink className="w-4 h-4 text-sky-500" />
                  <span>Open with...</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    setBottomMoreOpen(false);
                    const firstId = Array.from(selectedFileIds)[0];
                    const target = files.find((f) => f.id === firstId);
                    if (!target) return;
                    if (!target.accessGranted) {
                      setLockedFilePrompt(target);
                      return;
                    }
                    const buf = await resolveFileBuffer(target);
                    if (!buf) {
                      showToast('PDF content not available offline yet.');
                      return;
                    }
                    openDownloadLinkSheet(target.name, buf, 'Direct PDF download & browser open link');
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-100 dark:hover:bg-zinc-800/80 text-left"
                >
                  <Link2 className="w-4 h-4 text-sky-500" />
                  <span>Download Link</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    setBottomMoreOpen(false);
                    const firstId = Array.from(selectedFileIds)[0];
                    const target = files.find((f) => f.id === firstId);
                    if (target) await handleToggleFilePermission(target);
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-100 dark:hover:bg-zinc-800/80 text-left"
                >
                  <ShieldCheck className="w-4 h-4 text-sky-500" />
                  <span>Toggle File Access</span>
                </button>
              </div>
            )}

            <div className="max-w-xl mx-auto grid grid-cols-5 gap-1">
              <button
                type="button"
                onClick={() => {
                  setBottomMoreOpen(false);
                  void handleShareSelected();
                }}
                className="flex flex-col items-center justify-center py-1.5 rounded-xl hover:bg-slate-200/70 dark:hover:bg-zinc-800/80 text-slate-800 dark:text-[#F2F2F7] min-h-[50px]"
              >
                <Share2 className="w-5 h-5 stroke-[1.6] mb-1" />
                <span className="text-[11px] font-normal">Share</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setBottomMoreOpen(false);
                  setTagModalFileIds(Array.from(selectedFileIds));
                }}
                className="flex flex-col items-center justify-center py-1.5 rounded-xl hover:bg-slate-200/70 dark:hover:bg-zinc-800/80 text-slate-800 dark:text-[#F2F2F7] min-h-[50px]"
              >
                <Bookmark className="w-5 h-5 stroke-[1.6] mb-1" />
                <span className="text-[11px] font-normal">Tag</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setBottomMoreOpen(false);
                  setMoveModalFileIds(Array.from(selectedFileIds));
                }}
                className="flex flex-col items-center justify-center py-1.5 rounded-xl hover:bg-slate-200/70 dark:hover:bg-zinc-800/80 text-slate-800 dark:text-[#F2F2F7] min-h-[50px]"
              >
                <FolderInput className="w-5 h-5 stroke-[1.6] mb-1" />
                <span className="text-[11px] font-normal">Move</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setBottomMoreOpen(false);
                  void handleDeleteSelected();
                }}
                className="flex flex-col items-center justify-center py-1.5 rounded-xl hover:bg-red-500/10 text-slate-800 dark:text-[#F2F2F7] hover:text-red-500 min-h-[50px]"
              >
                <Trash2 className="w-5 h-5 stroke-[1.6] mb-1" />
                <span className="text-[11px] font-normal">Delete</span>
              </button>

              <button
                type="button"
                onClick={() => setBottomMoreOpen((v) => !v)}
                className="flex flex-col items-center justify-center py-1.5 rounded-xl hover:bg-slate-200/70 dark:hover:bg-zinc-800/80 text-slate-800 dark:text-[#F2F2F7] min-h-[50px]"
              >
                <MoreVertical className="w-5 h-5 stroke-[1.6] mb-1" />
                <span className="text-[11px] font-normal">More</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Selective Import Checklist Modal */}
      <ImportPermissionModal
        candidates={importCandidates}
        targetFolderName={currentFolder?.name || 'NOTES'}
        onConfirm={handleConfirmImport}
        onCancel={() => setImportCandidates([])}
      />

      {/* Access Permissions Vault Modal */}
      <AccessVaultModal
        isOpen={vaultModalOpen}
        files={files}
        onTogglePermission={handleToggleFilePermission}
        onClose={() => setVaultModalOpen(false)}
      />

      {/* Open With Bottom Sheet (matching Screenshot 2) */}
      <OpenWithSheet
        file={openWithFile}
        onClose={() => setOpenWithFile(null)}
        onSelectApp={handleOpenWithSelection}
      />

      {/* Locked File Access Gate Prompt */}
      {lockedFilePrompt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setLockedFilePrompt(null)}
        >
          <div
            className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#1C1C20] border border-slate-200 dark:border-zinc-800 p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-amber-500/15 text-amber-500 flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold">File Access Restricted</h3>
                <p className="text-xs text-slate-500 dark:text-zinc-400 truncate max-w-[220px]">
                  {lockedFilePrompt.name}
                </p>
              </div>
            </div>
            <p className="text-sm text-slate-600 dark:text-zinc-300">
              This file does not currently have permission to open or sync in Notes. Grant access to read and annotate it.
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setLockedFilePrompt(null)}
                className="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = lockedFilePrompt;
                  setLockedFilePrompt(null);
                  await handleToggleFilePermission(target);
                  await openFileInViewer({ ...target, accessGranted: true }, false);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-500 text-white text-sm font-medium hover:bg-sky-600"
              >
                <Unlock className="w-4 h-4" />
                Grant Access
              </button>
            </div>
          </div>
        </div>
      )}

      {/* New Folder Modal */}
      {newFolderOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setNewFolderOpen(false)}
        >
          <form
            onSubmit={handleCreateFolder}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#1C1C20] border border-slate-200 dark:border-zinc-800 p-6 shadow-2xl space-y-4"
          >
            <h3 className="text-base font-medium">New Chapter / Folder</h3>
            <input
              autoFocus
              type="text"
              maxLength={120}
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="Folder name (e.g. CALCULUS)"
              className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-900 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
            <div className="space-y-2">
              <p className="text-xs text-slate-500 dark:text-zinc-400">Folder Theme</p>
              <div className="grid grid-cols-6 gap-2.5 justify-items-center">
                {FOLDER_THEME_LIST.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setNewFolderTheme(t.id)}
                    aria-label={t.label}
                    title={t.label}
                    className={`w-7 h-7 rounded-full transition-transform ${
                      newFolderTheme === t.id
                        ? 'scale-110 ring-2 ring-sky-500 ring-offset-2 ring-offset-white dark:ring-offset-[#1C1C20]'
                        : 'hover:scale-105'
                    }`}
                    style={{ backgroundColor: t.frontFill }}
                  />
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewFolderOpen(false)}
                className="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-sky-500 text-white text-sm font-medium hover:bg-sky-600"
              >
                Create
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Tag Modal */}
      {tagModalFileIds && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setTagModalFileIds(null)}
        >
          <form
            onSubmit={handleSaveTags}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#1C1C20] border border-slate-200 dark:border-zinc-800 p-6 shadow-2xl space-y-4"
          >
            <h3 className="text-base font-semibold">Add Tag</h3>
            <input
              autoFocus
              type="text"
              maxLength={32}
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              placeholder="Tag name (e.g. Exam, Important)"
              className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-900 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTagModalFileIds(null)}
                className="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-sky-500 text-white text-sm font-medium hover:bg-sky-600"
              >
                Save Tag
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Move to Folder Modal */}
      {moveModalFileIds && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setMoveModalFileIds(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#1C1C20] border border-slate-200 dark:border-zinc-800 p-6 shadow-2xl space-y-4"
          >
            <h3 className="text-base font-semibold">Move to Folder</h3>
            <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-zinc-800">
              <button
                type="button"
                onClick={() => handleMoveFilesToFolder('root')}
                className="w-full text-left py-2.5 px-2 text-sm hover:text-sky-500"
              >
                NOTES (Root)
              </button>
              {folders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => handleMoveFilesToFolder(folder.id)}
                  className="w-full text-left py-2.5 px-2 text-sm hover:text-sky-500"
                >
                  {folder.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ChatGPT / Gemini Handoff Modal */}
      {handoffModal && (
        <div
          className="fixed inset-0 z-[65] flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4"
          onClick={() => {
            if (handoffModal.blobUrl) URL.revokeObjectURL(handoffModal.blobUrl);
            setHandoffModal(null);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#242427] border border-slate-200 dark:border-zinc-800 p-6 shadow-2xl space-y-4 animate-sheet-up"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-medium">Send to {handoffModal.appName}</h3>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  {handoffModal.file.name} · Text copied to clipboard
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (handoffModal.blobUrl) URL.revokeObjectURL(handoffModal.blobUrl);
                  setHandoffModal(null);
                }}
                className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-52 overflow-y-auto rounded-2xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-3.5 text-xs leading-relaxed text-slate-700 dark:text-zinc-300 whitespace-pre-wrap">
              {handoffModal.extractedText || 'No selectable text detected in this PDF. You can share or download the PDF file directly below.'}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <a
                href={handoffModal.blobUrl}
                download={handoffModal.file.name}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700"
              >
                <Download className="w-3.5 h-3.5" />
                Download PDF
              </a>
              <button
                type="button"
                onClick={async () => {
                  const res = await sharePdfFile(handoffModal.file.name, handoffModal.buffer);
                  showToast(res === 'shared' ? `Shared to ${handoffModal.appName}.` : `Saved ${handoffModal.file.name}`);
                }}
                className="px-4 py-2 rounded-xl text-xs font-medium bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700"
              >
                Share PDF
              </button>
              <a
                href={handoffModal.appUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium bg-[#0A84FF] text-white hover:opacity-90"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Open {handoffModal.appName}
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Direct PDF Download & External App Handoff Sheet */}
      {downloadSheet && (
        <div
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4"
          onClick={closeDownloadLinkSheet}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#242427] border border-slate-200 dark:border-zinc-800 p-6 shadow-2xl space-y-4 animate-sheet-up"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-semibold truncate">
                  {downloadSheet.title || 'Download & Open PDF'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                  {downloadSheet.filename} · {formatFileSize(downloadSheet.sizeBytes)}
                </p>
              </div>
              <button
                type="button"
                onClick={closeDownloadLinkSheet}
                className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800 shrink-0"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
              {downloadSheet.subtitle}
            </p>

            <div className="grid grid-cols-1 gap-2.5 pt-1">
              <button
                type="button"
                onClick={async () => {
                  const res = await sharePdfFile(downloadSheet.filename, downloadSheet.bytes, {
                    fallbackDownload: false,
                  });
                  if (res === 'shared') {
                    showToast('Opened in external app.');
                    closeDownloadLinkSheet();
                  } else if (res === 'unsupported') {
                    showToast('Device share menu blocked in this preview — use Open in Browser or Download.');
                  }
                }}
                className="flex items-center justify-center gap-2 px-4 py-3 rounded-2xl bg-[#0A84FF] text-white text-sm font-semibold hover:opacity-90 min-h-[46px]"
              >
                <ExternalLink className="w-4 h-4" />
                Open in Another App (Share Sheet)
              </button>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <a
                  href={downloadSheet.blobUrl}
                  download={downloadSheet.filename}
                  className="flex items-center justify-center gap-2 px-4 py-3 rounded-2xl bg-slate-100 dark:bg-zinc-800 text-slate-900 dark:text-white text-xs font-semibold hover:bg-slate-200 dark:hover:bg-zinc-700 min-h-[44px]"
                >
                  <Download className="w-4 h-4" />
                  Download PDF
                </a>
                {downloadSheet.externalAppUrl ? (
                  <a
                    href={downloadSheet.externalAppUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-center gap-2 px-4 py-3 rounded-2xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-500 min-h-[44px]"
                  >
                    <ExternalLink className="w-4 h-4" />
                    {downloadSheet.externalAppLabel || 'Open App'}
                  </a>
                ) : (
                  <a
                    href={downloadSheet.blobUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-center gap-2 px-4 py-3 rounded-2xl bg-slate-100 dark:bg-zinc-800 text-slate-900 dark:text-white text-xs font-semibold hover:bg-slate-200 dark:hover:bg-zinc-700 min-h-[44px]"
                  >
                    <ExternalLink className="w-4 h-4" />
                    Open in Browser
                  </a>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between pt-1">
              {downloadSheet.sourceFile && downloadSheet.sourceBuffer ? (
                <button
                  type="button"
                  onClick={() => {
                    const f = downloadSheet.sourceFile!;
                    const b = downloadSheet.sourceBuffer!;
                    closeDownloadLinkSheet();
                    setActiveViewer({
                      file: f,
                      buffer: b,
                      previewOnly: false,
                      viewerLabel: 'Notes Reader',
                      initialTool: 'hand',
                    });
                  }}
                  className="text-xs font-medium text-sky-600 dark:text-sky-400 hover:underline py-1"
                >
                  Read in Notes instead
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                onClick={closeDownloadLinkSheet}
                className="text-xs text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-white py-1"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* App Link & Offline Install Modal */}
      {appLinkOpen && (
        <div
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4"
          onClick={() => setAppLinkOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#242427] border border-slate-200 dark:border-zinc-800 p-6 shadow-2xl space-y-4 animate-sheet-up"
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-medium">Install Notes App</h3>
                <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                  Open in Chrome or Safari to install offline on your device
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAppLinkOpen(false)}
                className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 px-3 py-2.5 text-xs text-slate-700 dark:text-zinc-300 break-all select-all">
              {typeof window !== 'undefined' ? window.location.origin : ''}
            </div>

            <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
              Open this link in Chrome (Android) or Safari (iOS), then tap <strong>Install app</strong> / <strong>Add to Home screen</strong> to download Notes as an offline app.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  const url = typeof window !== 'undefined' ? window.location.origin : '';
                  if (url && navigator.clipboard?.writeText) {
                    void navigator.clipboard.writeText(url);
                    showToast('App link copied.');
                  }
                }}
                className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-2xl bg-slate-100 dark:bg-zinc-800 text-slate-900 dark:text-white text-sm font-medium hover:bg-slate-200 dark:hover:bg-zinc-700 min-h-[44px]"
              >
                <Link2 className="w-4 h-4" />
                Copy App Link
              </button>
              <a
                href={typeof window !== 'undefined' ? window.location.origin : '/'}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-2xl bg-[#0A84FF] text-white text-sm font-medium hover:opacity-90 min-h-[44px]"
              >
                <ExternalLink className="w-4 h-4" />
                Open in Browser
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Active PDF Reader & Annotation Studio */}
      {activeViewer && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-100 dark:bg-black">
              <div className="w-8 h-8 rounded-full border-2 border-sky-500 border-t-transparent animate-spin" />
            </div>
          }
        >
        <PdfViewer
          key={`${activeViewer.file.id}-${activeViewer.previewOnly ? 'preview' : 'edit'}-${activeViewer.viewerLabel || 'notes'}`}
          file={activeViewer.file}
          pdfBuffer={activeViewer.buffer}
          annotations={annotations.filter((a) => a.fileId === activeViewer.file.id)}
          previewOnly={activeViewer.previewOnly}
          viewerLabel={activeViewer.viewerLabel}
          initialTool={activeViewer.initialTool}
          isDarkTheme={theme === 'dark'}
          onClose={() => setActiveViewer(null)}
          onAddAnnotation={handleAddAnnotation}
          onUpdateAnnotation={handleUpdateAnnotation}
          onDeleteAnnotation={handleDeleteAnnotation}
          onOpenWith={(file) => setOpenWithFile(file)}
          onExportReady={(filename, bytes) =>
            openDownloadLinkSheet(filename, bytes, 'Annotated PDF ready to save or open')
          }
        />
        </Suspense>
      )}

      {/* Subtle Toast Notification */}
      {toastMsg && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-[80] px-4 py-2 rounded-xl bg-slate-900 dark:bg-zinc-800 text-white text-xs font-medium shadow-xl whitespace-nowrap">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
