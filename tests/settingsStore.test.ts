// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { usePlayerStore } from '../src/stores/playerStore';
import { bootstrapTheme, useSettingsStore } from '../src/stores/settingsStore';
import { filterSettingsSections, SETTINGS_SECTIONS } from '../src/lib/settings/registry';

describe('settingsStore & settings registry', () => {
  beforeEach(() => {
    localStorage.clear();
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
    expect(document.documentElement.style.getPropertyValue('--nr-background')).toBe('#d0d0d0');
    expect(document.documentElement.style.getPropertyValue('--nr-brand')).toBe('#54b443');
    expect(document.documentElement.style.getPropertyValue('--background')).toBe('#d0d0d0');
    expect(document.documentElement.style.getPropertyValue('--sidebar')).toBe(lightState.resolvedTheme.tokens.card);
    expect(document.documentElement.style.getPropertyValue('--sidebar-primary')).toBe('#54b443');

    useSettingsStore.getState().applyPreset('dark');
    const darkState = useSettingsStore.getState();
    expect(darkState.appearance.presetId).toBe('dark');
    expect(darkState.resolvedTheme.mode).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.style.getPropertyValue('--nr-background')).toBe('#09090b');
    expect(document.documentElement.style.getPropertyValue('--nr-brand')).toBe('#bcff1f');
    expect(document.documentElement.style.getPropertyValue('--background')).toBe('#09090b');
    expect(document.documentElement.style.getPropertyValue('--sidebar')).toBe('#0c0c0f');
    expect(document.documentElement.style.getPropertyValue('--sidebar-primary')).toBe('#bcff1f');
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
});
