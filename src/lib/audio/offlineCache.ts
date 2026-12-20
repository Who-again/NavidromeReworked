import type { SubsonicClient } from '@/lib/subsonic/client';
import type { SubsonicSong } from '@/lib/subsonic/types';

export const OFFLINE_CACHE_NAME = 'nr-offline-audio-v1';
export const OFFLINE_INDEX_KEY = 'nr-offline-index-v1';

export interface PinnedCollectionRecord {
  id: string;
  label: string;
  songIds: string[];
  urls: string[];
  sizeBytes: number;
  songCount: number;
  pinnedAt: string;
}

export interface PinCollectionResult {
  pinned: PinnedCollectionRecord;
  cachedCount: number;
  skippedCount: number;
  overBudget: boolean;
}

interface OfflineIndexPayload {
  version: 1;
  collections: PinnedCollectionRecord[];
  urlSizes: Record<string, number>;
}

function createEmptyIndex(): OfflineIndexPayload {
  return {
    version: 1,
    collections: [],
    urlSizes: {},
  };
}

function sanitizeCollection(raw: unknown): PinnedCollectionRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Partial<PinnedCollectionRecord>;
  if (typeof item.id !== 'string' || !item.id.trim()) return null;
  if (typeof item.label !== 'string' || !item.label.trim()) return null;

  const songIds = Array.isArray(item.songIds)
    ? item.songIds.filter((v): v is string => typeof v === 'string' && v.length > 0)
    : [];
  const urls = Array.isArray(item.urls)
    ? item.urls.filter((v): v is string => typeof v === 'string' && v.length > 0)
    : [];
  const sizeBytes =
    typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes) && item.sizeBytes >= 0
      ? item.sizeBytes
      : 0;
  const songCount =
    typeof item.songCount === 'number' && Number.isFinite(item.songCount) && item.songCount >= 0
      ? Math.floor(item.songCount)
      : songIds.length;
  const pinnedAt =
    typeof item.pinnedAt === 'string' && item.pinnedAt.trim()
      ? item.pinnedAt
      : new Date().toISOString();

  return {
    id: item.id,
    label: item.label,
    songIds,
    urls,
    sizeBytes,
    songCount,
    pinnedAt,
  };
}

function readIndex(): OfflineIndexPayload {
  if (typeof localStorage === 'undefined') return createEmptyIndex();
  try {
    const raw = localStorage.getItem(OFFLINE_INDEX_KEY);
    if (!raw) return createEmptyIndex();
    const parsed: unknown = JSON.parse(raw);

    // Support both the versioned object index and a legacy bare array.
    if (Array.isArray(parsed)) {
      return {
        version: 1,
        collections: parsed
          .map(sanitizeCollection)
          .filter((entry): entry is PinnedCollectionRecord => entry !== null),
        urlSizes: {},
      };
    }

    if (!parsed || typeof parsed !== 'object') return createEmptyIndex();
    const obj = parsed as Partial<OfflineIndexPayload>;
    const collections = Array.isArray(obj.collections)
      ? obj.collections
          .map(sanitizeCollection)
          .filter((entry): entry is PinnedCollectionRecord => entry !== null)
      : [];

    const urlSizes: Record<string, number> = {};
    if (obj.urlSizes && typeof obj.urlSizes === 'object') {
      for (const [key, val] of Object.entries(obj.urlSizes)) {
        if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
          urlSizes[key] = val;
        }
      }
    }

    return {
      version: 1,
      collections,
      urlSizes,
    };
  } catch {
    return createEmptyIndex();
  }
}

function writeIndex(index: OfflineIndexPayload): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(OFFLINE_INDEX_KEY, JSON.stringify(index));
  } catch {
    // Ignore storage quota errors so cache cleanup can still proceed.
  }
}

export function isOfflineCacheSupported(): boolean {
  return typeof window !== 'undefined' && 'caches' in window && typeof caches.open === 'function';
}

export function getPinnedCollections(): PinnedCollectionRecord[] {
  return readIndex().collections;
}

export function getOfflineUsageBytes(): number {
  const index = readIndex();
  const knownUrlKeys = Object.keys(index.urlSizes);
  if (knownUrlKeys.length > 0) {
    const referencedUrls = new Set<string>();
    for (const col of index.collections) {
      for (const url of col.urls) {
        referencedUrls.add(url);
      }
    }
    let total = 0;
    for (const url of referencedUrls) {
      total += index.urlSizes[url] ?? 0;
    }
    if (total > 0) return total;
  }
  return index.collections.reduce((sum, col) => sum + col.sizeBytes, 0);
}

function getOtherReferencedUrls(collections: PinnedCollectionRecord[], excludeId: string): Set<string> {
  const refs = new Set<string>();
  for (const col of collections) {
    if (col.id === excludeId) continue;
    for (const url of col.urls) {
      refs.add(url);
    }
  }
  return refs;
}

async function readResponseByteLength(response: Response): Promise<number> {
  const header = response.headers.get('content-length');
  if (header) {
    const parsed = Number.parseInt(header, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  try {
    const buffer = await response.clone().arrayBuffer();
    return buffer.byteLength;
  } catch {
    return 0;
  }
}

async function deleteUnusedUrls(cache: Cache, candidateUrls: Iterable<string>, keepUrls: Set<string>): Promise<void> {
  for (const url of candidateUrls) {
    if (keepUrls.has(url)) continue;
    await cache.delete(url).catch(() => false);
  }
}

export async function pinCollectionOffline(
  id: string,
  label: string,
  songs: SubsonicSong[],
  client: SubsonicClient,
  budgetMb: number,
): Promise<PinCollectionResult> {
  const cleanId = id.trim();
  const cleanLabel = label.trim() || cleanId;
  if (!cleanId) {
    throw new Error('Collection id is required to pin offline');
  }
  if (!isOfflineCacheSupported()) {
    throw new Error('Offline Cache Storage requires HTTPS or localhost');
  }

  const cache = await caches.open(OFFLINE_CACHE_NAME);
  const index = readIndex();
  const previous = index.collections.find((c) => c.id === cleanId);
  const otherRefs = getOtherReferencedUrls(index.collections, cleanId);

  const budgetBytes =
    Number.isFinite(budgetMb) && budgetMb > 0 ? Math.floor(budgetMb * 1024 * 1024) : 0;

  let currentOtherBytes = 0;
  for (const url of otherRefs) {
    currentOtherBytes += index.urlSizes[url] ?? 0;
  }

  const nextUrls: string[] = [];
  const nextUrlSet = new Set<string>();
  const nextSongIds: string[] = [];
  const nextUrlSizes: Record<string, number> = { ...index.urlSizes };

  let addedBytes = 0;
  let collectionBytes = 0;
  let cachedCount = 0;
  let skippedCount = 0;
  let overBudget = false;
  const cachedCovers = new Set<string>();

  for (const song of songs) {
    if (!song?.id) {
      skippedCount += 1;
      continue;
    }

    const streamUrl = client.getStreamUrl(song.id);
    if (nextUrlSet.has(streamUrl)) {
      nextSongIds.push(song.id);
      cachedCount += 1;
      continue;
    }

    // Reuse an already-cached shared URL from another pinned collection without re-downloading.
    if (otherRefs.has(streamUrl)) {
      const existing = await cache.match(streamUrl, { ignoreVary: true }).catch(() => undefined);
      if (existing) {
        const size = nextUrlSizes[streamUrl] ?? (await readResponseByteLength(existing));
        nextUrlSizes[streamUrl] = size;
        nextUrls.push(streamUrl);
        nextUrlSet.add(streamUrl);
        nextSongIds.push(song.id);
        collectionBytes += size;
        cachedCount += 1;
        continue;
      }
    }

    if (budgetBytes <= 0 || currentOtherBytes + addedBytes >= budgetBytes) {
      overBudget = true;
      skippedCount += 1;
      continue;
    }

    try {
      const res = await fetch(streamUrl);
      if (!res.ok) {
        skippedCount += 1;
        continue;
      }
      const size = await readResponseByteLength(res);
      if (currentOtherBytes + addedBytes + size > budgetBytes) {
        overBudget = true;
        skippedCount += 1;
        continue;
      }
      await cache.put(streamUrl, res);
      nextUrlSizes[streamUrl] = size;
      nextUrls.push(streamUrl);
      nextUrlSet.add(streamUrl);
      nextSongIds.push(song.id);
      addedBytes += size;
      collectionBytes += size;
      cachedCount += 1;

      const coverArtId = song.coverArt ?? song.albumId;
      if (coverArtId && !cachedCovers.has(coverArtId)) {
        cachedCovers.add(coverArtId);
        const coverUrl = client.getCoverArtUrl(coverArtId, 400);
        if (coverUrl && !nextUrlSet.has(coverUrl)) {
          try {
            if (otherRefs.has(coverUrl)) {
              const existingCover = await cache.match(coverUrl, { ignoreVary: true });
              if (existingCover) {
                const coverSize = nextUrlSizes[coverUrl] ?? (await readResponseByteLength(existingCover));
                nextUrlSizes[coverUrl] = coverSize;
                nextUrls.push(coverUrl);
                nextUrlSet.add(coverUrl);
                collectionBytes += coverSize;
                continue;
              }
            }
            const coverRes = await fetch(coverUrl);
            if (coverRes.ok) {
              const coverSize = await readResponseByteLength(coverRes);
              if (currentOtherBytes + addedBytes + coverSize <= budgetBytes) {
                await cache.put(coverUrl, coverRes);
                nextUrlSizes[coverUrl] = coverSize;
                nextUrls.push(coverUrl);
                nextUrlSet.add(coverUrl);
                addedBytes += coverSize;
                collectionBytes += coverSize;
              }
            }
          } catch {
            // Cover art is best-effort so audio caching still completes.
          }
        }
      }
    } catch {
      skippedCount += 1;
    }
  }

  if (songs.length > 0 && cachedCount === 0) {
    const emptyPinned: PinnedCollectionRecord = {
      id: cleanId,
      label: cleanLabel,
      songIds: [],
      urls: [],
      sizeBytes: 0,
      songCount: 0,
      pinnedAt: new Date().toISOString(),
    };
    return {
      pinned: emptyPinned,
      cachedCount: 0,
      skippedCount,
      overBudget,
    };
  }

  const pinned: PinnedCollectionRecord = {
    id: cleanId,
    label: cleanLabel,
    songIds: nextSongIds,
    urls: nextUrls,
    sizeBytes: collectionBytes,
    songCount: nextSongIds.length,
    pinnedAt: new Date().toISOString(),
  };

  const keepUrls = new Set<string>([...otherRefs, ...nextUrls]);
  if (previous) {
    await deleteUnusedUrls(cache, previous.urls, keepUrls);
  }

  for (const url of Object.keys(nextUrlSizes)) {
    if (!keepUrls.has(url)) {
      delete nextUrlSizes[url];
    }
  }

  const nextCollections = [
    pinned,
    ...index.collections.filter((col) => col.id !== cleanId),
  ];

  writeIndex({
    version: 1,
    collections: nextCollections,
    urlSizes: nextUrlSizes,
  });

  return {
    pinned,
    cachedCount,
    skippedCount,
    overBudget,
  };
}

export async function unpinCollectionOffline(id: string): Promise<boolean> {
  const index = readIndex();
  const target = index.collections.find((col) => col.id === id);
  if (!target) return false;

  const remaining = index.collections.filter((col) => col.id !== id);
  const keepUrls = new Set<string>();
  for (const col of remaining) {
    for (const url of col.urls) {
      keepUrls.add(url);
    }
  }

  if (isOfflineCacheSupported()) {
    try {
      const cache = await caches.open(OFFLINE_CACHE_NAME);
      await deleteUnusedUrls(cache, target.urls, keepUrls);
    } catch {
      // Proceed with index update even if Cache Storage delete fails.
    }
  }

  const nextUrlSizes: Record<string, number> = {};
  for (const [url, size] of Object.entries(index.urlSizes)) {
    if (keepUrls.has(url)) {
      nextUrlSizes[url] = size;
    }
  }

  writeIndex({
    version: 1,
    collections: remaining,
    urlSizes: nextUrlSizes,
  });
  return true;
}

export async function clearAllOfflineCache(): Promise<void> {
  if (isOfflineCacheSupported()) {
    await caches.delete(OFFLINE_CACHE_NAME).catch(() => false);
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(OFFLINE_INDEX_KEY);
    } catch {
      // Ignore storage removal errors.
    }
  }
}

export function activateWaitingServiceWorker(registration: ServiceWorkerRegistration): void {
  registration.waiting?.postMessage({ type: 'SKIP_WAITING' });
}

export async function registerServiceWorker(options?: {
  onUpdate?: (registration: ServiceWorkerRegistration) => void;
}): Promise<ServiceWorkerRegistration | null> {
  if (
    typeof window === 'undefined' ||
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator)
  ) {
    return null;
  }

  try {
    const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    registration.addEventListener('updatefound', () => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener('statechange', () => {
        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
          options?.onUpdate?.(registration);
        }
      });
    });
    return registration;
  } catch {
    return null;
  }
}
