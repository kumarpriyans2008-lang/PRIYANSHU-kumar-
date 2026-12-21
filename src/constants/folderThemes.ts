export type FolderThemeId =
  | 'sky'
  | 'indigo'
  | 'emerald'
  | 'violet'
  | 'amber'
  | 'rose'
  | 'teal'
  | 'orange'
  | 'crimson'
  | 'fuchsia'
  | 'lime'
  | 'slate';

export interface FolderThemeSpec {
  id: FolderThemeId;
  label: string;
  backFill: string;
  frontFill: string;
  barFill: string;
  paperTint: string;
  accentHex: string;
  darkAccentText: string;
  lightAccentText: string;
  darkCanvasWash: string;
  lightCanvasWash: string;
  darkBadgeBg: string;
}

export const FOLDER_THEMES: Record<FolderThemeId, FolderThemeSpec> = {
  sky: {
    id: 'sky',
    label: 'Sky Blue',
    backFill: '#56B8E5',
    frontFill: '#7ED3FA',
    barFill: '#4DA7D3',
    paperTint: '#E0F2FE',
    accentHex: '#0A84FF',
    darkAccentText: 'dark:text-[#38BDF8]',
    lightAccentText: 'text-[#0284C7]',
    darkCanvasWash: 'dark:bg-black',
    lightCanvasWash: 'bg-[#F7F8FA]',
    darkBadgeBg: 'bg-sky-500/15',
  },
  indigo: {
    id: 'indigo',
    label: 'Ocean Indigo',
    backFill: '#4F7CF0',
    frontFill: '#7DA6FF',
    barFill: '#3D68D8',
    paperTint: '#DBEAFE',
    accentHex: '#3B82F6',
    darkAccentText: 'dark:text-[#7DA6FF]',
    lightAccentText: 'text-[#2563EB]',
    darkCanvasWash: 'dark:bg-gradient-to-b dark:from-[#0C1833] dark:via-black dark:to-black',
    lightCanvasWash: 'bg-gradient-to-b from-[#EFF5FF] via-[#F7F8FA] to-[#F7F8FA]',
    darkBadgeBg: 'bg-blue-500/15',
  },
  emerald: {
    id: 'emerald',
    label: 'Emerald Mint',
    backFill: '#2BB686',
    frontFill: '#5BE2B3',
    barFill: '#1F9B70',
    paperTint: '#D1FAE5',
    accentHex: '#10B981',
    darkAccentText: 'dark:text-[#5BE2B3]',
    lightAccentText: 'text-[#059669]',
    darkCanvasWash: 'dark:bg-gradient-to-b dark:from-[#07231B] dark:via-black dark:to-black',
    lightCanvasWash: 'bg-gradient-to-b from-[#ECFDF5] via-[#F7F8FA] to-[#F7F8FA]',
    darkBadgeBg: 'bg-emerald-500/15',
  },
  violet: {
    id: 'violet',
    label: 'Royal Violet',
    backFill: '#8B6CEB',
    frontFill: '#B69EFF',
    barFill: '#7354D4',
    paperTint: '#EDE9FE',
    accentHex: '#8B5CF6',
    darkAccentText: 'dark:text-[#B69EFF]',
    lightAccentText: 'text-[#7C3AED]',
    darkCanvasWash: 'dark:bg-gradient-to-b dark:from-[#1B1033] dark:via-black dark:to-black',
    lightCanvasWash: 'bg-gradient-to-b from-[#F5F3FF] via-[#F7F8FA] to-[#F7F8FA]',
    darkBadgeBg: 'bg-violet-500/15',
  },
  amber: {
    id: 'amber',
    label: 'Warm Amber',
    backFill: '#DF9B27',
    frontFill: '#FCD15B',
    barFill: '#C48316',
    paperTint: '#FEF3C7',
    accentHex: '#F59E0B',
    darkAccentText: 'dark:text-[#FCD15B]',
    lightAccentText: 'text-[#D97706]',
    darkCanvasWash: 'dark:bg-gradient-to-b dark:from-[#261A05] dark:via-black dark:to-black',
    lightCanvasWash: 'bg-gradient-to-b from-[#FFFBEB] via-[#F7F8FA] to-[#F7F8FA]',
    darkBadgeBg: 'bg-amber-500/15',
  },
  rose: {
    id: 'rose',
    label: 'Coral Rose',
    backFill: '#E4647B',
    frontFill: '#FF8FA3',
    barFill: '#CA4B63',
    paperTint: '#FFE4E6',
    accentHex: '#F43F5E',
    darkAccentText: 'dark:text-[#FF8FA3]',
    lightAccentText: 'text-[#E11D48]',
    darkCanvasWash: 'dark:bg-gradient-to-b dark:from-[#2A0B14] dark:via-black dark:to-black',
    lightCanvasWash: 'bg-gradient-to-b from-[#FFF1F2] via-[#F7F8FA] to-[#F7F8FA]',
    darkBadgeBg: 'bg-rose-500/15',
  },
  teal: {
    id: 'teal',
    label: 'Cyan Teal',
    backFill: '#1B9AAA',
    frontFill: '#4FD1C5',
    barFill: '#147D8B',
    paperTint: '#CCFBF1',
    accentHex: '#14B8A6',
    darkAccentText: 'dark:text-[#4FD1C5]',
    lightAccentText: 'text-[#0D9488]',
    darkCanvasWash: 'dark:bg-gradient-to-b dark:from-[#062226] dark:via-black dark:to-black',
    lightCanvasWash: 'bg-gradient-to-b from-[#F0FDFA] via-[#F7F8FA] to-[#F7F8FA]',
    darkBadgeBg: 'bg-teal-500/15',
  },
  orange: {
    id: 'orange',
    label: 'Sunset Orange',
    backFill: '#DF7A27',
    frontFill: '#FFA657',
    barFill: '#C26114',
    paperTint: '#FFEDD5',
    accentHex: '#F97316',
    darkAccentText: 'dark:text-[#FFA657]',
    lightAccentText: 'text-[#EA580C]',
    darkCanvasWash: 'dark:bg-gradient-to-b dark:from-[#2A1405] dark:via-black dark:to-black',
    lightCanvasWash: 'bg-gradient-to-b from-[#FFF7ED] via-[#F7F8FA] to-[#F7F8FA]',
    darkBadgeBg: 'bg-orange-500/15',
  },
  crimson: {
    id: 'crimson',
    label: 'Ruby Red',
    backFill: '#D94A4A',
    frontFill: '#F87171',
    barFill: '#B83232',
    paperTint: '#FEE2E2',
    accentHex: '#EF4444',
    darkAccentText: 'dark:text-[#F87171]',
    lightAccentText: 'text-[#DC2626]',
    darkCanvasWash: 'dark:bg-gradient-to-b dark:from-[#290B0B] dark:via-black dark:to-black',
    lightCanvasWash: 'bg-gradient-to-b from-[#FEF2F2] via-[#F7F8FA] to-[#F7F8FA]',
    darkBadgeBg: 'bg-red-500/15',
  },
  fuchsia: {
    id: 'fuchsia',
    label: 'Magenta Pink',
    backFill: '#D94B96',
    frontFill: '#F472B6',
    barFill: '#B8327A',
    paperTint: '#FCE7F3',
    accentHex: '#EC4899',
    darkAccentText: 'dark:text-[#F472B6]',
    lightAccentText: 'text-[#DB2777]',
    darkCanvasWash: 'dark:bg-gradient-to-b dark:from-[#29091E] dark:via-black dark:to-black',
    lightCanvasWash: 'bg-gradient-to-b from-[#FDF2F8] via-[#F7F8FA] to-[#F7F8FA]',
    darkBadgeBg: 'bg-pink-500/15',
  },
  lime: {
    id: 'lime',
    label: 'Fresh Lime',
    backFill: '#78B822',
    frontFill: '#A3E635',
    barFill: '#5F9913',
    paperTint: '#ECFCCB',
    accentHex: '#84CC16',
    darkAccentText: 'dark:text-[#A3E635]',
    lightAccentText: 'text-[#65A30D]',
    darkCanvasWash: 'dark:bg-gradient-to-b dark:from-[#162404] dark:via-black dark:to-black',
    lightCanvasWash: 'bg-gradient-to-b from-[#F7FEE7] via-[#F7F8FA] to-[#F7F8FA]',
    darkBadgeBg: 'bg-lime-500/15',
  },
  slate: {
    id: 'slate',
    label: 'Steel Slate',
    backFill: '#64748B',
    frontFill: '#94A3B8',
    barFill: '#475569',
    paperTint: '#F1F5F9',
    accentHex: '#64748B',
    darkAccentText: 'dark:text-[#CBD5E1]',
    lightAccentText: 'text-[#475569]',
    darkCanvasWash: 'dark:bg-gradient-to-b dark:from-[#141923] dark:via-black dark:to-black',
    lightCanvasWash: 'bg-gradient-to-b from-[#F1F5F9] via-[#F7F8FA] to-[#F7F8FA]',
    darkBadgeBg: 'bg-slate-500/15',
  },
};

export const FOLDER_THEME_LIST: FolderThemeSpec[] = [
  FOLDER_THEMES.sky,
  FOLDER_THEMES.indigo,
  FOLDER_THEMES.emerald,
  FOLDER_THEMES.violet,
  FOLDER_THEMES.amber,
  FOLDER_THEMES.rose,
  FOLDER_THEMES.teal,
  FOLDER_THEMES.orange,
  FOLDER_THEMES.crimson,
  FOLDER_THEMES.fuchsia,
  FOLDER_THEMES.lime,
  FOLDER_THEMES.slate,
];

const CHAPTER_CYCLE: FolderThemeId[] = [
  'indigo',
  'emerald',
  'violet',
  'amber',
  'rose',
  'teal',
  'orange',
  'crimson',
  'fuchsia',
  'lime',
  'slate',
];

export function getDefaultThemeForFolder(folderId: string): FolderThemeId {
  if (folderId === 'root' || folderId === 'folder_maths') return 'sky';
  if (folderId === 'folder_circle') return 'indigo';
  if (folderId === 'folder_straight_lines') return 'emerald';

  let hash = 0;
  for (let i = 0; i < folderId.length; i++) {
    hash = (hash * 31 + folderId.charCodeAt(i)) >>> 0;
  }
  return CHAPTER_CYCLE[hash % CHAPTER_CYCLE.length];
}

export function resolveChapterTheme(
  folderId: string,
  customMap: Record<string, FolderThemeId>
): FolderThemeSpec {
  const themeId = customMap[folderId] || getDefaultThemeForFolder(folderId);
  return FOLDER_THEMES[themeId] || FOLDER_THEMES.sky;
}
