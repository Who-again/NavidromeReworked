import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { BUILT_IN_EQ_PRESETS, EQ_BANDS } from '@/lib/audio/equalizerPresets';
import { normalizeHex } from '@/lib/theme/colorMath';
import { THEME_PRESETS } from '@/lib/theme/presets';
import {
  applyThemeToDocument,
  DEFAULT_APPEARANCE,
  MANUAL_COLOR_TOKENS,
  resolveTheme,
  type AppearanceSettings,
  type ManualColorTokenKey,
  type ResolvedTheme,
} from '@/lib/theme/themeEngine';
import { usePlayerStore } from './playerStore';

export const SETTINGS_SCHEMA_VERSION = 2;
export const SETTINGS_STORAGE_KEY = 'navidrome-reworked-settings';

export type VisualizerStyle = 'bars' | 'mirror' | 'oscilloscope' | 'vinyl';
export type FullscreenMode = 'classic' | 'vinyl' | 'karaoke';
export type LyricsFontSize = 'sm' | 'md' | 'lg' | 'xl';
export type TableDensity = 'compact' | 'comfortable' | 'cozy';
export type ViewMode = 'grid' | 'list';
export type SongColumnKey =
  | 'album'
  | 'format'
  | 'rating'
  | 'bpm'
  | 'year'
  | 'genre'
  | 'playCount'
  | 'dateAdded'
  | 'albumArtist';
export type HomeShelfId =
  | 'recent'
  | 'newest'
  | 'forgotten'
  | 'pinnedPlaylists'
  | 'quickStats'
  | 'random';

export interface HomeShelfConfig {
  id: HomeShelfId;
  enabled: boolean;
}

export type ShortcutActionId =
  | 'playPause'
  | 'seekBack'
  | 'seekForward'
  | 'prevTrack'
  | 'nextTrack'
  | 'volUp'
  | 'volDown'
  | 'toggleMute'
  | 'toggleShuffle'
  | 'cycleRepeat'
  | 'toggleQueue'
  | 'toggleLyrics'
  | 'toggleFullscreen'
  | 'togglePinPlayer'
  | 'showShortcuts';

export const DEFAULT_SHORTCUTS: Record<ShortcutActionId, string> = {
  playPause: 'Space',
  seekBack: 'ArrowLeft',
  seekForward: 'ArrowRight',
  prevTrack: 'Shift+ArrowLeft',
  nextTrack: 'Shift+ArrowRight',
  volUp: 'ArrowUp',
  volDown: 'ArrowDown',
  toggleMute: 'm',
  toggleShuffle: 's',
  cycleRepeat: 'r',
  toggleQueue: 'q',
  toggleLyrics: 'l',
  toggleFullscreen: 'f',
  togglePinPlayer: 'p',
  showShortcuts: '?',
};

export interface CustomEqPreset {
  id: string;
  name: string;
  bands: number[];
  preAmp: number;
}

export interface SavedThemePreset {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
  appearance: Omit<AppearanceSettings, 'presetId'>;
}

export interface SettingsExportPayload {
  app: 'NavidromeReworked';
  schemaVersion: number;
  exportedAt: string;
  appearance: AppearanceSettings;
  savedPresets?: SavedThemePreset[];
  adaptiveThemeEnabled?: boolean;
  visualizerStyle?: VisualizerStyle;
  fullscreenMode?: FullscreenMode;
  lyricsFontSize?: LyricsFontSize;
  waveformScrubberEnabled?: boolean;
  tableDensity?: TableDensity;
  visibleSongColumns?: SongColumnKey[];
  albumsViewMode?: ViewMode;
  artistsViewMode?: ViewMode;
  homeShelves?: HomeShelfConfig[];
  sidebarNavOrder?: string[];
  hiddenSidebarItems?: string[];
  customShortcuts?: Record<ShortcutActionId, string>;
  eqEnabled?: boolean;
  eqPresetId?: string;
  eqBands?: number[];
  eqPreAmp?: number;
  customEqPresets?: CustomEqPreset[];
  offlineCacheBudgetMb?: number;
}

interface SettingsPreferences {
  adaptiveThemeEnabled: boolean;
  visualizerStyle: VisualizerStyle;
  fullscreenMode: FullscreenMode;
  lyricsFontSize: LyricsFontSize;
  waveformScrubberEnabled: boolean;
  tableDensity: TableDensity;
  visibleSongColumns: SongColumnKey[];
  albumsViewMode: ViewMode;
  artistsViewMode: ViewMode;
  homeShelves: HomeShelfConfig[];
  sidebarNavOrder: string[];
  hiddenSidebarItems: string[];
  customShortcuts: Record<ShortcutActionId, string>;
  eqEnabled: boolean;
  eqPresetId: string;
  eqBands: number[];
  eqPreAmp: number;
  customEqPresets: CustomEqPreset[];
  offlineCacheBudgetMb: number;
}

interface SettingsState extends SettingsPreferences {
  schemaVersion: number;
  appearance: AppearanceSettings;
  savedPresets: SavedThemePreset[];
  resolvedTheme: ResolvedTheme;

  applyPreset: (presetId: string) => void;
  saveCustomPreset: (name: string, description?: string) => SavedThemePreset | null;
  updateCustomPreset: (
    id: string,
    updates: { name?: string; description?: string; overwriteWithCurrent?: boolean },
  ) => boolean;
  deleteCustomPreset: (id: string) => void;
  setAccentColor: (hex: string) => void;
  setBaseColor: (hex: string) => void;
  setManualOverridesEnabled: (enabled: boolean) => void;
  setTokenOverride: (key: ManualColorTokenKey, hex: string) => void;
  resetTokenOverride: (key: ManualColorTokenKey) => void;
  resetManualOverrides: () => void;
  setCustomCssEnabled: (enabled: boolean) => void;
  setCustomCss: (css: string) => void;
  setAdaptiveThemeEnabled: (enabled: boolean) => void;
  setVisualizerStyle: (style: VisualizerStyle) => void;
  setFullscreenMode: (mode: FullscreenMode) => void;
  setLyricsFontSize: (size: LyricsFontSize) => void;
  setWaveformScrubberEnabled: (enabled: boolean) => void;
  setTableDensity: (density: TableDensity) => void;
  setVisibleSongColumns: (columns: SongColumnKey[]) => void;
  toggleSongColumn: (column: SongColumnKey) => void;
  setAlbumsViewMode: (mode: ViewMode) => void;
  setArtistsViewMode: (mode: ViewMode) => void;
  setHomeShelves: (shelves: HomeShelfConfig[]) => void;
  toggleHomeShelf: (id: HomeShelfId) => void;
  moveHomeShelf: (from: number, to: number) => void;
  setSidebarNavOrder: (order: string[]) => void;
  setHiddenSidebarItems: (items: string[]) => void;
  toggleSidebarItemVisibility: (itemId: string) => void;
  setShortcut: (action: ShortcutActionId, key: string) => void;
  resetShortcuts: () => void;
  resetWorkspaceLayout: () => void;
  setEqEnabled: (enabled: boolean) => void;
  setEqBand: (index: number, db: number) => void;
  setEqBands: (bands: number[]) => void;
  setEqPreAmp: (db: number) => void;
  applyEqPreset: (presetId: string) => void;
  saveCustomEqPreset: (name: string) => CustomEqPreset | null;
  deleteCustomEqPreset: (id: string) => void;
  resetEq: () => void;
  setOfflineCacheBudgetMb: (mb: number) => void;
  resetAppearance: () => void;
  resetAllSettings: () => void;
  exportSettings: () => SettingsExportPayload;
  importSettings: (rawJson: string) => { ok: true } | { ok: false; error: string };
}

const VALID_OVERRIDE_KEYS = new Set<string>(MANUAL_COLOR_TOKENS.map((t) => t.key));
const VALID_VISUALIZER_STYLES = new Set<VisualizerStyle>(['bars', 'mirror', 'oscilloscope', 'vinyl']);
const VALID_FULLSCREEN_MODES = new Set<FullscreenMode>(['classic', 'vinyl', 'karaoke']);
const VALID_LYRICS_FONT_SIZES = new Set<LyricsFontSize>(['sm', 'md', 'lg', 'xl']);
const VALID_TABLE_DENSITIES = new Set<TableDensity>(['compact', 'comfortable', 'cozy']);
const VALID_VIEW_MODES = new Set<ViewMode>(['grid', 'list']);
const VALID_SONG_COLUMNS = new Set<SongColumnKey>([
  'album',
  'format',
  'rating',
  'bpm',
  'year',
  'genre',
  'playCount',
  'dateAdded',
  'albumArtist',
]);
const DEFAULT_SONG_COLUMNS: readonly SongColumnKey[] = ['album', 'format', 'rating'];
const DEFAULT_HOME_SHELF_IDS: readonly HomeShelfId[] = [
  'recent',
  'newest',
  'forgotten',
  'pinnedPlaylists',
  'quickStats',
  'random',
];
const VALID_HOME_SHELF_IDS = new Set<HomeShelfId>(DEFAULT_HOME_SHELF_IDS);
const VALID_SHORTCUT_ACTIONS = Object.keys(DEFAULT_SHORTCUTS) as ShortcutActionId[];
const EQ_BAND_COUNT = EQ_BANDS.length;
const EQ_MIN_DB = -12;
const EQ_MAX_DB = 12;
const DEFAULT_OFFLINE_CACHE_BUDGET_MB = 500;
const MIN_OFFLINE_CACHE_BUDGET_MB = 0;
const MAX_OFFLINE_CACHE_BUDGET_MB = 10_240;

function createDefaultHomeShelves(): HomeShelfConfig[] {
  return DEFAULT_HOME_SHELF_IDS.map((id) => ({ id, enabled: true }));
}

function createFlatEqBands(): number[] {
  return Array.from({ length: EQ_BAND_COUNT }, () => 0);
}

function clampEqDb(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.max(EQ_MIN_DB, Math.min(EQ_MAX_DB, db));
}

function clampOfflineBudget(mb: number): number {
  if (!Number.isFinite(mb)) return DEFAULT_OFFLINE_CACHE_BUDGET_MB;
  return Math.max(MIN_OFFLINE_CACHE_BUDGET_MB, Math.min(MAX_OFFLINE_CACHE_BUDGET_MB, Math.round(mb)));
}

function sanitizeEqBands(input: unknown): number[] {
  if (!Array.isArray(input)) return createFlatEqBands();
  return Array.from({ length: EQ_BAND_COUNT }, (_, idx) => {
    const raw = input[idx];
    return typeof raw === 'number' ? clampEqDb(raw) : 0;
  });
}

function sanitizeCustomEqPresets(input: unknown): CustomEqPreset[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: CustomEqPreset[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name,
      bands: sanitizeEqBands(obj.bands),
      preAmp: typeof obj.preAmp === 'number' ? clampEqDb(obj.preAmp) : 0,
    });
  }
  return out;
}

function sanitizeSongColumns(input: unknown): SongColumnKey[] {
  if (!Array.isArray(input)) return [...DEFAULT_SONG_COLUMNS];
  const seen = new Set<SongColumnKey>();
  const out: SongColumnKey[] = [];
  for (const item of input) {
    if (
      typeof item === 'string' &&
      VALID_SONG_COLUMNS.has(item as SongColumnKey) &&
      !seen.has(item as SongColumnKey)
    ) {
      seen.add(item as SongColumnKey);
      out.push(item as SongColumnKey);
    }
  }
  return out;
}

function sanitizeHomeShelves(input: unknown): HomeShelfConfig[] {
  if (!Array.isArray(input)) return createDefaultHomeShelves();
  const seen = new Set<HomeShelfId>();
  const out: HomeShelfConfig[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (
      typeof obj.id !== 'string' ||
      !VALID_HOME_SHELF_IDS.has(obj.id as HomeShelfId) ||
      seen.has(obj.id as HomeShelfId)
    ) {
      continue;
    }
    const id = obj.id as HomeShelfId;
    seen.add(id);
    out.push({
      id,
      enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true,
    });
  }
  for (const id of DEFAULT_HOME_SHELF_IDS) {
    if (!seen.has(id)) {
      out.push({ id, enabled: true });
    }
  }
  return out;
}

function sanitizeStringList(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function sanitizeShortcuts(input: unknown): Record<ShortcutActionId, string> {
  const out: Record<ShortcutActionId, string> = { ...DEFAULT_SHORTCUTS };
  if (!input || typeof input !== 'object') return out;
  const obj = input as Record<string, unknown>;
  for (const action of VALID_SHORTCUT_ACTIONS) {
    const val = obj[action];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed && trimmed.length <= 40) {
        out[action] = trimmed;
      }
    }
  }
  return out;
}

function createDefaultPreferences(): SettingsPreferences {
  return {
    adaptiveThemeEnabled: false,
    visualizerStyle: 'bars',
    fullscreenMode: 'classic',
    lyricsFontSize: 'md',
    waveformScrubberEnabled: true,
    tableDensity: 'comfortable',
    visibleSongColumns: [...DEFAULT_SONG_COLUMNS],
    albumsViewMode: 'grid',
    artistsViewMode: 'grid',
    homeShelves: createDefaultHomeShelves(),
    sidebarNavOrder: [],
    hiddenSidebarItems: [],
    customShortcuts: { ...DEFAULT_SHORTCUTS },
    eqEnabled: false,
    eqPresetId: 'flat',
    eqBands: createFlatEqBands(),
    eqPreAmp: 0,
    customEqPresets: [],
    offlineCacheBudgetMb: DEFAULT_OFFLINE_CACHE_BUDGET_MB,
  };
}

function sanitizePreferences(obj: Record<string, unknown>): SettingsPreferences {
  const defaults = createDefaultPreferences();
  const customEqPresets = sanitizeCustomEqPresets(obj.customEqPresets);
  const rawEqPresetId = typeof obj.eqPresetId === 'string' ? obj.eqPresetId.trim() : '';
  const eqPresetId =
    rawEqPresetId === 'custom' ||
    BUILT_IN_EQ_PRESETS.some((p) => p.id === rawEqPresetId) ||
    customEqPresets.some((p) => p.id === rawEqPresetId)
      ? rawEqPresetId
      : defaults.eqPresetId;

  return {
    adaptiveThemeEnabled:
      typeof obj.adaptiveThemeEnabled === 'boolean'
        ? obj.adaptiveThemeEnabled
        : defaults.adaptiveThemeEnabled,
    visualizerStyle:
      typeof obj.visualizerStyle === 'string' &&
      VALID_VISUALIZER_STYLES.has(obj.visualizerStyle as VisualizerStyle)
        ? (obj.visualizerStyle as VisualizerStyle)
        : defaults.visualizerStyle,
    fullscreenMode:
      typeof obj.fullscreenMode === 'string' &&
      VALID_FULLSCREEN_MODES.has(obj.fullscreenMode as FullscreenMode)
        ? (obj.fullscreenMode as FullscreenMode)
        : defaults.fullscreenMode,
    lyricsFontSize:
      typeof obj.lyricsFontSize === 'string' &&
      VALID_LYRICS_FONT_SIZES.has(obj.lyricsFontSize as LyricsFontSize)
        ? (obj.lyricsFontSize as LyricsFontSize)
        : defaults.lyricsFontSize,
    waveformScrubberEnabled:
      typeof obj.waveformScrubberEnabled === 'boolean'
        ? obj.waveformScrubberEnabled
        : defaults.waveformScrubberEnabled,
    tableDensity:
      typeof obj.tableDensity === 'string' &&
      VALID_TABLE_DENSITIES.has(obj.tableDensity as TableDensity)
        ? (obj.tableDensity as TableDensity)
        : defaults.tableDensity,
    visibleSongColumns:
      obj.visibleSongColumns !== undefined
        ? sanitizeSongColumns(obj.visibleSongColumns)
        : defaults.visibleSongColumns,
    albumsViewMode:
      typeof obj.albumsViewMode === 'string' &&
      VALID_VIEW_MODES.has(obj.albumsViewMode as ViewMode)
        ? (obj.albumsViewMode as ViewMode)
        : defaults.albumsViewMode,
    artistsViewMode:
      typeof obj.artistsViewMode === 'string' &&
      VALID_VIEW_MODES.has(obj.artistsViewMode as ViewMode)
        ? (obj.artistsViewMode as ViewMode)
        : defaults.artistsViewMode,
    homeShelves:
      obj.homeShelves !== undefined
        ? sanitizeHomeShelves(obj.homeShelves)
        : defaults.homeShelves,
    sidebarNavOrder: sanitizeStringList(obj.sidebarNavOrder),
    hiddenSidebarItems: sanitizeStringList(obj.hiddenSidebarItems),
    customShortcuts: sanitizeShortcuts(obj.customShortcuts),
    eqEnabled: typeof obj.eqEnabled === 'boolean' ? obj.eqEnabled : defaults.eqEnabled,
    eqPresetId,
    eqBands: obj.eqBands !== undefined ? sanitizeEqBands(obj.eqBands) : defaults.eqBands,
    eqPreAmp: typeof obj.eqPreAmp === 'number' ? clampEqDb(obj.eqPreAmp) : defaults.eqPreAmp,
    customEqPresets,
    offlineCacheBudgetMb:
      typeof obj.offlineCacheBudgetMb === 'number'
        ? clampOfflineBudget(obj.offlineCacheBudgetMb)
        : defaults.offlineCacheBudgetMb,
  };
}

function findMatchingPresetId(baseColor: string, accentColor: string): string | null {
  const match = THEME_PRESETS.find(
    (p) => p.baseColor === baseColor && p.accentColor === accentColor,
  );
  return match ? match.id : null;
}

function isBuiltInPresetId(presetId: string | null): boolean {
  return Boolean(presetId && THEME_PRESETS.some((p) => p.id === presetId));
}

function resolvePresetIdAfterModification(current: AppearanceSettings): string | null {
  return isBuiltInPresetId(current.presetId)
    ? current.presetId
    : findMatchingPresetId(current.baseColor, current.accentColor);
}

function generateCustomPresetId(prefix = 'custom'): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function snapshotAppearance(appearance: AppearanceSettings): Omit<AppearanceSettings, 'presetId'> {
  return {
    baseColor: appearance.baseColor,
    accentColor: appearance.accentColor,
    manualOverridesEnabled: appearance.manualOverridesEnabled,
    overrides: { ...appearance.overrides },
    customCssEnabled: appearance.customCssEnabled,
    customCss: appearance.customCss,
  };
}

function sanitizeAppearance(
  input: unknown,
  savedPresets: readonly SavedThemePreset[] = [],
): AppearanceSettings {
  if (!input || typeof input !== 'object') {
    return { ...DEFAULT_APPEARANCE, overrides: {} };
  }
  const obj = input as Record<string, unknown>;
  const baseColor =
    typeof obj.baseColor === 'string'
      ? (normalizeHex(obj.baseColor) ?? DEFAULT_APPEARANCE.baseColor)
      : DEFAULT_APPEARANCE.baseColor;
  const accentColor =
    typeof obj.accentColor === 'string'
      ? (normalizeHex(obj.accentColor) ?? DEFAULT_APPEARANCE.accentColor)
      : DEFAULT_APPEARANCE.accentColor;

  const overrides: Partial<Record<ManualColorTokenKey, string>> = {};
  if (obj.overrides && typeof obj.overrides === 'object') {
    for (const [key, val] of Object.entries(obj.overrides as Record<string, unknown>)) {
      if (VALID_OVERRIDE_KEYS.has(key) && typeof val === 'string') {
        const hex = normalizeHex(val);
        if (hex) {
          overrides[key as ManualColorTokenKey] = hex;
        }
      }
    }
  }

  const rawPresetId = typeof obj.presetId === 'string' ? obj.presetId : null;
  const presetId =
    rawPresetId && savedPresets.some((p) => p.id === rawPresetId)
      ? rawPresetId
      : findMatchingPresetId(baseColor, accentColor);

  return {
    presetId,
    baseColor,
    accentColor,
    manualOverridesEnabled: Boolean(obj.manualOverridesEnabled),
    overrides,
    customCssEnabled: Boolean(obj.customCssEnabled),
    customCss: typeof obj.customCss === 'string' ? obj.customCss : '',
  };
}

function sanitizeSavedPresets(input: unknown): SavedThemePreset[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: SavedThemePreset[] = [];
  const fallbackNow = new Date().toISOString();

  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    if (!id || !name || seen.has(id)) continue;

    const appSource =
      obj.appearance && typeof obj.appearance === 'object' ? obj.appearance : obj;
    const appObj = appSource as Record<string, unknown>;
    if (
      typeof appObj.baseColor !== 'string' ||
      !normalizeHex(appObj.baseColor) ||
      typeof appObj.accentColor !== 'string' ||
      !normalizeHex(appObj.accentColor)
    ) {
      continue;
    }

    const sanitizedApp = sanitizeAppearance(appSource);
    const description =
      typeof obj.description === 'string' && obj.description.trim()
        ? obj.description.trim()
        : undefined;
    const createdAt =
      typeof obj.createdAt === 'string' && obj.createdAt.trim() ? obj.createdAt : fallbackNow;
    const updatedAt =
      typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? obj.updatedAt : createdAt;

    seen.add(id);
    out.push({
      id,
      name,
      description,
      createdAt,
      updatedAt,
      appearance: snapshotAppearance(sanitizedApp),
    });
  }

  return out;
}

function sanitizePersistedSettings(persistedState: unknown): {
  schemaVersion: number;
  appearance: AppearanceSettings;
  savedPresets: SavedThemePreset[];
  resolvedTheme: ResolvedTheme;
} & SettingsPreferences {
  const obj = (persistedState && typeof persistedState === 'object'
    ? persistedState
    : {}) as Record<string, unknown>;
  const savedPresets = sanitizeSavedPresets(obj.savedPresets);
  const appearance = sanitizeAppearance(obj.appearance, savedPresets);
  const prefs = sanitizePreferences(obj);
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    appearance,
    savedPresets,
    resolvedTheme: resolveTheme(appearance),
    ...prefs,
  };
}

function commitAppearance(next: AppearanceSettings): {
  appearance: AppearanceSettings;
  resolvedTheme: ResolvedTheme;
} {
  const resolvedTheme = resolveTheme(next);
  return { appearance: next, resolvedTheme };
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      appearance: { ...DEFAULT_APPEARANCE, overrides: {} },
      savedPresets: [],
      resolvedTheme: resolveTheme(DEFAULT_APPEARANCE),
      ...createDefaultPreferences(),

      applyPreset: (presetId) => {
        const builtIn = THEME_PRESETS.find((p) => p.id === presetId);
        const current = get().appearance;
        if (builtIn) {
          set(
            commitAppearance({
              ...current,
              presetId: builtIn.id,
              baseColor: builtIn.baseColor,
              accentColor: builtIn.accentColor,
              manualOverridesEnabled: false,
              overrides: {},
            }),
          );
          return;
        }

        const custom = get().savedPresets.find((p) => p.id === presetId);
        if (!custom) return;
        set(
          commitAppearance({
            presetId: custom.id,
            baseColor: custom.appearance.baseColor,
            accentColor: custom.appearance.accentColor,
            manualOverridesEnabled: custom.appearance.manualOverridesEnabled,
            overrides: { ...custom.appearance.overrides },
            customCssEnabled: custom.appearance.customCssEnabled,
            customCss: custom.appearance.customCss,
          }),
        );
      },

      saveCustomPreset: (name, description) => {
        const trimmedName = name.trim();
        if (!trimmedName) return null;
        const trimmedDesc = description?.trim() ? description.trim() : undefined;
        const now = new Date().toISOString();
        const id = generateCustomPresetId();
        const current = get().appearance;
        const created: SavedThemePreset = {
          id,
          name: trimmedName,
          description: trimmedDesc,
          createdAt: now,
          updatedAt: now,
          appearance: snapshotAppearance(current),
        };
        set((state) => ({
          savedPresets: [...state.savedPresets, created],
          appearance: {
            ...state.appearance,
            presetId: id,
          },
        }));
        return created;
      },

      updateCustomPreset: (id, updates) => {
        const existing = get().savedPresets.find((p) => p.id === id);
        if (!existing) return false;
        const now = new Date().toISOString();
        const nextName = updates.name !== undefined ? updates.name.trim() : existing.name;
        if (!nextName) return false;
        const nextDesc =
          updates.description !== undefined
            ? updates.description.trim() || undefined
            : existing.description;
        const currentAppearance = get().appearance;
        const nextSnapshot = updates.overwriteWithCurrent
          ? snapshotAppearance(currentAppearance)
          : existing.appearance;

        set((state) => ({
          savedPresets: state.savedPresets.map((p) =>
            p.id === id
              ? {
                  ...p,
                  name: nextName,
                  description: nextDesc,
                  updatedAt: now,
                  appearance: nextSnapshot,
                }
              : p,
          ),
          appearance: updates.overwriteWithCurrent
            ? { ...state.appearance, presetId: id }
            : state.appearance,
        }));
        return true;
      },

      deleteCustomPreset: (id) => {
        set((state) => {
          const nextPresets = state.savedPresets.filter((p) => p.id !== id);
          const nextPresetId =
            state.appearance.presetId === id
              ? findMatchingPresetId(state.appearance.baseColor, state.appearance.accentColor)
              : state.appearance.presetId;
          return {
            savedPresets: nextPresets,
            appearance:
              nextPresetId !== state.appearance.presetId
                ? { ...state.appearance, presetId: nextPresetId }
                : state.appearance,
          };
        });
      },

      setAccentColor: (hex) => {
        const normalized = normalizeHex(hex);
        if (!normalized) return;
        const current = get().appearance;
        set(
          commitAppearance({
            ...current,
            accentColor: normalized,
            presetId: findMatchingPresetId(current.baseColor, normalized),
          }),
        );
      },

      setBaseColor: (hex) => {
        const normalized = normalizeHex(hex);
        if (!normalized) return;
        const current = get().appearance;
        set(
          commitAppearance({
            ...current,
            baseColor: normalized,
            presetId: findMatchingPresetId(normalized, current.accentColor),
          }),
        );
      },

      setManualOverridesEnabled: (enabled) => {
        const current = get().appearance;
        set(
          commitAppearance({
            ...current,
            manualOverridesEnabled: enabled,
            presetId: resolvePresetIdAfterModification(current),
          }),
        );
      },

      setTokenOverride: (key, hex) => {
        const normalized = normalizeHex(hex);
        if (!normalized) return;
        const current = get().appearance;
        set(
          commitAppearance({
            ...current,
            manualOverridesEnabled: true,
            presetId: resolvePresetIdAfterModification(current),
            overrides: {
              ...current.overrides,
              [key]: normalized,
            },
          }),
        );
      },

      resetTokenOverride: (key) => {
        const current = get().appearance;
        const nextOverrides = { ...current.overrides };
        delete nextOverrides[key];
        set(
          commitAppearance({
            ...current,
            presetId: resolvePresetIdAfterModification(current),
            overrides: nextOverrides,
          }),
        );
      },

      resetManualOverrides: () => {
        const current = get().appearance;
        set(
          commitAppearance({
            ...current,
            presetId: resolvePresetIdAfterModification(current),
            overrides: {},
          }),
        );
      },

      setCustomCssEnabled: (enabled) => {
        const current = get().appearance;
        set({
          appearance: {
            ...current,
            customCssEnabled: enabled,
            presetId: resolvePresetIdAfterModification(current),
          },
        });
      },

      setCustomCss: (css) => {
        const current = get().appearance;
        set({
          appearance: {
            ...current,
            customCss: css,
            presetId: resolvePresetIdAfterModification(current),
          },
        });
      },

      setAdaptiveThemeEnabled: (enabled) => set({ adaptiveThemeEnabled: Boolean(enabled) }),

      setVisualizerStyle: (style) => {
        if (VALID_VISUALIZER_STYLES.has(style)) {
          set({ visualizerStyle: style });
        }
      },

      setFullscreenMode: (mode) => {
        if (VALID_FULLSCREEN_MODES.has(mode)) {
          set({ fullscreenMode: mode });
        }
      },

      setLyricsFontSize: (size) => {
        if (VALID_LYRICS_FONT_SIZES.has(size)) {
          set({ lyricsFontSize: size });
        }
      },

      setWaveformScrubberEnabled: (enabled) =>
        set({ waveformScrubberEnabled: Boolean(enabled) }),

      setTableDensity: (density) => {
        if (VALID_TABLE_DENSITIES.has(density)) {
          set({ tableDensity: density });
        }
      },

      setVisibleSongColumns: (columns) => {
        set({ visibleSongColumns: sanitizeSongColumns(columns) });
      },

      toggleSongColumn: (column) => {
        if (!VALID_SONG_COLUMNS.has(column)) return;
        set((state) => ({
          visibleSongColumns: state.visibleSongColumns.includes(column)
            ? state.visibleSongColumns.filter((c) => c !== column)
            : [...state.visibleSongColumns, column],
        }));
      },

      setAlbumsViewMode: (mode) => {
        if (VALID_VIEW_MODES.has(mode)) {
          set({ albumsViewMode: mode });
        }
      },

      setArtistsViewMode: (mode) => {
        if (VALID_VIEW_MODES.has(mode)) {
          set({ artistsViewMode: mode });
        }
      },

      setHomeShelves: (shelves) => {
        set({ homeShelves: sanitizeHomeShelves(shelves) });
      },

      toggleHomeShelf: (id) => {
        if (!VALID_HOME_SHELF_IDS.has(id)) return;
        set((state) => ({
          homeShelves: state.homeShelves.map((shelf) =>
            shelf.id === id ? { ...shelf, enabled: !shelf.enabled } : shelf,
          ),
        }));
      },

      moveHomeShelf: (from, to) => {
        set((state) => {
          if (
            from === to ||
            from < 0 ||
            to < 0 ||
            from >= state.homeShelves.length ||
            to >= state.homeShelves.length
          ) {
            return state;
          }
          const next = state.homeShelves.slice();
          const [moved] = next.splice(from, 1);
          next.splice(to, 0, moved);
          return { homeShelves: next };
        });
      },

      setSidebarNavOrder: (order) => {
        set({ sidebarNavOrder: sanitizeStringList(order) });
      },

      setHiddenSidebarItems: (items) => {
        set({ hiddenSidebarItems: sanitizeStringList(items) });
      },

      toggleSidebarItemVisibility: (itemId) => {
        const trimmed = itemId.trim();
        if (!trimmed) return;
        set((state) => ({
          hiddenSidebarItems: state.hiddenSidebarItems.includes(trimmed)
            ? state.hiddenSidebarItems.filter((id) => id !== trimmed)
            : [...state.hiddenSidebarItems, trimmed],
        }));
      },

      setShortcut: (action, key) => {
        if (!VALID_SHORTCUT_ACTIONS.includes(action)) return;
        const trimmed = key.trim();
        if (!trimmed || trimmed.length > 40) return;
        set((state) => ({
          customShortcuts: {
            ...state.customShortcuts,
            [action]: trimmed,
          },
        }));
      },

      resetShortcuts: () => {
        set({ customShortcuts: { ...DEFAULT_SHORTCUTS } });
      },

      resetWorkspaceLayout: () => {
        set({
          homeShelves: createDefaultHomeShelves(),
          sidebarNavOrder: [],
          hiddenSidebarItems: [],
          tableDensity: 'comfortable',
          visibleSongColumns: [...DEFAULT_SONG_COLUMNS],
          albumsViewMode: 'grid',
          artistsViewMode: 'grid',
        });
      },

      setEqEnabled: (enabled) => set({ eqEnabled: Boolean(enabled) }),

      setEqBand: (index, db) => {
        if (index < 0 || index >= EQ_BAND_COUNT) return;
        const clamped = clampEqDb(db);
        set((state) => {
          const next = state.eqBands.slice(0, EQ_BAND_COUNT);
          while (next.length < EQ_BAND_COUNT) next.push(0);
          next[index] = clamped;
          return { eqBands: next, eqPresetId: 'custom' };
        });
      },

      setEqBands: (bands) => {
        set({ eqBands: sanitizeEqBands(bands), eqPresetId: 'custom' });
      },

      setEqPreAmp: (db) => {
        set({ eqPreAmp: clampEqDb(db) });
      },

      applyEqPreset: (presetId) => {
        const builtIn = BUILT_IN_EQ_PRESETS.find((p) => p.id === presetId);
        if (builtIn) {
          set({
            eqPresetId: builtIn.id,
            eqBands: sanitizeEqBands(builtIn.bands),
            eqPreAmp: clampEqDb(builtIn.preAmp),
          });
          return;
        }
        const custom = get().customEqPresets.find((p) => p.id === presetId);
        if (!custom) return;
        set({
          eqPresetId: custom.id,
          eqBands: sanitizeEqBands(custom.bands),
          eqPreAmp: clampEqDb(custom.preAmp),
        });
      },

      saveCustomEqPreset: (name) => {
        const trimmed = name.trim();
        if (!trimmed) return null;
        const created: CustomEqPreset = {
          id: generateCustomPresetId('eq'),
          name: trimmed,
          bands: sanitizeEqBands(get().eqBands),
          preAmp: clampEqDb(get().eqPreAmp),
        };
        set((state) => ({
          customEqPresets: [...state.customEqPresets, created],
          eqPresetId: created.id,
        }));
        return created;
      },

      deleteCustomEqPreset: (id) => {
        set((state) => ({
          customEqPresets: state.customEqPresets.filter((p) => p.id !== id),
          eqPresetId: state.eqPresetId === id ? 'custom' : state.eqPresetId,
        }));
      },

      resetEq: () => {
        set({
          eqPresetId: 'flat',
          eqBands: createFlatEqBands(),
          eqPreAmp: 0,
        });
      },

      setOfflineCacheBudgetMb: (mb) => {
        set({ offlineCacheBudgetMb: clampOfflineBudget(mb) });
      },

      resetAppearance: () => {
        set(
          commitAppearance({
            ...DEFAULT_APPEARANCE,
            overrides: {},
          }),
        );
      },

      resetAllSettings: () => {
        const defaults = createDefaultPreferences();
        get().resetAppearance();
        set({
          ...defaults,
          customEqPresets: get().customEqPresets,
        });
        usePlayerStore.getState().resetPlaybackSettings();
      },

      exportSettings: () => {
        const state = get();
        return {
          app: 'NavidromeReworked',
          schemaVersion: SETTINGS_SCHEMA_VERSION,
          exportedAt: new Date().toISOString(),
          appearance: {
            ...state.appearance,
            overrides: { ...state.appearance.overrides },
          },
          savedPresets: state.savedPresets.map((p) => ({
            ...p,
            appearance: {
              ...p.appearance,
              overrides: { ...p.appearance.overrides },
            },
          })),
          adaptiveThemeEnabled: state.adaptiveThemeEnabled,
          visualizerStyle: state.visualizerStyle,
          fullscreenMode: state.fullscreenMode,
          lyricsFontSize: state.lyricsFontSize,
          waveformScrubberEnabled: state.waveformScrubberEnabled,
          tableDensity: state.tableDensity,
          visibleSongColumns: [...state.visibleSongColumns],
          albumsViewMode: state.albumsViewMode,
          artistsViewMode: state.artistsViewMode,
          homeShelves: state.homeShelves.map((s) => ({ ...s })),
          sidebarNavOrder: [...state.sidebarNavOrder],
          hiddenSidebarItems: [...state.hiddenSidebarItems],
          customShortcuts: { ...state.customShortcuts },
          eqEnabled: state.eqEnabled,
          eqPresetId: state.eqPresetId,
          eqBands: [...state.eqBands],
          eqPreAmp: state.eqPreAmp,
          customEqPresets: state.customEqPresets.map((p) => ({ ...p, bands: [...p.bands] })),
          offlineCacheBudgetMb: state.offlineCacheBudgetMb,
        };
      },

      importSettings: (rawJson) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawJson);
        } catch {
          return { ok: false, error: 'Invalid JSON syntax' };
        }

        if (!parsed || typeof parsed !== 'object') {
          return { ok: false, error: 'Settings payload must be a JSON object' };
        }

        const record = parsed as Record<string, unknown>;
        if (record.app !== undefined && record.app !== 'NavidromeReworked') {
          return { ok: false, error: 'Unrecognized theme file format' };
        }

        const candidate =
          record.appearance && typeof record.appearance === 'object'
            ? (record.appearance as Record<string, unknown>)
            : record;

        if (
          typeof candidate.baseColor !== 'string' ||
          !normalizeHex(candidate.baseColor) ||
          typeof candidate.accentColor !== 'string' ||
          !normalizeHex(candidate.accentColor)
        ) {
          return {
            ok: false,
            error: 'Theme JSON must include valid hex baseColor and accentColor values',
          };
        }

        if (candidate.overrides !== undefined) {
          if (!candidate.overrides || typeof candidate.overrides !== 'object') {
            return { ok: false, error: 'Invalid overrides object in theme JSON' };
          }
          for (const [k, v] of Object.entries(candidate.overrides as Record<string, unknown>)) {
            if (!VALID_OVERRIDE_KEYS.has(k)) continue;
            if (typeof v !== 'string' || !normalizeHex(v)) {
              return { ok: false, error: `Invalid hex color for override "${k}"` };
            }
          }
        }

        const importedPresets = sanitizeSavedPresets(record.savedPresets);
        const existingPresets = get().savedPresets;
        const mergedMap = new Map<string, SavedThemePreset>();
        for (const p of existingPresets) mergedMap.set(p.id, p);
        for (const p of importedPresets) mergedMap.set(p.id, p);
        const mergedPresets = Array.from(mergedMap.values());

        const sanitized = sanitizeAppearance(candidate, mergedPresets);
        const current = get();
        const extraPatch: Partial<SettingsPreferences> = {};

        if (typeof record.adaptiveThemeEnabled === 'boolean') {
          extraPatch.adaptiveThemeEnabled = record.adaptiveThemeEnabled;
        }
        if (
          typeof record.visualizerStyle === 'string' &&
          VALID_VISUALIZER_STYLES.has(record.visualizerStyle as VisualizerStyle)
        ) {
          extraPatch.visualizerStyle = record.visualizerStyle as VisualizerStyle;
        }
        if (
          typeof record.fullscreenMode === 'string' &&
          VALID_FULLSCREEN_MODES.has(record.fullscreenMode as FullscreenMode)
        ) {
          extraPatch.fullscreenMode = record.fullscreenMode as FullscreenMode;
        }
        if (
          typeof record.lyricsFontSize === 'string' &&
          VALID_LYRICS_FONT_SIZES.has(record.lyricsFontSize as LyricsFontSize)
        ) {
          extraPatch.lyricsFontSize = record.lyricsFontSize as LyricsFontSize;
        }
        if (typeof record.waveformScrubberEnabled === 'boolean') {
          extraPatch.waveformScrubberEnabled = record.waveformScrubberEnabled;
        }
        if (
          typeof record.tableDensity === 'string' &&
          VALID_TABLE_DENSITIES.has(record.tableDensity as TableDensity)
        ) {
          extraPatch.tableDensity = record.tableDensity as TableDensity;
        }
        if (Array.isArray(record.visibleSongColumns)) {
          extraPatch.visibleSongColumns = sanitizeSongColumns(record.visibleSongColumns);
        }
        if (
          typeof record.albumsViewMode === 'string' &&
          VALID_VIEW_MODES.has(record.albumsViewMode as ViewMode)
        ) {
          extraPatch.albumsViewMode = record.albumsViewMode as ViewMode;
        }
        if (
          typeof record.artistsViewMode === 'string' &&
          VALID_VIEW_MODES.has(record.artistsViewMode as ViewMode)
        ) {
          extraPatch.artistsViewMode = record.artistsViewMode as ViewMode;
        }
        if (Array.isArray(record.homeShelves)) {
          extraPatch.homeShelves = sanitizeHomeShelves(record.homeShelves);
        }
        if (Array.isArray(record.sidebarNavOrder)) {
          extraPatch.sidebarNavOrder = sanitizeStringList(record.sidebarNavOrder);
        }
        if (Array.isArray(record.hiddenSidebarItems)) {
          extraPatch.hiddenSidebarItems = sanitizeStringList(record.hiddenSidebarItems);
        }
        if (record.customShortcuts && typeof record.customShortcuts === 'object') {
          extraPatch.customShortcuts = sanitizeShortcuts(record.customShortcuts);
        }
        if (typeof record.eqEnabled === 'boolean') {
          extraPatch.eqEnabled = record.eqEnabled;
        }
        if (Array.isArray(record.eqBands)) {
          extraPatch.eqBands = sanitizeEqBands(record.eqBands);
        }
        if (typeof record.eqPreAmp === 'number' && Number.isFinite(record.eqPreAmp)) {
          extraPatch.eqPreAmp = clampEqDb(record.eqPreAmp);
        }
        let mergedEqPresets = current.customEqPresets;
        if (Array.isArray(record.customEqPresets)) {
          const importedEq = sanitizeCustomEqPresets(record.customEqPresets);
          const eqMap = new Map<string, CustomEqPreset>();
          for (const p of current.customEqPresets) eqMap.set(p.id, p);
          for (const p of importedEq) eqMap.set(p.id, p);
          mergedEqPresets = Array.from(eqMap.values());
          extraPatch.customEqPresets = mergedEqPresets;
        }
        if (typeof record.eqPresetId === 'string') {
          const trimmedId = record.eqPresetId.trim();
          if (
            trimmedId === 'custom' ||
            BUILT_IN_EQ_PRESETS.some((p) => p.id === trimmedId) ||
            mergedEqPresets.some((p) => p.id === trimmedId)
          ) {
            extraPatch.eqPresetId = trimmedId;
          }
        }
        if (typeof record.offlineCacheBudgetMb === 'number' && Number.isFinite(record.offlineCacheBudgetMb)) {
          extraPatch.offlineCacheBudgetMb = clampOfflineBudget(record.offlineCacheBudgetMb);
        }

        set({
          ...commitAppearance(sanitized),
          savedPresets: mergedPresets,
          ...extraPatch,
        });
        return { ok: true };
      },
    }),
    {
      name: SETTINGS_STORAGE_KEY,
      version: SETTINGS_SCHEMA_VERSION,
      partialize: (state) => ({
        schemaVersion: state.schemaVersion,
        appearance: state.appearance,
        savedPresets: state.savedPresets,
        adaptiveThemeEnabled: state.adaptiveThemeEnabled,
        visualizerStyle: state.visualizerStyle,
        fullscreenMode: state.fullscreenMode,
        lyricsFontSize: state.lyricsFontSize,
        waveformScrubberEnabled: state.waveformScrubberEnabled,
        tableDensity: state.tableDensity,
        visibleSongColumns: state.visibleSongColumns,
        albumsViewMode: state.albumsViewMode,
        artistsViewMode: state.artistsViewMode,
        homeShelves: state.homeShelves,
        sidebarNavOrder: state.sidebarNavOrder,
        hiddenSidebarItems: state.hiddenSidebarItems,
        customShortcuts: state.customShortcuts,
        eqEnabled: state.eqEnabled,
        eqPresetId: state.eqPresetId,
        eqBands: state.eqBands,
        eqPreAmp: state.eqPreAmp,
        customEqPresets: state.customEqPresets,
        offlineCacheBudgetMb: state.offlineCacheBudgetMb,
      }),
      migrate: (persistedState: unknown) => sanitizePersistedSettings(persistedState),
      merge: (persistedState, currentState) => ({
        ...currentState,
        ...sanitizePersistedSettings(persistedState),
      }),
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        applyThemeToDocument(state.resolvedTheme, {
          enabled: state.appearance.customCssEnabled,
          css: state.appearance.customCss,
        });
      },
    },
  ),
);

let themeSubscribed = false;

/**
 * Synchronizes persisted theme state to the DOM before React mounts (zero theme flash)
 * and subscribes to live store updates. Supports `?resetTheme=1` recovery escape hatch.
 */
export function bootstrapTheme(): void {
  if (typeof window !== 'undefined') {
    const url = new URL(window.location.href);
    if (url.searchParams.get('resetTheme') === '1') {
      useSettingsStore.getState().resetAppearance();
      url.searchParams.delete('resetTheme');
      window.history.replaceState({}, '', url.toString());
    }
  }

  const initial = useSettingsStore.getState();
  applyThemeToDocument(initial.resolvedTheme, {
    enabled: initial.appearance.customCssEnabled,
    css: initial.appearance.customCss,
  });

  if (!themeSubscribed) {
    themeSubscribed = true;
    useSettingsStore.subscribe((state, prev) => {
      if (
        state.resolvedTheme !== prev.resolvedTheme ||
        state.appearance.customCssEnabled !== prev.appearance.customCssEnabled ||
        state.appearance.customCss !== prev.appearance.customCss
      ) {
        applyThemeToDocument(state.resolvedTheme, {
          enabled: state.appearance.customCssEnabled,
          css: state.appearance.customCss,
        });
      }
    });
  }
}
