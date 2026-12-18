// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { mockToastSuccess, mockToastError, mockToastInfo } = vi.hoisted(() => ({
  mockToastSuccess: vi.fn(),
  mockToastError: vi.fn(),
  mockToastInfo: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: mockToastSuccess,
    error: mockToastError,
    info: mockToastInfo,
  },
}));

const mockStartScanMutate = vi.fn();
vi.mock('@/lib/subsonic/queries', () => ({
  useStartScanMutation: () => ({
    mutate: mockStartScanMutate,
  }),
}));

const mockFetchYtdlpStatus = vi.fn();
const mockSearchYtdlp = vi.fn();
const mockInspectYtdlpUrl = vi.fn();
const mockEnqueueYtdlpDownload = vi.fn();
const mockCancelYtdlpJob = vi.fn();
const mockClearFinishedYtdlpJobs = vi.fn();

type EventHandlers = {
  onSnapshot: (jobs: unknown[]) => void;
  onJobUpdate: (job: unknown) => void;
  onConnectionChange?: (connected: boolean) => void;
};
let capturedHandlers: EventHandlers | null = null;

vi.mock('@/lib/ytdlp/client', () => ({
  fetchYtdlpStatus: (...args: unknown[]) => mockFetchYtdlpStatus(...args),
  searchYtdlp: (...args: unknown[]) => mockSearchYtdlp(...args),
  inspectYtdlpUrl: (...args: unknown[]) => mockInspectYtdlpUrl(...args),
  enqueueYtdlpDownload: (...args: unknown[]) => mockEnqueueYtdlpDownload(...args),
  cancelYtdlpJob: (...args: unknown[]) => mockCancelYtdlpJob(...args),
  clearFinishedYtdlpJobs: (...args: unknown[]) => mockClearFinishedYtdlpJobs(...args),
  subscribeYtdlpEvents: (handlers: EventHandlers) => {
    capturedHandlers = handlers;
    return () => {
      capturedHandlers = null;
    };
  },
}));

import { useAuthStore } from '@/stores/authStore';
import { ImporterView, parseSavedPresets } from '@/routes/ImporterView';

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

describe('ImporterView download archive & duplicate prevention', () => {
  let container: HTMLDivElement;
  let root: Root;
  let qc: QueryClient;

  beforeEach(() => {
    setupDomPolyfills();
    localStorage.clear();
    capturedHandlers = null;
    mockToastSuccess.mockReset();
    mockToastError.mockReset();
    mockToastInfo.mockReset();
    mockStartScanMutate.mockReset();
    mockFetchYtdlpStatus.mockReset().mockResolvedValue({
      ytdlpAvailable: true,
      ytdlpVersion: '2026.12.06',
      ffmpegAvailable: true,
      ffmpegVersion: '7.0',
      musicLibraryPath: '/music',
      musicLibraryWritable: true,
      internalNavidromeUrl: null,
    });
    mockSearchYtdlp.mockReset();
    mockInspectYtdlpUrl.mockReset();
    mockEnqueueYtdlpDownload.mockReset().mockResolvedValue({ job: {} });
    mockCancelYtdlpJob.mockReset().mockResolvedValue({ ok: true });
    mockClearFinishedYtdlpJobs.mockReset().mockResolvedValue({ cleared: 0 });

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
    vi.useRealTimers();
    vi.restoreAllMocks();
    await act(async () => {
      root.unmount();
    });
    container.remove();
    qc.clear();
  });

  async function renderImporter() {
    await act(async () => {
      root.render(
        React.createElement(QueryClientProvider, { client: qc }, React.createElement(ImporterView)),
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }

  async function submitLookup(query: string) {
    const searchInput = container.querySelector('#ytdlp-search') as HTMLInputElement;
    await act(async () => {
      setInputValue(searchInput, query);
    });
    const form = searchInput.closest('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }

  function mockThreeTrackPlaylist() {
    mockInspectYtdlpUrl.mockResolvedValue({
      isPlaylist: true,
      playlistTitle: 'Archive Test Playlist',
      albumArtist: 'Artist A',
      mode: 'playlist',
      hasPlaylist: true,
      isAutoMix: false,
      isAlbumPlaylist: true,
      items: [
        {
          id: 'v1',
          url: 'https://www.youtube.com/watch?v=v1',
          rawTitle: 'Old Track 1',
          artist: 'Artist A',
          albumArtist: 'Artist A',
          album: 'Archive Test Playlist',
          title: 'Old Track 1',
          trackNumber: 1,
          alreadyImported: true,
        },
        {
          id: 'v2',
          url: 'https://www.youtube.com/watch?v=v2',
          rawTitle: 'Old Track 2',
          artist: 'Artist A',
          albumArtist: 'Artist A',
          album: 'Archive Test Playlist',
          title: 'Old Track 2',
          trackNumber: 2,
          alreadyImported: true,
        },
        {
          id: 'v3',
          url: 'https://www.youtube.com/watch?v=v3',
          rawTitle: 'Brand New Track',
          artist: 'Artist A',
          albumArtist: 'Artist A',
          album: 'Archive Test Playlist',
          title: 'Brand New Track',
          trackNumber: 3,
          alreadyImported: false,
        },
      ],
    });
  }

  it('parseSavedPresets defaults missing skipDuplicates to true and preserves explicit false', () => {
    const legacy = parseSavedPresets(JSON.stringify({ audioFormat: 'mp3', autoScan: false }));
    expect(legacy.skipDuplicates).toBe(true);
    expect(legacy.audioFormat).toBe('mp3');
    expect(legacy.autoScan).toBe(false);

    const explicitOff = parseSavedPresets(JSON.stringify({ skipDuplicates: false }));
    expect(explicitOff.skipDuplicates).toBe(false);
  });

  it('flags alreadyImported items, filters bulk import to Import New (N), and disables single import while toggle is ON', async () => {
    mockThreeTrackPlaylist();
    await renderImporter();
    await submitLookup('https://www.youtube.com/playlist?list=PLarchive');

    const badges = Array.from(container.querySelectorAll('[data-slot="badge"]'));
    expect(badges.filter((b) => b.textContent?.trim() === 'Already Imported')).toHaveLength(2);
    expect(badges.some((b) => b.textContent?.trim() === '2 already imported')).toBe(true);

    const buttons = Array.from(container.querySelectorAll('button'));
    const importNewBtn = buttons.find((b) => b.textContent?.includes('Import New (1)')) as HTMLButtonElement;
    expect(importNewBtn).toBeDefined();
    expect(importNewBtn.disabled).toBe(false);

    const importedButtons = buttons.filter((b) => b.textContent?.trim() === 'Imported') as HTMLButtonElement[];
    expect(importedButtons).toHaveLength(2);
    expect(importedButtons.every((b) => b.disabled)).toBe(true);
    expect(
      importedButtons.every((b) =>
        b.parentElement?.tagName === 'SPAN' &&
        b.parentElement.getAttribute('title')?.includes('Skip Already Downloaded'),
      ),
    ).toBe(true);

    const enabledSingleImport = buttons.filter(
      (b) => b.textContent?.trim() === 'Import',
    ) as HTMLButtonElement[];
    expect(enabledSingleImport).toHaveLength(1);
    expect(enabledSingleImport[0].disabled).toBe(false);

    await act(async () => {
      importNewBtn.click();
      await Promise.resolve();
    });

    expect(mockEnqueueYtdlpDownload).toHaveBeenCalledTimes(1);
    expect(mockEnqueueYtdlpDownload).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Brand New Track',
        url: 'https://www.youtube.com/watch?v=v3',
        options: expect.objectContaining({ skipDuplicates: true }),
      }),
    );
  });

  it('toggling Skip Already Downloaded OFF switches to Import All (N) and enables override imports', async () => {
    mockThreeTrackPlaylist();
    await renderImporter();
    await submitLookup('https://www.youtube.com/playlist?list=PLarchive');

    const label = Array.from(container.querySelectorAll('label')).find((l) =>
      l.textContent?.includes('Skip Already Downloaded'),
    );
    expect(label).toBeDefined();
    const checkbox = label!.querySelector('[role="checkbox"]') as HTMLElement;
    expect(checkbox).toBeDefined();

    await act(async () => {
      checkbox.click();
    });

    const buttons = Array.from(container.querySelectorAll('button'));
    const importAllBtn = buttons.find((b) => b.textContent?.includes('Import All (3)')) as HTMLButtonElement;
    expect(importAllBtn).toBeDefined();
    expect(importAllBtn.disabled).toBe(false);

    const singleImportButtons = buttons.filter(
      (b) => b.textContent?.trim() === 'Import',
    ) as HTMLButtonElement[];
    expect(singleImportButtons).toHaveLength(3);
    expect(singleImportButtons.every((b) => !b.disabled)).toBe(true);

    await act(async () => {
      importAllBtn.click();
      await Promise.resolve();
    });

    expect(mockEnqueueYtdlpDownload).toHaveBeenCalledTimes(3);
    for (let i = 1; i <= 3; i++) {
      expect(mockEnqueueYtdlpDownload).toHaveBeenNthCalledWith(
        i,
        expect.objectContaining({
          options: expect.objectContaining({ skipDuplicates: false }),
        }),
      );
    }
  });

  it('SSE completed job with skipDuplicates true marks matching candidate as Already Imported live', async () => {
    mockThreeTrackPlaylist();
    await renderImporter();
    await submitLookup('https://www.youtube.com/playlist?list=PLarchive');
    expect(capturedHandlers).not.toBeNull();

    await act(async () => {
      capturedHandlers!.onJobUpdate({
        id: 'job-v3',
        url: 'https://music.youtube.com/watch?v=v3',
        artist: 'Artist A',
        album: 'Archive Test Playlist',
        title: 'Brand New Track',
        options: {
          audioFormat: 'opus',
          embedMetadata: true,
          embedThumbnail: true,
          squareCropThumbnail: true,
          writeSyncedLyrics: true,
          sponsorBlock: false,
          organizeByArtistAlbum: true,
          autoScan: false,
          skipDuplicates: true,
        },
        status: 'completed',
        stage: 'Imported to library',
        percent: 100,
        createdAt: 1,
        updatedAt: 2,
      });
    });

    const badges = Array.from(container.querySelectorAll('[data-slot="badge"]'));
    expect(badges.filter((b) => b.textContent?.trim() === 'Already Imported')).toHaveLength(3);

    const importNewZeroBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Import New (0)'),
    ) as HTMLButtonElement;
    expect(importNewZeroBtn).toBeDefined();
    expect(importNewZeroBtn.disabled).toBe(true);
  });

  it('SSE skipped job renders skipped state without triggering autoScan or error toast, supports Retry and Clear Finished', async () => {
    await renderImporter();
    expect(capturedHandlers).not.toBeNull();

    vi.useFakeTimers();

    await act(async () => {
      capturedHandlers!.onJobUpdate({
        id: 'job-skip-1',
        url: 'https://www.youtube.com/watch?v=v1',
        artist: 'Artist A',
        album: 'Archive Test Playlist',
        title: 'Old Track 1',
        options: {
          audioFormat: 'opus',
          embedMetadata: true,
          embedThumbnail: true,
          squareCropThumbnail: true,
          writeSyncedLyrics: true,
          sponsorBlock: false,
          organizeByArtistAlbum: true,
          autoScan: true,
          skipDuplicates: true,
        },
        status: 'skipped',
        stage: 'Already downloaded (skipped)',
        percent: 100,
        createdAt: 1,
        updatedAt: 2,
      });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500);
    });

    expect(container.textContent).toContain('Already downloaded (skipped)');
    expect(mockToastError).not.toHaveBeenCalled();
    expect(mockStartScanMutate).not.toHaveBeenCalled();

    const clearFinishedBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Clear Finished'),
    );
    expect(clearFinishedBtn).toBeDefined();

    const retryBtn = container.querySelector('button[aria-label="Retry Old Track 1"]');
    expect(retryBtn).not.toBeNull();
  });

  it('paginates rendered cards at 50 for large playlists while Import All queues all 60 tracks', async () => {
    const items = Array.from({ length: 60 }, (_, idx) => ({
      id: `big-${idx + 1}`,
      url: `https://www.youtube.com/watch?v=big-${idx + 1}`,
      rawTitle: `Track ${idx + 1}`,
      artist: 'Artist A',
      albumArtist: 'Artist A',
      album: 'Mega Playlist',
      title: `Track ${idx + 1}`,
      trackNumber: idx + 1,
      alreadyImported: false,
    }));
    mockInspectYtdlpUrl.mockResolvedValue({
      isPlaylist: true,
      playlistTitle: 'Mega Playlist',
      albumArtist: 'Artist A',
      mode: 'playlist',
      hasPlaylist: true,
      isAutoMix: false,
      isAlbumPlaylist: false,
      items,
    });

    await renderImporter();
    await submitLookup('https://www.youtube.com/playlist?list=PLmega60');

    expect(container.querySelectorAll('input[name="title"]')).toHaveLength(50);

    const buttons = Array.from(container.querySelectorAll('button'));
    const importAllBtn = buttons.find((b) =>
      b.textContent?.includes('Import All (60)'),
    ) as HTMLButtonElement;
    expect(importAllBtn).toBeDefined();

    const showMoreBtn = buttons.find((b) =>
      b.textContent?.includes('10 remaining'),
    ) as HTMLButtonElement;
    expect(showMoreBtn).toBeDefined();
    expect(buttons.some((b) => b.textContent?.includes('Show All (60)'))).toBe(true);

    await act(async () => {
      importAllBtn.click();
      await Promise.resolve();
    });
    expect(mockEnqueueYtdlpDownload).toHaveBeenCalledTimes(60);

    await act(async () => {
      showMoreBtn.click();
    });
    expect(container.querySelectorAll('input[name="title"]')).toHaveLength(60);
    expect(
      Array.from(container.querySelectorAll('button')).some((b) =>
        b.textContent?.includes('remaining'),
      ),
    ).toBe(false);
  });
});
