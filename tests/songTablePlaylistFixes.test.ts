// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockNavigate = vi.fn();
let mockParams: { playlistId?: string } = { playlistId: 'pl-1' };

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

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to: _to, params: _params, ...rest }: Record<string, unknown>) =>
    React.createElement('a', rest, children as React.ReactNode),
  useNavigate: () => mockNavigate,
  useParams: () => mockParams,
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('@/components/shared/Artwork', () => ({
  Artwork: ({ alt }: { alt: string }) =>
    React.createElement('div', { 'data-testid': 'artwork', 'aria-label': alt }),
}));

const addToPlaylistDialogSpy = vi.fn();
const createShareDialogSpy = vi.fn();

vi.mock('@/components/shared/AddToPlaylistDialog', () => ({
  AddToPlaylistDialog: (props: { open: boolean; onOpenChange: (open: boolean) => void; songIds: string[] }) => {
    addToPlaylistDialogSpy(props);
    return React.createElement('div', {
      'data-testid': 'add-to-playlist-dialog',
      'data-open': String(props.open),
    });
  },
}));

vi.mock('@/components/shared/CreateShareDialog', () => ({
  CreateShareDialog: (props: { open: boolean; onOpenChange: (open: boolean) => void; itemIds: string[] }) => {
    createShareDialogSpy(props);
    return React.createElement('div', {
      'data-testid': 'create-share-dialog',
      'data-open': String(props.open),
    });
  },
}));

import { SubsonicClient } from '@/lib/subsonic/client';
import { useReorderPlaylistMutation } from '@/lib/subsonic/queries';
import type { SubsonicPlaylist, SubsonicSong } from '@/lib/subsonic/types';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { VirtualizedSongTable } from '@/components/shared/VirtualizedSongTable';
import { TrackContextMenu } from '@/components/shared/TrackContextMenu';
import { PlaylistDetailView } from '@/routes/PlaylistDetailView';

function makeSong(id: string, title = `Track ${id}`, overrides: Partial<SubsonicSong> = {}): SubsonicSong {
  return {
    id,
    title,
    artist: 'Artist A',
    album: 'Album A',
    duration: 180,
    track: 1,
    ...overrides,
  };
}

function makePlaylist(songs: SubsonicSong[], overrides: Partial<SubsonicPlaylist> = {}): SubsonicPlaylist {
  return {
    id: 'pl-1',
    name: 'Original Playlist',
    comment: 'Original comment',
    owner: 'admin',
    public: false,
    songCount: songs.length,
    duration: songs.reduce((acc, s) => acc + (s.duration ?? 0), 0),
    entry: songs,
    ...overrides,
  };
}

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
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 600 });
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, value: 600 });
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
  if (!HTMLElement.prototype.getBoundingClientRect) {
    HTMLElement.prototype.getBoundingClientRect = () =>
      ({
        top: 0,
        bottom: 52,
        left: 0,
        right: 800,
        width: 800,
        height: 52,
        x: 0,
        y: 0,
        toJSON: () => {},
      }) as DOMRect;
  }
}

describe('Task 17: VirtualizedSongTable, TrackContextMenu & PlaylistDetailView fixes', () => {
  let container: HTMLDivElement;
  let root: Root;
  let qc: QueryClient;

  beforeEach(() => {
    setupDomPolyfills();
    localStorage.clear();
    mockNavigate.mockReset();
    mockParams = { playlistId: 'pl-1' };
    addToPlaylistDialogSpy.mockClear();
    createShareDialogSpy.mockClear();

    useAuthStore.setState({
      sessions: [
        {
          id: 'http://localhost:4533::admin',
          name: 'Local',
          serverUrl: 'http://localhost:4533',
          username: 'admin',
          salt: 'salt',
          token: 'token',
        },
      ],
      activeSessionId: 'http://localhost:4533::admin',
    });

    usePlayerStore.setState({
      queue: [],
      originalQueue: [],
      currentIndex: -1,
      currentTrack: null,
      isPlaying: false,
      shuffle: false,
      repeat: 'off',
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

  it('uses 4-column < md grid, stops double-click propagation on rating & row buttons, and highlights only currentIndex for duplicate song IDs', async () => {
    const dupA = makeSong('s1', 'Same Song');
    const mid = makeSong('s2', 'Middle Song');
    const dupB = makeSong('s1', 'Same Song');
    const songs = [dupA, mid, dupB];

    const playTracksSpy = vi.fn();
    const togglePlaySpy = vi.fn();
    usePlayerStore.setState({
      queue: songs,
      originalQueue: songs,
      currentIndex: 2,
      currentTrack: dupB,
      isPlaying: true,
      shuffle: false,
      playTracks: playTracksSpy,
      togglePlay: togglePlaySpy,
    });

    const onReorder = vi.fn();
    const onRemoveAtIndex = vi.fn();

    await renderWithQuery(
      React.createElement(VirtualizedSongTable, {
        songs,
        onReorder,
        onRemoveAtIndex,
      }),
    );

    // 1a. Grid column class uses 4 columns on < md for reorderable and non-reorderable
    const headerRow = container.querySelector('.grid');
    expect(headerRow?.className).toContain('grid-cols-[56px_1fr_auto_auto]');

    // Verify non-reorderable table uses 4 columns too
    const nonReorderContainer = document.createElement('div');
    document.body.appendChild(nonReorderContainer);
    const nonReorderRoot = createRoot(nonReorderContainer);
    await act(async () => {
      nonReorderRoot.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(VirtualizedSongTable, { songs }),
        ),
      );
    });
    expect(nonReorderContainer.querySelector('.grid')?.className).toContain('grid-cols-[40px_1fr_auto_auto]');
    await act(async () => {
      nonReorderRoot.unmount();
    });
    nonReorderContainer.remove();

    // 1b. Duplicate track IDs: only row index 2 is highlighted as current, NOT row index 0
    const rows = Array.from(container.querySelectorAll('[draggable="true"]')) as HTMLDivElement[];
    expect(rows).toHaveLength(3);
    expect(rows[0].className).not.toContain('bg-accent/70');
    expect(rows[2].className).toContain('bg-accent/70');

    // Clicking the play button on row 0 (duplicate copy) starts playback at index 0 instead of toggling row 2
    const row0PlayBtn = rows[0].querySelector('button') as HTMLButtonElement;
    await act(async () => {
      row0PlayBtn.click();
    });
    expect(playTracksSpy).toHaveBeenCalledWith(songs, 0);
    expect(togglePlaySpy).not.toHaveBeenCalled();

    playTracksSpy.mockClear();

    // 1c. Double-clicking StarRating, play button, move up/down, favorite, and remove buttons does NOT trigger row double-click playTracks
    const rateBtn = rows[0].querySelector('button[aria-label="Rate 3 stars"]') as HTMLButtonElement;
    const moveDownBtn = rows[0].querySelector('button[title="Move down"]') as HTMLButtonElement;
    const moveUpBtn = rows[1].querySelector('button[title="Move up"]') as HTMLButtonElement;
    const favBtn = rows[0].querySelector('button[title="Add to Favorites"]') as HTMLButtonElement;
    const removeBtn = rows[0].querySelector('button[title="Remove from playlist"]') as HTMLButtonElement;

    for (const el of [row0PlayBtn, rateBtn, moveDownBtn, moveUpBtn, favBtn, removeBtn]) {
      expect(el).toBeTruthy();
      await act(async () => {
        el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      });
    }
    expect(playTracksSpy).not.toHaveBeenCalled();
  });

  it('ignores empty dataTransfer on DnD drop and clears active drag/drop state on window dragend', async () => {
    const songs = [makeSong('s1', 'One'), makeSong('s2', 'Two'), makeSong('s3', 'Three')];
    const onReorder = vi.fn();

    await renderWithQuery(
      React.createElement(VirtualizedSongTable, {
        songs,
        onReorder,
      }),
    );

    const rows = Array.from(container.querySelectorAll('[draggable="true"]')) as HTMLDivElement[];
    expect(rows).toHaveLength(3);

    // Drop with empty text/plain while dragIndex is null must NOT coerce Number('') -> 0
    await act(async () => {
      const dropEvt = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
      Object.defineProperty(dropEvt, 'dataTransfer', {
        value: {
          getData: () => '',
          setData: vi.fn(),
          effectAllowed: 'move',
          dropEffect: 'move',
        },
      });
      Object.defineProperty(dropEvt, 'clientY', { value: 40 });
      rows[2].dispatchEvent(dropEvt);
    });
    expect(onReorder).not.toHaveBeenCalled();

    // Start dragging row 0, hover over row 2, then cancel via window dragend
    await act(async () => {
      const startEvt = new Event('dragstart', { bubbles: true, cancelable: true }) as unknown as DragEvent;
      Object.defineProperty(startEvt, 'dataTransfer', {
        value: {
          getData: () => '0',
          setData: vi.fn(),
          effectAllowed: 'move',
          dropEffect: 'move',
        },
      });
      rows[0].dispatchEvent(startEvt);
    });

    await act(async () => {
      const overEvt = new Event('dragover', { bubbles: true, cancelable: true }) as unknown as DragEvent;
      Object.defineProperty(overEvt, 'dataTransfer', {
        value: {
          getData: () => '0',
          setData: vi.fn(),
          effectAllowed: 'move',
          dropEffect: 'move',
        },
      });
      Object.defineProperty(overEvt, 'clientY', { value: 45 });
      rows[2].dispatchEvent(overEvt);
    });

    expect(rows[0].className).toContain('opacity-50');
    expect(rows[2].className).toContain('border-b-brand');

    await act(async () => {
      window.dispatchEvent(new Event('dragend'));
    });

    expect(rows[0].className).not.toContain('opacity-50');
    expect(rows[2].className).not.toContain('border-b-brand');
  });

  it('lazy-mounts AddToPlaylistDialog and CreateShareDialog in TrackContextMenu only when opened', async () => {
    const song = makeSong('s1', 'Lazy Dialog Track');

    await renderWithQuery(
      React.createElement(TrackContextMenu, {
        song,
        children: React.createElement('div', { 'data-testid': 'trigger-row' }, song.title),
      }),
    );

    // Neither dialog should mount before opening from the context menu
    expect(addToPlaylistDialogSpy).not.toHaveBeenCalled();
    expect(createShareDialogSpy).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="add-to-playlist-dialog"]')).toBeNull();
    expect(document.querySelector('[data-testid="create-share-dialog"]')).toBeNull();

    // Open context menu and click "Add to Playlist..."
    const trigger = container.querySelector('[data-testid="trigger-row"]') as HTMLDivElement;
    await act(async () => {
      trigger.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }),
      );
    });

    const addToPlaylistItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes('Add to Playlist'),
    ) as HTMLElement | undefined;
    expect(addToPlaylistItem).toBeTruthy();

    await act(async () => {
      addToPlaylistItem!.click();
    });

    expect(addToPlaylistDialogSpy).toHaveBeenCalledTimes(1);
    expect(addToPlaylistDialogSpy.mock.calls[0][0].open).toBe(true);
    expect(createShareDialogSpy).not.toHaveBeenCalled();

    // Open context menu again and click "Create Share Link..."
    await act(async () => {
      trigger.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }),
      );
    });

    const shareItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes('Create Share Link'),
    ) as HTMLElement | undefined;
    expect(shareItem).toBeTruthy();

    await act(async () => {
      shareItem!.click();
    });

    expect(createShareDialogSpy).toHaveBeenCalledTimes(1);
    expect(createShareDialogSpy.mock.calls[0][0].open).toBe(true);
  });

  it('useReorderPlaylistMutation ignores stale out-of-order onSuccess and onError completions', async () => {
    const s1 = makeSong('s1', 'Track 1');
    const s2 = makeSong('s2', 'Track 2');
    const s3 = makeSong('s3', 'Track 3');
    const initialPlaylist = makePlaylist([s1, s2, s3]);
    const key = ['playlist', 'http://localhost:4533::admin', 'pl-1'] as const;
    qc.setQueryData(key, initialPlaylist);

    const req1 = createDeferred<SubsonicPlaylist | null>();
    const req2 = createDeferred<SubsonicPlaylist | null>();
    const req3 = createDeferred<SubsonicPlaylist | null>();
    const replaceSpy = vi
      .spyOn(SubsonicClient.prototype, 'replacePlaylistTracks')
      .mockReturnValueOnce(req1.promise)
      .mockReturnValueOnce(req2.promise)
      .mockReturnValueOnce(req3.promise);

    let mutateRef!: ReturnType<typeof useReorderPlaylistMutation>;
    function Harness() {
      mutateRef = useReorderPlaylistMutation();
      return null;
    }

    await renderWithQuery(React.createElement(Harness));

    // Fire reorder #1 (s2, s1, s3) and reorder #2 (s3, s1, s2)
    await act(async () => {
      mutateRef.mutate({
        playlistId: 'pl-1',
        songIds: ['s2', 's1', 's3'],
        optimisticEntries: [s2, s1, s3],
      });
    });
    await act(async () => {
      mutateRef.mutate({
        playlistId: 'pl-1',
        songIds: ['s3', 's1', 's2'],
        optimisticEntries: [s3, s1, s2],
      });
    });

    expect(replaceSpy).toHaveBeenCalledTimes(2);
    expect(qc.getQueryData<SubsonicPlaylist>(key)?.entry?.map((s) => s.id)).toEqual(['s3', 's1', 's2']);

    // Reorder #2 finishes first with server order ['s3', 's1', 's2']
    await act(async () => {
      req2.resolve(makePlaylist([s3, s1, s2]));
      await Promise.resolve();
    });
    expect(qc.getQueryData<SubsonicPlaylist>(key)?.entry?.map((s) => s.id)).toEqual(['s3', 's1', 's2']);

    // Stale Reorder #1 resolves late with old order ['s2', 's1', 's3'] -> MUST be ignored
    await act(async () => {
      req1.resolve(makePlaylist([s2, s1, s3]));
      await Promise.resolve();
    });
    expect(qc.getQueryData<SubsonicPlaylist>(key)?.entry?.map((s) => s.id)).toEqual(['s3', 's1', 's2']);

    // Fire Reorder #3, then let it fail? No, fire #3 and #4, let #3 reject late after #4 starts
    const req4 = createDeferred<SubsonicPlaylist | null>();
    replaceSpy.mockReturnValueOnce(req4.promise);

    await act(async () => {
      mutateRef.mutate({
        playlistId: 'pl-1',
        songIds: ['s1', 's3', 's2'],
        optimisticEntries: [s1, s3, s2],
      });
    });
    await act(async () => {
      mutateRef.mutate({
        playlistId: 'pl-1',
        songIds: ['s2', 's3', 's1'],
        optimisticEntries: [s2, s3, s1],
      });
    });

    // Stale #3 rejects -> MUST NOT roll back #4's optimistic state
    await act(async () => {
      req3.reject(new Error('stale timeout'));
      await Promise.resolve();
    });
    expect(qc.getQueryData<SubsonicPlaylist>(key)?.entry?.map((s) => s.id)).toEqual(['s2', 's3', 's1']);

    await act(async () => {
      req4.resolve(makePlaylist([s2, s3, s1]));
      await Promise.resolve();
    });
    expect(qc.getQueryData<SubsonicPlaylist>(key)?.entry?.map((s) => s.id)).toEqual(['s2', 's3', 's1']);
  });

  it('PlaylistDetailView blocks concurrent reorder/remove while pending, preserves editing fields on refetch, and resets on cancel', async () => {
    const s1 = makeSong('s1', 'Alpha');
    const s2 = makeSong('s2', 'Beta');
    const s3 = makeSong('s3', 'Gamma');
    const initial = makePlaylist([s1, s2, s3]);

    let currentServerPlaylist = initial;
    vi.spyOn(SubsonicClient.prototype, 'getPlaylist').mockImplementation(async () => currentServerPlaylist);

    const pendingReorder = createDeferred<SubsonicPlaylist | null>();
    const replaceSpy = vi
      .spyOn(SubsonicClient.prototype, 'replacePlaylistTracks')
      .mockReturnValue(pendingReorder.promise);
    const updateSpy = vi
      .spyOn(SubsonicClient.prototype, 'updatePlaylist')
      .mockResolvedValue(undefined);

    await renderWithQuery(React.createElement(PlaylistDetailView));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    // Enter edit mode and type unsaved edits
    const editBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Edit'),
    ) as HTMLButtonElement;
    expect(editBtn).toBeTruthy();

    await act(async () => {
      editBtn.click();
    });

    const nameInput = container.querySelector('input[placeholder="Playlist name"]') as HTMLInputElement;
    const commentInput = container.querySelector('input[placeholder="Description"]') as HTMLInputElement;
    expect(nameInput).toBeTruthy();

    await act(async () => {
      setInputValue(nameInput, 'My Draft Name');
      setInputValue(commentInput, 'My Draft Comment');
    });

    // Simulate background playlist refetch with updated server data while editing=true
    currentServerPlaylist = makePlaylist([s1, s2, s3], {
      name: 'Refetched Name',
      comment: 'Refetched Comment',
      public: true,
    });
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['playlist'] });
      await new Promise((r) => setTimeout(r, 10));
    });

    // Draft edits MUST NOT be overwritten during editing
    expect((container.querySelector('input[placeholder="Playlist name"]') as HTMLInputElement).value).toBe(
      'My Draft Name',
    );
    expect((container.querySelector('input[placeholder="Description"]') as HTMLInputElement).value).toBe(
      'My Draft Comment',
    );

    // Cancel button resets fields to current playlist values and exits editing
    const cancelEditBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Cancel',
    ) as HTMLButtonElement;
    expect(cancelEditBtn).toBeTruthy();
    await act(async () => {
      cancelEditBtn.click();
    });
    await act(async () => {
      editBtn.click();
    });
    expect((container.querySelector('input[placeholder="Playlist name"]') as HTMLInputElement).value).toBe(
      'Refetched Name',
    );
    expect((container.querySelector('input[placeholder="Description"]') as HTMLInputElement).value).toBe(
      'Refetched Comment',
    );

    // Save meta failure keeps editing open and disables Save while pending
    const pendingSave = createDeferred<void>();
    updateSpy.mockReturnValueOnce(pendingSave.promise);
    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Save Changes'),
    ) as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(
      (
        Array.from(container.querySelectorAll('button')).find((b) =>
          b.textContent?.includes('Save Changes'),
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    await act(async () => {
      pendingSave.reject(new Error('save failed'));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(container.querySelector('input[placeholder="Playlist name"]')).toBeTruthy();

    // Exit edit mode via Edit toggle
    await act(async () => {
      editBtn.click();
    });
    expect(container.querySelector('input[placeholder="Playlist name"]')).toBeNull();

    // Delete failure keeps dialog open and does not navigate away
    const pendingDelete = createDeferred<void>();
    const deleteSpy = vi
      .spyOn(SubsonicClient.prototype, 'deletePlaylist')
      .mockReturnValueOnce(pendingDelete.promise);
    const deleteTriggerBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Delete',
    ) as HTMLButtonElement;
    await act(async () => {
      deleteTriggerBtn.click();
    });
    const confirmDeleteBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Delete Playlist'),
    ) as HTMLButtonElement;
    expect(confirmDeleteBtn).toBeTruthy();
    await act(async () => {
      confirmDeleteBtn.click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(confirmDeleteBtn.disabled).toBe(true);
    await act(async () => {
      pendingDelete.reject(new Error('delete failed'));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(
      Array.from(document.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Delete Playlist'),
      ),
    ).toBeTruthy();

    // Close delete dialog before testing reorder concurrency
    const dialogCancelBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Cancel',
    ) as HTMLButtonElement;
    await act(async () => {
      dialogCancelBtn.click();
    });

    // Trigger reorder while pending -> concurrent reorder/remove actions must be disabled & blocked
    const rows = Array.from(container.querySelectorAll('[draggable]')) as HTMLDivElement[];
    const row0MoveDown = rows[0].querySelector('button[title="Move down"]') as HTMLButtonElement;
    await act(async () => {
      row0MoveDown.click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(replaceSpy).toHaveBeenCalledTimes(1);

    // While reorder is in-flight, action buttons should be disabled and additional remove/reorder blocked
    const updatedRows = Array.from(container.querySelectorAll('[draggable]')) as HTMLDivElement[];
    const row1MoveUp = updatedRows[1].querySelector('button[title="Move up"]') as HTMLButtonElement;
    const row1Remove = updatedRows[1].querySelector('button[title="Remove from playlist"]') as HTMLButtonElement;
    expect(row1MoveUp.disabled).toBe(true);
    expect(row1Remove.disabled).toBe(true);
    expect(updatedRows[0].getAttribute('draggable')).toBe('false');

    await act(async () => {
      row1MoveUp.click();
      row1Remove.click();
    });
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledTimes(1); // Only the earlier saveMeta call, NOT remove

    // Cleanly resolve pending reorder
    await act(async () => {
      pendingReorder.resolve(makePlaylist([s2, s1, s3]));
      await new Promise((r) => setTimeout(r, 0));
    });
  });
});
