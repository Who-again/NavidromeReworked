// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SubsonicArtist, SubsonicSong } from '@/lib/subsonic/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) =>
    React.createElement('a', props, children),
}));

const mockArtists: SubsonicArtist[] = Array.from({ length: 100 }, (_, i) => ({
  id: `ar-${i + 1}`,
  name: `Artist ${String(i + 1).padStart(3, '0')}`,
  albumCount: 2,
}));

vi.mock('@/lib/subsonic/queries', async () => {
  const actual = await vi.importActual<typeof import('@/lib/subsonic/queries')>(
    '@/lib/subsonic/queries',
  );
  return {
    ...actual,
    useArtistsQuery: () => ({ data: mockArtists, isLoading: false }),
    useCreatePlaylistMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useLyricsQuery: () => ({ data: null, isLoading: false }),
  };
});

import { RightDrawer } from '@/components/layout/RightDrawer';
import { ArtistsView } from '@/routes/ArtistsView';
import { parseSavedPresets } from '@/routes/ImporterView';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { playerEngine } from '@/lib/audio/playerEngine';
import type { SubsonicClient } from '@/lib/subsonic/client';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function mount(element: React.ReactElement): HTMLDivElement {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(element);
  });
  return container;
}

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount();
    });
    root = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
  usePlayerStore.setState({
    queue: [],
    originalQueue: [],
    currentIndex: -1,
    currentTrack: null,
    rightPanelTab: null,
  });
});

function makeSong(idx: number): SubsonicSong {
  return {
    id: `song-${idx}`,
    title: `Track ${idx}`,
    artist: `Artist ${idx}`,
    album: `Album ${idx}`,
    albumId: `alb-${idx}`,
    duration: 210,
  };
}

describe('Memory & Reliability regressions', () => {
  it('playerEngine uses metadata preload on preloader and clears preloader on playSong/setStreamQuality', () => {
    const internal = playerEngine as unknown as {
      activeEl: HTMLAudioElement;
      preloader: HTMLAudioElement;
    };

    expect(internal.preloader.preload).toBe('metadata');

    const mockClient = {
      getStreamUrl: (id: string) => `http://localhost:4533/rest/stream?id=${id}`,
    } as unknown as SubsonicClient;

    vi.spyOn(useAuthStore, 'getState').mockReturnValue({
      ...useAuthStore.getState(),
      getClient: () => mockClient,
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});

    internal.preloader.src = 'http://localhost:4533/rest/stream?id=stale-track';
    playerEngine.playSong(makeSong(1), false);
    expect(internal.preloader.getAttribute('src')).toBeNull();

    internal.preloader.src = 'http://localhost:4533/rest/stream?id=queued-next';
    playerEngine.setStreamQuality('mp3-192');
    expect(internal.preloader.getAttribute('src')).toBeNull();

    playerEngine.stop();
    vi.restoreAllMocks();
  });

  it('RightDrawer virtualizes large queues instead of mounting all rows', () => {
    const songs = Array.from({ length: 200 }, (_, i) => makeSong(i + 1));
    usePlayerStore.setState({
      queue: songs,
      originalQueue: songs,
      currentIndex: 0,
      currentTrack: songs[0],
      rightPanelTab: 'queue',
    });

    const qc = new QueryClient();
    const host = mount(
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(RightDrawer),
      ),
    );

    expect(host.textContent).toContain('200 tracks');
    const removeButtons = host.querySelectorAll('button[aria-label="Remove from queue"]');
    expect(removeButtons.length).toBeGreaterThan(0);
    expect(removeButtons.length).toBeLessThan(40);
  });

  it('ArtistsView paginates 100 artists at 60 and expands via Show More', () => {
    const host = mount(React.createElement(ArtistsView));

    expect(host.textContent).toContain('Artist 001');
    expect(host.textContent).toContain('Artist 060');
    expect(host.textContent).not.toContain('Artist 061');

    const showMore = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Show More'),
    );
    expect(showMore).toBeTruthy();

    act(() => {
      showMore!.click();
    });

    expect(host.textContent).toContain('Artist 061');
    expect(host.textContent).toContain('Artist 100');
  });

  it('parseSavedPresets defaults preferSourceMetadata to true for legacy presets and preserves false', () => {
    const legacy = parseSavedPresets(JSON.stringify({ audioFormat: 'mp3', embedMetadata: true }));
    expect(legacy.preferSourceMetadata).toBe(true);

    const explicitOff = parseSavedPresets(JSON.stringify({ preferSourceMetadata: false }));
    expect(explicitOff.preferSourceMetadata).toBe(false);
  });
});
