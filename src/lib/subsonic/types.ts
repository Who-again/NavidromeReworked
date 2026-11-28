export interface SubsonicError {
  code: number;
  message: string;
}

export interface SubsonicResponse<T> {
  'subsonic-response': {
    status: 'ok' | 'failed';
    version: string;
    type?: string;
    serverVersion?: string;
    openSubsonic?: boolean;
    error?: SubsonicError;
  } & T;
}

export interface OpenSubsonicExtension {
  name: string;
  versions: number[];
}

export interface MusicFolder {
  id: number | string;
  name: string;
}

export interface ScanStatus {
  scanning: boolean;
  count?: number;
  folderCount?: number;
  lastScan?: string;
}

export interface ReplayGainInfo {
  trackGain?: number;
  albumGain?: number;
  trackPeak?: number;
  albumPeak?: number;
  baseGain?: number;
  fallbackGain?: number;
}

export interface ItemGenre {
  name: string;
}

export interface ContributorRef {
  id?: string;
  name: string;
}

export interface SubsonicSong {
  id: string;
  parent?: string;
  isDir?: boolean;
  title: string;
  album?: string;
  albumId?: string;
  artist?: string;
  artistId?: string;
  displayArtist?: string;
  displayAlbumArtist?: string;
  artists?: ContributorRef[];
  albumArtists?: ContributorRef[];
  track?: number;
  discNumber?: number;
  year?: number;
  genre?: string;
  genres?: ItemGenre[];
  coverArt?: string;
  size?: number;
  contentType?: string;
  suffix?: string;
  duration?: number;
  bitRate?: number;
  bitDepth?: number;
  samplingRate?: number;
  channelCount?: number;
  bpm?: number;
  path?: string;
  playCount?: number;
  played?: string;
  starred?: string;
  userRating?: number;
  replayGain?: ReplayGainInfo;
  comment?: string;
}

export interface SubsonicAlbum {
  id: string;
  name: string;
  artist?: string;
  artistId?: string;
  displayArtist?: string;
  coverArt?: string;
  songCount: number;
  duration: number;
  playCount?: number;
  created?: string;
  starred?: string;
  userRating?: number;
  year?: number;
  genre?: string;
  genres?: ItemGenre[];
  isCompilation?: boolean;
  releaseTypes?: string[];
  version?: string;
  song?: SubsonicSong[];
}

export interface SubsonicArtist {
  id: string;
  name: string;
  coverArt?: string;
  albumCount?: number;
  starred?: string;
  userRating?: number;
  artistImageUrl?: string;
  album?: SubsonicAlbum[];
}

export interface ArtistInfo2 {
  biography?: string;
  musicBrainzId?: string;
  lastFmUrl?: string;
  smallImageUrl?: string;
  mediumImageUrl?: string;
  largeImageUrl?: string;
  similarArtist?: SubsonicArtist[];
}

export interface SubsonicGenre {
  value: string;
  songCount: number;
  albumCount: number;
}

export interface SubsonicPlaylist {
  id: string;
  name: string;
  comment?: string;
  owner?: string;
  public?: boolean;
  songCount: number;
  duration: number;
  created?: string;
  changed?: string;
  coverArt?: string;
  entry?: SubsonicSong[];
}

export interface LyricLine {
  start?: number; // milliseconds
  value: string;
}

export interface StructuredLyrics {
  displayArtist?: string;
  displayTitle?: string;
  lang?: string;
  offset?: number;
  synced: boolean;
  line: LyricLine[];
}

export interface InternetRadioStation {
  id: string;
  name: string;
  streamUrl: string;
  homePageUrl?: string;
}

export interface SubsonicShare {
  id: string;
  url: string;
  description?: string;
  username: string;
  created: string;
  expires?: string;
  lastVisited?: string;
  visitCount: number;
  entry?: SubsonicSong[];
}

export interface SearchResult3 {
  artist?: SubsonicArtist[];
  album?: SubsonicAlbum[];
  song?: SubsonicSong[];
}

export type AlbumListType =
  | 'random'
  | 'newest'
  | 'highest'
  | 'frequent'
  | 'recent'
  | 'alphabeticalByName'
  | 'alphabeticalByArtist'
  | 'starred'
  | 'byYear'
  | 'byGenre';
