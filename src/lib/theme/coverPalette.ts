import {
  ensureMinContrast,
  hexToOklch,
  normalizeHex,
  oklchToHex,
  rgbToHex,
} from '@/lib/theme/colorMath';

const SAMPLE_SIZE = 32;
const MAX_CACHE_ENTRIES = 32;
const HUE_BUCKETS = 24;
const LOAD_TIMEOUT_MS = 8000;
const DARK_REF_BG = '#09090b';
const LIGHT_REF_BG = '#d0d0d0';

interface HueBucket {
  weight: number;
  r: number;
  g: number;
  b: number;
}

const paletteCache = new Map<string, string>();
const inFlightRequests = new Map<string, Promise<string | null>>();

function getCachedPalette(url: string): string | undefined {
  const hit = paletteCache.get(url);
  if (hit === undefined) return undefined;
  // Refresh insertion order for LRU eviction.
  paletteCache.delete(url);
  paletteCache.set(url, hit);
  return hit;
}

function setCachedPalette(url: string, hex: string): void {
  if (paletteCache.has(url)) {
    paletteCache.delete(url);
  } else if (paletteCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = paletteCache.keys().next().value;
    if (oldestKey !== undefined) {
      paletteCache.delete(oldestKey);
    }
  }
  paletteCache.set(url, hex);
}

function isAllowedImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) return true;
  const lower = trimmed.toLowerCase();
  return (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('blob:') ||
    lower.startsWith('data:image/')
  );
}

function pickDominantHexFromPixels(data: Uint8ClampedArray): string | null {
  const buckets: HueBucket[] = Array.from({ length: HUE_BUCKETS }, () => ({
    weight: 0,
    r: 0,
    g: 0,
    b: 0,
  }));

  let bestBucketIdx = -1;
  let bestWeight = 0;

  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha < 180) continue;

    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    const lightness = (max + min) * 0.5;

    // Skip near-black, near-white, and desaturated gray pixels.
    if (lightness < 0.08 || lightness > 0.94 || delta < 0.06) continue;

    const denom = 1 - Math.abs(2 * lightness - 1);
    const saturation = denom > 1e-6 ? delta / denom : 0;
    if (saturation < 0.18) continue;

    let hue = 0;
    if (max === r) {
      hue = ((g - b) / delta + (g < b ? 6 : 0)) * 60;
    } else if (max === g) {
      hue = ((b - r) / delta + 2) * 60;
    } else {
      hue = ((r - g) / delta + 4) * 60;
    }

    const bucketIdx = Math.floor(((hue % 360) + 360) % 360 / (360 / HUE_BUCKETS)) % HUE_BUCKETS;
    const midtoneBoost = 1 - Math.abs(2 * lightness - 1);
    const weight = saturation * saturation * (0.25 + 0.75 * midtoneBoost);

    const bucket = buckets[bucketIdx];
    bucket.weight += weight;
    bucket.r += data[i] * weight;
    bucket.g += data[i + 1] * weight;
    bucket.b += data[i + 2] * weight;

    if (bucket.weight > bestWeight) {
      bestWeight = bucket.weight;
      bestBucketIdx = bucketIdx;
    }
  }

  if (bestBucketIdx < 0 || bestWeight <= 0) {
    return null;
  }

  const best = buckets[bestBucketIdx];
  return rgbToHex(best.r / best.weight, best.g / best.weight, best.b / best.weight);
}

function loadDominantHex(url: string): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      img.onload = null;
      img.onerror = null;
      resolve(value);
    };

    const timeoutId = window.setTimeout(() => finish(null), LOAD_TIMEOUT_MS);

    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = SAMPLE_SIZE;
        canvas.height = SAMPLE_SIZE;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        const imageData = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        const dominant = pickDominantHexFromPixels(imageData.data);
        finish(dominant);
      } catch {
        // Canvas tainting on cross-origin images without CORS headers resolves cleanly to null.
        finish(null);
      }
    };

    img.onerror = () => finish(null);
    img.src = url;
  });
}

/**
 * Extracts a dominant saturated non-gray `#rrggbb` accent color from an artwork URL
 * using an offscreen 32x32 canvas with anonymous CORS. Returns `null` on failure or
 * monochrome artwork, and caches up to 32 successful extractions (LRU).
 */
export async function extractDominantHexFromUrl(url: string): Promise<string | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof window === 'undefined') {
    return null;
  }

  const trimmed = url.trim();
  if (!isAllowedImageUrl(trimmed)) {
    return null;
  }

  const cached = getCachedPalette(trimmed);
  if (cached !== undefined) {
    return cached;
  }

  const existing = inFlightRequests.get(trimmed);
  if (existing) {
    return existing;
  }

  const pending = loadDominantHex(trimmed)
    .then((hex) => {
      if (hex) {
        setCachedPalette(trimmed, hex);
      }
      return hex;
    })
    .finally(() => {
      inFlightRequests.delete(trimmed);
    });

  inFlightRequests.set(trimmed, pending);
  return pending;
}

/**
 * Adjusts an extracted hex color in OKLCH space so it remains vivid and meets
 * WCAG contrast (>= 4.5:1) against the active theme's base surface.
 */
export function ensureAccessibleAccent(hex: string, mode: 'dark' | 'light'): string {
  const normalized = normalizeHex(hex) ?? '#bcff1f';
  const { L, C, H } = hexToOklch(normalized);
  const clampedC = C > 0.02 ? Math.min(Math.max(C, 0.1), 0.24) : C;
  const targetL =
    mode === 'dark' ? Math.max(0.68, Math.min(0.88, L)) : Math.max(0.28, Math.min(0.52, L));
  const tuned = oklchToHex(targetL, clampedC, H);
  const bgRef = mode === 'dark' ? DARK_REF_BG : LIGHT_REF_BG;
  return ensureMinContrast(tuned, bgRef, 4.5, mode);
}
