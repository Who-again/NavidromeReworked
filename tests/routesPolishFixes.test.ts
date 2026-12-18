// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockNavigate = vi.fn();
let mockRouteSearch: { genre?: string } = {};

vi.mock('@/lib/audio/playerEngine', () => ({
  STREAM_QUALITY_PRESETS: [
    { id: 'raw', label: 'Original (Lossless / Raw)', shortLabel: 'RAW' },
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

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to: _to, params: _params, search: _search, ...rest }: Record<string, unknown>) =>
    React.createElement('a', rest, children as React.ReactNode),
  useNavigate: () => mockNavigate,
  useSearch: () => mockRouteSearch,
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock('@/components/shared/Artwork', () => ({
  Artwork: ({ alt }: { alt: string }) =>
    React.createElement('div', { 'data-testid': 'artwork', 'aria-label': alt }),
}));

vi.mock('@/components/shared/VirtualizedSongTable', () => ({
  VirtualizedSongTable: ({ songs }: { songs: Array<{ id: string; title: string }> }) =>
    React.createElement(
      'div',
      { 'data-testid': 'song-table' },
      songs.map((s) => React.createElement('div', { key: s.id }, s.title)),
    ),
}));

const createShareDialogSpy = vi.fn();
vi.mock('@/components/shared/CreateShareDialog', () => ({
  CreateShareDialog: (props: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    itemIds: string[];
    defaultDescription?: string;
  }) => {
    createShareDialogSpy(props);
    return React.createElement('div', {
      'data-testid': 'create-share-dialog',
      'data-open': String(props.open),
      'data-item-ids': props.itemIds.join(','),
    });
  },
}));

let mockCurrentUser: {
  id: string;
  username: string;
  email: string | null;
  isAdmin: boolean;
} | null = {
  id: 'u-1',
  username: 'alice',
  email: 'alice@example.com',
  isAdmin: false,
};

vi.mock('@/lib/api/queries', () => ({
  useCurrentUserQuery: () => ({
    data: { user: mockCurrentUser, isNativeApi: true },
    isPending: false,
  }),
  usePluginsQuery: () => ({
    data: [],
    isPending: false,
  }),
}));

const mockFetchYtdlpStatus = vi.fn();
const mockSearchYtdlp = vi.fn();
const mockInspectYtdlpUrl = vi.fn();
const mockEnqueueYtdlpDownload = vi.fn();
const mockCancelYtdlpJob = vi.fn();
const mockClearFinishedYtdlpJobs = vi.fn();
let capturedSseCallbacks: {
  onConnectionChange?: (connected: boolean) => void;
  onSnapshot?: (jobs: unknown[]) => void;
  onJobUpdate?: (job: unknown) => void;
} = {};

vi.mock('@/lib/ytdlp/client', () => ({
  fetchYtdlpStatus: (...args: unknown[]) => mockFetchYtdlpStatus(...args),
  searchYtdlp: (...args: unknown[]) => mockSearchYtdlp(...args),
  inspectYtdlpUrl: (...args: unknown[]) => mockInspectYtdlpUrl(...args),
  enqueueYtdlpDownload: (...args: unknown[]) => mockEnqueueYtdlpDownload(...args),
  cancelYtdlpJob: (...args: unknown[]) => mockCancelYtdlpJob(...args),
  clearFinishedYtdlpJobs: (...args: unknown[]) => mockClearFinishedYtdlpJobs(...args),
  subscribeYtdlpEvents: (cbs: typeof capturedSseCallbacks) => {
    capturedSseCallbacks = cbs;
    return () => {};
  },
}));

import { SubsonicClient } from '@/lib/subsonic/client';
import type {
  SubsonicAlbum,
  SubsonicArtist,
  SubsonicPlaylist,
  SubsonicShare,
} from '@/lib/subsonic/types';
import { useAuthStore } from '@/stores/authStore';
import { SongsView } from '@/routes/SongsView';
import { ArtistsView } from '@/routes/ArtistsView';
import { PlaylistsView } from '@/routes/PlaylistsView';
import { SharesView } from '@/routes/SharesView';
import { ImporterView } from '@/routes/ImporterView';
import { HomeView } from '@/routes/HomeView';
import { FavoritesView } from '@/routes/FavoritesView';
import { AlbumCard } from '@/components/shared/AlbumCard';
import { AddToPlaylistDialog } from '@/components/shared/AddToPlaylistDialog';
import { ConfirmActionDialog } from '@/components/shared/ModulePrimitives';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function setupDomPolyfills() {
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
  if (!HTMLElement.prototype.hasPointerCapture) {
    HTMLElement.prototype.hasPointerCapture = () => false;
  }
  if (!HTMLElement.prototype.releasePointerCapture) {
    HTMLElement.prototype.releasePointerCapture = () => {};
  }
  if (!HTMLElement.prototype.setPointerCapture) {
    HTMLElement.prototype.setPointerCapture = () => {};
  }
}

describe('Task 18: Remaining Routes & Shared Component Polish', () => {
  let container: HTMLDivElement;
  let root: Root;
  let qc: QueryClient;

  beforeEach(() => {
    setupDomPolyfills();
    localStorage.clear();
    mockNavigate.mockReset();
    mockRouteSearch = {};
    createShareDialogSpy.mockClear();
    mockCurrentUser = {
      id: 'u-1',
      username: 'alice',
      email: 'alice@example.com',
      isAdmin: false,
    };

    capturedSseCallbacks = {};
    mockFetchYtdlpStatus.mockReset().mockResolvedValue({
      ytdlpAvailable: true,
      ytdlpVersion: '2025.01.01',
      ffmpegAvailable: true,
      ffmpegVersion: '7.0',
      musicLibraryPath: '/music',
      musicLibraryWritable: true,
      internalNavidromeUrl: null,
    });
    mockSearchYtdlp.mockReset();
    mockInspectYtdlpUrl.mockReset();
    mockEnqueueYtdlpDownload.mockReset().mockResolvedValue({});
    mockCancelYtdlpJob.mockReset().mockResolvedValue({});
    mockClearFinishedYtdlpJobs.mockReset().mockResolvedValue({});

    useAuthStore.setState({
      sessions: [
        {
          id: 'http://localhost:4533::alice',
          name: 'Local',
          serverUrl: 'http://localhost:4533',
          username: 'alice',
          salt: 'salt',
          token: 'token',
        },
      ],
      activeSessionId: 'http://localhost:4533::alice',
    });

    qc = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await act(async () => {
      root.unmount();
    });
    container.remove();
    qc.clear();
  });

  function renderWithQuery(ui: React.ReactElement) {
    return act(async () => {
      root.render(React.createElement(QueryClientProvider, { client: qc }, ui));
    });
  }

  async function flush() {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }

  it('SongsView syncs genre changes to ?genre= URL via navigate and resets to "all" when URL genre is cleared', async () => {
    vi.spyOn(SubsonicClient.prototype, 'getGenres').mockResolvedValue([
      { value: 'Electronic', songCount: 12, albumCount: 2 },
      { value: 'Ambient', songCount: 5, albumCount: 1 },
    ]);
    vi.spyOn(SubsonicClient.prototype, 'search3').mockResolvedValue({ song: [] });
    vi.spyOn(SubsonicClient.prototype, 'getSongsByGenre').mockResolvedValue([]);

    mockRouteSearch = { genre: 'Electronic' };
    await renderWithQuery(React.createElement(SongsView));
    await flush();

    const trigger = container.querySelector('[role="combobox"]') as HTMLElement | null;
    expect(trigger).not.toBeNull();
    expect(trigger!.textContent).toContain('Electronic');

    // Open Radix Select via keyboard and choose "Ambient"
    await act(async () => {
      trigger!.focus();
      trigger!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    const ambientOption = Array.from(document.body.querySelectorAll('[role="option"]')).find((el) =>
      el.textContent?.includes('Ambient'),
    ) as HTMLElement | undefined;
    expect(ambientOption).toBeDefined();

    await act(async () => {
      ambientOption!.click();
    });

    expect(mockNavigate).toHaveBeenCalledWith({
      to: '/songs',
      search: { genre: 'Ambient' },
      replace: true,
    });

    // External URL change clearing ?genre= resets Select back to All Genres
    mockRouteSearch = {};
    await renderWithQuery(React.createElement(SongsView));
    await flush();

    expect(trigger!.textContent).toContain('All Genres');
  });

  it('ArtistsView trims leading/trailing whitespace in filter ("  daft  " matches "Daft Punk")', async () => {
    const artists: SubsonicArtist[] = [
      { id: 'ar-1', name: 'Daft Punk', albumCount: 4 },
      { id: 'ar-2', name: 'Boards of Canada', albumCount: 5 },
    ];
    vi.spyOn(SubsonicClient.prototype, 'getArtists').mockResolvedValue(artists);

    await renderWithQuery(React.createElement(ArtistsView));
    await flush();

    const input = container.querySelector('#artists-filter') as HTMLInputElement;
    expect(input).not.toBeNull();

    await act(async () => {
      setInputValue(input, '  daft  ');
    });

    expect(container.textContent).toContain('Daft Punk');
    expect(container.textContent).not.toContain('Boards of Canada');
  });

  it('AlbumCard does NOT nest Play button inside <a>, exposes "Create Share Link..." and lazy-mounts CreateShareDialog', async () => {
    const album: SubsonicAlbum = {
      id: 'alb-1',
      name: 'Discovery',
      artist: 'Daft Punk',
      songCount: 14,
      duration: 3600,
    };

    await renderWithQuery(React.createElement(AlbumCard, { album }));

    const playBtn = container.querySelector('button[aria-label="Play Discovery"]') as HTMLButtonElement | null;
    expect(playBtn).not.toBeNull();
    expect(playBtn!.closest('a')).toBeNull();

    // CreateShareDialog must NOT mount before opening share from context menu
    expect(createShareDialogSpy).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="create-share-dialog"]')).toBeNull();

    const triggerTarget = container.firstElementChild as HTMLElement;
    await act(async () => {
      triggerTarget.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 25, clientY: 25 }),
      );
    });

    const shareItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes('Create Share Link'),
    ) as HTMLElement | undefined;
    expect(shareItem).toBeDefined();

    await act(async () => {
      shareItem!.click();
    });

    expect(createShareDialogSpy).toHaveBeenCalledTimes(1);
    const shareDialog = document.querySelector('[data-testid="create-share-dialog"]');
    expect(shareDialog).not.toBeNull();
    expect(shareDialog!.getAttribute('data-item-ids')).toBe('alb-1');
  });

  it('PlaylistsView requires confirmation dialog before deleting playlist and runs mutation on confirm', async () => {
    const playlists: SubsonicPlaylist[] = [
      { id: 'pl-1', name: 'Synthwave Mix', owner: 'alice', songCount: 8, duration: 1800 },
    ];
    vi.spyOn(SubsonicClient.prototype, 'getPlaylists').mockResolvedValue(playlists);
    const deleteSpy = vi.spyOn(SubsonicClient.prototype, 'deletePlaylist').mockResolvedValue(undefined);

    await renderWithQuery(React.createElement(PlaylistsView));
    await flush();

    const deleteBtn = container.querySelector('button[aria-label="Delete Synthwave Mix"]') as HTMLButtonElement | null;
    expect(deleteBtn).not.toBeNull();
    expect(deleteBtn!.className).toContain('focus-visible:opacity-100');

    await act(async () => {
      deleteBtn!.click();
    });

    // Must NOT delete immediately
    expect(deleteSpy).not.toHaveBeenCalled();

    const dialog = document.body.querySelector('[role="alertdialog"]');
    expect(dialog).not.toBeNull();

    const confirmBtn = Array.from(dialog!.querySelectorAll('button')).find((b) =>
      /delete/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement | undefined;
    expect(confirmBtn).toBeDefined();

    await act(async () => {
      confirmBtn!.click();
    });

    expect(deleteSpy).toHaveBeenCalledWith('pl-1');
  });

  it('SharesView requires confirmation dialog before deleting share, sets aria-labels, and blocks unsafe share URLs', async () => {
    const shares: SubsonicShare[] = [
      {
        id: 'sh-1',
        url: 'https://music.example.com/share/abc',
        description: 'Album Share',
        username: 'alice',
        created: '2026-01-01T00:00:00Z',
        visitCount: 3,
      },
      {
        id: 'sh-2',
        url: 'javascript:alert(1)',
        description: 'Unsafe Share',
        username: 'alice',
        created: '2026-01-01T00:00:00Z',
        visitCount: 0,
      },
    ];
    vi.spyOn(SubsonicClient.prototype, 'getShares').mockResolvedValue(shares);
    const deleteShareSpy = vi.spyOn(SubsonicClient.prototype, 'deleteShare').mockResolvedValue(undefined);

    await renderWithQuery(React.createElement(SharesView));
    await flush();

    const safeAnchor = container.querySelector('a[aria-label="Open Album Share"]') as HTMLAnchorElement | null;
    expect(safeAnchor).not.toBeNull();
    expect(safeAnchor!.getAttribute('href')).toBe('https://music.example.com/share/abc');
    expect(safeAnchor!.getAttribute('rel')).toContain('noopener');
    expect(safeAnchor!.getAttribute('rel')).toContain('noreferrer');

    const unsafeAnchor = container.querySelector('a[aria-label="Open Unsafe Share"]');
    expect(unsafeAnchor).toBeNull();

    const deleteBtn = container.querySelector('button[aria-label="Delete Album Share"]') as HTMLButtonElement | null;
    expect(deleteBtn).not.toBeNull();

    await act(async () => {
      deleteBtn!.click();
    });

    expect(deleteShareSpy).not.toHaveBeenCalled();

    const dialog = document.body.querySelector('[role="alertdialog"]');
    expect(dialog).not.toBeNull();

    const confirmBtn = Array.from(dialog!.querySelectorAll('button')).find((b) =>
      /delete/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement | undefined;
    expect(confirmBtn).toBeDefined();

    await act(async () => {
      confirmBtn!.click();
    });

    expect(deleteShareSpy).toHaveBeenCalledWith('sh-1');
  });

  it('AddToPlaylistDialog hides non-owned playlists for non-admin, shows all for admin, and disables buttons while pending', async () => {
    const playlists: SubsonicPlaylist[] = [
      { id: 'pl-own', name: 'Alice Playlist', owner: 'alice', songCount: 3, duration: 300 },
      { id: 'pl-other', name: 'Bob Playlist', owner: 'bob', songCount: 5, duration: 500 },
    ];
    vi.spyOn(SubsonicClient.prototype, 'getPlaylists').mockResolvedValue(playlists);
    const pendingUpdate = createDeferred<void>();
    vi.spyOn(SubsonicClient.prototype, 'updatePlaylist').mockReturnValue(pendingUpdate.promise);

    // Non-admin user ('alice') sees only her own playlist
    mockCurrentUser = { id: 'u-1', username: 'alice', email: null, isAdmin: false };
    await renderWithQuery(
      React.createElement(AddToPlaylistDialog, {
        open: true,
        onOpenChange: vi.fn(),
        songIds: ['s-1'],
      }),
    );
    await flush();

    expect(document.body.textContent).toContain('Alice Playlist');
    expect(document.body.textContent).not.toContain('Bob Playlist');

    // Admin sees all playlists
    mockCurrentUser = { id: 'u-1', username: 'alice', email: null, isAdmin: true };
    await renderWithQuery(
      React.createElement(AddToPlaylistDialog, {
        open: true,
        onOpenChange: vi.fn(),
        songIds: ['s-1'],
      }),
    );
    await flush();

    expect(document.body.textContent).toContain('Alice Playlist');
    expect(document.body.textContent).toContain('Bob Playlist');

    // Clicking a playlist disables row buttons & input while updatePlaylist is pending
    const aliceBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Alice Playlist'),
    ) as HTMLButtonElement | undefined;
    const bobBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Bob Playlist'),
    ) as HTMLButtonElement | undefined;
    expect(aliceBtn).toBeDefined();
    expect(bobBtn).toBeDefined();

    await act(async () => {
      aliceBtn!.click();
      await Promise.resolve();
    });
    await flush();

    expect(aliceBtn!.disabled).toBe(true);
    expect(bobBtn!.disabled).toBe(true);

    await act(async () => {
      pendingUpdate.resolve();
      await Promise.resolve();
    });
  });

  it('ImporterView assigns unique keys/input IDs for duplicate video IDs, labels queued/processing jobs as Cancel, and stops handleImportAll on new search or unmount', async () => {
    const dupCandidate = {
      id: 'vid-dup',
      url: 'https://youtube.com/watch?v=vid-dup',
      rawTitle: 'Dup Track',
      artist: 'Artist',
      album: 'Album',
      title: 'Title',
    };
    mockSearchYtdlp.mockResolvedValue({
      items: [dupCandidate, { ...dupCandidate, title: 'Title Two' }],
    });

    await renderWithQuery(React.createElement(ImporterView));
    await flush();

    // Feed SSE snapshot with queued, downloading, processing, and completed jobs
    await act(async () => {
      capturedSseCallbacks.onSnapshot?.([
        {
          id: 'j-q',
          url: 'u1',
          artist: 'A',
          album: 'B',
          title: 'Queued Track',
          options: {
            audioFormat: 'opus',
            embedMetadata: true,
            embedThumbnail: true,
            squareCropThumbnail: true,
            writeSyncedLyrics: true,
            sponsorBlock: false,
            organizeByArtistAlbum: true,
            autoScan: true,
          },
          status: 'queued',
          stage: 'queued',
          percent: 0,
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 'j-p',
          url: 'u2',
          artist: 'A',
          album: 'B',
          title: 'Processing Track',
          options: {
            audioFormat: 'opus',
            embedMetadata: true,
            embedThumbnail: true,
            squareCropThumbnail: true,
            writeSyncedLyrics: true,
            sponsorBlock: false,
            organizeByArtistAlbum: true,
            autoScan: true,
          },
          status: 'processing',
          stage: 'tagging',
          percent: 90,
          createdAt: 2,
          updatedAt: 2,
        },
        {
          id: 'j-c',
          url: 'u3',
          artist: 'A',
          album: 'B',
          title: 'Done Track',
          options: {
            audioFormat: 'opus',
            embedMetadata: true,
            embedThumbnail: true,
            squareCropThumbnail: true,
            writeSyncedLyrics: true,
            sponsorBlock: false,
            organizeByArtistAlbum: true,
            autoScan: true,
          },
          status: 'completed',
          stage: 'done',
          percent: 100,
          createdAt: 3,
          updatedAt: 3,
        },
      ]);
    });

    expect(container.querySelector('button[aria-label="Cancel Queued Track"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Cancel Processing Track"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Dismiss Done Track"]')).not.toBeNull();

    // Search to populate duplicate-ID candidates
    const searchInput = container.querySelector('#ytdlp-search') as HTMLInputElement;
    await act(async () => {
      setInputValue(searchInput, 'dup query');
    });
    const form = searchInput.closest('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();

    // All title inputs must have distinct IDs even though item.id is identical
    const titleInputs = Array.from(container.querySelectorAll('input[name="title"]')) as HTMLInputElement[];
    expect(titleInputs).toHaveLength(2);
    expect(titleInputs[0].id).not.toBe(titleInputs[1].id);
    expect(titleInputs[0].id).toBeTruthy();

    // Start handleImportAll with deferred first enqueue; double-clicking must not start a second batch,
    // and starting a new search must cancel queuing the remaining item.
    const firstEnqueue = createDeferred<void>();
    mockEnqueueYtdlpDownload.mockReturnValueOnce(firstEnqueue.promise);

    const importAllBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Import All'),
    ) as HTMLButtonElement | undefined;
    expect(importAllBtn).toBeDefined();

    await act(async () => {
      importAllBtn!.click();
    });
    expect(mockEnqueueYtdlpDownload).toHaveBeenCalledTimes(1);
    expect(importAllBtn!.disabled).toBe(true);

    // Clicking Import All again while disabled does nothing
    await act(async () => {
      importAllBtn!.click();
    });
    expect(mockEnqueueYtdlpDownload).toHaveBeenCalledTimes(1);

    // Trigger a new search before firstEnqueue resolves -> invalidates handleImportAll loop
    mockSearchYtdlp.mockResolvedValueOnce({ items: [{ ...dupCandidate, id: 'vid-new', title: 'Fresh' }] });
    await act(async () => {
      setInputValue(searchInput, 'fresh query');
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();

    // Now resolve the first enqueue from the cancelled batch -> must NOT queue item #2
    await act(async () => {
      firstEnqueue.resolve();
      await Promise.resolve();
    });
    expect(mockEnqueueYtdlpDownload).toHaveBeenCalledTimes(1);

    // Also test unmount cancellation
    mockSearchYtdlp.mockResolvedValueOnce({
      items: [
        { ...dupCandidate, id: 'u-1', title: 'Track 1' },
        { ...dupCandidate, id: 'u-2', title: 'Track 2' },
      ],
    });
    await act(async () => {
      setInputValue(searchInput, 'unmount query');
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();

    const unmountEnqueue = createDeferred<void>();
    mockEnqueueYtdlpDownload.mockReturnValueOnce(unmountEnqueue.promise);
    const importAllBtn2 = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Import All'),
    ) as HTMLButtonElement;
    await act(async () => {
      importAllBtn2.click();
    });
    expect(mockEnqueueYtdlpDownload).toHaveBeenCalledTimes(2);

    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      unmountEnqueue.resolve();
      await Promise.resolve();
    });
    expect(mockEnqueueYtdlpDownload).toHaveBeenCalledTimes(2);
  });

  it('ConfirmActionDialog ignores onOpenChange(false) while pending={true}', async () => {
    const onOpenChange = vi.fn();

    await act(async () => {
      root.render(
        React.createElement(ConfirmActionDialog, {
          open: true,
          onOpenChange,
          title: 'Delete Item?',
          description: 'Cannot be undone.',
          pending: true,
          onConfirm: vi.fn(),
        }),
      );
    });

    const dialog = document.body.querySelector('[role="alertdialog"]') as HTMLElement | null;
    expect(dialog).not.toBeNull();

    await act(async () => {
      dialog!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    // When pending=false, Escape closes normally
    await act(async () => {
      root.render(
        React.createElement(ConfirmActionDialog, {
          open: true,
          onOpenChange,
          title: 'Delete Item?',
          description: 'Cannot be undone.',
          pending: false,
          onConfirm: vi.fn(),
        }),
      );
    });

    await act(async () => {
      dialog!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('HomeView catches getRandomSongs errors cleanly and FavoritesView keeps shrink-0 on artist avatars', async () => {
    vi.spyOn(SubsonicClient.prototype, 'getAlbumList2').mockResolvedValue([]);
    vi.spyOn(SubsonicClient.prototype, 'getRandomSongs').mockRejectedValue(new Error('Network down'));
    vi.spyOn(SubsonicClient.prototype, 'getStarred2').mockResolvedValue({
      song: [],
      album: [],
      artist: [{ id: 'ar-1', name: 'Very Long Artist Name That Should Not Squish Avatar' }],
    });

    await renderWithQuery(React.createElement(HomeView));
    await flush();

    const shuffleBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Shuffle Mix'),
    ) as HTMLButtonElement;
    expect(shuffleBtn).toBeDefined();

    // Should not reject unhandled
    await act(async () => {
      shuffleBtn.click();
      await Promise.resolve();
    });

    await renderWithQuery(React.createElement(FavoritesView));
    await flush();

    const artistsTab = Array.from(container.querySelectorAll('[role="tab"]')).find((t) =>
      t.textContent?.includes('Artists'),
    ) as HTMLElement;
    expect(artistsTab).toBeDefined();

    // Activate artists tab via mouseDown / click
    await act(async () => {
      artistsTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      artistsTab.click();
    });

    const avatarDiv = container.querySelector('.rounded-full.border.border-border.bg-zinc-900');
    expect(avatarDiv).not.toBeNull();
    expect(avatarDiv!.className).toContain('shrink-0');
  });

  it('ImporterView displays "Managed by server" when musicLibraryPath is redacted and validates saved presets safely', async () => {
    mockFetchYtdlpStatus.mockResolvedValue({
      ytdlpAvailable: true,
      ytdlpVersion: '2025.01.01',
      ffmpegAvailable: true,
      ffmpegVersion: '7.0',
      musicLibraryPath: '',
      musicLibraryWritable: true,
      internalNavidromeUrl: null,
    });

    // 1. Primitive JSON string in localStorage must NOT spread characters onto presets
    localStorage.setItem('navidrome-reworked-ytdlp-presets-v1', '"abc"');
    mockSearchYtdlp.mockResolvedValueOnce({
      items: [
        {
          id: 'vid-1',
          url: 'https://youtube.com/watch?v=vid-1',
          rawTitle: 'Track 1',
          artist: 'Artist',
          album: 'Album',
          title: 'Track 1',
        },
      ],
    });

    await renderWithQuery(React.createElement(ImporterView));
    await flush();

    expect(container.textContent).toContain('Managed by server');
    expect(Array.from(container.querySelectorAll('code')).some((c) => c.textContent === '')).toBe(false);

    // Verify default audioFormat ('opus') and no unexpected numeric keys leaked from string spread
    const searchInput = container.querySelector('#ytdlp-search') as HTMLInputElement;
    await act(async () => {
      setInputValue(searchInput, 'test');
    });
    const form = searchInput.closest('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();

    const importBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Import',
    ) as HTMLButtonElement;
    await act(async () => {
      importBtn.click();
      await Promise.resolve();
    });
    expect(mockEnqueueYtdlpDownload).toHaveBeenLastCalledWith(
      expect.objectContaining({
        options: {
          audioFormat: 'opus',
          embedMetadata: true,
          preferSourceMetadata: true,
          embedThumbnail: true,
          squareCropThumbnail: true,
          writeSyncedLyrics: true,
          sponsorBlock: false,
          organizeByArtistAlbum: true,
          autoScan: true,
          skipDuplicates: true,
        },
      }),
    );

    // 2. Invalid audioFormat and non-boolean fields fall back cleanly to DEFAULT_PRESETS
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    localStorage.setItem(
      'navidrome-reworked-ytdlp-presets-v1',
      JSON.stringify({ audioFormat: 'invalid', embedMetadata: 'yes' }),
    );
    mockSearchYtdlp.mockResolvedValueOnce({
      items: [
        {
          id: 'vid-2',
          url: 'https://youtube.com/watch?v=vid-2',
          rawTitle: 'Track 2',
          artist: 'Artist',
          album: 'Album',
          title: 'Track 2',
        },
      ],
    });

    await renderWithQuery(React.createElement(ImporterView));
    await flush();

    const searchInput2 = container.querySelector('#ytdlp-search') as HTMLInputElement;
    await act(async () => {
      setInputValue(searchInput2, 'test 2');
    });
    const form2 = searchInput2.closest('form') as HTMLFormElement;
    await act(async () => {
      form2.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();

    const importBtn2 = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Import',
    ) as HTMLButtonElement;
    await act(async () => {
      importBtn2.click();
      await Promise.resolve();
    });
    expect(mockEnqueueYtdlpDownload).toHaveBeenLastCalledWith(
      expect.objectContaining({
        options: {
          audioFormat: 'opus',
          embedMetadata: true,
          preferSourceMetadata: true,
          embedThumbnail: true,
          squareCropThumbnail: true,
          writeSyncedLyrics: true,
          sponsorBlock: false,
          organizeByArtistAlbum: true,
          autoScan: true,
          skipDuplicates: true,
        },
      }),
    );
  });
});
