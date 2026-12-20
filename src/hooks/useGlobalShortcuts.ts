import { useEffect } from 'react';
import { usePlayerStore } from '@/stores/playerStore';
import {
  DEFAULT_SHORTCUTS,
  useSettingsStore,
  type ShortcutActionId,
} from '@/stores/settingsStore';

export type ShortcutGroupTitle = 'Playback' | 'Audio & Queue' | 'Navigation & Dock';

export interface ShortcutMeta {
  id: ShortcutActionId;
  label: string;
  group: ShortcutGroupTitle;
  continuous?: boolean;
}

export const SHORTCUT_GROUP_ORDER: readonly ShortcutGroupTitle[] = [
  'Playback',
  'Audio & Queue',
  'Navigation & Dock',
];

export const SHORTCUT_META: readonly ShortcutMeta[] = [
  { id: 'playPause', label: 'Play / Pause', group: 'Playback' },
  { id: 'seekBack', label: 'Seek -5s', group: 'Playback', continuous: true },
  { id: 'seekForward', label: 'Seek +5s', group: 'Playback', continuous: true },
  { id: 'prevTrack', label: 'Previous track', group: 'Playback' },
  { id: 'nextTrack', label: 'Next track', group: 'Playback' },
  { id: 'volUp', label: 'Volume +5%', group: 'Playback', continuous: true },
  { id: 'volDown', label: 'Volume -5%', group: 'Playback', continuous: true },
  { id: 'toggleMute', label: 'Mute / Unmute', group: 'Playback' },
  { id: 'toggleShuffle', label: 'Toggle Shuffle', group: 'Audio & Queue' },
  { id: 'cycleRepeat', label: 'Cycle Repeat (Off / All / One)', group: 'Audio & Queue' },
  { id: 'toggleQueue', label: 'Toggle Queue drawer', group: 'Audio & Queue' },
  { id: 'toggleLyrics', label: 'Toggle Synced Lyrics drawer', group: 'Audio & Queue' },
  { id: 'toggleFullscreen', label: 'Toggle Fullscreen Player', group: 'Navigation & Dock' },
  { id: 'togglePinPlayer', label: 'Pin / Auto-Hide Floating Player', group: 'Navigation & Dock' },
  { id: 'showShortcuts', label: 'Show / Hide shortcuts sheet', group: 'Navigation & Dock' },
];

export const RESERVED_SYSTEM_SHORTCUTS: ReadonlyArray<{ combo: string; label: string }> = [
  { combo: 'Ctrl+k', label: 'Command Palette search' },
  { combo: 'Meta+k', label: 'Command Palette search' },
  { combo: 'Ctrl+b', label: 'Collapse / Expand Sidebar' },
  { combo: 'Meta+b', label: 'Collapse / Expand Sidebar' },
];

const CONTINUOUS_ACTIONS = new Set<ShortcutActionId>(
  SHORTCUT_META.filter((m) => m.continuous).map((m) => m.id),
);

const ACTION_ORDER: readonly ShortcutActionId[] = SHORTCUT_META.map((m) => m.id);

type TargetLike = {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
  getAttribute?: (name: string) => string | null;
};

const INTERACTIVE_SPACE_ROLES = new Set([
  'button',
  'switch',
  'checkbox',
  'tab',
  'menuitem',
  'option',
  'radio',
]);

const INTERACTIVE_SPACE_SELECTOR =
  'button, a, summary, [role="button"], [role="switch"], [role="checkbox"], [role="tab"], [role="menuitem"], [role="option"], [role="radio"]';

const ARROW_NAV_SELECTOR =
  '[role="tablist"], [role="tab"], [role="menu"], [role="menuitem"], [role="listbox"], [role="option"], [role="radiogroup"], [role="radio"]';

const ARROW_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

const MODIFIER_ONLY_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'CapsLock',
  'NumLock',
  'ScrollLock',
]);

const SPECIAL_KEY_NAMES = new Set([
  'Enter',
  'Tab',
  'Backspace',
  'Delete',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Insert',
]);

const KEY_DISPLAY_MAP: Record<string, string> = {
  space: 'Space',
  arrowleft: '←',
  arrowright: '→',
  arrowup: '↑',
  arrowdown: '↓',
  enter: 'Enter',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Del',
  home: 'Home',
  end: 'End',
  pageup: 'PgUp',
  pagedown: 'PgDn',
  insert: 'Ins',
};

export interface ParsedShortcut {
  ctrl: boolean;
  alt: boolean;
  meta: boolean;
  shift: boolean;
  key: string;
}

function isNonLetterPrintable(key: string): boolean {
  return key.length === 1 && !/[a-z]/i.test(key) && key !== ' ';
}

export function parseShortcut(binding: string): ParsedShortcut {
  if (binding === ' ') {
    return { ctrl: false, alt: false, meta: false, shift: false, key: 'space' };
  }
  const trimmed = binding.trim();
  if (!trimmed) {
    return { ctrl: false, alt: false, meta: false, shift: false, key: '' };
  }

  const parts: string[] = [];
  let buf = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '+' && buf.length > 0) {
      parts.push(buf);
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (buf.length > 0) parts.push(buf);

  let ctrl = false;
  let alt = false;
  let meta = false;
  let shift = false;
  let rawKey = '';

  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i].trim();
    const lower = part.toLowerCase();
    const isLast = i === parts.length - 1;
    if (!isLast && (lower === 'ctrl' || lower === 'control')) {
      ctrl = true;
    } else if (!isLast && lower === 'alt') {
      alt = true;
    } else if (!isLast && (lower === 'meta' || lower === 'cmd' || lower === 'command')) {
      meta = true;
    } else if (!isLast && lower === 'shift') {
      shift = true;
    } else {
      rawKey = part;
    }
  }

  const key = rawKey === ' ' || rawKey.toLowerCase() === 'space' ? 'space' : rawKey.toLowerCase();
  if (isNonLetterPrintable(key) && shift) {
    shift = false;
  }

  return { ctrl, alt, meta, shift, key };
}

export function canonicalShortcutKey(binding: string): string {
  const parsed = parseShortcut(binding);
  if (!parsed.key) return '';
  const mods: string[] = [];
  if (parsed.ctrl) mods.push('ctrl');
  if (parsed.alt) mods.push('alt');
  if (parsed.meta) mods.push('meta');
  if (parsed.shift && !isNonLetterPrintable(parsed.key)) mods.push('shift');
  mods.push(parsed.key);
  return mods.join('+');
}

export function formatShortcutKeys(binding: string): string[] {
  const parsed = parseShortcut(binding);
  if (!parsed.key) return [];
  const keys: string[] = [];
  if (parsed.ctrl) keys.push('Ctrl');
  if (parsed.alt) keys.push('Alt');
  if (parsed.meta) keys.push('⌘');
  if (parsed.shift) keys.push('Shift');

  const mapped = KEY_DISPLAY_MAP[parsed.key];
  if (mapped) {
    keys.push(mapped);
  } else if (parsed.key.length === 1) {
    keys.push(parsed.key.toUpperCase());
  } else if (/^f\d{1,2}$/i.test(parsed.key)) {
    keys.push(parsed.key.toUpperCase());
  } else {
    keys.push(parsed.key.charAt(0).toUpperCase() + parsed.key.slice(1));
  }
  return keys;
}

export function eventToShortcutCombo(e: KeyboardEvent): string | null {
  if (!e.key || MODIFIER_ONLY_KEYS.has(e.key)) return null;

  let baseKey: string;
  if (e.code === 'Space' || e.key === ' ') {
    baseKey = 'Space';
  } else if (e.key.startsWith('Arrow') || SPECIAL_KEY_NAMES.has(e.key) || /^F\d{1,2}$/.test(e.key)) {
    baseKey = e.key;
  } else if (e.key.length === 1) {
    baseKey = /[a-zA-Z]/.test(e.key) ? e.key.toLowerCase() : e.key;
  } else {
    baseKey = e.key;
  }

  const mods: string[] = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.metaKey) mods.push('Meta');
  if (e.shiftKey && !isNonLetterPrintable(baseKey)) {
    mods.push('Shift');
  }

  mods.push(baseKey);
  const combo = mods.join('+');
  return combo.length <= 40 ? combo : null;
}

export function matchesShortcut(e: KeyboardEvent, binding: string): boolean {
  const parsed = parseShortcut(binding);
  if (!parsed.key) return false;

  const eventCtrl = Boolean(e.ctrlKey);
  const eventAlt = Boolean(e.altKey);
  const eventMeta = Boolean(e.metaKey);
  const eventShift = Boolean(e.shiftKey);

  if (parsed.ctrl !== eventCtrl || parsed.alt !== eventAlt || parsed.meta !== eventMeta) {
    return false;
  }

  const rawKey = e.key ?? '';
  const eventKey = e.code === 'Space' || rawKey === ' ' ? 'space' : rawKey.toLowerCase();
  if (parsed.key !== eventKey) return false;

  if (isNonLetterPrintable(parsed.key) && !parsed.shift) {
    return true;
  }
  return parsed.shift === eventShift;
}

export function resolveActiveShortcuts(): Record<ShortcutActionId, string> {
  const custom = useSettingsStore.getState().customShortcuts;
  const resolved: Record<ShortcutActionId, string> = { ...DEFAULT_SHORTCUTS };
  if (custom && typeof custom === 'object') {
    for (const action of ACTION_ORDER) {
      const value = custom[action];
      if (typeof value === 'string' && value.trim()) {
        resolved[action] = value.trim();
      }
    }
  }
  return resolved;
}

function findMatchingShortcutAction(
  e: KeyboardEvent,
  shortcuts: Record<ShortcutActionId, string>,
): ShortcutActionId | null {
  for (const action of ACTION_ORDER) {
    if (matchesShortcut(e, shortcuts[action])) {
      return action;
    }
  }
  return null;
}

function hasTextOrOverlayBlock(target: EventTarget | null, allowShortcutsDialog: boolean): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as TargetLike;

  const tag = el.tagName?.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  if (typeof el.getAttribute === 'function' && el.getAttribute('role') === 'slider') return true;
  if (typeof el.closest === 'function') {
    if (
      el.closest('[contenteditable="true"]') ||
      el.closest('[cmdk-root]') ||
      el.closest('[role="alertdialog"]')
    ) {
      return true;
    }
    const dialog = el.closest('[role="dialog"]');
    if (dialog) {
      const fullscreenDialog = el.closest('[data-fullscreen-player="true"]');
      if (fullscreenDialog && dialog === fullscreenDialog) {
        const hasOtherOverlay =
          typeof document !== 'undefined' &&
          Boolean(
            document.querySelector(
              '[role="dialog"]:not([data-fullscreen-player="true"]), [role="alertdialog"]',
            ),
          );
        if (hasOtherOverlay) return true;
      } else {
        if (!allowShortcutsDialog) return true;
        const shortcutsDialog = el.closest('[data-shortcuts-dialog="true"]');
        if (!shortcutsDialog) return true;
        // Block if another dialog is nested inside ShortcutsDialog
        if (
          dialog !== shortcutsDialog &&
          typeof (shortcutsDialog as { contains?: (other: unknown) => boolean }).contains === 'function' &&
          (shortcutsDialog as { contains: (other: unknown) => boolean }).contains(dialog)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  return hasTextOrOverlayBlock(target, false);
}

export function shouldIgnoreShortcut(e: KeyboardEvent): boolean {
  const shortcuts = resolveActiveShortcuts();
  const matchedAction = findMatchingShortcutAction(e, shortcuts);

  if (e.metaKey || e.ctrlKey || e.altKey) {
    if (!matchedAction) return true;
  }

  if (matchedAction === 'showShortcuts') {
    if (e.repeat) return true;
    return hasTextOrOverlayBlock(e.target, true);
  }

  if (isEditableTarget(e.target)) return true;

  const el = (e.target && typeof e.target === 'object' ? e.target : null) as TargetLike | null;
  const isSpace = e.code === 'Space' || e.key === ' ';

  if (isSpace && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if (el) {
      const tag = el.tagName?.toUpperCase();
      if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return true;
      const role = typeof el.getAttribute === 'function' ? el.getAttribute('role') : null;
      if (role && INTERACTIVE_SPACE_ROLES.has(role)) return true;
      if (typeof el.closest === 'function' && el.closest(INTERACTIVE_SPACE_SELECTOR)) return true;
    }
    if (e.repeat && (!matchedAction || !CONTINUOUS_ACTIONS.has(matchedAction))) {
      return true;
    }
    return false;
  }

  if (ARROW_KEYS.has(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if (el && typeof el.closest === 'function' && el.closest(ARROW_NAV_SELECTOR)) {
      return true;
    }
  }

  if (e.repeat && matchedAction && !CONTINUOUS_ACTIONS.has(matchedAction)) {
    return true;
  }

  return false;
}

export function useGlobalShortcuts({ onToggleShortcuts }: { onToggleShortcuts: () => void }) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (shouldIgnoreShortcut(e)) return;

      const shortcuts = resolveActiveShortcuts();
      const action = findMatchingShortcutAction(e, shortcuts);
      if (!action) return;

      const store = usePlayerStore.getState();

      switch (action) {
        case 'showShortcuts':
          e.preventDefault();
          onToggleShortcuts();
          break;
        case 'playPause':
          e.preventDefault();
          if (store.currentTrack || store.radioStation) {
            store.togglePlay();
            store.bumpPlayerPeek();
          }
          break;
        case 'seekBack':
          if (!store.currentTrack || store.radioStation) return;
          e.preventDefault();
          store.seek(Math.max(0, store.currentTime - 5));
          store.bumpPlayerPeek();
          break;
        case 'seekForward':
          if (!store.currentTrack || store.radioStation) return;
          e.preventDefault();
          store.seek(Math.min(store.duration || store.currentTime + 5, store.currentTime + 5));
          store.bumpPlayerPeek();
          break;
        case 'prevTrack':
          if (!store.currentTrack || store.radioStation) return;
          e.preventDefault();
          store.previous();
          break;
        case 'nextTrack':
          if (!store.currentTrack || store.radioStation) return;
          e.preventDefault();
          store.next();
          break;
        case 'volUp':
          e.preventDefault();
          store.setVolume(Math.min(1, store.volume + 0.05));
          store.bumpPlayerPeek();
          break;
        case 'volDown':
          e.preventDefault();
          store.setVolume(Math.max(0, store.volume - 0.05));
          store.bumpPlayerPeek();
          break;
        case 'toggleMute':
          e.preventDefault();
          store.toggleMute();
          store.bumpPlayerPeek();
          break;
        case 'toggleShuffle':
          e.preventDefault();
          store.toggleShuffle();
          store.bumpPlayerPeek();
          break;
        case 'cycleRepeat':
          e.preventDefault();
          store.cycleRepeat();
          store.bumpPlayerPeek();
          break;
        case 'toggleQueue':
          e.preventDefault();
          store.toggleRightPanelTab('queue');
          break;
        case 'toggleLyrics':
          e.preventDefault();
          store.toggleRightPanelTab('lyrics');
          break;
        case 'toggleFullscreen':
          if (!store.currentTrack) return;
          e.preventDefault();
          store.setFullscreenOpen(!store.fullscreenOpen);
          break;
        case 'togglePinPlayer':
          e.preventDefault();
          store.togglePlayerPinned();
          store.bumpPlayerPeek();
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onToggleShortcuts]);
}
