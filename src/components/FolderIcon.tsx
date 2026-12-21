import React, { useId } from 'react';
import { FOLDER_THEMES, type FolderThemeId } from '../constants/folderThemes';

interface FolderIconProps {
  className?: string;
  hasFiles?: boolean;
  themeId?: FolderThemeId;
}

export const FolderIcon: React.FC<FolderIconProps> = ({
  className = 'w-[82px] h-[66px]',
  hasFiles = true,
  themeId = 'sky',
}) => {
  const gradId = useId();
  const palette = FOLDER_THEMES[themeId] || FOLDER_THEMES.sky;

  return (
    <div className={`relative select-none ${className}`} aria-hidden="true">
      <svg
        viewBox="0 0 120 96"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="w-full h-full overflow-visible"
      >
        {/* Back Folder Shell & Tab */}
        <path
          d="M8 18C8 11.3726 13.3726 6 20 6H45.1716C48.3542 6 51.4064 7.26428 53.6569 9.51472L60.1421 16H100C106.627 16 112 21.3726 112 28V78C112 84.6274 106.627 90 100 90H20C13.3726 90 8 84.6274 8 78V18Z"
          fill={palette.backFill}
          className="folder-back"
        />

        {/* Animated Paper Sheets Peeking Out on Hover/Tap */}
        {hasFiles && (
          <g>
            <rect
              x="22"
              y="18"
              width="70"
              height="44"
              rx="6"
              className="folder-paper-1 fill-white/95 dark:fill-slate-100/95 opacity-0"
            />
            <rect
              x="30"
              y="22"
              width="66"
              height="44"
              rx="6"
              fill={palette.paperTint}
              className="folder-paper-2 opacity-0"
            />
          </g>
        )}

        {/* Front Folder Flap with Signature Notch */}
        <g className="folder-front">
          <rect
            x="8"
            y="22"
            width="104"
            height="68"
            rx="12"
            fill={palette.frontFill}
          />
          <rect
            x="8"
            y="22"
            width="104"
            height="68"
            rx="12"
            fill={`url(#${gradId})`}
            fillOpacity="0.32"
          />
          {/* Small top-left accent bar matching reference screenshot */}
          <rect
            x="20"
            y="34"
            width="15"
            height="4"
            rx="2"
            fill={palette.barFill}
          />
        </g>

        <defs>
          <linearGradient id={gradId} x1="60" y1="22" x2="60" y2="90" gradientUnits="userSpaceOnUse">
            <stop stopColor="#FFFFFF" stopOpacity="0.45" />
            <stop offset="1" stopColor="#000000" stopOpacity="0.12" />
          </linearGradient>
        </defs>
      </svg>
    </div>
  );
};
