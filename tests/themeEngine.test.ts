import { describe, expect, it } from 'vitest';
import {
  contrastRatio,
  hexToHsl,
  hexToHsv,
  hexToOklch,
  hslToHex,
  hsvToHex,
  normalizeHex,
  oklchToHex,
  pickContrastingText,
} from '../src/lib/theme/colorMath';
import { THEME_PRESETS } from '../src/lib/theme/presets';
import {
  DEFAULT_APPEARANCE,
  deriveShadeScale,
  resolveTheme,
  SHADE_STEPS,
} from '../src/lib/theme/themeEngine';

describe('colorMath OKLCH & WCAG utilities', () => {
  it('normalizes 3-char, 6-char, and unprefixed hex strings', () => {
    expect(normalizeHex('#abc')).toBe('#aabbcc');
    expect(normalizeHex('BCFF1F')).toBe('#bcff1f');
    expect(normalizeHex('  #54B443 ')).toBe('#54b443');
    expect(normalizeHex('#12345')).toBeNull();
    expect(normalizeHex('nope')).toBeNull();
  });

  it('round-trips sRGB hex through OKLCH with gamut clamping', () => {
    for (const hex of ['#09090b', '#bcff1f', '#d0d0d0', '#54b443', '#2563eb', '#fb7185']) {
      const { L, C, H } = hexToOklch(hex);
      const back = oklchToHex(L, C, H);
      expect(back).toMatch(/^#[0-9a-f]{6}$/);
      // Round-trip should stay perceptually identical (within 1-2 RGB quanta)
      expect(contrastRatio(hex, back)).toBeLessThan(1.05);
    }

    // Extreme chroma should still clamp cleanly into a valid hex string
    const clamped = oklchToHex(0.7, 0.5, 140);
    expect(clamped).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('chooses higher-contrast foregrounds for light and dark accents', () => {
    expect(pickContrastingText('#bcff1f')).toBe('#09090b');
    expect(pickContrastingText('#54b443')).toBe('#09090b');
    expect(pickContrastingText('#1d4ed8')).toBe('#fafafa');
  });

  it('round-trips colors cleanly through HSV and HSL helpers', () => {
    for (const hex of ['#09090b', '#d0d0d0', '#ffffff', '#bcff1f', '#54b443', '#38bdf8']) {
      const hsv = hexToHsv(hex);
      const fromHsv = hsvToHex(hsv.h, hsv.s, hsv.v);
      expect(contrastRatio(hex, fromHsv)).toBeLessThan(1.08);

      const hsl = hexToHsl(hex);
      const fromHsl = hslToHex(hsl.h, hsl.s, hsl.l);
      expect(contrastRatio(hex, fromHsl)).toBeLessThan(1.08);
    }
  });
});

describe('themeEngine adaptive shade scale & overrides', () => {
  it('preserves exact signature Obsidian Dark Mode defaults', () => {
    const resolved = resolveTheme(DEFAULT_APPEARANCE);

    expect(resolved.mode).toBe('dark');
    expect(resolved.tokens.frame).toBe('#050507');
    expect(resolved.tokens.background).toBe('#09090b');
    expect(resolved.tokens.card).toBe('#0c0c0f');
    expect(resolved.tokens.popover).toBe('#111114');
    expect(resolved.tokens.border).toBe('#27272a');
    expect(resolved.tokens.foreground).toBe('#fafafa');
    expect(resolved.tokens.mutedForeground).toBe('#a1a1aa');
    expect(resolved.tokens.brand).toBe('#bcff1f');
    expect(resolved.tokens.brandForeground).toBe('#09090b');
  });

  it('derives Light Mode preset (#d0d0d0 base + #54b443 brand) with WCAG-safe contrast and inverted shade ramp', () => {
    const lightPreset = THEME_PRESETS.find((p) => p.id === 'light');
    expect(lightPreset).toBeDefined();
    expect(lightPreset?.baseColor).toBe('#d0d0d0');
    expect(lightPreset?.accentColor).toBe('#54b443');

    const resolved = resolveTheme({
      ...DEFAULT_APPEARANCE,
      presetId: 'light',
      baseColor: lightPreset!.baseColor,
      accentColor: lightPreset!.accentColor,
    });

    expect(resolved.mode).toBe('light');
    expect(resolved.tokens.background).toBe('#d0d0d0');
    expect(resolved.tokens.brand).toBe('#54b443');
    expect(resolved.tokens.brandForeground).toBe('#09090b');
    expect(resolved.contrast.textOnBackground).toBeGreaterThanOrEqual(7.0);
    expect(resolved.contrast.mutedOnBackground).toBeGreaterThanOrEqual(4.5);
    expect(resolved.scale[950]).toBe('#d0d0d0');

    // Lightness should invert cleanly from surface (950) down toward dark ink (50)
    expect(hexToOklch(resolved.scale[950]).L).toBeGreaterThan(hexToOklch(resolved.scale[400]).L);
    expect(hexToOklch(resolved.scale[400]).L).toBeGreaterThan(hexToOklch(resolved.scale[50]).L);
    for (const step of SHADE_STEPS) {
      expect(resolved.scale[step]).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('auto-aligns custom dark and warm light base colors with readable contrast', () => {
    const midnight = deriveShadeScale('#090e1a');
    expect(midnight.mode).toBe('dark');
    expect(midnight.scale[950]).toBe('#090e1a');
    expect(contrastRatio(midnight.tokens.foreground, midnight.tokens.background)).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio(midnight.tokens.mutedForeground, midnight.tokens.card)).toBeGreaterThanOrEqual(4.5);

    const cream = deriveShadeScale('#f6f1e9');
    expect(cream.mode).toBe('light');
    expect(cream.scale[950]).toBe('#f6f1e9');
    expect(contrastRatio(cream.tokens.foreground, cream.tokens.background)).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio(cream.tokens.mutedForeground, cream.tokens.background)).toBeGreaterThanOrEqual(4.5);
  });

  it('applies manual token overrides only when enabled and keeps autoTokens intact', () => {
    const withOverrides = resolveTheme({
      ...DEFAULT_APPEARANCE,
      manualOverridesEnabled: true,
      overrides: {
        frame: '#101018',
        card: '#1a1a28',
        brandForeground: '#ffffff',
      },
    });

    expect(withOverrides.tokens.frame).toBe('#101018');
    expect(withOverrides.tokens.card).toBe('#1a1a28');
    expect(withOverrides.scale[900]).toBe('#1a1a28');
    expect(withOverrides.tokens.brandForeground).toBe('#ffffff');
    expect(withOverrides.autoTokens.frame).toBe('#050507');

    const disabledOverrides = resolveTheme({
      ...DEFAULT_APPEARANCE,
      manualOverridesEnabled: false,
      overrides: {
        frame: '#101018',
        card: '#1a1a28',
      },
    });
    expect(disabledOverrides.tokens.frame).toBe('#050507');
    expect(disabledOverrides.tokens.card).toBe('#0c0c0f');
  });

  it('derives WCAG-readable error, warning, and success tokens for both dark and light bases', () => {
    const cases = [
      DEFAULT_APPEARANCE,
      { ...DEFAULT_APPEARANCE, presetId: 'light', baseColor: '#d0d0d0', accentColor: '#54b443' },
      { ...DEFAULT_APPEARANCE, presetId: null, baseColor: '#090e1a', accentColor: '#38bdf8' },
      { ...DEFAULT_APPEARANCE, presetId: null, baseColor: '#f6f1e9', accentColor: '#ea580c' },
    ];

    for (const appearance of cases) {
      const { tokens } = resolveTheme(appearance);
      expect(contrastRatio(tokens.dangerText, tokens.dangerSurface)).toBeGreaterThanOrEqual(5.0);
      expect(contrastRatio(tokens.warningText, tokens.warningSurface)).toBeGreaterThanOrEqual(5.0);
      expect(contrastRatio(tokens.successText, tokens.successSurface)).toBeGreaterThanOrEqual(5.0);
      expect(contrastRatio(tokens.danger, tokens.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(tokens.warning, tokens.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(tokens.success, tokens.background)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
