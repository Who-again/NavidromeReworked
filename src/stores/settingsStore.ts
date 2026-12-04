import { create } from 'zustand';
import { persist } from 'zustand/middleware';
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
}

interface SettingsState {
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
  resetAppearance: () => void;
  resetAllSettings: () => void;
  exportSettings: () => SettingsExportPayload;
  importSettings: (rawJson: string) => { ok: true } | { ok: false; error: string };
}

const VALID_OVERRIDE_KEYS = new Set<string>(MANUAL_COLOR_TOKENS.map((t) => t.key));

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

function generateCustomPresetId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `custom-${globalThis.crypto.randomUUID()}`;
  }
  return `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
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
} {
  const obj = (persistedState && typeof persistedState === 'object'
    ? persistedState
    : {}) as Record<string, unknown>;
  const savedPresets = sanitizeSavedPresets(obj.savedPresets);
  const appearance = sanitizeAppearance(obj.appearance, savedPresets);
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    appearance,
    savedPresets,
    resolvedTheme: resolveTheme(appearance),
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

      resetAppearance: () => {
        set(
          commitAppearance({
            ...DEFAULT_APPEARANCE,
            overrides: {},
          }),
        );
      },

      resetAllSettings: () => {
        get().resetAppearance();
        usePlayerStore.getState().resetPlaybackSettings();
      },

      exportSettings: () => {
        const { appearance, savedPresets } = get();
        return {
          app: 'NavidromeReworked',
          schemaVersion: SETTINGS_SCHEMA_VERSION,
          exportedAt: new Date().toISOString(),
          appearance: {
            ...appearance,
            overrides: { ...appearance.overrides },
          },
          savedPresets: savedPresets.map((p) => ({
            ...p,
            appearance: {
              ...p.appearance,
              overrides: { ...p.appearance.overrides },
            },
          })),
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
        set({
          ...commitAppearance(sanitized),
          savedPresets: mergedPresets,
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
