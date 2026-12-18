import { useRef } from 'react';
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import type {
  AlbumListType,
  SearchResult3,
  SubsonicAlbum,
  SubsonicArtist,
  SubsonicPlaylist,
  SubsonicSong,
} from './types';

function useSubsonicClient() {
  const session = useAuthStore((s) => s.getActiveSession());
  const client = useAuthStore((s) => s.getClient());
  return { session, client };
}

export function useMusicFoldersQuery() {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['musicFolders', session?.id],
    queryFn: () => client!.getMusicFolders(),
    enabled: Boolean(client),
    staleTime: 1000 * 60 * 10,
  });
}

export function useExtensionsQuery() {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['extensions', session?.id],
    queryFn: () => client!.getOpenSubsonicExtensions(),
    enabled: Boolean(client),
    staleTime: 1000 * 60 * 10,
  });
}

export function useScanStatusQuery() {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['scanStatus', session?.id],
    queryFn: () => client!.getScanStatus(),
    enabled: Boolean(client),
    refetchInterval: (query) => (query.state.data?.scanning ? 2500 : false),
  });
}

export function useStartScanMutation() {
  const { client } = useSubsonicClient();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => client!.startScan(),
    onSuccess: () => {
      toast.success('Navidrome library scan started');
      qc.invalidateQueries({ queryKey: ['scanStatus'] });
      setTimeout(() => {
        qc.invalidateQueries({ queryKey: ['albums'] });
        qc.invalidateQueries({ queryKey: ['allAlbums'] });
        qc.invalidateQueries({ queryKey: ['genreAlbumIds'] });
        qc.invalidateQueries({ queryKey: ['artists'] });
        qc.invalidateQueries({ queryKey: ['songs'] });
      }, 3500);
    },
    onError: (err: Error) => toast.error(`Scan failed: ${err.message}`),
  });
}

export function useAlbumsQuery(params: {
  type: AlbumListType;
  size?: number;
  offset?: number;
  fromYear?: number;
  toYear?: number;
  genre?: string;
}) {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['albums', session?.id, session?.musicFolderId, params],
    queryFn: () => client!.getAlbumList2(params),
    enabled: Boolean(client),
    staleTime: 1000 * 60 * 2,
  });
}

const ALBUM_CHUNK_SIZE = 500;
const ALBUM_MAX_FETCH = 5000;

export function useAllAlbumsQuery(type: AlbumListType) {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['allAlbums', session?.id, session?.musicFolderId, type],
    queryFn: async () => {
      const seen = new Set<string>();
      const collected = [];
      for (let offset = 0; offset < ALBUM_MAX_FETCH; offset += ALBUM_CHUNK_SIZE) {
        const chunk = await client!.getAlbumList2({
          type,
          size: ALBUM_CHUNK_SIZE,
          offset,
        });
        for (const album of chunk) {
          if (!seen.has(album.id)) {
            seen.add(album.id);
            collected.push(album);
          }
        }
        if (type === 'random' || chunk.length < ALBUM_CHUNK_SIZE) {
          break;
        }
      }
      return collected;
    },
    enabled: Boolean(client),
    staleTime: 1000 * 60 * 2,
    gcTime: 1000 * 60,
  });
}

export function useGenreAlbumIdsQuery(genre?: string) {
  const { session, client } = useSubsonicClient();
  const activeGenre = genre && genre !== 'all' ? genre : undefined;
  return useQuery({
    queryKey: ['genreAlbumIds', session?.id, session?.musicFolderId, activeGenre],
    queryFn: async () => {
      const ids: string[] = [];
      const seen = new Set<string>();
      for (let offset = 0; offset < ALBUM_MAX_FETCH; offset += ALBUM_CHUNK_SIZE) {
        const chunk = await client!.getAlbumList2({
          type: 'byGenre',
          genre: activeGenre,
          size: ALBUM_CHUNK_SIZE,
          offset,
        });
        for (const album of chunk) {
          if (!seen.has(album.id)) {
            seen.add(album.id);
            ids.push(album.id);
          }
        }
        if (chunk.length < ALBUM_CHUNK_SIZE) {
          break;
        }
      }
      return ids;
    },
    enabled: Boolean(client && activeGenre),
    staleTime: 1000 * 60 * 2,
    gcTime: 1000 * 60,
  });
}

export function useAlbumQuery(albumId?: string) {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['album', session?.id, albumId],
    queryFn: () => client!.getAlbum(albumId!),
    enabled: Boolean(client && albumId),
  });
}

export function useArtistsQuery() {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['artists', session?.id, session?.musicFolderId],
    queryFn: () => client!.getArtists(),
    enabled: Boolean(client),
    staleTime: 1000 * 60 * 5,
  });
}

export function useArtistQuery(artistId?: string) {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['artist', session?.id, artistId],
    queryFn: () => client!.getArtist(artistId!),
    enabled: Boolean(client && artistId),
  });
}

export function useArtistInfoQuery(artistId?: string) {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['artistInfo', session?.id, artistId],
    queryFn: () => client!.getArtistInfo2(artistId!),
    enabled: Boolean(client && artistId),
    staleTime: 1000 * 60 * 10,
  });
}

export function useTopSongsQuery(artistName?: string) {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['topSongs', session?.id, artistName],
    queryFn: () => client!.getTopSongs(artistName!, 15),
    enabled: Boolean(client && artistName),
  });
}

export function useGenresQuery() {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['genres', session?.id],
    queryFn: () => client!.getGenres(),
    enabled: Boolean(client),
    staleTime: 1000 * 60 * 5,
  });
}

export function useSongsQuery(genre?: string) {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['songs', session?.id, session?.musicFolderId, genre ?? 'all'],
    queryFn: async () => {
      if (genre) {
        return client!.getSongsByGenre(genre, 500, 0);
      }
      const res = await client!.search3('', { songCount: 1000, albumCount: 0, artistCount: 0 });
      if (res.song && res.song.length > 0) return res.song;
      return client!.getRandomSongs({ size: 200 });
    },
    enabled: Boolean(client),
    staleTime: 1000 * 60 * 2,
    gcTime: 1000 * 60,
  });
}

export function useSearchQuery(query: string) {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['search3', session?.id, session?.musicFolderId, query],
    queryFn: () => client!.search3(query, { artistCount: 8, albumCount: 12, songCount: 25 }),
    enabled: Boolean(client && query.trim().length > 0),
    staleTime: 1000 * 30,
  });
}

export function usePlaylistsQuery() {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['playlists', session?.id],
    queryFn: () => client!.getPlaylists(),
    enabled: Boolean(client),
  });
}

export function usePlaylistQuery(playlistId?: string) {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['playlist', session?.id, playlistId],
    queryFn: () => client!.getPlaylist(playlistId!),
    enabled: Boolean(client && playlistId),
  });
}

export function useStarredQuery() {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['starred', session?.id, session?.musicFolderId],
    queryFn: () => client!.getStarred2(),
    enabled: Boolean(client),
  });
}

export function useLyricsQuery(songId?: string, artist?: string, title?: string) {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['lyrics', session?.id, songId],
    queryFn: () => client!.getLyricsBySongId(songId!, artist, title),
    enabled: Boolean(client && songId),
    staleTime: 1000 * 60 * 30,
  });
}

export function useRadioStationsQuery() {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['radioStations', session?.id],
    queryFn: () => client!.getInternetRadioStations(),
    enabled: Boolean(client),
  });
}

export function useSharesQuery() {
  const { session, client } = useSubsonicClient();
  return useQuery({
    queryKey: ['shares', session?.id],
    queryFn: () => client!.getShares(),
    enabled: Boolean(client),
  });
}

function findStoredTrack(id: string): SubsonicSong | undefined {
  const store = usePlayerStore.getState();
  if (store.currentTrack?.id === id) return store.currentTrack;
  return store.queue.find((t) => t.id === id) ?? store.originalQueue.find((t) => t.id === id);
}

function patchArrayItem<T extends { id: string }>(
  items: T[] | undefined,
  targetId: string,
  patch: Partial<T>,
): T[] | undefined {
  if (!items || !items.some((item) => item.id === targetId)) return items;
  return items.map((item) => (item.id === targetId ? { ...item, ...patch } : item));
}

function patchSongInQueryCaches(
  qc: QueryClient,
  songId: string,
  patch: Partial<Pick<SubsonicSong, 'starred' | 'userRating'>>,
) {
  for (const key of [['songs'], ['topSongs']] as const) {
    qc.setQueriesData<SubsonicSong[]>({ queryKey: key }, (old) =>
      patchArrayItem<SubsonicSong>(old, songId, patch),
    );
  }
  qc.setQueriesData<SubsonicAlbum | null>({ queryKey: ['album'] }, (old) => {
    if (!old?.song) return old;
    const next = patchArrayItem<SubsonicSong>(old.song, songId, patch);
    return next === old.song ? old : { ...old, song: next };
  });
  qc.setQueriesData<SubsonicPlaylist | null>({ queryKey: ['playlist'] }, (old) => {
    if (!old?.entry) return old;
    const next = patchArrayItem<SubsonicSong>(old.entry, songId, patch);
    return next === old.entry ? old : { ...old, entry: next };
  });
  for (const key of [['search3'], ['starred']] as const) {
    qc.setQueriesData<SearchResult3>({ queryKey: key }, (old) => {
      if (!old?.song) return old;
      const next = patchArrayItem<SubsonicSong>(old.song, songId, patch);
      return next === old.song ? old : { ...old, song: next };
    });
  }
}

function patchAlbumInQueryCaches(
  qc: QueryClient,
  albumId: string,
  patch: Partial<Pick<SubsonicAlbum, 'starred' | 'userRating'>>,
) {
  qc.setQueriesData<SubsonicAlbum | null>({ queryKey: ['album'] }, (old) =>
    old && old.id === albumId ? { ...old, ...patch } : old,
  );
  for (const key of [['albums'], ['allAlbums']] as const) {
    qc.setQueriesData<SubsonicAlbum[]>({ queryKey: key }, (old) =>
      patchArrayItem<SubsonicAlbum>(old, albumId, patch),
    );
  }
  qc.setQueriesData<SubsonicArtist | null>({ queryKey: ['artist'] }, (old) => {
    if (!old?.album) return old;
    const next = patchArrayItem<SubsonicAlbum>(old.album, albumId, patch);
    return next === old.album ? old : { ...old, album: next };
  });
  for (const key of [['search3'], ['starred']] as const) {
    qc.setQueriesData<SearchResult3>({ queryKey: key }, (old) => {
      if (!old?.album) return old;
      const next = patchArrayItem<SubsonicAlbum>(old.album, albumId, patch);
      return next === old.album ? old : { ...old, album: next };
    });
  }
}

function patchArtistInQueryCaches(
  qc: QueryClient,
  artistId: string,
  patch: Partial<Pick<SubsonicArtist, 'starred' | 'userRating'>>,
) {
  qc.setQueriesData<SubsonicArtist | null>({ queryKey: ['artist'] }, (old) =>
    old && old.id === artistId ? { ...old, ...patch } : old,
  );
  qc.setQueriesData<SubsonicArtist[]>({ queryKey: ['artists'] }, (old) =>
    patchArrayItem<SubsonicArtist>(old, artistId, patch),
  );
  for (const key of [['search3'], ['starred']] as const) {
    qc.setQueriesData<SearchResult3>({ queryKey: key }, (old) => {
      if (!old?.artist) return old;
      const next = patchArrayItem<SubsonicArtist>(old.artist, artistId, patch);
      return next === old.artist ? old : { ...old, artist: next };
    });
  }
}

export function useToggleStarMutation() {
  const { client } = useSubsonicClient();
  const qc = useQueryClient();
  const seqByKeyRef = useRef(new Map<string, number>());
  return useMutation({
    onMutate: (opts: {
      id?: string;
      albumId?: string;
      artistId?: string;
      currentlyStarred: boolean;
    }) => {
      const entityKey = opts.id
        ? `song:${opts.id}`
        : opts.albumId
          ? `album:${opts.albumId}`
          : opts.artistId
            ? `artist:${opts.artistId}`
            : 'unknown';
      const seq = (seqByKeyRef.current.get(entityKey) ?? 0) + 1;
      seqByKeyRef.current.set(entityKey, seq);
      const prevStarred = opts.id ? findStoredTrack(opts.id)?.starred : undefined;
      if (opts.id) {
        usePlayerStore.getState().patchTrackMetadata(opts.id, {
          starred: opts.currentlyStarred ? undefined : new Date().toISOString(),
        });
      }
      return { prevStarred, entityKey, seq };
    },
    mutationFn: async (opts: {
      id?: string;
      albumId?: string;
      artistId?: string;
      currentlyStarred: boolean;
    }) => {
      if (opts.currentlyStarred) {
        await client!.unstar({ id: opts.id, albumId: opts.albumId, artistId: opts.artistId });
      } else {
        await client!.star({ id: opts.id, albumId: opts.albumId, artistId: opts.artistId });
      }
      return !opts.currentlyStarred;
    },
    onSuccess: (isNowStarred, vars, ctx) => {
      if (ctx && seqByKeyRef.current.get(ctx.entityKey) !== ctx.seq) return;
      toast.success(isNowStarred ? 'Added to Favorites' : 'Removed from Favorites');
      const nextStarred = isNowStarred ? new Date().toISOString() : undefined;
      if (vars.id) {
        patchSongInQueryCaches(qc, vars.id, { starred: nextStarred });
        for (const key of [['album'], ['songs'], ['playlist'], ['topSongs'], ['search3']] as const) {
          qc.invalidateQueries({ queryKey: key, refetchType: 'none' });
        }
      }
      if (vars.albumId) {
        patchAlbumInQueryCaches(qc, vars.albumId, { starred: nextStarred });
        for (const key of [['album'], ['albums'], ['allAlbums'], ['artist'], ['search3']] as const) {
          qc.invalidateQueries({ queryKey: key, refetchType: 'none' });
        }
      }
      if (vars.artistId) {
        patchArtistInQueryCaches(qc, vars.artistId, { starred: nextStarred });
        for (const key of [['artist'], ['artists'], ['search3']] as const) {
          qc.invalidateQueries({ queryKey: key, refetchType: 'none' });
        }
      }
      qc.invalidateQueries({ queryKey: ['starred'] });
    },
    onError: (err: Error, vars, ctx) => {
      if (ctx && seqByKeyRef.current.get(ctx.entityKey) !== ctx.seq) return;
      if (vars.id) {
        usePlayerStore.getState().patchTrackMetadata(vars.id, { starred: ctx?.prevStarred });
      }
      toast.error(err.message);
    },
  });
}

export function useSetRatingMutation() {
  const { client } = useSubsonicClient();
  const qc = useQueryClient();
  const seqByIdRef = useRef(new Map<string, number>());
  return useMutation({
    onMutate: (vars: { id: string; rating: number }) => {
      const seq = (seqByIdRef.current.get(vars.id) ?? 0) + 1;
      seqByIdRef.current.set(vars.id, seq);
      const prevRating = findStoredTrack(vars.id)?.userRating;
      usePlayerStore.getState().patchTrackMetadata(vars.id, {
        userRating: vars.rating > 0 ? vars.rating : undefined,
      });
      return { prevRating, seq };
    },
    mutationFn: ({ id, rating }: { id: string; rating: number }) => client!.setRating(id, rating),
    onSuccess: (_data, vars, ctx) => {
      if (ctx && seqByIdRef.current.get(vars.id) !== ctx.seq) return;
      toast.success(vars.rating > 0 ? `Rated ${vars.rating}★` : 'Rating cleared');
      patchSongInQueryCaches(qc, vars.id, {
        userRating: vars.rating > 0 ? vars.rating : undefined,
      });
      for (const key of [['album'], ['songs'], ['playlist'], ['starred'], ['topSongs'], ['search3']] as const) {
        qc.invalidateQueries({ queryKey: key, refetchType: 'none' });
      }
    },
    onError: (err: Error, vars, ctx) => {
      if (ctx && seqByIdRef.current.get(vars.id) !== ctx.seq) return;
      usePlayerStore.getState().patchTrackMetadata(vars.id, { userRating: ctx?.prevRating });
      toast.error(err.message);
    },
  });
}

export function useCreatePlaylistMutation() {
  const { client } = useSubsonicClient();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, songIds }: { name: string; songIds?: string[] }) =>
      client!.createPlaylist(name, songIds),
    onSuccess: (_data, vars) => {
      toast.success(`Created playlist "${vars.name}"`);
      qc.invalidateQueries({ queryKey: ['playlists'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });
}

export function useUpdatePlaylistMutation() {
  const { client } = useSubsonicClient();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: Parameters<NonNullable<typeof client>['updatePlaylist']>[0]) =>
      client!.updatePlaylist(params),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['playlists'] });
      qc.invalidateQueries({ queryKey: ['playlist'] });
      if (vars.songIdToAdd?.length) {
        toast.success('Added to playlist');
      }
    },
    onError: (err: Error) => toast.error(err.message),
  });
}

export function useReorderPlaylistMutation() {
  const { session, client } = useSubsonicClient();
  const qc = useQueryClient();
  const reorderSeqRef = useRef(0);
  const inFlightRef = useRef(0);
  const baselineRef = useRef<SubsonicPlaylist | null | undefined>(undefined);
  return useMutation({
    onMutate: async (vars: {
      playlistId: string;
      songIds: string[];
      optimisticEntries: SubsonicSong[];
    }) => {
      const seq = ++reorderSeqRef.current;
      const key = ['playlist', session?.id, vars.playlistId] as const;
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<SubsonicPlaylist | null>(key);
      if (inFlightRef.current === 0) {
        baselineRef.current = previous;
      }
      inFlightRef.current += 1;
      if (previous) {
        qc.setQueryData<SubsonicPlaylist>(key, {
          ...previous,
          entry: vars.optimisticEntries,
        });
      }
      return { previous: baselineRef.current, key, seq };
    },
    mutationFn: (vars: {
      playlistId: string;
      songIds: string[];
      optimisticEntries: SubsonicSong[];
    }) => client!.replacePlaylistTracks(vars.playlistId, vars.songIds),
    onSuccess: (updated, _vars, ctx) => {
      inFlightRef.current = Math.max(0, inFlightRef.current - 1);
      if (!ctx || ctx.seq !== reorderSeqRef.current) return;
      baselineRef.current = undefined;
      if (updated) {
        qc.setQueryData(ctx.key, updated);
      } else {
        qc.invalidateQueries({ queryKey: ctx.key });
      }
      qc.invalidateQueries({ queryKey: ['playlists'] });
    },
    onError: (err: Error, _vars, ctx) => {
      inFlightRef.current = Math.max(0, inFlightRef.current - 1);
      if (!ctx || ctx.seq !== reorderSeqRef.current) return;
      const rollback = baselineRef.current ?? ctx.previous;
      baselineRef.current = undefined;
      if (rollback !== undefined) {
        qc.setQueryData(ctx.key, rollback);
      }
      void qc.invalidateQueries({ queryKey: ctx.key });
      toast.error(`Failed to reorder playlist: ${err.message}`);
    },
  });
}

export function useDeletePlaylistMutation() {
  const { session, client } = useSubsonicClient();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => client!.deletePlaylist(id),
    onSuccess: (_data, id) => {
      toast.success('Playlist deleted');
      qc.invalidateQueries({ queryKey: ['playlists'] });
      qc.removeQueries({ queryKey: ['playlist', session?.id, id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });
}

export function useRadioMutations() {
  const { client } = useSubsonicClient();
  const qc = useQueryClient();
  const create = useMutation({
    mutationFn: (params: { name: string; streamUrl: string; homepageUrl?: string }) =>
      client!.createInternetRadioStation(params),
    onSuccess: () => {
      toast.success('Radio station added');
      qc.invalidateQueries({ queryKey: ['radioStations'] });
    },
  });
  const update = useMutation({
    mutationFn: (params: { id: string; name: string; streamUrl: string; homepageUrl?: string }) =>
      client!.updateInternetRadioStation(params),
    onSuccess: () => {
      toast.success('Radio station updated');
      qc.invalidateQueries({ queryKey: ['radioStations'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => client!.deleteInternetRadioStation(id),
    onSuccess: () => {
      toast.success('Radio station deleted');
      qc.invalidateQueries({ queryKey: ['radioStations'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });
  return { create, update, remove };
}

export function useShareMutations() {
  const { client } = useSubsonicClient();
  const qc = useQueryClient();
  const create = useMutation({
    mutationFn: ({ ids, description, expires }: { ids: string[]; description?: string; expires?: number }) =>
      client!.createShare(ids, description, expires),
    onSuccess: () => {
      toast.success('Share link created');
      qc.invalidateQueries({ queryKey: ['shares'] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => client!.deleteShare(id),
    onSuccess: () => {
      toast.success('Share link deleted');
      qc.invalidateQueries({ queryKey: ['shares'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });
  return { create, remove };
}
