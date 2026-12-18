import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDuration(seconds?: number): string {
  if (seconds === undefined || seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return '0:00';
  }
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function formatAudioSpecs(song: {
  suffix?: string;
  bitRate?: number;
  bitDepth?: number;
  samplingRate?: number;
}): string {
  const parts: string[] = [];
  if (song.suffix) parts.push(song.suffix.toUpperCase());
  if (song.bitDepth && song.samplingRate) {
    const khz = Number((song.samplingRate / 1000).toFixed(1));
    parts.push(`${song.bitDepth}-bit/${khz}kHz`);
  } else if (song.bitRate) {
    parts.push(`${song.bitRate}k`);
  }
  return parts.join(' · ') || 'AUDIO';
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeNumericCodePoint(raw: string, radix: 10 | 16): string {
  const code = Number.parseInt(raw, radix);
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
    return '';
  }
  return String.fromCodePoint(code);
}

export function stripHtmlToText(html: string): string {
  if (!html) return '';
  let out = html;
  let prev: string;

  // Iteratively strip dangerous blocks and nested obfuscated tags before general tag removal
  do {
    prev = out;
    out = out
      .replace(/<script\b[^>]*>(?:[\s\S]*?(?:<\/script\s*>|$))/gi, '')
      .replace(/<style\b[^>]*>(?:[\s\S]*?(?:<\/style\s*>|$))/gi, '')
      .replace(/<a\b[^>]*>[\s\S]*?<\/a\s*>/gi, ' ')
      .replace(/<([^<>]*)<[^<>]*>/g, '<$1');
  } while (out !== prev);

  do {
    prev = out;
    out = out.replace(/<[^>]*>/g, ' ');
  } while (out !== prev);

  out = out.replace(/<[^>]*$/g, ' ').replace(/[<>]/g, '');

  const decoded = out.replace(
    /&(amp|lt|gt|quot|apos|nbsp|#(\d+)|#x([0-9a-fA-F]+));/gi,
    (match, name: string, dec?: string, hex?: string) => {
      if (dec !== undefined) return decodeNumericCodePoint(dec, 10);
      if (hex !== undefined) return decodeNumericCodePoint(hex, 16);
      return NAMED_HTML_ENTITIES[name.toLowerCase()] ?? match;
    },
  );

  return decoded.replace(/\s+/g, ' ').trim();
}

export function safeExternalUrl(url?: string | null): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand on non-HTTPS LAN origins or restricted contexts
    }
  }

  if (typeof document === 'undefined' || !document.body) {
    return false;
  }

  const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const host = activeEl?.closest('[role="dialog"], [role="alertdialog"]') ?? document.body;

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  host.appendChild(textarea);

  try {
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return Boolean(document.execCommand('copy'));
  } catch {
    return false;
  } finally {
    textarea.remove();
    activeEl?.focus({ preventScroll: true });
  }
}
