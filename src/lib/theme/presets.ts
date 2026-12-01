export interface ThemePreset {
  id: 'dark' | 'light';
  name: string;
  description: string;
  baseColor: string;
  accentColor: string;
}

export const DEFAULT_PRESET_ID = 'dark' as const;
export const DEFAULT_BASE_COLOR = '#09090b';
export const DEFAULT_ACCENT_COLOR = '#bcff1f';

export const THEME_PRESETS: readonly ThemePreset[] = [
  {
    id: 'dark',
    name: 'Dark Mode',
    description: 'Original Obsidian dark workspace with signature electric lime accents',
    baseColor: '#09090b',
    accentColor: '#bcff1f',
  },
  {
    id: 'light',
    name: 'Light Mode',
    description: 'Balanced silver-gray studio daylight surfaces with vibrant green accents',
    baseColor: '#d0d0d0',
    accentColor: '#54b443',
  },
] as const;

export const QUICK_ACCENT_SWATCHES: readonly { label: string; hex: string }[] = [
  { label: 'Electric Lime', hex: '#bcff1f' },
  { label: 'Studio Green', hex: '#54b443' },
  { label: 'Sky Cyan', hex: '#38bdf8' },
  { label: 'Rose Coral', hex: '#fb7185' },
  { label: 'Amber Gold', hex: '#f59e0b' },
  { label: 'Violet', hex: '#a78bfa' },
  { label: 'Cobalt Blue', hex: '#2563eb' },
  { label: 'Mint Teal', hex: '#14b8a6' },
];

export const QUICK_BASE_SWATCHES: readonly { label: string; hex: string }[] = [
  { label: 'Obsidian (Original)', hex: '#09090b' },
  { label: 'Midnight Navy', hex: '#090e1a' },
  { label: 'Espresso Dark', hex: '#14100d' },
  { label: 'Forest Dark', hex: '#08120e' },
  { label: 'Violet Dusk', hex: '#0e0b16' },
  { label: 'Studio Gray (Light)', hex: '#d0d0d0' },
  { label: 'Paper White', hex: '#f4f4f5' },
  { label: 'Warm Cream', hex: '#f6f1e9' },
];
