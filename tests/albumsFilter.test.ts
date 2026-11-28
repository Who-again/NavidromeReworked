import { describe, expect, it } from 'vitest';
import {
  filterAlbumsAcrossCatalog,
  getPaginationItems,
  parseAlbumsSearch,
} from '../src/lib/subsonic/albumsFilter';
import type { SubsonicAlbum } from '../src/lib/subsonic/types';

function makeAlbum(id: string, name: string, artist: string, genre?: string, year = 2024): SubsonicAlbum {
  return {
    id,
    name,
    artist,
    genre,
    year,
    songCount: 10,
    duration: 2400,
  };
}

describe('albumsFilter helpers', () => {
  it('parses and sanitizes URL search parameters for /albums', () => {
    expect(parseAlbumsSearch({ sort: 'recent', genre: 'Synthwave', q: 'daft', page: '3' })).toEqual({
      sort: 'recent',
      genre: 'Synthwave',
      q: 'daft',
      page: 3,
    });

    expect(parseAlbumsSearch({ sort: 'bogus', genre: 'all', q: '   ', page: '0' })).toEqual({
      sort: undefined,
      genre: undefined,
      q: undefined,
      page: undefined,
    });
  });

  it('filters across all pages while preserving sort order and intersecting genre IDs', () => {
    const catalog = [
      makeAlbum('a1', 'Dawn FM', 'The Weeknd', 'Pop', 2022),
      ...Array.from({ length: 60 }, (_, i) =>
        makeAlbum(`filler-${i}`, `Track Set ${i}`, `Artist ${i}`, 'Ambient', 2020),
      ),
      makeAlbum('a99', 'Discovery', 'Daft Punk', 'Electronic', 2001),
      makeAlbum('a100', 'Discovery (Club Mix)', 'Daft Punk', 'Pop', 2001),
    ];

    // Cross-page search finds items far beyond page 1 (index > 48)
    const searchHits = filterAlbumsAcrossCatalog({
      albums: catalog,
      query: 'daft',
    });
    expect(searchHits.map((a) => a.id)).toEqual(['a99', 'a100']);

    // Search + Genre ID set intersects accurately while keeping catalog sort order
    const genreAndSearch = filterAlbumsAcrossCatalog({
      albums: catalog,
      query: 'discovery',
      genre: 'Electronic',
      genreAlbumIds: new Set(['a99']),
    });
    expect(genreAndSearch.map((a) => a.id)).toEqual(['a99']);

    // Fallback genre match by album metadata when genreAlbumIds is omitted
    const fallbackGenre = filterAlbumsAcrossCatalog({
      albums: catalog,
      genre: 'pop',
    });
    expect(fallbackGenre.map((a) => a.id)).toEqual(['a1', 'a100']);
  });

  it('generates compact numbered pagination items with ellipsis boundaries', () => {
    expect(getPaginationItems(1, 1)).toEqual([1]);
    expect(getPaginationItems(3, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(getPaginationItems(1, 12)).toEqual([1, 2, 'ellipsis', 12]);
    expect(getPaginationItems(6, 12)).toEqual([1, 'ellipsis', 5, 6, 7, 'ellipsis', 12]);
    expect(getPaginationItems(12, 12)).toEqual([1, 'ellipsis', 11, 12]);
  });
});
