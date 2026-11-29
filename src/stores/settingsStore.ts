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

export const SETTINGS_SCHEMA_VERSION = 1;
export const SETTINGS_STORAGE_KEY = 'navidrome-reworked-settings';

export interface SettingsExportPayload {
  app: 'NavidromeReworked';
  schemaVersion: number;
  exportedAt: string;
  appearance: AppearanceSettings;
}

interface SettingsState {
  schemaVersion: number;
  appearance: AppearanceSettings;
  resolvedTheme: ResolvedTheme;

  applyPreset: (presetId: 'dark' | 'light') => void;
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

function sanitizeAppearance(input: unknown): AppearanceSettings {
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

  const presetId =
    typeof obj.presetId === 'string' && THEME_PRESETS.some((p) => p.id === obj.presetId)
      ? findMatchingPresetId(baseColor, accentColor)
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
      resolvedTheme: resolveTheme(DEFAULT_APPEARANCE),

      applyPreset: (presetId) => {
        const preset = THEME_PRESETS.find((p) => p.id === presetId);
        if (!preset) return;
        const current = get().appearance;
        set(
          commitAppearance({
            ...current,
            presetId: preset.id,
            baseColor: preset.baseColor,
            accentColor: preset.accentColor,
            manualOverridesEnabled: false,
            overrides: {},
          }),
        );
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
            overrides: nextOverrides,
          }),
        );
      },

      resetManualOverrides: () => {
        const current = get().appearance;
        set(
          commitAppearance({
            ...current,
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
          },
        });
      },

      setCustomCss: (css) => {
        const current = get().appearance;
        set({
          appearance: {
            ...current,
            customCss: css,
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
        const { appearance } = get();
        return {
          app: 'NavidromeReworked',
          schemaVersion: SETTINGS_SCHEMA_VERSION,
          exportedAt: new Date().toISOString(),
          appearance: {
            ...appearance,
            overrides: { ...appearance.overrides },
          },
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

        const sanitized = sanitizeAppearance(candidate);
        set(commitAppearance(sanitized));
        return { ok: true };
      },
    }),
    {
      name: SETTINGS_STORAGE_KEY,
      version: SETTINGS_SCHEMA_VERSION,
      partialize: (state) => ({
        schemaVersion: state.schemaVersion,
        appearance: state.appearance,
      }),
      migrate: (persistedState: unknown) => {
        const obj = (persistedState && typeof persistedState === 'object'
          ? persistedState
          : {}) as Record<string, unknown>;
        const appearance = sanitizeAppearance(obj.appearance);
        return {
          schemaVersion: SETTINGS_SCHEMA_VERSION,
          appearance,
          resolvedTheme: resolveTheme(appearance),
        };
      },
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        const sanitized = sanitizeAppearance(state.appearance);
        const resolved = resolveTheme(sanitized);
        state.appearance = sanitized;
        state.resolvedTheme = resolved;
        applyThemeToDocument(resolved, {
          enabled: sanitized.customCssEnabled,
          css: sanitized.customCss,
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
