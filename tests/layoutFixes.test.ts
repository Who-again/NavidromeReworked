// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Mock audio playerEngine so store actions don't touch real HTMLAudioElement/WebAudio
vi.mock('@/lib/audio/playerEngine', () => ({
  STREAM_QUALITY_PRESETS: [
    { id: 'raw', label: 'Original (Lossless / Raw)', shortLabel: 'RAW' },
    { id: 'opus-192', label: 'Opus 192 kbps', shortLabel: '192k' },
  ],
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

const mockNavigate = vi.fn();
let mockSearchResults: {
  song?: Array<{
    id: string;
    title: string;
    artist?: string;
    displayArtist?: string;
    album?: string;
    duration?: number;
  }>;
  album?: Array<{ id: string; name: string; artist?: string }>;
  artist?: Array<{ id: string; name: string }>;
} | undefined = undefined;

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to: _to, params: _params, ...rest }: Record<string, unknown>) =>
    React.createElement('a', rest, children as React.ReactNode),
  Outlet: () => React.createElement('div', { 'data-testid': 'outlet' }),
  useNavigate: () => mockNavigate,
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => string }) =>
    select({ location: { pathname: '/' } }),
}));

vi.mock('@/lib/subsonic/queries', () => ({
  useCreatePlaylistMutation: () => ({ mutateAsync: vi.fn().mockResolvedValue({}), isPending: false }),
  useLyricsQuery: () => ({ data: undefined, isLoading: false }),
  useSetRatingMutation: () => ({ mutate: vi.fn() }),
  useToggleStarMutation: () => ({ mutate: vi.fn() }),
  useSearchQuery: () => ({ data: mockSearchResults }),
  useStartScanMutation: () => ({ mutate: vi.fn() }),
  useScanStatusQuery: () => ({ data: undefined }),
}));

vi.mock('@/hooks/useGlobalShortcuts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useGlobalShortcuts')>();
  return {
    ...actual,
    useGlobalShortcuts: vi.fn(),
  };
});

vi.mock('@/components/layout/Sidebar', () => ({
  Sidebar: () => React.createElement('aside', { 'data-testid': 'mock-sidebar' }),
}));

vi.mock('@/components/layout/TopBar', () => ({
  TopBar: () => React.createElement('header', { 'data-testid': 'mock-topbar' }),
}));

vi.mock('@/components/layout/ShortcutsDialog', () => ({
  ShortcutsDialog: () => null,
}));

let soundwaveRenderCount = 0;

vi.mock('@/components/layout/SoundwaveCanvas', () => ({
  SoundwaveCanvas: () => {
    soundwaveRenderCount += 1;
    return React.createElement('canvas', { 'data-testid': 'mock-soundwave' });
  },
}));

vi.mock('@/components/shared/Artwork', () => ({
  Artwork: ({ alt }: { alt: string }) => React.createElement('div', { 'data-testid': 'artwork', 'aria-label': alt }),
}));

import { usePlayerStore } from '@/stores/playerStore';
import { AppShell } from '@/components/layout/AppShell';
import { RightDrawer } from '@/components/layout/RightDrawer';
import { PlayerBar } from '@/components/layout/PlayerBar';
import { CommandPalette } from '@/components/layout/CommandPalette';
import { FullscreenPlayer } from '@/components/layout/FullscreenPlayer';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { SubsonicSong } from '@/lib/subsonic/types';

function makeSong(id: string, title = `Track ${id}`, overrides: Partial<SubsonicSong> = {}): SubsonicSong {
  return {
    id,
    title,
    artist: 'Artist A',
    album: 'Album A',
    duration: 180,
    ...overrides,
  };
}

function setupDomPolyfills(width = 1440) {
  Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: width });
  window.matchMedia = vi.fn().mockImplementation((query: string) => {
    const minMatch = query.match(/min-width:\s*(\d+)px/);
    const maxMatch = query.match(/max-width:\s*(\d+)px/);
    let matches = true;
    if (minMatch) matches = window.innerWidth >= Number(minMatch[1]);
    if (maxMatch) matches = window.innerWidth <= Number(maxMatch[1]);
    return {
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    };
  });

  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = vi.fn(() => false);
  }
  if (!Element.prototype.setPointerCapture) {
    Element.prototype.setPointerCapture = vi.fn();
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = vi.fn();
  }
}

describe('Layout & Player UI invariants (Task 14)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;

  const wrap = (node: React.ReactNode) =>
    React.createElement(QueryClientProvider, { client: queryClient }, node);

  beforeEach(() => {
    setupDomPolyfills(1440);
    localStorage.clear();
    mockSearchResults = undefined;
    mockNavigate.mockReset();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    usePlayerStore.setState({
      queue: [],
      originalQueue: [],
      currentIndex: -1,
      currentTrack: null,
      radioStation: null,
      isPlaying: false,
      isBuffering: false,
      currentTime: 0,
      duration: 0,
      volume: 0.85,
      muted: false,
      shuffle: false,
      repeat: 'off',
      rightPanelTab: 'queue',
      fullscreenOpen: false,
      playerPinned: false,
      playerPeekNonce: 0,
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    queryClient.clear();
    container.remove();
    vi.useRealTimers();
  });

  it('AppShell blurs focused descendant BEFORE setting aria-hidden/inert on right-sidebar-panel and avoids nested <main>', async () => {
    await act(async () => {
      root.render(wrap(React.createElement(AppShell)));
    });

    const inset = container.querySelector('[data-slot="sidebar-inset"]');
    expect(inset).not.toBeNull();
    expect(inset?.tagName.toLowerCase()).toBe('main');
    expect(inset?.querySelector('main')).toBeNull();

    const panel = container.querySelector('[data-testid="right-sidebar-panel"]') as HTMLDivElement | null;
    expect(panel).not.toBeNull();

    const closeBtn = panel?.querySelector('button[aria-label="Close drawer"]') as HTMLButtonElement | null;
    expect(closeBtn).not.toBeNull();
    closeBtn!.focus();
    expect(document.activeElement).toBe(closeBtn);

    const events: string[] = [];
    const origBlur = closeBtn!.blur.bind(closeBtn);
    vi.spyOn(closeBtn!, 'blur').mockImplementation(() => {
      events.push(`blur:aria=${panel!.getAttribute('aria-hidden')}:inert=${String(panel!.inert ?? panel!.hasAttribute('inert'))}`);
      origBlur();
    });
    const origSetAttr = panel!.setAttribute.bind(panel);
    vi.spyOn(panel!, 'setAttribute').mockImplementation((name: string, val: string) => {
      if (name === 'aria-hidden' && val === 'true') {
        events.push(`setAttribute:aria-hidden=${val}:activeIsClose=${document.activeElement === closeBtn}`);
      }
      origSetAttr(name, val);
    });

    await act(async () => {
      usePlayerStore.getState().setRightPanelTab(null);
    });

    expect(panel!.getAttribute('aria-hidden')).toBe('true');
    expect(panel!.inert || panel!.hasAttribute('inert')).toBe(true);
    expect(document.activeElement).not.toBe(closeBtn);
    expect(events[0]).toBe('blur:aria=null:inert=false');
    expect(events.some((e) => e.startsWith('setAttribute:aria-hidden=true:activeIsClose=false'))).toBe(true);
  });

  it('RightDrawer clicking a queue item calls jumpToQueueIndex (preserving originalQueue while shuffled) and keeps Move/Remove buttons visible in DOM', async () => {
    const s1 = makeSong('s1', 'One');
    const s2 = makeSong('s2', 'Two');
    const s3 = makeSong('s3', 'Three');
    usePlayerStore.setState({
      shuffle: true,
      originalQueue: [s1, s2, s3],
      queue: [s3, s1, s2],
      currentIndex: 0,
      currentTrack: s3,
      rightPanelTab: 'queue',
    });

    await act(async () => {
      root.render(React.createElement(RightDrawer));
    });

    // Move Up / Move Down / Remove buttons are present and not CSS `hidden`
    const moveUpBtns = container.querySelectorAll('button[aria-label="Move up"]');
    expect(moveUpBtns.length).toBe(3);
    const actionContainer = moveUpBtns[0].parentElement!;
    expect(actionContainer.className).not.toContain('hidden group-hover:flex');

    // Click second item in shuffled queue (s1 at index 1)
    const trackButtons = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('One'),
    );
    expect(trackButtons.length).toBe(1);

    await act(async () => {
      trackButtons[0].click();
    });

    const state = usePlayerStore.getState();
    expect(state.currentTrack?.id).toBe('s1');
    expect(state.currentIndex).toBe(1);
    expect(state.originalQueue.map((s) => s.id)).toEqual(['s1', 's2', 's3']);
    expect(state.queue.map((s) => s.id)).toEqual(['s3', 's1', 's2']);
  });

  it('PlayerBar restores non-zero volume when clicking Mute at volume=0 && !muted, arms auto-hide timer on revealNow, and sets inert+aria-hidden on hidden footer', async () => {
    vi.useFakeTimers();
    usePlayerStore.setState({ volume: 0, muted: false, playerPinned: false });

    await act(async () => {
      root.render(
        wrap(React.createElement(TooltipProvider, null, React.createElement(PlayerBar))),
      );
    });

    const muteBtn = container.querySelector('button[aria-label="Toggle mute"]') as HTMLButtonElement | null;
    expect(muteBtn).not.toBeNull();

    await act(async () => {
      muteBtn!.click();
    });

    expect(usePlayerStore.getState().volume).toBeGreaterThan(0);
    expect(usePlayerStore.getState().muted).toBe(false);

    const footer = container.querySelector('footer[data-testid="floating-player"]') as HTMLElement | null;
    expect(footer).not.toBeNull();
    const showPill = container.querySelector('button[aria-label="Show media player"]') as HTMLButtonElement | null;
    expect(showPill).not.toBeNull();
    expect(showPill!.tabIndex).toBe(-1);
    expect(showPill!.getAttribute('aria-hidden')).toBe('true');

    // Focus a control inside footer before auto-hide to verify blur-before-inert
    muteBtn!.focus();
    expect(document.activeElement).toBe(muteBtn);

    // Let initial auto-hide timer elapse so player hides
    await act(async () => {
      vi.advanceTimersByTime(4500);
    });

    expect(footer!.getAttribute('data-visible')).toBe('false');
    expect(footer!.getAttribute('aria-hidden')).toBe('true');
    expect(footer!.inert || footer!.hasAttribute('inert')).toBe(true);
    expect(document.activeElement).not.toBe(muteBtn);
    expect(showPill!.tabIndex).toBe(0);
    expect(showPill!.getAttribute('aria-hidden')).toBe('false');

    // Click "Show media player" pill -> reveals and re-arms 4s auto-hide timer
    await act(async () => {
      showPill!.click();
    });
    expect(footer!.getAttribute('data-visible')).toBe('true');
    expect(showPill!.tabIndex).toBe(-1);
    expect(showPill!.getAttribute('aria-hidden')).toBe('true');

    await act(async () => {
      vi.advanceTimersByTime(4500);
    });
    expect(footer!.getAttribute('data-visible')).toBe('false');
  });

  it('CommandPalette keeps server results with shouldFilter={false}, gives unique values per song.id, resets query on close, and blocks fullscreen when currentTrack is null', async () => {
    mockSearchResults = {
      song: [
        makeSong('101', 'Same Title', { artist: 'Same Artist', album: 'Different Album' }),
        makeSong('102', 'Same Title', { artist: 'Same Artist', album: 'Different Album' }),
      ],
    };

    const onOpenChange = vi.fn();
    await act(async () => {
      root.render(wrap(React.createElement(CommandPalette, { open: true, onOpenChange })));
    });

    const input = document.body.querySelector('input[data-slot="command-input"]') as HTMLInputElement | null;
    expect(input).not.toBeNull();

    // Type query that wouldn't match 'Same Title' if client cmdk filtered it
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'zzznomatch');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const items = Array.from(document.body.querySelectorAll('[data-slot="command-item"]'));
    const songItems = items.filter((el) => el.textContent?.includes('Same Title'));
    expect(songItems.length).toBe(2);
    const values = songItems.map((el) => el.getAttribute('data-value'));
    expect(new Set(values).size).toBe(2);

    // Clear query so Quick Actions are visible, then trigger Open Fullscreen Player with currentTrack === null
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, '');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const fullscreenItem = Array.from(document.body.querySelectorAll('[data-slot="command-item"]')).find((el) =>
      el.textContent?.includes('Open Fullscreen Player'),
    ) as HTMLElement | undefined;
    expect(fullscreenItem).toBeDefined();

    await act(async () => {
      fullscreenItem!.click();
    });
    expect(usePlayerStore.getState().fullscreenOpen).toBe(false);

    // Set non-empty query, then close CommandPalette -> query resets on close
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'hello');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      root.render(wrap(React.createElement(CommandPalette, { open: false, onOpenChange })));
    });
    await act(async () => {
      root.render(wrap(React.createElement(CommandPalette, { open: true, onOpenChange })));
    });

    const reopenedInput = document.body.querySelector('input[data-slot="command-input"]') as HTMLInputElement | null;
    expect(reopenedInput?.value).toBe('');
  });

  it('FullscreenPlayer Escape does not close fullscreen when another [role="dialog"] is open above it, and Tab traps focus', async () => {
    const triggerBtn = document.createElement('button');
    triggerBtn.textContent = 'Open FS';
    document.body.appendChild(triggerBtn);
    triggerBtn.focus();

    const track = makeSong('t1', 'Ambient Drift');
    usePlayerStore.setState({ currentTrack: track, fullscreenOpen: true });

    const topDialog = document.createElement('div');
    topDialog.setAttribute('role', 'dialog');
    document.body.appendChild(topDialog);

    try {
      await act(async () => {
        root.render(wrap(React.createElement(FullscreenPlayer)));
      });

      const fsDialog = container.querySelector('[data-fullscreen-player="true"]') as HTMLElement | null;
      expect(fsDialog).not.toBeNull();
      expect(fsDialog?.getAttribute('role')).toBe('dialog');
      expect(fsDialog?.getAttribute('aria-modal')).toBe('true');

      // Escape ignored while another dialog is open above FullscreenPlayer
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(usePlayerStore.getState().fullscreenOpen).toBe(true);

      topDialog.remove();

      // Tab cycles focus from last focusable element back to first (exit button)
      const buttons = Array.from(fsDialog!.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
      expect(buttons.length).toBeGreaterThan(1);
      const firstBtn = buttons[0];
      const lastBtn = buttons[buttons.length - 1];
      lastBtn.focus();
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      });
      expect(document.activeElement).toBe(firstBtn);

      // Escape closes fullscreen when no dialog is above it and restores previous focus
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(usePlayerStore.getState().fullscreenOpen).toBe(false);
      expect(document.activeElement).toBe(triggerBtn);
    } finally {
      topDialog.remove();
      triggerBtn.remove();
    }
  });

  it('AppShell mounts only one RightDrawer and clears resize state on lostpointercapture and clamps keyboard width to viewportMax', async () => {
    // Force desktop-large for this test (1050px) so viewportMax for left resize is constrained: 1050 - 320 - 360 = 370 (< 380)
    setupDomPolyfills(1050);

    await act(async () => {
      root.render(wrap(React.createElement(AppShell)));
    });

    // Only one RightDrawer close button in DOM (no double-mount across desktop + mobile Sheet)
    expect(container.querySelectorAll('button[aria-label="Close drawer"]').length).toBe(1);

    const leftHandle = container.querySelector('[data-testid="left-resize-handle"]') as HTMLDivElement;
    expect(leftHandle).not.toBeNull();

    // Keyboard ArrowRight clamped to viewportMax (1050 - 320 - 360 = 370)
    for (let i = 0; i < 15; i++) {
      await act(async () => {
        leftHandle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      });
    }
    expect(Number(leftHandle.getAttribute('aria-valuenow'))).toBeLessThanOrEqual(370);

    // Start pointer drag then fire lostpointercapture -> select-none clears
    await act(async () => {
      const pointerDown = new MouseEvent('pointerdown', { button: 0, clientX: 250, bubbles: true });
      Object.assign(pointerDown, { pointerId: 1 });
      leftHandle.dispatchEvent(pointerDown);
    });
    expect(container.firstElementChild?.className).toContain('select-none');

    await act(async () => {
      const lostCapture = new Event('lostpointercapture', { bubbles: true });
      Object.assign(lostCapture, { pointerId: 1 });
      leftHandle.dispatchEvent(lostCapture);
    });
    expect(container.firstElementChild?.className).not.toContain('select-none');
  });

  it('PlayerBar isolates currentTime updates to PlayerScrubber without re-rendering PlayerBar', async () => {
    usePlayerStore.setState({
      currentTrack: makeSong('s-scrub', 'Scrub Track'),
      currentTime: 0,
      duration: 180,
      isPlaying: true,
    });
    soundwaveRenderCount = 0;

    await act(async () => {
      root.render(
        wrap(React.createElement(TooltipProvider, null, React.createElement(PlayerBar))),
      );
    });

    expect(soundwaveRenderCount).toBe(1);
    expect(container.textContent).toContain('0:00');
    expect(container.textContent).toContain('3:00');

    await act(async () => {
      usePlayerStore.setState({ currentTime: 42 });
    });

    expect(container.textContent).toContain('0:42');
    expect(soundwaveRenderCount).toBe(1);
  });
});
