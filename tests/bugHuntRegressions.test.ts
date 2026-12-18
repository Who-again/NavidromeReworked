// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shouldIgnoreShortcut } from '@/hooks/useGlobalShortcuts';
import { apiRequest, ApiError } from '@/lib/api/client';
import { copyTextToClipboard } from '@/lib/utils';
import { usePlayerStore } from '@/stores/playerStore';
import { ConfirmActionDialog } from '@/components/shared/ModulePrimitives';
import type { InternetRadioStation, SubsonicSong } from '@/lib/subsonic/types';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/lib/audio/playerEngine', () => ({
  STREAM_QUALITY_PRESETS: [{ id: 'raw', label: 'Raw', shortLabel: 'RAW' }],
  playerEngine: {
    playSong: vi.fn(),
    playRadio: vi.fn(),
    togglePlay: vi.fn(),
    pause: vi.fn(),
    stop: vi.fn(),
    seek: vi.fn(),
    setVolume: vi.fn(),
    setStreamQuality: vi.fn(),
    setReplayGain: vi.fn(),
    bindCallbacks: vi.fn(),
    getFrequencyData: vi.fn(() => false),
  },
}));

describe('Bug hunt regression tests', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    usePlayerStore.setState({
      queue: [],
      originalQueue: [],
      currentIndex: -1,
      currentTrack: null,
      radioStation: null,
      fullscreenOpen: false,
      isPlaying: false,
      volume: 0.8,
      muted: false,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root!.unmount();
      });
      root = null;
    }
    container.remove();
    vi.restoreAllMocks();
  });

  it('allows global playback shortcuts inside FullscreenPlayer but blocks them when another dialog is open', () => {
    const fs = document.createElement('div');
    fs.setAttribute('data-fullscreen-player', 'true');
    fs.setAttribute('role', 'dialog');
    const bg = document.createElement('div');
    fs.appendChild(bg);
    container.appendChild(fs);

    const makeKeyEvent = (key: string, target: EventTarget) =>
      ({ key, metaKey: false, ctrlKey: false, altKey: false, repeat: false, target }) as unknown as KeyboardEvent;

    expect(shouldIgnoreShortcut(makeKeyEvent('f', bg))).toBe(false);
    expect(shouldIgnoreShortcut(makeKeyEvent(' ', bg))).toBe(false);
    expect(shouldIgnoreShortcut(makeKeyEvent('ArrowRight', bg))).toBe(false);

    // Another modal dialog above FullscreenPlayer must still block shortcuts
    const otherDialog = document.createElement('div');
    otherDialog.setAttribute('role', 'dialog');
    container.appendChild(otherDialog);
    expect(shouldIgnoreShortcut(makeKeyEvent('f', bg))).toBe(true);
  });

  it('ConfirmActionDialog prevents Radix AlertDialog from synchronously closing before async onConfirm resolves', async () => {
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn();

    root = createRoot(container);
    await act(async () => {
      root!.render(
        React.createElement(ConfirmActionDialog, {
          open: true,
          onOpenChange,
          title: 'Delete item?',
          description: 'This cannot be undone.',
          confirmLabel: 'Delete Now',
          onConfirm,
        }),
      );
    });

    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Delete Now',
    ) as HTMLButtonElement | undefined;
    expect(confirmBtn).toBeDefined();

    await act(async () => {
      confirmBtn!.click();
    });

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('playerStore preserves live radio during removeFromQueue/playNext, resets fullscreenOpen, and restores volume on toggleMute', () => {
    const songs: SubsonicSong[] = [
      { id: 's1', title: 'Track 1', duration: 180 },
      { id: 's2', title: 'Track 2', duration: 200 },
    ];
    const station: InternetRadioStation = {
      id: 'r1',
      name: 'SomaFM',
      streamUrl: 'https://ice.example.com/stream',
    };

    usePlayerStore.getState().playTracks(songs, 0);
    usePlayerStore.getState().setFullscreenOpen(true);
    usePlayerStore.getState().playRadio(station);

    expect(usePlayerStore.getState().fullscreenOpen).toBe(false);
    expect(usePlayerStore.getState().currentIndex).toBe(-1);
    expect(usePlayerStore.getState().radioStation?.id).toBe('r1');

    // Removing a queued track while radio is playing must NOT resurrect currentTrack or stop radio
    usePlayerStore.getState().removeFromQueue(0);
    expect(usePlayerStore.getState().radioStation?.id).toBe('r1');
    expect(usePlayerStore.getState().currentTrack).toBeNull();
    expect(usePlayerStore.getState().queue.map((s) => s.id)).toEqual(['s2']);

    // playNext while radio is active prepends to queue without killing radio
    usePlayerStore.getState().playNext({ id: 's3', title: 'Track 3', duration: 150 });
    expect(usePlayerStore.getState().radioStation?.id).toBe('r1');
    expect(usePlayerStore.getState().queue.map((s) => s.id)).toEqual(['s3', 's2']);

    // clearQueue resets fullscreenOpen
    usePlayerStore.getState().setFullscreenOpen(true);
    usePlayerStore.getState().clearQueue();
    expect(usePlayerStore.getState().fullscreenOpen).toBe(false);

    // toggleMute at volume 0 restores non-zero volume
    usePlayerStore.getState().setVolume(0.7);
    usePlayerStore.getState().setVolume(0);
    expect(usePlayerStore.getState().muted).toBe(true);
    usePlayerStore.getState().toggleMute();
    expect(usePlayerStore.getState().muted).toBe(false);
    expect(usePlayerStore.getState().volume).toBe(0.7);
  });

  it('apiRequest throws ApiError on non-JSON 200 OK responses instead of silently returning {}', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('<!doctype html><html><body>SPA fallback</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
      ),
    );

    await expect(apiRequest('/api/auth/status', { auth: false })).rejects.toBeInstanceOf(ApiError);
  });

  it('copyTextToClipboard mounts fallback textarea inside active dialog so FocusScope does not steal focus', async () => {
    const origClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const copyBtn = document.createElement('button');
    copyBtn.textContent = 'Copy';
    dialog.appendChild(copyBtn);
    container.appendChild(dialog);
    copyBtn.focus();

    let textareaParent: Element | null = null;
    document.execCommand = vi.fn(() => {
      const ta = dialog.querySelector('textarea');
      textareaParent = ta?.parentElement ?? null;
      return true;
    });

    try {
      const ok = await copyTextToClipboard('https://music.example.com/share/abc');
      expect(ok).toBe(true);
      expect(textareaParent).toBe(dialog);
      expect(dialog.querySelector('textarea')).toBeNull();
      expect(document.activeElement).toBe(copyBtn);
    } finally {
      Object.defineProperty(navigator, 'clipboard', { value: origClipboard, configurable: true });
    }
  });
});
