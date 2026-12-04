import {
  contrastRatio,
  ensureMinContrast,
  hexToOklch,
  hexToRgb,
  mixOklabHex,
  normalizeHex,
  oklchToHex,
  pickContrastingText,
} from './colorMath';
import { DEFAULT_ACCENT_COLOR, DEFAULT_BASE_COLOR, DEFAULT_PRESET_ID } from './presets';

export type ThemeMode = 'dark' | 'light';

export type ShadeStep = 50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 | 950;
export const SHADE_STEPS: readonly ShadeStep[] = [
  950, 900, 800, 700, 600, 500, 400, 300, 200, 100, 50,
] as const;

export type ShadeScale = Record<ShadeStep, string>;

export type ManualColorTokenKey =
  | 'frame'
  | 'background'
  | 'card'
  | 'popover'
  | 'secondary'
  | 'accent'
  | 'border'
  | 'foreground'
  | 'mutedForeground'
  | 'brandForeground';

export interface ManualColorTokenMeta {
  key: ManualColorTokenKey;
  label: string;
  description: string;
  group: 'surfaces' | 'borders_text';
}

export const MANUAL_COLOR_TOKENS: readonly ManualColorTokenMeta[] = [
  {
    key: 'frame',
    label: 'Outer Frame',
    description: 'Recessed outer IDE gutter surrounding inset panels',
    group: 'surfaces',
  },
  {
    key: 'background',
    label: 'Main Surface',
    description: 'Primary page canvas inside the main panel',
    group: 'surfaces',
  },
  {
    key: 'card',
    label: 'Card & Sidebar',
    description: 'Sidebar, right drawer, and elevated content cards',
    group: 'surfaces',
  },
  {
    key: 'popover',
    label: 'Popover & Menu',
    description: 'Floating menus, dropdowns, and tooltips',
    group: 'surfaces',
  },
  {
    key: 'secondary',
    label: 'Secondary / Muted',
    description: 'Pills, badges, subtle containers, and muted chips',
    group: 'surfaces',
  },
  {
    key: 'accent',
    label: 'Hover Surface',
    description: 'Active sidebar item and interactive hover backgrounds',
    group: 'surfaces',
  },
  {
    key: 'border',
    label: 'Border & Divider',
    description: 'Panel outlines, separators, inputs, and scrollbars',
    group: 'borders_text',
  },
  {
    key: 'foreground',
    label: 'Primary Text',
    description: 'Headings, active labels, and primary body text',
    group: 'borders_text',
  },
  {
    key: 'mutedForeground',
    label: 'Muted Text',
    description: 'Subtitles, timestamps, and secondary captions',
    group: 'borders_text',
  },
  {
    key: 'brandForeground',
    label: 'Brand CTA Text',
    description: 'Foreground text/icon color on brand accent buttons',
    group: 'borders_text',
  },
] as const;

export interface AppearanceSettings {
  presetId: string | null;
  baseColor: string;
  accentColor: string;
  manualOverridesEnabled: boolean;
  overrides: Partial<Record<ManualColorTokenKey, string>>;
  customCssEnabled: boolean;
  customCss: string;
}

export interface ThemeTokens {
  frame: string;
  background: string;
  foreground: string;
  card: string;
  cardForeground: string;
  popover: string;
  popoverForeground: string;
  primary: string;
  primaryForeground: string;
  secondary: string;
  secondaryForeground: string;
  muted: string;
  mutedForeground: string;
  accent: string;
  accentForeground: string;
  destructive: string;
  destructiveForeground: string;
  border: string;
  input: string;
  ring: string;
  brand: string;
  brandForeground: string;
  dangerSurface: string;
  dangerBorder: string;
  dangerText: string;
  danger: string;
  warningSurface: string;
  warningBorder: string;
  warningText: string;
  warning: string;
  successSurface: string;
  successBorder: string;
  successText: string;
  success: string;
}

export interface ResolvedTheme {
  mode: ThemeMode;
  baseColor: string;
  accentColor: string;
  scale: ShadeScale;
  autoTokens: Record<ManualColorTokenKey, string>;
  tokens: ThemeTokens;
  contrast: {
    textOnBackground: number;
    mutedOnBackground: number;
    brandTextOnBrand: number;
  };
  soundwave: {
    baseRgb: [number, number, number];
    peakRgb: [number, number, number];
  };
  shadows: {
    dock: string;
    pill: string;
  };
}

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  presetId: DEFAULT_PRESET_ID,
  baseColor: DEFAULT_BASE_COLOR,
  accentColor: DEFAULT_ACCENT_COLOR,
  manualOverridesEnabled: false,
  overrides: {},
  customCssEnabled: false,
  customCss: '',
};

const CLASSIC_ZINC_SCALE: ShadeScale = {
  50: '#fafafa',
  100: '#f4f4f5',
  200: '#e4e4e7',
  300: '#d4d4d8',
  400: '#a1a1aa',
  500: '#71717a',
  600: '#52525b',
  700: '#3f3f46',
  800: '#27272a',
  900: '#18181b',
  950: '#09090b',
};

/**
 * Generates an adaptive perceptual OKLCH 11-step neutral scale and semantic surface tokens
 * anchored at the user's base color, automatically flipping polarity for light vs dark bases.
 */
export function deriveShadeScale(baseHexInput: string): {
  mode: ThemeMode;
  baseColor: string;
  scale: ShadeScale;
  tokens: Omit<ThemeTokens, 'brand' | 'brandForeground'>;
} {
  const baseColor = normalizeHex(baseHexInput) ?? DEFAULT_BASE_COLOR;

  if (baseColor === DEFAULT_BASE_COLOR) {
    return {
      mode: 'dark',
      baseColor,
      scale: { ...CLASSIC_ZINC_SCALE },
      tokens: {
        frame: '#050507',
        background: '#09090b',
        foreground: '#fafafa',
        card: '#0c0c0f',
        cardForeground: '#fafafa',
        popover: '#111114',
        popoverForeground: '#fafafa',
        primary: '#fafafa',
        primaryForeground: '#09090b',
        secondary: '#18181b',
        secondaryForeground: '#fafafa',
        muted: '#18181b',
        mutedForeground: '#a1a1aa',
        accent: '#1f1f23',
        accentForeground: '#fafafa',
        destructive: '#ef4444',
        destructiveForeground: '#fafafa',
        border: '#27272a',
        input: '#27272a',
        ring: '#d4d4d8',
        dangerSurface: '#281012',
        dangerBorder: '#7f1d1d',
        dangerText: '#fca5a5',
        danger: '#f87171',
        warningSurface: '#261808',
        warningBorder: '#78350f',
        warningText: '#fde68a',
        warning: '#fbbf24',
        successSurface: '#092219',
        successBorder: '#065f46',
        successText: '#6ee7b7',
        success: '#34d399',
      },
    };
  }

  const baseOklch = hexToOklch(baseColor);
  const mode: ThemeMode = baseOklch.L >= 0.62 ? 'light' : 'dark';
  const H = baseOklch.H;
  const cSurf = Math.min(baseOklch.C, 0.045);
  const cBorder = Math.min(baseOklch.C * 0.85, 0.035);
  const cText = Math.min(baseOklch.C * 0.4, 0.016);

  if (mode === 'dark') {
    const L950 = Math.max(0.06, Math.min(0.48, baseOklch.L));
    const frame = oklchToHex(Math.max(0.04, L950 - 0.045), cSurf * 0.85, H);
    const background = baseColor;
    const card = oklchToHex(Math.min(0.46, L950 + 0.025), cSurf, H);
    const popover = oklchToHex(Math.min(0.5, L950 + 0.055), cSurf, H);
    const secondary = oklchToHex(Math.min(0.52, L950 + 0.085), cSurf, H);
    const accent = oklchToHex(Math.min(0.55, L950 + 0.115), cSurf, H);
    const border = oklchToHex(Math.min(0.6, L950 + 0.155), cBorder, H);

    const foreground = ensureMinContrast(oklchToHex(0.985, cText * 0.3, H), background, 7.0, 'dark');
    const mutedForeground = ensureMinContrast(oklchToHex(0.71, cText, H), card, 4.6, 'dark');
    const ring = oklchToHex(0.87, cText, H);

    const scale: ShadeScale = {
      950: background,
      900: secondary,
      800: border,
      700: oklchToHex(Math.min(0.66, L950 + 0.24), cBorder, H),
      600: oklchToHex(0.46, cText, H),
      500: oklchToHex(0.56, cText, H),
      400: mutedForeground,
      300: oklchToHex(0.84, cText * 0.7, H),
      200: oklchToHex(0.91, cText * 0.5, H),
      100: oklchToHex(0.96, cText * 0.35, H),
      50: foreground,
    };

    return {
      mode,
      baseColor,
      scale,
      tokens: {
        frame,
        background,
        foreground,
        card,
        cardForeground: foreground,
        popover,
        popoverForeground: foreground,
        primary: foreground,
        primaryForeground: background,
        secondary,
        secondaryForeground: foreground,
        muted: secondary,
        mutedForeground,
        accent,
        accentForeground: foreground,
        destructive: '#ef4444',
        destructiveForeground: '#fafafa',
        border,
        input: border,
        ring,
        dangerSurface: '#281012',
        dangerBorder: '#7f1d1d',
        dangerText: '#fca5a5',
        danger: '#f87171',
        warningSurface: '#261808',
        warningBorder: '#78350f',
        warningText: '#fde68a',
        warning: '#fbbf24',
        successSurface: '#092219',
        successBorder: '#065f46',
        successText: '#6ee7b7',
        success: '#34d399',
      },
    };
  }

  // Light polarity: invert the shade ramp cleanly so surface tokens stay airy & text stays crisp
  const L950 = Math.max(0.62, Math.min(0.99, baseOklch.L));
  const background = baseColor;
  const frame = oklchToHex(Math.max(0.42, L950 - 0.065), cSurf, H);
  const cardL = L950 <= 0.93 ? Math.min(0.975, L950 + 0.055) : Math.min(0.995, L950 + 0.02);
  const card = oklchToHex(cardL, cSurf * 0.7, H);
  const popover = oklchToHex(Math.min(0.995, cardL + 0.03), cSurf * 0.5, H);
  const secondary = oklchToHex(Math.max(0.46, L950 - 0.055), cSurf, H);
  const accent = oklchToHex(Math.max(0.44, L950 - 0.09), cSurf, H);
  const border = oklchToHex(Math.max(0.38, L950 - 0.145), cBorder, H);

  const foreground = ensureMinContrast(oklchToHex(0.16, cText, H), background, 8.0, 'light');
  const mutedForeground = ensureMinContrast(oklchToHex(0.42, cText, H), background, 4.6, 'light');
  const ring = oklchToHex(0.35, cText, H);

  const scale: ShadeScale = {
    950: background,
    900: card,
    800: border,
    700: oklchToHex(Math.max(0.32, L950 - 0.22), cBorder, H),
    600: ensureMinContrast(oklchToHex(0.5, cText, H), background, 3.3, 'light'),
    500: ensureMinContrast(oklchToHex(0.44, cText, H), background, 4.2, 'light'),
    400: mutedForeground,
    300: ensureMinContrast(oklchToHex(0.32, cText, H), background, 6.2, 'light'),
    200: ensureMinContrast(oklchToHex(0.24, cText, H), background, 8.0, 'light'),
    100: ensureMinContrast(oklchToHex(0.19, cText, H), background, 9.5, 'light'),
    50: foreground,
  };

  return {
    mode,
    baseColor,
    scale,
    tokens: {
      frame,
      background,
      foreground,
      card,
      cardForeground: foreground,
      popover,
      popoverForeground: foreground,
      primary: foreground,
      primaryForeground: card,
      secondary,
      secondaryForeground: foreground,
      muted: secondary,
      mutedForeground,
      accent,
      accentForeground: foreground,
      destructive: '#dc2626',
      destructiveForeground: '#fafafa',
      border,
      input: border,
      ring,
      dangerSurface: '#d6bdbd',
      dangerBorder: '#b56e6e',
      dangerText: '#7f1d1d',
      danger: '#991b1b',
      warningSurface: '#d6c8b4',
      warningBorder: '#b58d5c',
      warningText: '#78350f',
      warning: '#92400e',
      successSurface: '#b8d1c7',
      successBorder: '#5f9e85',
      successText: '#064e3b',
      success: '#065f46',
    },
  };
}

/** Resolves full CSS variables, contrast metrics, CSS theme tokens, and canvas colors. */
export function resolveTheme(appearance: AppearanceSettings): ResolvedTheme {
  const accentColor = normalizeHex(appearance.accentColor) ?? DEFAULT_ACCENT_COLOR;
  const derived = deriveShadeScale(appearance.baseColor);
  const autoBrandForeground = pickContrastingText(accentColor, '#09090b', '#fafafa');

  const autoTokens: Record<ManualColorTokenKey, string> = {
    frame: derived.tokens.frame,
    background: derived.tokens.background,
    card: derived.tokens.card,
    popover: derived.tokens.popover,
    secondary: derived.tokens.secondary,
    accent: derived.tokens.accent,
    border: derived.tokens.border,
    foreground: derived.tokens.foreground,
    mutedForeground: derived.tokens.mutedForeground,
    brandForeground: autoBrandForeground,
  };

  const tokens: ThemeTokens = {
    ...derived.tokens,
    brand: accentColor,
    brandForeground: autoBrandForeground,
  };
  const scale: ShadeScale = { ...derived.scale };

  if (appearance.manualOverridesEnabled) {
    const ov = appearance.overrides;
    const pick = (key: ManualColorTokenKey) => {
      const raw = ov[key];
      return raw ? normalizeHex(raw) : null;
    };

    const frame = pick('frame');
    const background = pick('background');
    const card = pick('card');
    const popover = pick('popover');
    const secondary = pick('secondary');
    const accent = pick('accent');
    const border = pick('border');
    const foreground = pick('foreground');
    const mutedForeground = pick('mutedForeground');
    const brandForeground = pick('brandForeground');

    if (frame) tokens.frame = frame;
    if (background) {
      tokens.background = background;
      scale[950] = background;
    }
    if (card) {
      tokens.card = card;
      scale[900] = card;
    }
    if (popover) tokens.popover = popover;
    if (secondary) {
      tokens.secondary = secondary;
      tokens.muted = secondary;
    }
    if (accent) tokens.accent = accent;
    if (border) {
      tokens.border = border;
      tokens.input = border;
      scale[800] = border;
    }
    if (foreground) {
      tokens.foreground = foreground;
      tokens.cardForeground = foreground;
      tokens.popoverForeground = foreground;
      tokens.secondaryForeground = foreground;
      tokens.accentForeground = foreground;
      tokens.primary = foreground;
      tokens.primaryForeground = pickContrastingText(foreground, '#09090b', '#fafafa');
      scale[50] = foreground;
      scale[100] = foreground;
    }
    if (mutedForeground) {
      tokens.mutedForeground = mutedForeground;
      scale[400] = mutedForeground;
    }
    if (brandForeground) {
      tokens.brandForeground = brandForeground;
    }
  }

  const effectiveMode: ThemeMode = hexToOklch(tokens.background).L >= 0.62 ? 'light' : 'dark';

  const statusMix = effectiveMode === 'dark' ? 0.16 : 0.14;
  const dangerSurface = mixOklabHex(tokens.background, '#dc2626', statusMix);
  const dangerBorder = mixOklabHex(tokens.border, '#dc2626', 0.45);
  const dangerText = ensureMinContrast(
    effectiveMode === 'dark' ? '#fca5a5' : '#7f1d1d',
    dangerSurface,
    5.5,
    effectiveMode,
  );
  const danger = ensureMinContrast(
    effectiveMode === 'dark' ? '#f87171' : '#b91c1c',
    tokens.background,
    4.8,
    effectiveMode,
  );

  const warningSurface = mixOklabHex(tokens.background, '#d97706', statusMix);
  const warningBorder = mixOklabHex(tokens.border, '#d97706', 0.45);
  const warningText = ensureMinContrast(
    effectiveMode === 'dark' ? '#fde68a' : '#78350f',
    warningSurface,
    5.5,
    effectiveMode,
  );
  const warning = ensureMinContrast(
    effectiveMode === 'dark' ? '#fbbf24' : '#92400e',
    tokens.background,
    4.8,
    effectiveMode,
  );

  const successSurface = mixOklabHex(tokens.background, '#10b981', statusMix);
  const successBorder = mixOklabHex(tokens.border, '#10b981', 0.45);
  const successText = ensureMinContrast(
    effectiveMode === 'dark' ? '#6ee7b7' : '#064e3b',
    successSurface,
    5.5,
    effectiveMode,
  );
  const success = ensureMinContrast(
    effectiveMode === 'dark' ? '#34d399' : '#047857',
    tokens.background,
    4.8,
    effectiveMode,
  );

  tokens.dangerSurface = dangerSurface;
  tokens.dangerBorder = dangerBorder;
  tokens.dangerText = dangerText;
  tokens.danger = danger;
  tokens.warningSurface = warningSurface;
  tokens.warningBorder = warningBorder;
  tokens.warningText = warningText;
  tokens.warning = warning;
  tokens.successSurface = successSurface;
  tokens.successBorder = successBorder;
  tokens.successText = successText;
  tokens.success = success;

  return {
    mode: effectiveMode,
    baseColor: derived.baseColor,
    accentColor,
    scale,
    autoTokens,
    tokens,
    contrast: {
      textOnBackground: Number(contrastRatio(tokens.foreground, tokens.background).toFixed(2)),
      mutedOnBackground: Number(contrastRatio(tokens.mutedForeground, tokens.background).toFixed(2)),
      brandTextOnBrand: Number(contrastRatio(tokens.brandForeground, tokens.brand).toFixed(2)),
    },
    soundwave: {
      baseRgb: hexToRgb(tokens.foreground),
      peakRgb: hexToRgb(tokens.brand),
    },
    shadows:
      effectiveMode === 'dark'
        ? {
            dock: '0 20px 55px rgba(0, 0, 0, 0.8)',
            pill: '0 10px 30px rgba(0, 0, 0, 0.65)',
          }
        : {
            dock: '0 18px 42px rgba(0, 0, 0, 0.16)',
            pill: '0 8px 22px rgba(0, 0, 0, 0.12)',
          },
  };
}

const THEME_VARS_ELEMENT_ID = 'nr-theme-vars';
const CUSTOM_CSS_ELEMENT_ID = 'nr-custom-css';

/** Applies resolved CSS custom properties, color-scheme polarity, meta theme-color, and custom CSS to the DOM. */
export function applyThemeToDocument(
  resolved: ResolvedTheme,
  customCss?: { enabled: boolean; css: string },
): void {
  if (typeof document === 'undefined') return;

  const root = document.documentElement;
  const style = root.style;
  const { tokens, scale, shadows, mode } = resolved;

  const vars: Record<string, string> = {
    '--nr-frame': tokens.frame,
    '--nr-background': tokens.background,
    '--nr-foreground': tokens.foreground,
    '--nr-card': tokens.card,
    '--nr-card-foreground': tokens.cardForeground,
    '--nr-popover': tokens.popover,
    '--nr-popover-foreground': tokens.popoverForeground,
    '--nr-primary': tokens.primary,
    '--nr-primary-foreground': tokens.primaryForeground,
    '--nr-secondary': tokens.secondary,
    '--nr-secondary-foreground': tokens.secondaryForeground,
    '--nr-muted': tokens.muted,
    '--nr-muted-foreground': tokens.mutedForeground,
    '--nr-accent': tokens.accent,
    '--nr-accent-foreground': tokens.accentForeground,
    '--nr-destructive': tokens.destructive,
    '--nr-destructive-foreground': tokens.destructiveForeground,
    '--nr-border': tokens.border,
    '--nr-input': tokens.input,
    '--nr-ring': tokens.ring,
    '--nr-brand': tokens.brand,
    '--nr-brand-foreground': tokens.brandForeground,
    '--nr-danger-surface': tokens.dangerSurface,
    '--nr-danger-border': tokens.dangerBorder,
    '--nr-danger-text': tokens.dangerText,
    '--nr-danger': tokens.danger,
    '--nr-warning-surface': tokens.warningSurface,
    '--nr-warning-border': tokens.warningBorder,
    '--nr-warning-text': tokens.warningText,
    '--nr-warning': tokens.warning,
    '--nr-success-surface': tokens.successSurface,
    '--nr-success-border': tokens.successBorder,
    '--nr-success-text': tokens.successText,
    '--nr-success': tokens.success,
    '--nr-dock-shadow': shadows.dock,
    '--nr-pill-shadow': shadows.pill,
    // Official shadcn/ui runtime CSS variables
    '--background': tokens.background,
    '--foreground': tokens.foreground,
    '--card': tokens.card,
    '--card-foreground': tokens.cardForeground,
    '--popover': tokens.popover,
    '--popover-foreground': tokens.popoverForeground,
    '--primary': tokens.primary,
    '--primary-foreground': tokens.primaryForeground,
    '--secondary': tokens.secondary,
    '--secondary-foreground': tokens.secondaryForeground,
    '--muted': tokens.muted,
    '--muted-foreground': tokens.mutedForeground,
    '--accent': tokens.accent,
    '--accent-foreground': tokens.accentForeground,
    '--destructive': tokens.destructive,
    '--destructive-foreground': tokens.destructiveForeground,
    '--border': tokens.border,
    '--input': tokens.input,
    '--ring': tokens.ring,
    '--sidebar': tokens.card,
    '--sidebar-foreground': tokens.cardForeground,
    '--sidebar-primary': tokens.brand,
    '--sidebar-primary-foreground': tokens.brandForeground,
    '--sidebar-accent': tokens.accent,
    '--sidebar-accent-foreground': tokens.accentForeground,
    '--sidebar-border': tokens.border,
    '--sidebar-ring': tokens.ring,
  };

  for (const step of SHADE_STEPS) {
    vars[`--nr-zinc-${step}`] = scale[step];
  }

  for (const key of Object.keys(vars)) {
    style.removeProperty(key);
  }

  const existingCustomCss = document.getElementById(CUSTOM_CSS_ELEMENT_ID);
  const themeVarsCss = `:root {\n${Object.entries(vars)
    .map(([key, value]) => `  ${key}: ${value};`)
    .join('\n')}\n}`;
  let themeVarsEl = document.getElementById(THEME_VARS_ELEMENT_ID);
  if (!themeVarsEl) {
    themeVarsEl = document.createElement('style');
    themeVarsEl.id = THEME_VARS_ELEMENT_ID;
    if (existingCustomCss && existingCustomCss.parentNode === document.head) {
      document.head.insertBefore(themeVarsEl, existingCustomCss);
    } else {
      document.head.appendChild(themeVarsEl);
    }
  } else if (
    existingCustomCss &&
    existingCustomCss.parentNode === document.head &&
    Boolean(themeVarsEl.compareDocumentPosition(existingCustomCss) & Node.DOCUMENT_POSITION_PRECEDING)
  ) {
    document.head.insertBefore(themeVarsEl, existingCustomCss);
  }
  themeVarsEl.textContent = themeVarsCss;

  root.classList.toggle('dark', mode === 'dark');
  root.classList.toggle('light', mode === 'light');
  style.colorScheme = mode;

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', tokens.background);
  }

  const trimmedCss = customCss?.enabled ? customCss.css.trim() : '';
  if (trimmedCss) {
    if (existingCustomCss) {
      existingCustomCss.textContent = trimmedCss;
    } else {
      const styleEl = document.createElement('style');
      styleEl.id = CUSTOM_CSS_ELEMENT_ID;
      styleEl.textContent = trimmedCss;
      document.head.appendChild(styleEl);
    }
  } else if (existingCustomCss) {
    existingCustomCss.remove();
  }
}
