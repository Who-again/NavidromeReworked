import { buildSubsonicUrl, type ServerSession } from './auth';
import type {
  AlbumListType,
  ArtistInfo2,
  InternetRadioStation,
  MusicFolder,
  OpenSubsonicExtension,
  ScanStatus,
  SearchResult3,
  StructuredLyrics,
  SubsonicAlbum,
  SubsonicArtist,
  SubsonicGenre,
  SubsonicPlaylist,
  SubsonicResponse,
  SubsonicShare,
  SubsonicSong,
} from './types';

export class SubsonicApiError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = 'SubsonicApiError';
    this.code = code;
  }
}

export function parseLrcText(raw: string): StructuredLyrics {
  const lines = raw.split(/\r?\n/);
  const parsed: { start?: number; value: string }[] = [];
  let hasTimestamps = false;
  const tagPattern = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;

  for (const line of lines) {
    const matches = Array.from(line.matchAll(tagPattern));
    if (matches.length > 0) {
      hasTimestamps = true;
      const text = line.replace(tagPattern, '').trim();
      for (const m of matches) {
        const mins = Number(m[1]);
        const secs = Number(m[2]);
        const fracRaw = m[3] ?? '0';
        const ms = Number(fracRaw.padEnd(3, '0').slice(0, 3));
        const start = mins * 60_000 + secs * 1000 + ms;
        parsed.push({ start, value: text });
      }
    } else if (line.trim() && !/^\[[a-zA-Z]+:.*\]$/.test(line.trim())) {
      parsed.push({ value: line.trim() });
    }
  }

  if (hasTimestamps) {
    parsed.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
  }

  return {
    synced: hasTimestamps,
    line: parsed,
  };
}

export class SubsonicClient {
  constructor(private readonly session: ServerSession) {}

  private async request<T>(
    endpoint: string,
    params: Record<string, string | number | boolean | undefined | null> = {},
    extraParams?: URLSearchParams,
    method: 'GET' | 'POST' = 'GET',
  ): Promise<SubsonicResponse<T>['subsonic-response']> {
    let url = buildSubsonicUrl(this.session, endpoint, params);
    let res: Response;
    if (method === 'POST') {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: extraParams?.toString() ?? '',
      });
    } else {
      if (extraParams) {
        const qs = extraParams.toString();
        if (qs) url += `&${qs}`;
      }
      res = await fetch(url, { method: 'GET' });
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    }

    const json = (await res.json()) as SubsonicResponse<T>;
    const body = json['subsonic-response'];
    if (!body) {
      throw new Error('Invalid Subsonic server response');
    }
    if (body.status === 'failed' || body.error) {
      throw new SubsonicApiError(body.error?.code ?? 0, body.error?.message ?? 'Subsonic request failed');
    }
    return body;
  }

  async ping() {
    return this.request<Record<string, never>>('ping');
  }

  async getOpenSubsonicExtensions(): Promise<OpenSubsonicExtension[]> {
    const res = await this.request<{ openSubsonicExtensions?: OpenSubsonicExtension[] }>('getOpenSubsonicExtensions');
    return res.openSubsonicExtensions ?? [];
  }

  async getMusicFolders(): Promise<MusicFolder[]> {
    const res = await this.request<{ musicFolders?: { musicFolder?: MusicFolder[] } }>('getMusicFolders');
    return res.musicFolders?.musicFolder ?? [];
  }

  async startScan(): Promise<ScanStatus> {
    const res = await this.request<{ scanStatus?: ScanStatus }>('startScan');
    return res.scanStatus ?? { scanning: true };
  }

  async getScanStatus(): Promise<ScanStatus> {
    const res = await this.request<{ scanStatus?: ScanStatus }>('getScanStatus');
    return res.scanStatus ?? { scanning: false };
  }

  async getAlbumList2(params: {
    type: AlbumListType;
    size?: number;
    offset?: number;
    fromYear?: number;
    toYear?: number;
    genre?: string;
    musicFolderId?: string;
  }): Promise<SubsonicAlbum[]> {
    const res = await this.request<{ albumList2?: { album?: SubsonicAlbum[] } }>('getAlbumList2', {
      ...params,
      musicFolderId: params.musicFolderId ?? this.session.musicFolderId,
    });
    return res.albumList2?.album ?? [];
  }

  async getAlbum(id: string): Promise<SubsonicAlbum | null> {
    const res = await this.request<{ album?: SubsonicAlbum }>('getAlbum', { id });
    return res.album ?? null;
  }

  async getArtists(musicFolderId?: string): Promise<SubsonicArtist[]> {
    const res = await this.request<{ artists?: { index?: { name: string; artist?: SubsonicArtist[] }[] } }>(
      'getArtists',
      { musicFolderId: musicFolderId ?? this.session.musicFolderId },
    );
    const indexes = res.artists?.index ?? [];
    return indexes.flatMap((idx) => idx.artist ?? []);
  }

  async getArtist(id: string): Promise<SubsonicArtist | null> {
    const res = await this.request<{ artist?: SubsonicArtist }>('getArtist', { id });
    return res.artist ?? null;
  }

  async getArtistInfo2(id: string, count = 12): Promise<ArtistInfo2 | null> {
    const res = await this.request<{ artistInfo2?: ArtistInfo2 }>('getArtistInfo2', { id, count });
    return res.artistInfo2 ?? null;
  }

  async getGenres(): Promise<SubsonicGenre[]> {
    const res = await this.request<{ genres?: { genre?: SubsonicGenre[] } }>('getGenres');
    return (res.genres?.genre ?? []).slice().sort((a, b) => b.songCount - a.songCount);
  }

  async search3(
    query: string,
    counts: { artistCount?: number; albumCount?: number; songCount?: number } = {},
  ): Promise<SearchResult3> {
    const res = await this.request<{ searchResult3?: SearchResult3 }>('search3', {
      query,
      artistCount: counts.artistCount ?? 20,
      albumCount: counts.albumCount ?? 30,
      songCount: counts.songCount ?? 100,
      musicFolderId: this.session.musicFolderId,
    });
    return res.searchResult3 ?? {};
  }

  async getRandomSongs(params: { size?: number; genre?: string; fromYear?: number; toYear?: number } = {}): Promise<SubsonicSong[]> {
    const res = await this.request<{ randomSongs?: { song?: SubsonicSong[] } }>('getRandomSongs', {
      size: params.size ?? 50,
      genre: params.genre,
      fromYear: params.fromYear,
      toYear: params.toYear,
      musicFolderId: this.session.musicFolderId,
    });
    return res.randomSongs?.song ?? [];
  }

  async getSongsByGenre(genre: string, count = 100, offset = 0): Promise<SubsonicSong[]> {
    const res = await this.request<{ songsByGenre?: { song?: SubsonicSong[] } }>('getSongsByGenre', {
      genre,
      count,
      offset,
      musicFolderId: this.session.musicFolderId,
    });
    return res.songsByGenre?.song ?? [];
  }

  async getTopSongs(artist: string, count = 20): Promise<SubsonicSong[]> {
    const res = await this.request<{ topSongs?: { song?: SubsonicSong[] } }>('getTopSongs', { artist, count });
    return res.topSongs?.song ?? [];
  }

  async getSimilarSongs2(id: string, count = 30): Promise<SubsonicSong[]> {
    const res = await this.request<{ similarSongs2?: { song?: SubsonicSong[] } }>('getSimilarSongs2', { id, count });
    return res.similarSongs2?.song ?? [];
  }

  async star(opts: { id?: string | string[]; albumId?: string | string[]; artistId?: string | string[] }) {
    const extra = new URLSearchParams();
    for (const v of [opts.id].flat().filter(Boolean) as string[]) extra.append('id', v);
    for (const v of [opts.albumId].flat().filter(Boolean) as string[]) extra.append('albumId', v);
    for (const v of [opts.artistId].flat().filter(Boolean) as string[]) extra.append('artistId', v);
    await this.request('star', {}, extra);
  }

  async unstar(opts: { id?: string | string[]; albumId?: string | string[]; artistId?: string | string[] }) {
    const extra = new URLSearchParams();
    for (const v of [opts.id].flat().filter(Boolean) as string[]) extra.append('id', v);
    for (const v of [opts.albumId].flat().filter(Boolean) as string[]) extra.append('albumId', v);
    for (const v of [opts.artistId].flat().filter(Boolean) as string[]) extra.append('artistId', v);
    await this.request('unstar', {}, extra);
  }

  async getStarred2(musicFolderId?: string): Promise<{
    artist: SubsonicArtist[];
    album: SubsonicAlbum[];
    song: SubsonicSong[];
  }> {
    const res = await this.request<{
      starred2?: { artist?: SubsonicArtist[]; album?: SubsonicAlbum[]; song?: SubsonicSong[] };
    }>('getStarred2', { musicFolderId: musicFolderId ?? this.session.musicFolderId });
    return {
      artist: res.starred2?.artist ?? [],
      album: res.starred2?.album ?? [],
      song: res.starred2?.song ?? [],
    };
  }

  async setRating(id: string, rating: number) {
    await this.request('setRating', { id, rating });
  }

  async getPlaylists(): Promise<SubsonicPlaylist[]> {
    const res = await this.request<{ playlists?: { playlist?: SubsonicPlaylist[] } }>('getPlaylists');
    return res.playlists?.playlist ?? [];
  }

  async getPlaylist(id: string): Promise<SubsonicPlaylist | null> {
    const res = await this.request<{ playlist?: SubsonicPlaylist }>('getPlaylist', { id });
    return res.playlist ?? null;
  }

  async createPlaylist(name: string, songIds: string[] = []): Promise<SubsonicPlaylist | null> {
    const extra = new URLSearchParams();
    for (const id of songIds) extra.append('songId', id);
    const res = await this.request<{ playlist?: SubsonicPlaylist }>('createPlaylist', { name }, extra);
    return res.playlist ?? null;
  }

  async replacePlaylistTracks(playlistId: string, songIds: string[]): Promise<SubsonicPlaylist | null> {
    const extra = new URLSearchParams();
    extra.append('playlistId', playlistId);
    for (const id of songIds) extra.append('songId', id);
    const res = await this.request<{ playlist?: SubsonicPlaylist }>('createPlaylist', {}, extra, 'POST');
    return res.playlist ?? null;
  }

  async updatePlaylist(params: {
    playlistId: string;
    name?: string;
    comment?: string;
    public?: boolean;
    songIdToAdd?: string[];
    songIndexToRemove?: number[];
  }) {
    const extra = new URLSearchParams();
    for (const id of params.songIdToAdd ?? []) extra.append('songIdToAdd', id);
    for (const idx of params.songIndexToRemove ?? []) extra.append('songIndexToRemove', String(idx));
    await this.request(
      'updatePlaylist',
      {
        playlistId: params.playlistId,
        name: params.name,
        comment: params.comment,
        public: params.public,
      },
      extra,
    );
  }

  async deletePlaylist(id: string) {
    await this.request('deletePlaylist', { id });
  }

  async getLyricsBySongId(id: string, artist?: string, title?: string): Promise<StructuredLyrics | null> {
    try {
      const res = await this.request<{ lyricsList?: { structuredLyrics?: StructuredLyrics[] } }>('getLyricsBySongId', {
        id,
      });
      const list = res.lyricsList?.structuredLyrics ?? [];
      if (list.length > 0) {
        return list.find((l) => l.synced) ?? list[0];
      }
    } catch {
      // Fall back to legacy getLyrics
    }

    if (artist || title) {
      try {
        const legacy = await this.request<{ lyrics?: { value?: string; artist?: string; title?: string } }>('getLyrics', {
          artist,
          title,
        });
        const raw = legacy.lyrics?.value?.trim();
        if (raw) {
          return {
            ...parseLrcText(raw),
            displayArtist: legacy.lyrics?.artist ?? artist,
            displayTitle: legacy.lyrics?.title ?? title,
          };
        }
      } catch {
        return null;
      }
    }

    return null;
  }

  async scrobble(id: string, submission: boolean) {
    await this.request('scrobble', { id, submission, time: Date.now() });
  }

  getStreamUrl(songId: string, opts: { format?: string; maxBitRate?: number } = {}): string {
    return buildSubsonicUrl(this.session, 'stream', {
      id: songId,
      format: opts.format && opts.format !== 'raw' ? opts.format : undefined,
      maxBitRate: opts.maxBitRate && opts.maxBitRate > 0 ? opts.maxBitRate : undefined,
    });
  }

  getCoverArtUrl(coverArtId?: string, size = 400): string | undefined {
    if (!coverArtId) return undefined;
    return buildSubsonicUrl(this.session, 'getCoverArt', { id: coverArtId, size });
  }

  async getInternetRadioStations(): Promise<InternetRadioStation[]> {
    const res = await this.request<{
      internetRadioStations?: { internetRadioStation?: InternetRadioStation[] };
    }>('getInternetRadioStations');
    return res.internetRadioStations?.internetRadioStation ?? [];
  }

  async createInternetRadioStation(params: { streamUrl: string; name: string; homepageUrl?: string }) {
    await this.request('createInternetRadioStation', params);
  }

  async updateInternetRadioStation(params: { id: string; streamUrl: string; name: string; homepageUrl?: string }) {
    await this.request('updateInternetRadioStation', params);
  }

  async deleteInternetRadioStation(id: string) {
    await this.request('deleteInternetRadioStation', { id });
  }

  async getShares(): Promise<SubsonicShare[]> {
    const res = await this.request<{ shares?: { share?: SubsonicShare[] } }>('getShares');
    return res.shares?.share ?? [];
  }

  async createShare(ids: string[], description?: string, expires?: number): Promise<SubsonicShare | null> {
    const extra = new URLSearchParams();
    for (const id of ids) extra.append('id', id);
    const res = await this.request<{ shares?: { share?: SubsonicShare[] } }>(
      'createShare',
      { description, expires },
      extra,
    );
    return res.shares?.share?.[0] ?? null;
  }

  async deleteShare(id: string) {
    await this.request('deleteShare', { id });
  }
}
