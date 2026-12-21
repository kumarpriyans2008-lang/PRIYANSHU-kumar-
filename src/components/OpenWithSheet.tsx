import React, { useEffect, useState } from 'react';
import { BookOpen, Columns2, FileCheck2, Link2, Rows2 } from 'lucide-react';
import type { NoteFileItem, OpenWithAppId } from '../types';

const PDF_LAYOUT_KEY = 'notes-pdf-layout';

interface OpenWithSheetProps {
  file: NoteFileItem | null;
  onClose: () => void;
  onSelectApp: (appId: OpenWithAppId, file: NoteFileItem) => void;
}

export const OpenWithSheet: React.FC<OpenWithSheetProps> = ({
  file,
  onClose,
  onSelectApp,
}) => {
  const [pdfLayout, setPdfLayout] = useState<'vertical' | 'horizontal'>(() => {
    try {
      return localStorage.getItem(PDF_LAYOUT_KEY) === 'horizontal' ? 'horizontal' : 'vertical';
    } catch {
      return 'vertical';
    }
  });

  useEffect(() => {
    if (!file) return;
    try {
      setPdfLayout(localStorage.getItem(PDF_LAYOUT_KEY) === 'horizontal' ? 'horizontal' : 'vertical');
    } catch {
      // ignore storage errors
    }
  }, [file]);

  if (!file) return null;

  const chooseLayout = (mode: 'vertical' | 'horizontal') => {
    setPdfLayout(mode);
    try {
      localStorage.setItem(PDF_LAYOUT_KEY, mode);
    } catch {
      // ignore storage errors
    }
  };

  const targets: {
    id: OpenWithAppId;
    label: string;
    sublabel?: string;
    renderIcon: () => React.ReactNode;
  }[] = [
    {
      id: 'documents-preview',
      label: 'Documents',
      sublabel: 'External App',
      renderIcon: () => (
        <div className="w-[54px] h-[54px] rounded-[14px] bg-white flex items-center justify-center shadow-sm">
          <svg viewBox="0 0 40 40" className="w-9 h-9" fill="none">
            <rect x="6" y="7" width="14" height="26" rx="2.5" fill="#3B82F6" />
            <rect x="13" y="6" width="14" height="28" rx="2.5" fill="#1D8BF1" />
            <rect x="21" y="9" width="13" height="22" rx="2.5" fill="#60A5FA" />
          </svg>
        </div>
      ),
    },
    {
      id: 'files-google',
      label: 'Files by Google',
      renderIcon: () => (
        <div className="w-[54px] h-[54px] rounded-[14px] bg-white flex items-center justify-center shadow-sm">
          <svg viewBox="0 0 40 40" className="w-9 h-9" fill="none">
            <path
              d="M6 12.5C6 10.567 7.567 9 9.5 9H16.2L19.2 12H30.5C32.433 12 34 13.567 34 15.5V27.5C34 29.433 32.433 31 30.5 31H9.5C7.567 31 6 29.433 6 27.5V12.5Z"
              fill="#2563EB"
            />
            <path d="M6 17H21V31H9.5C7.567 31 6 29.433 6 27.5V17Z" fill="#FBBF24" />
            <path d="M21 17H34V27.5C34 29.433 32.433 31 30.5 31H21V17Z" fill="#34D399" />
            <path d="M6 12.5C6 10.567 7.567 9 9.5 9H16.2L19.2 12H6V12.5Z" fill="#EF4444" />
            <path d="M6 12.5H19.2L15 17H6V12.5Z" fill="#EA4335" />
          </svg>
        </div>
      ),
    },
    {
      id: 'chatgpt',
      label: 'ChatGPT',
      renderIcon: () => (
        <div className="w-[54px] h-[54px] rounded-[14px] bg-white flex items-center justify-center shadow-sm">
          <svg viewBox="0 0 24 24" className="w-8 h-8 text-black" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M12 3v3M12 18v3M4.2 7.5l2.6 1.5M17.2 15l2.6 1.5M19.8 7.5l-2.6 1.5M6.8 15l-2.6 1.5" />
            <path d="M12 5.5a6.5 6.5 0 1 1-5.63 3.25" />
          </svg>
        </div>
      ),
    },
    {
      id: 'drive-viewer',
      label: 'Drive',
      sublabel: 'External App',
      renderIcon: () => (
        <div className="w-[54px] h-[54px] rounded-[14px] bg-white flex items-center justify-center shadow-sm">
          <svg viewBox="0 0 40 40" className="w-9 h-9" fill="none">
            <path d="M15.5 8H24.5L34 24.5L29.5 32H10.5L6 24.5L15.5 8Z" fill="#FFFFFF" />
            <path d="M15.5 8L25 24.5H34L24.5 8H15.5Z" fill="#FBBC04" />
            <path d="M15.5 8L6 24.5L10.5 32L20 15.8L15.5 8Z" fill="#0F9D58" />
            <path d="M10.5 32H29.5L34 24.5H15L10.5 32Z" fill="#4285F4" />
          </svg>
        </div>
      ),
    },
    {
      id: 'gemini',
      label: 'Gemini',
      renderIcon: () => (
        <div className="w-[54px] h-[54px] rounded-[14px] bg-white flex items-center justify-center shadow-sm">
          <svg viewBox="0 0 40 40" className="w-9 h-9" fill="none">
            <defs>
              <linearGradient id="gemGrad" x1="8" y1="8" x2="32" y2="32" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#3B82F6" />
                <stop offset="45%" stopColor="#10B981" />
                <stop offset="75%" stopColor="#F59E0B" />
                <stop offset="100%" stopColor="#EF4444" />
              </linearGradient>
            </defs>
            <path
              d="M20 6C21.8 14.2 25.8 18.2 34 20C25.8 21.8 21.8 25.8 20 34C18.2 25.8 14.2 21.8 6 20C14.2 18.2 18.2 14.2 20 6Z"
              fill="url(#gemGrad)"
            />
          </svg>
        </div>
      ),
    },
    {
      id: 'notes-reader',
      label: 'Notes Reader',
      sublabel: 'Read & Annotate',
      renderIcon: () => (
        <div className="w-[54px] h-[54px] rounded-[14px] bg-[#7ED3FA] flex items-center justify-center shadow-sm">
          <BookOpen className="w-7 h-7 text-slate-950" />
        </div>
      ),
    },
    {
      id: 'export-annotated',
      label: 'Export PDF',
      sublabel: 'Save Annotated',
      renderIcon: () => (
        <div className="w-[54px] h-[54px] rounded-[14px] bg-emerald-500 flex items-center justify-center shadow-sm">
          <FileCheck2 className="w-7 h-7 text-white" />
        </div>
      ),
    },
    {
      id: 'download-link',
      label: 'Download Link',
      sublabel: 'Direct PDF URL',
      renderIcon: () => (
        <div className="w-[54px] h-[54px] rounded-[14px] bg-[#0A84FF] flex items-center justify-center shadow-sm">
          <Link2 className="w-7 h-7 text-white" />
        </div>
      ),
    },
  ];

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="open-with-title"
    >
      <div
        className="w-full sm:max-w-[420px] rounded-t-[28px] sm:rounded-[28px] bg-white dark:bg-[#262629] text-slate-900 dark:text-white px-5 pt-6 pb-5 shadow-2xl animate-sheet-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-center mb-5">
          <h2 id="open-with-title" className="text-[19px] font-normal tracking-normal">
            Open with
          </h2>
          <p className="mt-1 text-[12px] text-slate-500 dark:text-[#98989E] truncate px-4">
            {file.name}
          </p>
          <div className="mt-3 inline-flex items-center p-1 rounded-full bg-slate-100 dark:bg-white/[0.08] border border-slate-200/70 dark:border-white/10">
            <button
              type="button"
              onClick={() => chooseLayout('vertical')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11.5px] font-medium transition-colors ${
                pdfLayout === 'vertical'
                  ? 'bg-white dark:bg-sky-500/25 text-slate-900 dark:text-sky-200 shadow-sm'
                  : 'text-slate-500 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-zinc-200'
              }`}
            >
              <Rows2 className="w-3.5 h-3.5" />
              Vertical
            </button>
            <button
              type="button"
              onClick={() => chooseLayout('horizontal')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11.5px] font-medium transition-colors ${
                pdfLayout === 'horizontal'
                  ? 'bg-white dark:bg-sky-500/25 text-slate-900 dark:text-sky-200 shadow-sm'
                  : 'text-slate-500 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-zinc-200'
              }`}
            >
              <Columns2 className="w-3.5 h-3.5" />
              Horizontal
            </button>
          </div>
        </div>

        <div className="grid grid-cols-4 gap-y-5 gap-x-2">
          {targets.map((target) => (
            <button
              key={target.id}
              type="button"
              onClick={() => onSelectApp(target.id, file)}
              className="group flex flex-col items-center text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 rounded-2xl p-1 min-h-[44px]"
            >
              <div className="transition-transform duration-150 group-hover:scale-105 group-active:scale-95">
                {target.renderIcon()}
              </div>
              <span className="mt-2.5 text-[12px] font-normal leading-tight text-slate-700 dark:text-[#C8C8CC]">
                {target.label}
              </span>
              {target.sublabel && (
                <span className="text-[11px] leading-tight text-slate-500 dark:text-[#98989E] mt-0.5">
                  {target.sublabel}
                </span>
              )}
            </button>
          ))}
        </div>

        <div className="mt-8 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="w-full py-2.5 text-center text-[17px] font-normal text-[#0A84FF] dark:text-[#2F80ED] hover:opacity-80 transition-opacity rounded-xl min-h-[44px]"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};
