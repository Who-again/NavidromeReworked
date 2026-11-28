import type { AlbumListType, SubsonicAlbum } from './types';

export const VALID_ALBUM_SORTS: readonly AlbumListType[] = [
  'newest',
  'recent',
  'frequent',
  'alphabeticalByName',
  'alphabeticalByArtist',
  'starred',
  'random',
] as const;

const VALID_SORT_SET = new Set<string>(VALID_ALBUM_SORTS);

export interface AlbumsSearchParams {
  sort?: AlbumListType;
  genre?: string;
  q?: string;
  page?: number;
}

export function parseAlbumsSearch(search: Record<string, unknown>): AlbumsSearchParams {
  const rawSort = typeof search.sort === 'string' ? search.sort.trim() : '';
  const sort = VALID_SORT_SET.has(rawSort) ? (rawSort as AlbumListType) : undefined;

  const rawGenre = typeof search.genre === 'string' ? search.genre.trim() : '';
  const genre = rawGenre && rawGenre !== 'all' ? rawGenre : undefined;

  const rawQ = typeof search.q === 'string' ? search.q : '';
  const q = rawQ.trim() ? rawQ : undefined;

  const rawPageNum =
    typeof search.page === 'number'
      ? search.page
      : typeof search.page === 'string'
        ? Number.parseInt(search.page, 10)
        : Number.NaN;
  const page = Number.isInteger(rawPageNum) && rawPageNum > 1 ? rawPageNum : undefined;

  return { sort, genre, q, page };
}

export function filterAlbumsAcrossCatalog(params: {
  albums: SubsonicAlbum[];
  query?: string;
  genre?: string;
  genreAlbumIds?: ReadonlySet<string> | null;
}): SubsonicAlbum[] {
  const { albums, query, genre, genreAlbumIds } = params;
  const activeGenre = genre && genre !== 'all' ? genre.trim().toLowerCase() : '';
  const trimmedQuery = query?.trim().toLowerCase() ?? '';

  if (!activeGenre && !trimmedQuery) {
    return albums;
  }

  return albums.filter((album) => {
    if (activeGenre) {
      if (genreAlbumIds) {
        if (!genreAlbumIds.has(album.id)) return false;
      } else {
        const directGenre = album.genre?.toLowerCase() === activeGenre;
        const multiGenre = album.genres?.some((g) => g.name.toLowerCase() === activeGenre) ?? false;
        if (!directGenre && !multiGenre) return false;
      }
    }

    if (trimmedQuery) {
      const nameMatch = album.name.toLowerCase().includes(trimmedQuery);
      const artistMatch = (album.displayArtist ?? album.artist ?? '').toLowerCase().includes(trimmedQuery);
      const yearMatch = album.year !== undefined && String(album.year).includes(trimmedQuery);
      if (!nameMatch && !artistMatch && !yearMatch) return false;
    }

    return true;
  });
}

export type PaginationItem = number | 'ellipsis';

export function getPaginationItems(currentPage: number, totalPages: number): PaginationItem[] {
  if (totalPages <= 0) return [];
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }

  const clamped = Math.min(Math.max(currentPage, 1), totalPages);
  const items: PaginationItem[] = [1];

  const windowStart = Math.max(2, clamped - 1);
  const windowEnd = Math.min(totalPages - 1, clamped + 1);

  if (windowStart > 2) {
    items.push('ellipsis');
  }

  for (let p = windowStart; p <= windowEnd; p++) {
    items.push(p);
  }

  if (windowEnd < totalPages - 1) {
    items.push('ellipsis');
  }

  items.push(totalPages);
  return items;
}
