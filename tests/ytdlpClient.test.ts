// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { subscribeYtdlpEvents, type YtdlpDownloadJob } from '../src/lib/ytdlp/client';
import { useAuthStore } from '../src/stores/authStore';

function makeJob(id: string, percent = 0): YtdlpDownloadJob {
  return {
    id,
    url: 'https://music.youtube.com/watch?v=test',
    artist: 'Artist',
    album: 'Album',
    title: 'Title',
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
    status: 'downloading',
    stage: 'Downloading',
    percent,
    createdAt: 1,
    updatedAt: 1,
  };
}

function makeChunkStream(chunks: string[]) {
  const encoder = new TextEncoder();
  let index = 0;
  const cancel = vi.fn().mockResolvedValue(undefined);
  const releaseLock = vi.fn();
  const read = vi.fn(async () => {
    if (index < chunks.length) {
      const value = encoder.encode(chunks[index++]);
      return { value, done: false as const };
    }
    return { value: undefined, done: true as const };
  });
  return {
    body: {
      getReader: () => ({ read, cancel, releaseLock }),
    },
    read,
    cancel,
    releaseLock,
  };
}

describe('subscribeYtdlpEvents', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useAuthStore.setState({
      sessions: [
        {
          id: '::alice',
          name: 'Local',
          serverUrl: '/',
          username: 'alice',
          salt: 'abcd',
          token: 'ef01',
        },
      ],
      activeSessionId: '::alice',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('waits with exponential backoff on clean SSE EOF instead of spin-looping at 0ms', async () => {
    let calls = 0;
    const fetchMock = vi.fn().mockImplementation(async () => {
      calls += 1;
      // Safety breaker: if a 0ms spin-loop occurs, abort after 10 calls instead of OOMing
      if (calls > 10) {
        return { ok: false, status: 401, body: null };
      }
      return {
        ok: true,
        status: 200,
        body: makeChunkStream([]).body,
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    const onConnectionChange = vi.fn();
    const unsubscribe = subscribeYtdlpEvents({
      onSnapshot: vi.fn(),
      onJobUpdate: vi.fn(),
      onConnectionChange,
    });

    // Let initial fetch + immediate EOF complete
    await vi.advanceTimersByTimeAsync(100);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onConnectionChange).toHaveBeenNthCalledWith(1, true);
    expect(onConnectionChange).toHaveBeenNthCalledWith(2, false);

    // Should still wait for the initial 2000ms backoff before reconnecting
    await vi.advanceTimersByTimeAsync(1800);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // At 2000ms total, second attempt runs and backs off to 4000ms
    await vi.advanceTimersByTimeAsync(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(3800);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    unsubscribe();
  });

  it('cancels pending backoff timer and reader without firing onConnectionChange(false) after unsubscribe', async () => {
    const pending: { resolve?: (res: { value: undefined; done: true }) => void } = {};
    const cancel = vi.fn().mockResolvedValue(undefined);
    const releaseLock = vi.fn();

    // First call: immediate error to enter backoff; Second call: pending read
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('network blip'))
      .mockImplementationOnce(async () => ({
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: () =>
              new Promise<{ value: undefined; done: true }>((resolve) => {
                pending.resolve = resolve;
              }),
            cancel,
            releaseLock,
          }),
        },
      }));
    vi.stubGlobal('fetch', fetchMock);

    const onConnectionChange = vi.fn();
    const unsubscribe = subscribeYtdlpEvents({
      onSnapshot: vi.fn(),
      onJobUpdate: vi.fn(),
      onConnectionChange,
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(onConnectionChange).toHaveBeenCalledTimes(1);
    expect(onConnectionChange).toHaveBeenCalledWith(false);

    // Unsubscribe during backoff timer -> clears timer and does not reconnect or emit false again
    unsubscribe();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onConnectionChange).toHaveBeenCalledTimes(1);

    // Second subscription: unsubscribe while reader.read() is pending
    onConnectionChange.mockClear();
    const unsubscribe2 = subscribeYtdlpEvents({
      onSnapshot: vi.fn(),
      onJobUpdate: vi.fn(),
      onConnectionChange,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onConnectionChange).toHaveBeenCalledWith(true);

    onConnectionChange.mockClear();
    unsubscribe2();
    pending.resolve?.({ value: undefined, done: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(releaseLock).toHaveBeenCalledTimes(1);
    expect(onConnectionChange).not.toHaveBeenCalled();
  });

  it('parses comment-prefixed SSE blocks and ignores malformed JSON without killing the stream', async () => {
    const firstJob = makeJob('job-1', 25);
    const secondJob = makeJob('job-2', 90);
    const pending: { resolve?: (res: { value: undefined; done: true }) => void } = {};
    const encoder = new TextEncoder();
    const chunks = [
      `: keepalive\nevent: job\ndata: ${JSON.stringify(firstJob)}\n\n`,
      `event: job\ndata: {malformed-json\n\n`,
      `event: job\ndata: ${JSON.stringify(secondJob)}\n\n`,
    ];
    let idx = 0;

    const fetchMock = vi.fn().mockImplementation(async () => ({
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: () => {
            if (idx < chunks.length) {
              return Promise.resolve({ value: encoder.encode(chunks[idx++]), done: false as const });
            }
            return new Promise<{ value: undefined; done: true }>((resolve) => {
              pending.resolve = resolve;
            });
          },
          cancel: vi.fn().mockResolvedValue(undefined),
          releaseLock: vi.fn(),
        }),
      },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const onJobUpdate = vi.fn();
    const onConnectionChange = vi.fn();
    const unsubscribe = subscribeYtdlpEvents({
      onSnapshot: vi.fn(),
      onJobUpdate,
      onConnectionChange,
    });

    await vi.advanceTimersByTimeAsync(0);

    expect(onJobUpdate).toHaveBeenCalledTimes(2);
    expect(onJobUpdate).toHaveBeenNthCalledWith(1, firstJob);
    expect(onJobUpdate).toHaveBeenNthCalledWith(2, secondJob);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onConnectionChange).toHaveBeenCalledWith(true);
    expect(onConnectionChange).not.toHaveBeenCalledWith(false);

    unsubscribe();
    pending.resolve?.({ value: undefined, done: true });
    await vi.advanceTimersByTimeAsync(0);
  });
});
