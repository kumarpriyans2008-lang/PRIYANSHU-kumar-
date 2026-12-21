import React from 'react';
import { Lock } from 'lucide-react';

interface PdfFileIconProps {
  locked?: boolean;
  className?: string;
}

export const PdfFileIcon: React.FC<PdfFileIconProps> = ({
  locked = false,
  className = 'w-11 h-14',
}) => {
  return (
    <div className={`relative shrink-0 select-none ${className}`} aria-hidden="true">
      <svg
        viewBox="0 0 44 54"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="w-full h-full"
      >
        {/* Document Body */}
        <path
          d="M4 5C4 2.79086 5.79086 1 8 1H30L42 13V49C42 51.2091 40.2091 53 38 53H8C5.79086 53 4 51.2091 4 49V5Z"
          className={locked ? 'fill-zinc-600 dark:fill-zinc-700' : 'fill-[#C82820] dark:fill-[#C82820]'}
        />
        {/* Folded Top-Right Corner */}
        <path
          d="M30 1L42 13H33C31.3431 13 30 11.6569 30 10V1Z"
          className={locked ? 'fill-zinc-400 dark:fill-zinc-500' : 'fill-[#F3A9A4]'}
        />
        {/* PDF Trefoil Glyph */}
        <path
          d="M22.5 22.5C21.2 25.8 19.6 29.7 17.8 32.8C15.9 33.8 14.3 35.1 14.8 36.2C15.3 37.2 17.1 36.3 18.7 33.7C21 32.8 23.7 32.1 26.2 31.8C27.8 33.1 29.5 34.1 30.6 33.5C31.6 32.9 30.8 31.2 28.9 30.7C27.7 30.4 26.3 30.5 24.9 30.8C23.7 29.3 22.7 27.4 22.2 25.4C22.8 23.2 23.1 21.1 22.2 20.7C21.3 20.3 21.3 22.1 22.5 22.5Z"
          stroke="white"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {locked && (
        <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-zinc-900 text-amber-400 ring-2 ring-white dark:ring-black">
          <Lock className="w-2.5 h-2.5" />
        </span>
      )}
    </div>
  );
};
