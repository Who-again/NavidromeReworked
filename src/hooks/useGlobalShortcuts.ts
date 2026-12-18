import { useEffect } from 'react';
import { usePlayerStore } from '@/stores/playerStore';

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

const TOGGLE_KEYS = new Set(['m', 'M', 's', 'S', 'r', 'R', 'q', 'Q', 'l', 'L', 'f', 'F', 'p', 'P']);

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
  if (e.metaKey || e.ctrlKey || e.altKey) return true;

  if (e.key === '?') {
    if (e.repeat) return true;
    return hasTextOrOverlayBlock(e.target, true);
  }

  if (isEditableTarget(e.target)) return true;

  const el = (e.target && typeof e.target === 'object' ? e.target : null) as TargetLike | null;

  if (e.code === 'Space') {
    if (e.repeat) return true;
    if (el) {
      const tag = el.tagName?.toUpperCase();
      if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return true;
      const role = typeof el.getAttribute === 'function' ? el.getAttribute('role') : null;
      if (role && INTERACTIVE_SPACE_ROLES.has(role)) return true;
      if (typeof el.closest === 'function' && el.closest(INTERACTIVE_SPACE_SELECTOR)) return true;
    }
    return false;
  }

  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    if (el && typeof el.closest === 'function' && el.closest(ARROW_NAV_SELECTOR)) {
      return true;
    }
    return false;
  }

  if (TOGGLE_KEYS.has(e.key) && e.repeat) {
    return true;
  }

  return false;
}

export function useGlobalShortcuts({ onToggleShortcuts }: { onToggleShortcuts: () => void }) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (shouldIgnoreShortcut(e)) return;

      if (e.key === '?') {
        e.preventDefault();
        onToggleShortcuts();
        return;
      }

      const store = usePlayerStore.getState();

      if (e.code === 'Space') {
        e.preventDefault();
        if (store.currentTrack || store.radioStation) {
          store.togglePlay();
          store.bumpPlayerPeek();
        }
        return;
      }

      switch (e.key) {
        case 'ArrowLeft':
          if (!store.currentTrack || store.radioStation) return;
          e.preventDefault();
          if (e.shiftKey) {
            store.previous();
          } else {
            store.seek(Math.max(0, store.currentTime - 5));
            store.bumpPlayerPeek();
          }
          break;
        case 'ArrowRight':
          if (!store.currentTrack || store.radioStation) return;
          e.preventDefault();
          if (e.shiftKey) {
            store.next();
          } else {
            store.seek(Math.min(store.duration || store.currentTime + 5, store.currentTime + 5));
            store.bumpPlayerPeek();
          }
          break;
        case 'ArrowUp':
          e.preventDefault();
          store.setVolume(Math.min(1, store.volume + 0.05));
          store.bumpPlayerPeek();
          break;
        case 'ArrowDown':
          e.preventDefault();
          store.setVolume(Math.max(0, store.volume - 0.05));
          store.bumpPlayerPeek();
          break;
        case 'm':
        case 'M':
          e.preventDefault();
          store.toggleMute();
          store.bumpPlayerPeek();
          break;
        case 's':
        case 'S':
          e.preventDefault();
          store.toggleShuffle();
          store.bumpPlayerPeek();
          break;
        case 'r':
        case 'R':
          e.preventDefault();
          store.cycleRepeat();
          store.bumpPlayerPeek();
          break;
        case 'q':
        case 'Q':
          e.preventDefault();
          store.toggleRightPanelTab('queue');
          break;
        case 'l':
        case 'L':
          e.preventDefault();
          store.toggleRightPanelTab('lyrics');
          break;
        case 'f':
        case 'F':
          if (!store.currentTrack) return;
          e.preventDefault();
          store.setFullscreenOpen(!store.fullscreenOpen);
          break;
        case 'p':
        case 'P':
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
