import React, { useState } from 'react';
import { Check, Lock, ShieldCheck, Unlock, X } from 'lucide-react';
import type { NoteFileItem } from '../types';
import { formatFileSize } from '../services/offlineDb';
import { PdfFileIcon } from './PdfFileIcon';

export interface PendingImportCandidate {
  tempId: string;
  file: File;
  selected: boolean;
}

interface ImportPermissionModalProps {
  candidates: PendingImportCandidate[];
  targetFolderName: string;
  onConfirm: (approvedFiles: File[]) => void;
  onCancel: () => void;
}

export const ImportPermissionModal: React.FC<ImportPermissionModalProps> = ({
  candidates,
  targetFolderName,
  onConfirm,
  onCancel,
}) => {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(candidates.map((c) => c.tempId))
  );

  if (candidates.length === 0) return null;

  const toggle = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const approvedCount = selectedIds.size;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Grant File Access"
    >
      <div className="w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#18181B] text-slate-900 dark:text-white border border-slate-200 dark:border-zinc-800 shadow-2xl overflow-hidden animate-sheet-up">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-zinc-800">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-sky-500 shrink-0" />
            <div>
              <h2 className="text-base font-semibold">Select files to grant access</h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Only checked files are permitted inside {targetFolderName}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-zinc-800 min-w-[40px] min-h-[40px] flex items-center justify-center"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-zinc-800/80 px-4">
          {candidates.map((item) => {
            const checked = selectedIds.has(item.tempId);
            return (
              <button
                key={item.tempId}
                type="button"
                onClick={() => toggle(item.tempId)}
                className="w-full flex items-center justify-between py-3.5 px-2 text-left hover:bg-slate-50 dark:hover:bg-zinc-900/60 rounded-xl transition-colors"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <PdfFileIcon className="w-9 h-11" locked={!checked} />
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{item.file.name}</p>
                    <p className="text-xs text-slate-500 dark:text-zinc-400 font-mono">
                      {formatFileSize(item.file.size)} · {checked ? 'Permission granted' : 'Excluded'}
                    </p>
                  </div>
                </div>
                <span
                  className={`w-6 h-6 rounded-lg flex items-center justify-center border transition-colors shrink-0 ${
                    checked
                      ? 'bg-sky-500 border-sky-500 text-white'
                      : 'border-slate-300 dark:border-zinc-600'
                  }`}
                >
                  {checked && <Check className="w-4 h-4 stroke-[2.5]" />}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-end gap-3 px-6 py-4 bg-slate-50 dark:bg-zinc-900/50 border-t border-slate-200 dark:border-zinc-800">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 text-sm font-medium text-slate-600 dark:text-zinc-300 hover:bg-slate-200/70 dark:hover:bg-zinc-800 rounded-xl min-h-[42px]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={approvedCount === 0}
            onClick={() =>
              onConfirm(
                candidates
                  .filter((c) => selectedIds.has(c.tempId))
                  .map((c) => c.file)
              )
            }
            className="px-5 py-2 text-sm font-medium text-white bg-sky-500 hover:bg-sky-600 disabled:opacity-40 rounded-xl transition-colors min-h-[42px]"
          >
            Grant Access ({approvedCount})
          </button>
        </div>
      </div>
    </div>
  );
};

interface AccessVaultModalProps {
  isOpen: boolean;
  files: NoteFileItem[];
  onTogglePermission: (file: NoteFileItem) => void;
  onClose: () => void;
}

export const AccessVaultModal: React.FC<AccessVaultModalProps> = ({
  isOpen,
  files,
  onTogglePermission,
  onClose,
}) => {
  if (!isOpen) return null;

  const grantedCount = files.filter((f) => f.accessGranted).length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-[2px] p-0 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Manage File Permissions"
    >
      <div
        className="w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#18181B] text-slate-900 dark:text-white border border-slate-200 dark:border-zinc-800 shadow-2xl overflow-hidden animate-sheet-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-zinc-800">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-sky-500 shrink-0" />
            <div>
              <h2 className="text-base font-semibold">File Access Permissions</h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                {grantedCount} of {files.length} files permitted to open or sync
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-zinc-800 min-w-[40px] min-h-[40px] flex items-center justify-center"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 dark:divide-zinc-800/80 px-5">
          {files.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500 dark:text-zinc-400">
              No files added yet. Use + to authorize specific PDFs.
            </div>
          ) : (
            files.map((file) => (
              <div
                key={file.id}
                className="flex items-center justify-between py-3.5 gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <PdfFileIcon className="w-8 h-10" locked={!file.accessGranted} />
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{file.name}</p>
                    <p className="text-xs text-slate-500 dark:text-zinc-400 font-mono">
                      {formatFileSize(file.sizeBytes)} ·{' '}
                      {file.accessGranted ? 'Access Granted' : 'Restricted'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onTogglePermission(file)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium transition-colors shrink-0 min-h-[36px] whitespace-nowrap ${
                    file.accessGranted
                      ? 'bg-sky-500/15 text-sky-600 dark:text-sky-400 hover:bg-sky-500/25'
                      : 'bg-slate-200 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-300 dark:hover:bg-zinc-700'
                  }`}
                >
                  {file.accessGranted ? (
                    <>
                      <Unlock className="w-3.5 h-3.5" />
                      Permitted
                    </>
                  ) : (
                    <>
                      <Lock className="w-3.5 h-3.5" />
                      Grant Access
                    </>
                  )}
                </button>
              </div>
            ))
          )}
        </div>

        <div className="px-6 py-3.5 border-t border-slate-200 dark:border-zinc-800 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-sky-600 dark:text-sky-400 hover:bg-sky-500/10 rounded-xl min-h-[40px]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
