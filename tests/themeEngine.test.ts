// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ColorPicker,
  ColorPickerChannelInputs,
  ColorPickerControl,
  ColorPickerEyeDropperTrigger,
  ColorPickerSlider,
} from '../src/components/ui/color-picker';
import { buildGradientImages, Gradient } from '../src/components/ui/gradient';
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
  applyThemeToDocument,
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

  it('keeps mid-tone base colors #707070 and #6b7280 dark-polarity with readable contrast while keeping #d0d0d0 and #f6f1e9 light-polarity', () => {
    for (const hex of ['#707070', '#6b7280']) {
      const resolved = resolveTheme({
        ...DEFAULT_APPEARANCE,
        presetId: null,
        baseColor: hex,
      });
      expect(resolved.mode).toBe('dark');
      expect(contrastRatio(resolved.tokens.foreground, resolved.tokens.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(resolved.tokens.cardForeground, resolved.tokens.card)).toBeGreaterThanOrEqual(6.5);
      expect(contrastRatio(resolved.tokens.mutedForeground, resolved.tokens.card)).toBeGreaterThanOrEqual(4.5);
    }

    for (const hex of ['#d0d0d0', '#f6f1e9']) {
      expect(deriveShadeScale(hex).mode).toBe('light');
    }
  });
});

describe('applyThemeToDocument CSS cascade & custom CSS precedence', () => {
  beforeEach(() => {
    document.head.innerHTML = '';
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
  });

  afterEach(() => {
    document.head.innerHTML = '';
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
  });

  it('places #nr-theme-vars before #nr-custom-css, removes inline var styles, and lets custom CSS :root override --nr-brand', () => {
    // Seed a pre-existing inline property and custom CSS tag to ensure ordering & cleanup work
    document.documentElement.style.setProperty('--nr-brand', '#112233');
    const preExistingCustom = document.createElement('style');
    preExistingCustom.id = 'nr-custom-css';
    document.head.appendChild(preExistingCustom);

    const resolved = resolveTheme(DEFAULT_APPEARANCE);
    applyThemeToDocument(resolved, {
      enabled: true,
      css: ':root { --nr-brand: #ff00ff; }',
    });

    expect(document.documentElement.style.getPropertyValue('--nr-brand')).toBe('');

    const themeVarsEl = document.getElementById('nr-theme-vars');
    const customCssEl = document.getElementById('nr-custom-css');
    expect(themeVarsEl).not.toBeNull();
    expect(customCssEl).not.toBeNull();
    expect(
      Boolean(themeVarsEl!.compareDocumentPosition(customCssEl!) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    expect(
      getComputedStyle(document.documentElement).getPropertyValue('--nr-brand').trim(),
    ).toBe('#ff00ff');
  });
});

describe('ColorPicker & Gradient UI regression fixes', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    delete (window as { EyeDropper?: unknown }).EyeDropper;
  });

  it('disables ColorPickerEyeDropperTrigger natively and skips EyeDropper when disabled', () => {
    const openMock = vi.fn().mockResolvedValue({ sRGBHex: '#123456' });
    (window as { EyeDropper?: unknown }).EyeDropper = class {
      open = openMock;
    };

    act(() => {
      root.render(
        React.createElement(
          ColorPicker,
          { value: '#09090b', onValueChange: vi.fn(), disabled: true, children: null },
          React.createElement(
            ColorPickerControl,
            null,
            React.createElement(ColorPickerEyeDropperTrigger, null),
          ),
        ),
      );
    });

    const btn = container.querySelector('button[aria-label="Pick color from screen"]') as HTMLButtonElement | null;
    expect(btn).not.toBeNull();
    expect(btn!.disabled).toBe(true);

    act(() => {
      btn!.click();
    });
    expect(openMock).not.toHaveBeenCalled();
  });

  it('preserves HSL H input on achromatic #d0d0d0, stops slider right-edge drag at 359, and ignores right-click', () => {
    function ControlledPicker() {
      const [hex, setHex] = React.useState('#d0d0d0');
      return React.createElement(
        ColorPicker,
        { value: hex, onValueChange: setHex, defaultFormat: 'hsl', children: null },
        React.createElement(ColorPickerSlider, { channel: 'hue' }),
        React.createElement(ColorPickerChannelInputs, { fieldId: 't13' }),
      );
    }

    act(() => {
      root.render(React.createElement(ControlledPicker));
    });

    const hueInput = container.querySelector('#t13-hsl-h') as HTMLInputElement | null;
    expect(hueInput).not.toBeNull();

    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      valueSetter.call(hueInput, '120');
      hueInput!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(hueInput!.value).toBe('120');

    const slider = container.querySelector('[role="slider"]') as HTMLDivElement | null;
    expect(slider).not.toBeNull();
    slider!.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: 200,
        bottom: 12,
        width: 200,
        height: 12,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    slider!.setPointerCapture = vi.fn();
    slider!.hasPointerCapture = vi.fn().mockReturnValue(true);

    const PointerEventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;

    act(() => {
      slider!.dispatchEvent(
        new PointerEventCtor('pointerdown', {
          bubbles: true,
          button: 0,
          clientX: 200,
          pointerId: 1,
        } as PointerEventInit),
      );
    });
    expect(slider!.getAttribute('aria-valuenow')).toBe('359');

    act(() => {
      slider!.dispatchEvent(
        new PointerEventCtor('pointerdown', {
          bubbles: true,
          button: 2,
          clientX: 100,
          pointerId: 2,
        } as PointerEventInit),
      );
    });
    expect(slider!.getAttribute('aria-valuenow')).toBe('359');
  });

  it('builds Gradient styles using color-mix without invalid hex-alpha concatenation', () => {
    const customColors = ['#fff', 'oklch(0.7 0.2 140)', 'rgb(10, 20, 30)'];
    for (const type of ['radial', 'linear', 'conic'] as const) {
      const { baseImage, glowImage } = buildGradientImages({
        stops: customColors,
        type,
        origin: 'top-right',
        scale: 1,
        angle: 135,
      });
      const combined = `${baseImage} ${glowImage}`;
      expect(combined).toContain('color-mix(in srgb,');
      expect(combined).not.toMatch(/#fff[0-9a-f]{2}\b/i);
      expect(combined).not.toMatch(/\)[0-9a-f]{2}\b/i);
    }

    act(() => {
      root.render(React.createElement(Gradient, { colors: customColors }));
    });
    const el = container.querySelector('[data-slot="gradient"]') as HTMLDivElement | null;
    expect(el).not.toBeNull();
  });
});
