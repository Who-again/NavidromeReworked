// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

const mockFetchYtdlpStatus = vi.fn();
const mockSearchYtdlp = vi.fn();
const mockInspectYtdlpUrl = vi.fn();
const mockEnqueueYtdlpDownload = vi.fn();
const mockCancelYtdlpJob = vi.fn();
const mockClearFinishedYtdlpJobs = vi.fn();

vi.mock('@/lib/ytdlp/client', () => ({
  fetchYtdlpStatus: (...args: unknown[]) => mockFetchYtdlpStatus(...args),
  searchYtdlp: (...args: unknown[]) => mockSearchYtdlp(...args),
  inspectYtdlpUrl: (...args: unknown[]) => mockInspectYtdlpUrl(...args),
  enqueueYtdlpDownload: (...args: unknown[]) => mockEnqueueYtdlpDownload(...args),
  cancelYtdlpJob: (...args: unknown[]) => mockCancelYtdlpJob(...args),
  clearFinishedYtdlpJobs: (...args: unknown[]) => mockClearFinishedYtdlpJobs(...args),
  subscribeYtdlpEvents: () => () => {},
}));

import { useAuthStore } from '@/stores/authStore';
import { ImporterView } from '@/routes/ImporterView';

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

describe('ImporterView albumArtist grouping', () => {
  let container: HTMLDivElement;
  let root: Root;
  let qc: QueryClient;

  beforeEach(() => {
    setupDomPolyfills();
    localStorage.clear();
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

  it('sends unified albumArtist while preserving per-track artists on Import All', async () => {
    mockInspectYtdlpUrl.mockResolvedValue({
      isPlaylist: true,
      playlistTitle: 'Album A',
      albumArtist: 'Various Artists',
      mode: 'playlist',
      hasPlaylist: true,
      isAutoMix: false,
      isAlbumPlaylist: false,
      items: [
        {
          id: 't1',
          url: 'https://music.youtube.com/watch?v=t1',
          rawTitle: 'Song 1',
          artist: 'Artist 1',
          albumArtist: 'Various Artists',
          album: 'Album A',
          title: 'Song 1',
          trackNumber: 1,
        },
        {
          id: 't2',
          url: 'https://music.youtube.com/watch?v=t2',
          rawTitle: 'Song 2',
          artist: 'Artist 2',
          albumArtist: 'Various Artists',
          album: 'Album A',
          title: 'Song 2',
          trackNumber: 2,
        },
        {
          id: 't3',
          url: 'https://music.youtube.com/watch?v=t3',
          rawTitle: 'Song 3',
          artist: 'Artist 3',
          albumArtist: 'Various Artists',
          album: 'Album A',
          title: 'Song 3',
          trackNumber: 3,
        },
      ],
    });

    await renderImporter();
    await submitLookup('https://music.youtube.com/playlist?list=PLalbumA');

    const batchAlbumArtist = container.querySelector('#batch-album-artist') as HTMLInputElement;
    const batchAlbum = container.querySelector('#batch-album') as HTMLInputElement;
    const batchArtist = container.querySelector('#batch-artist') as HTMLInputElement;
    expect(batchAlbumArtist.value).toBe('Various Artists');
    expect(batchAlbum.value).toBe('Album A');
    expect(batchArtist.value).toBe('');

    const importAllBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Import All'),
    ) as HTMLButtonElement;
    expect(importAllBtn).toBeDefined();

    await act(async () => {
      importAllBtn.click();
      await Promise.resolve();
    });

    expect(mockEnqueueYtdlpDownload).toHaveBeenCalledTimes(3);
    expect(mockEnqueueYtdlpDownload).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        artist: 'Artist 1',
        albumArtist: 'Various Artists',
        album: 'Album A',
        title: 'Song 1',
      }),
    );
    expect(mockEnqueueYtdlpDownload).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        artist: 'Artist 2',
        albumArtist: 'Various Artists',
        album: 'Album A',
        title: 'Song 2',
      }),
    );
    expect(mockEnqueueYtdlpDownload).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        artist: 'Artist 3',
        albumArtist: 'Various Artists',
        album: 'Album A',
        title: 'Song 3',
      }),
    );
  });

  it('Batch Album Artist and Batch Album update albumArtist without overwriting individual track artists', async () => {
    mockInspectYtdlpUrl.mockResolvedValue({
      isPlaylist: true,
      playlistTitle: 'OST',
      albumArtist: 'Various Artists',
      mode: 'playlist',
      hasPlaylist: true,
      isAutoMix: false,
      isAlbumPlaylist: false,
      items: [
        {
          id: 's1',
          url: 'https://music.youtube.com/watch?v=s1',
          rawTitle: 'Track 1',
          artist: 'Artist 1',
          albumArtist: 'Various Artists',
          album: 'OST',
          title: 'Track 1',
        },
        {
          id: 's2',
          url: 'https://music.youtube.com/watch?v=s2',
          rawTitle: 'Track 2',
          artist: 'Artist 2',
          albumArtist: 'Various Artists',
          album: 'OST',
          title: 'Track 2',
        },
        {
          id: 's3',
          url: 'https://music.youtube.com/watch?v=s3',
          rawTitle: 'Track 3',
          artist: 'Artist 3',
          albumArtist: 'Various Artists',
          album: 'OST',
          title: 'Track 3',
        },
      ],
    });

    await renderImporter();
    await submitLookup('https://music.youtube.com/playlist?list=PLost');

    const batchAlbumArtist = container.querySelector('#batch-album-artist') as HTMLInputElement;
    const batchAlbum = container.querySelector('#batch-album') as HTMLInputElement;
    await act(async () => {
      setInputValue(batchAlbumArtist, 'Soundtrack Composer');
      setInputValue(batchAlbum, 'OST Vol. 1');
    });

    const applyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Apply to All'),
    ) as HTMLButtonElement;
    await act(async () => {
      applyBtn.click();
    });

    const importAllBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Import All'),
    ) as HTMLButtonElement;
    await act(async () => {
      importAllBtn.click();
      await Promise.resolve();
    });

    expect(mockEnqueueYtdlpDownload).toHaveBeenCalledTimes(3);
    expect(mockEnqueueYtdlpDownload).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        artist: 'Artist 1',
        albumArtist: 'Soundtrack Composer',
        album: 'OST Vol. 1',
      }),
    );
    expect(mockEnqueueYtdlpDownload).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        artist: 'Artist 2',
        albumArtist: 'Soundtrack Composer',
        album: 'OST Vol. 1',
      }),
    );
    expect(mockEnqueueYtdlpDownload).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        artist: 'Artist 3',
        albumArtist: 'Soundtrack Composer',
        album: 'OST Vol. 1',
      }),
    );
  });

  it('setting only Batch Album on multi-artist search results unifies albumArtist to Various Artists', async () => {
    mockSearchYtdlp.mockResolvedValue({
      items: [
        {
          id: 'x1',
          url: 'https://music.youtube.com/watch?v=x1',
          rawTitle: 'Song X',
          artist: 'Artist X',
          albumArtist: 'Artist X',
          album: 'Song X',
          title: 'Song X',
        },
        {
          id: 'y1',
          url: 'https://music.youtube.com/watch?v=y1',
          rawTitle: 'Song Y',
          artist: 'Artist Y',
          albumArtist: 'Artist Y',
          album: 'Song Y',
          title: 'Song Y',
        },
      ],
    });

    await renderImporter();
    await submitLookup('compilation tracks');

    const batchAlbum = container.querySelector('#batch-album') as HTMLInputElement;
    const batchAlbumArtist = container.querySelector('#batch-album-artist') as HTMLInputElement;
    await act(async () => {
      setInputValue(batchAlbum, 'Compilation Z');
    });

    const applyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Apply to All'),
    ) as HTMLButtonElement;
    await act(async () => {
      applyBtn.click();
    });

    expect(batchAlbumArtist.value).toBe('Various Artists');
    const albumArtistInputs = Array.from(
      container.querySelectorAll('input[name="albumArtist"]'),
    ) as HTMLInputElement[];
    expect(albumArtistInputs).toHaveLength(2);
    expect(albumArtistInputs[0].value).toBe('Various Artists');
    expect(albumArtistInputs[1].value).toBe('Various Artists');
  });
});
