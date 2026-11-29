/**
 * Perceptual OKLab / OKLCH color math and WCAG 2.1 contrast helpers.
 */

export interface OklabColor {
  L: number;
  a: number;
  b: number;
}

export interface OklchColor {
  L: number;
  C: number;
  H: number;
}

/** Validates and normalizes #rgb or #rrggbb strings to lowercase #rrggbb. */
export function normalizeHex(input: string): string | null {
  const trimmed = input.trim();
  const raw = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    const [r, g, b] = raw.toLowerCase().split('');
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    return `#${raw.toLowerCase()}`;
  }
  return null;
}

/** Parses a hex color (with fallback to #09090b) into 0..255 sRGB integers. */
export function hexToRgb(hex: string): [number, number, number] {
  const norm = normalizeHex(hex) ?? '#09090b';
  const r = parseInt(norm.slice(1, 3), 16);
  const g = parseInt(norm.slice(3, 5), 16);
  const b = parseInt(norm.slice(5, 7), 16);
  return [r, g, b];
}

/** Parses a hex color into normalized 0..1 floats (suitable for WebGL uniforms). */
export function hexToNormalizedRgb(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex);
  return [r / 255, g / 255, b / 255];
}

/** Converts 0..255 RGB channels into a clamped #rrggbb hex string. */
export function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const toHex = (v: number) => clampByte(v).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function srgbToLinear(c: number): number {
  const v = Math.max(0, Math.min(1, c));
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(c: number): number {
  const v = Math.max(0, Math.min(1, c));
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

export function rgbToOklab([r8, g8, b8]: [number, number, number]): OklabColor {
  const r = srgbToLinear(r8 / 255);
  const g = srgbToLinear(g8 / 255);
  const b = srgbToLinear(b8 / 255);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

/** Converts OKLab to linear sRGB channels (may fall slightly outside 0..1 before gamut clamping). */
function oklabToLinearRgb({ L, a, b }: OklabColor): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function isInLinearGamut([r, g, b]: [number, number, number]): boolean {
  const eps = 1e-4;
  return r >= -eps && r <= 1 + eps && g >= -eps && g <= 1 + eps && b >= -eps && b <= 1 + eps;
}

export function oklabToRgb(lab: OklabColor): [number, number, number] {
  const [r, g, b] = oklabToLinearRgb(lab);
  return [linearToSrgb(r) * 255, linearToSrgb(g) * 255, linearToSrgb(b) * 255];
}

export function hexToOklch(hex: string): OklchColor {
  const lab = rgbToOklab(hexToRgb(hex));
  const C = Math.hypot(lab.a, lab.b);
  const H = C < 1e-6 ? 0 : ((Math.atan2(lab.b, lab.a) * 180) / Math.PI + 360) % 360;
  return { L: lab.L, C, H };
}

/** Converts OKLCH to #rrggbb, binary-searching chroma to preserve exact lightness and hue in sRGB gamut. */
export function oklchToHex(L: number, C: number, H: number): string {
  const clampedL = Math.max(0, Math.min(1, L));
  const rad = (H * Math.PI) / 180;
  const cosH = Math.cos(rad);
  const sinH = Math.sin(rad);

  const atChroma = (chroma: number): [number, number, number] =>
    oklabToLinearRgb({ L: clampedL, a: chroma * cosH, b: chroma * sinH });

  let chosenC = Math.max(0, C);
  if (!isInLinearGamut(atChroma(chosenC))) {
    let lo = 0;
    let hi = chosenC;
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) * 0.5;
      if (isInLinearGamut(atChroma(mid))) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    chosenC = lo;
  }

  const [r, g, b] = oklabToRgb({ L: clampedL, a: chosenC * cosH, b: chosenC * sinH });
  return rgbToHex(r, g, b);
}

/** Perceptually mixes two hex colors in OKLab space. */
export function mixOklabHex(hexA: string, hexB: string, t: number): string {
  const ratio = Math.max(0, Math.min(1, t));
  const a = rgbToOklab(hexToRgb(hexA));
  const b = rgbToOklab(hexToRgb(hexB));
  const [r, g, bl] = oklabToRgb({
    L: a.L + (b.L - a.L) * ratio,
    a: a.a + (b.a - a.a) * ratio,
    b: a.b + (b.b - a.b) * ratio,
  });
  return rgbToHex(r, g, bl);
}

/** WCAG 2.1 relative luminance in [0, 1]. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToNormalizedRgb(hex);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

/** WCAG 2.1 contrast ratio in [1, 21]. */
export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Picks whichever candidate text color achieves higher WCAG contrast against the background. */
export function pickContrastingText(
  bgHex: string,
  darkCandidate = '#09090b',
  lightCandidate = '#fafafa',
): string {
  const darkScore = contrastRatio(bgHex, darkCandidate);
  const lightScore = contrastRatio(bgHex, lightCandidate);
  return darkScore >= lightScore ? darkCandidate : lightCandidate;
}

/** Adjusts OKLCH lightness along the target polarity until fgHex meets minRatio against bgHex. */
export function ensureMinContrast(
  fgHex: string,
  bgHex: string,
  minRatio: number,
  polarity: 'dark' | 'light',
): string {
  const normalized = normalizeHex(fgHex) ?? fgHex;
  if (contrastRatio(normalized, bgHex) >= minRatio) {
    return normalized;
  }

  const { L, C, H } = hexToOklch(normalized);
  const direction = polarity === 'dark' ? 1 : -1;

  for (let step = 1; step <= 40; step++) {
    const nextL = Math.max(0.05, Math.min(0.99, L + direction * step * 0.025));
    const candidate = oklchToHex(nextL, C, H);
    if (contrastRatio(candidate, bgHex) >= minRatio) {
      return candidate;
    }
  }

  return pickContrastingText(bgHex, '#09090b', '#fafafa');
}

export interface HsvColor {
  h: number;
  s: number;
  v: number;
}

export interface HslColor {
  h: number;
  s: number;
  l: number;
}

/** Converts a hex color into HSV (`h: 0..360`, `s: 0..100`, `v: 0..100`). */
export function hexToHsv(hex: string): HsvColor {
  const [r8, g8, b8] = hexToRgb(hex);
  const r = r8 / 255;
  const g = g8 / 255;
  const b = b8 / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;

  let h = 0;
  if (d > 1e-6) {
    if (max === r) {
      h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    } else if (max === g) {
      h = ((b - r) / d + 2) * 60;
    } else {
      h = ((r - g) / d + 4) * 60;
    }
  }

  const s = max <= 1e-6 ? 0 : (d / max) * 100;
  const v = max * 100;
  return {
    h: Math.round(h),
    s: Math.round(s),
    v: Math.round(v),
  };
}

/** Converts HSV (`h: 0..360`, `s: 0..100`, `v: 0..100`) to #rrggbb. */
export function hsvToHex(h: number, s: number, v: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(100, s)) / 100;
  const val = Math.max(0, Math.min(100, v)) / 100;

  const c = val * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = val - c;

  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) {
    [r, g, b] = [c, x, 0];
  } else if (hue < 120) {
    [r, g, b] = [x, c, 0];
  } else if (hue < 180) {
    [r, g, b] = [0, c, x];
  } else if (hue < 240) {
    [r, g, b] = [0, x, c];
  } else if (hue < 300) {
    [r, g, b] = [x, 0, c];
  } else {
    [r, g, b] = [c, 0, x];
  }

  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

/** Converts a hex color into HSL (`h: 0..360`, `s: 0..100`, `l: 0..100`). */
export function hexToHsl(hex: string): HslColor {
  const [r8, g8, b8] = hexToRgb(hex);
  const r = r8 / 255;
  const g = g8 / 255;
  const b = b8 / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;

  let h = 0;
  let s = 0;
  if (d > 1e-6) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) {
      h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    } else if (max === g) {
      h = ((b - r) / d + 2) * 60;
    } else {
      h = ((r - g) / d + 4) * 60;
    }
  }

  return {
    h: Math.round(h),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

/** Converts HSL (`h: 0..360`, `s: 0..100`, `l: 0..100`) to #rrggbb. */
export function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(100, s)) / 100;
  const light = Math.max(0, Math.min(100, l)) / 100;

  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;

  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) {
    [r, g, b] = [c, x, 0];
  } else if (hue < 120) {
    [r, g, b] = [x, c, 0];
  } else if (hue < 180) {
    [r, g, b] = [0, c, x];
  } else if (hue < 240) {
    [r, g, b] = [0, x, c];
  } else if (hue < 300) {
    [r, g, b] = [x, 0, c];
  } else {
    [r, g, b] = [c, 0, x];
  }

  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}
