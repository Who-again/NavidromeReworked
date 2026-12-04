// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { usePlayerStore } from '../src/stores/playerStore';
import {
  bootstrapTheme,
  SETTINGS_STORAGE_KEY,
  useSettingsStore,
} from '../src/stores/settingsStore';
import { filterSettingsSections, SETTINGS_SECTIONS } from '../src/lib/settings/registry';

describe('settingsStore & settings registry', () => {
  beforeEach(() => {
    localStorage.clear();
    useSettingsStore.setState({ savedPresets: [] });
    useSettingsStore.getState().resetAppearance();
    usePlayerStore.getState().resetPlaybackSettings();
  });

  it('keeps resolvedTheme referentially stable between reads', () => {
    const first = useSettingsStore.getState().resolvedTheme;
    const second = useSettingsStore.getState().resolvedTheme;
    expect(first).toBe(second);
  });

  it('switches between Dark Mode and Light Mode (#d0d0d0 / #54b443) presets and updates DOM vars', () => {
    bootstrapTheme();

    useSettingsStore.getState().applyPreset('light');
    const lightState = useSettingsStore.getState();
    expect(lightState.appearance.presetId).toBe('light');
    expect(lightState.appearance.baseColor).toBe('#d0d0d0');
    expect(lightState.appearance.accentColor).toBe('#54b443');
    expect(lightState.resolvedTheme.mode).toBe('light');
    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(document.documentElement.style.getPropertyValue('--nr-background')).toBe('');
    const lightComputed = getComputedStyle(document.documentElement);
    expect(lightComputed.getPropertyValue('--nr-background').trim()).toBe('#d0d0d0');
    expect(lightComputed.getPropertyValue('--nr-brand').trim()).toBe('#54b443');
    expect(lightComputed.getPropertyValue('--background').trim()).toBe('#d0d0d0');
    expect(lightComputed.getPropertyValue('--sidebar').trim()).toBe(lightState.resolvedTheme.tokens.card);
    expect(lightComputed.getPropertyValue('--sidebar-primary').trim()).toBe('#54b443');

    useSettingsStore.getState().applyPreset('dark');
    const darkState = useSettingsStore.getState();
    expect(darkState.appearance.presetId).toBe('dark');
    expect(darkState.resolvedTheme.mode).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    const darkComputed = getComputedStyle(document.documentElement);
    expect(darkComputed.getPropertyValue('--nr-background').trim()).toBe('#09090b');
    expect(darkComputed.getPropertyValue('--nr-brand').trim()).toBe('#bcff1f');
    expect(darkComputed.getPropertyValue('--background').trim()).toBe('#09090b');
    expect(darkComputed.getPropertyValue('--sidebar').trim()).toBe('#0c0c0f');
    expect(darkComputed.getPropertyValue('--sidebar-primary').trim()).toBe('#bcff1f');
  });

  it('supports manual overrides, per-token resets, and Custom CSS injection', () => {
    bootstrapTheme();

    useSettingsStore.getState().setTokenOverride('frame', '#121826');
    expect(useSettingsStore.getState().appearance.manualOverridesEnabled).toBe(true);
    expect(useSettingsStore.getState().resolvedTheme.tokens.frame).toBe('#121826');

    useSettingsStore.getState().resetTokenOverride('frame');
    expect(useSettingsStore.getState().resolvedTheme.tokens.frame).toBe('#050507');

    useSettingsStore.getState().setCustomCss('body { letter-spacing: 0.02em; }');
    useSettingsStore.getState().setCustomCssEnabled(true);
    const styleEl = document.getElementById('nr-custom-css');
    expect(styleEl).not.toBeNull();
    expect(styleEl?.textContent).toContain('letter-spacing');

    useSettingsStore.getState().setCustomCssEnabled(false);
    expect(document.getElementById('nr-custom-css')).toBeNull();
  });

  it('exports and imports valid theme JSON and rejects invalid payloads', () => {
    useSettingsStore.getState().setBaseColor('#090e1a');
    useSettingsStore.getState().setAccentColor('#38bdf8');
    useSettingsStore.getState().setTokenOverride('border', '#1e293b');

    const json = JSON.stringify(useSettingsStore.getState().exportSettings());
    useSettingsStore.getState().resetAppearance();
    expect(useSettingsStore.getState().resolvedTheme.baseColor).toBe('#09090b');

    const okResult = useSettingsStore.getState().importSettings(json);
    expect(okResult).toEqual({ ok: true });
    expect(useSettingsStore.getState().resolvedTheme.baseColor).toBe('#090e1a');
    expect(useSettingsStore.getState().resolvedTheme.accentColor).toBe('#38bdf8');
    expect(useSettingsStore.getState().resolvedTheme.tokens.border).toBe('#1e293b');

    const badSyntax = useSettingsStore.getState().importSettings('{not-json');
    expect(badSyntax.ok).toBe(false);

    const badHex = useSettingsStore
      .getState()
      .importSettings(JSON.stringify({ appearance: { baseColor: 'zzzzzz', accentColor: '#bcff1f' } }));
    expect(badHex.ok).toBe(false);
  });

  it('reverts all settings (appearance + playback) to original defaults', () => {
    useSettingsStore.getState().applyPreset('light');
    useSettingsStore.getState().setCustomCss('body { opacity: 0.99; }');
    useSettingsStore.getState().setCustomCssEnabled(true);
    usePlayerStore.getState().setStreamQuality('opus-192');
    usePlayerStore.getState().setReplayGainMode('album');
    usePlayerStore.getState().setReplayGainPreAmp(4.5);

    useSettingsStore.getState().resetAllSettings();

    const s = useSettingsStore.getState();
    expect(s.appearance.presetId).toBe('dark');
    expect(s.appearance.baseColor).toBe('#09090b');
    expect(s.appearance.accentColor).toBe('#bcff1f');
    expect(s.appearance.manualOverridesEnabled).toBe(false);
    expect(s.appearance.customCssEnabled).toBe(false);
    expect(s.appearance.customCss).toBe('');

    const p = usePlayerStore.getState();
    expect(p.streamQuality).toBe('raw');
    expect(p.replayGainMode).toBe('track');
    expect(p.replayGainPreAmp).toBe(0);
  });

  it('filters settings registry sections by keyword', () => {
    expect(SETTINGS_SECTIONS.length).toBeGreaterThanOrEqual(3);
    expect(filterSettingsSections('').length).toBe(SETTINGS_SECTIONS.length);
    expect(filterSettingsSections('accent').map((s) => s.id)).toContain('appearance');
    expect(filterSettingsSections('replaygain').map((s) => s.id)).toContain('playback');
    expect(filterSettingsSections('subsonic').map((s) => s.id)).toContain('server');
    expect(filterSettingsSections('nonexistent-xyz')).toEqual([]);
  });

  it('saves, applies, updates, deletes, and persists multiple custom theme presets', async () => {
    bootstrapTheme();

    useSettingsStore.getState().setBaseColor('#090e1a');
    useSettingsStore.getState().setAccentColor('#38bdf8');
    useSettingsStore.getState().setTokenOverride('border', '#1e293b');
    useSettingsStore.getState().setCustomCss('.nr-custom { opacity: 0.98; }');
    useSettingsStore.getState().setCustomCssEnabled(true);

    const p1 = useSettingsStore.getState().saveCustomPreset('Midnight Cyan', 'Navy + sky');
    expect(p1).not.toBeNull();
    expect(useSettingsStore.getState().savedPresets).toHaveLength(1);
    expect(useSettingsStore.getState().appearance.presetId).toBe(p1!.id);

    useSettingsStore.getState().applyPreset('light');
    useSettingsStore.getState().setAccentColor('#f59e0b');
    const p2 = useSettingsStore.getState().saveCustomPreset('Daylight Amber');
    expect(p2).not.toBeNull();
    expect(useSettingsStore.getState().savedPresets).toHaveLength(2);
    expect(useSettingsStore.getState().appearance.presetId).toBe(p2!.id);

    // Apply first preset and verify colors, overrides, and custom CSS restore
    useSettingsStore.getState().applyPreset(p1!.id);
    const afterApply = useSettingsStore.getState();
    expect(afterApply.appearance.presetId).toBe(p1!.id);
    expect(afterApply.appearance.baseColor).toBe('#090e1a');
    expect(afterApply.appearance.accentColor).toBe('#38bdf8');
    expect(afterApply.appearance.manualOverridesEnabled).toBe(true);
    expect(afterApply.appearance.overrides.border).toBe('#1e293b');
    expect(afterApply.appearance.customCssEnabled).toBe(true);
    expect(afterApply.appearance.customCss).toContain('.nr-custom');

    // Rename & overwrite p2 with current theme
    expect(
      useSettingsStore.getState().updateCustomPreset(p2!.id, {
        name: 'Daylight Amber v2',
        description: 'Updated snapshot',
        overwriteWithCurrent: true,
      }),
    ).toBe(true);
    const updatedP2 = useSettingsStore.getState().savedPresets.find((p) => p.id === p2!.id)!;
    expect(updatedP2.name).toBe('Daylight Amber v2');
    expect(updatedP2.description).toBe('Updated snapshot');
    expect(updatedP2.appearance.baseColor).toBe('#090e1a');
    expect(useSettingsStore.getState().appearance.presetId).toBe(p2!.id);

    // Resetting appearance keeps saved presets intact
    useSettingsStore.getState().resetAppearance();
    expect(useSettingsStore.getState().appearance.presetId).toBe('dark');
    expect(useSettingsStore.getState().savedPresets).toHaveLength(2);

    // Reapply p1, persist to localStorage, and verify v2 rehydration preserves custom presetId
    useSettingsStore.getState().applyPreset(p1!.id);
    const rawPersisted = localStorage.getItem(SETTINGS_STORAGE_KEY);
    expect(rawPersisted).not.toBeNull();
    await useSettingsStore.persist.rehydrate();
    expect(useSettingsStore.getState().appearance.presetId).toBe(p1!.id);
    expect(useSettingsStore.getState().savedPresets).toHaveLength(2);

    // Delete active preset -> clears presetId without losing current colors
    useSettingsStore.getState().deleteCustomPreset(p1!.id);
    expect(useSettingsStore.getState().savedPresets).toHaveLength(1);
    expect(useSettingsStore.getState().appearance.presetId).toBeNull();
    expect(useSettingsStore.getState().appearance.baseColor).toBe('#090e1a');
  });

  it('migrates v1 persisted state cleanly with empty savedPresets', async () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        state: {
          schemaVersion: 1,
          appearance: {
            presetId: 'light',
            baseColor: '#d0d0d0',
            accentColor: '#54b443',
            manualOverridesEnabled: false,
            overrides: {},
            customCssEnabled: false,
            customCss: '',
          },
        },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();
    const s = useSettingsStore.getState();
    expect(s.schemaVersion).toBe(2);
    expect(s.savedPresets).toEqual([]);
    expect(s.appearance.presetId).toBe('light');
  });

  it('sanitizes corrupted v2 persisted state via immutable merge without in-place mutation', async () => {
    const prevAppearance = useSettingsStore.getState().appearance;
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        state: {
          schemaVersion: 2,
          appearance: {
            presetId: 'nonexistent',
            baseColor: 'not-a-hex',
            accentColor: '#38bdf8',
            manualOverridesEnabled: true,
            overrides: { frame: 'not-hex', card: '#121826' },
            customCssEnabled: false,
            customCss: '',
          },
          savedPresets: [{ id: '', name: '' }],
        },
        version: 2,
      }),
    );

    await useSettingsStore.persist.rehydrate();
    const next = useSettingsStore.getState();
    expect(next.appearance).not.toBe(prevAppearance);
    expect(next.appearance.baseColor).toBe('#09090b');
    expect(next.appearance.accentColor).toBe('#38bdf8');
    expect(next.appearance.overrides).toEqual({ card: '#121826' });
    expect(next.savedPresets).toEqual([]);
    expect(next.resolvedTheme.tokens.card).toBe('#121826');
  });
});
