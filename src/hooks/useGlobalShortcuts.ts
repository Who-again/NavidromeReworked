import { useEffect } from 'react';
import { usePlayerStore } from '@/stores/playerStore';

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
    getAttribute?: (name: string) => string | null;
  };

  const tag = el.tagName?.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  if (typeof el.getAttribute === 'function' && el.getAttribute('role') === 'slider') return true;
  if (typeof el.closest === 'function') {
    if (el.closest('[contenteditable="true"]') || el.closest('[cmdk-root]') || el.closest('[role="dialog"]')) {
      return true;
    }
  }
  return false;
}

export function useGlobalShortcuts({ onToggleShortcuts }: { onToggleShortcuts: () => void }) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === '?' && !isEditableTarget(e.target)) {
        e.preventDefault();
        onToggleShortcuts();
        return;
      }

      if (isEditableTarget(e.target)) return;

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
