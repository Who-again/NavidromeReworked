import path from 'node:path';

export type YtdlpAudioFormat = 'opus' | 'mp3' | 'm4a' | 'flac' | 'best';

export interface YtdlpPresetOptions {
  audioFormat: YtdlpAudioFormat;
  embedMetadata: boolean;
  embedThumbnail: boolean;
  squareCropThumbnail: boolean;
  writeSyncedLyrics: boolean;
  sponsorBlock: boolean;
  organizeByArtistAlbum: boolean;
  autoScan: boolean;
}

export interface CleanedMetadata {
  artist: string;
  album: string;
  title: string;
}

export interface YtdlpMetadataOverrides {
  title: string;
  artist: string;
  album: string;
  albumArtist?: string;
  trackNumber?: number;
}

export interface YouTubeUrlInfo {
  isYouTube: boolean;
  hasVideoId: boolean;
  hasPlaylist: boolean;
  isAutoMix: boolean;
  isAlbumPlaylist: boolean;
  videoId?: string;
  listId?: string;
}

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'music.youtube.com',
  'm.youtube.com',
  'youtu.be',
]);

export function quoteShlexArg(value: string): string {
  const normalized = value.replace(/[\r\n]+/g, ' ').trim();
  return `'${normalized.replace(/'/g, `'"'"'`)}'`;
}

export function classifyYouTubeUrl(rawUrl: string): YouTubeUrlInfo {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    const isYouTube = YOUTUBE_HOSTS.has(host);
    if (!isYouTube) {
      return {
        isYouTube: false,
        hasVideoId: false,
        hasPlaylist: false,
        isAutoMix: false,
        isAlbumPlaylist: false,
      };
    }

    const pathVideoId =
      host === 'youtu.be' ? parsed.pathname.split('/').filter(Boolean)[0] || '' : '';
    const videoId = parsed.searchParams.get('v')?.trim() || pathVideoId || undefined;
    const listId = parsed.searchParams.get('list')?.trim() || undefined;

    return {
      isYouTube: true,
      hasVideoId: Boolean(videoId),
      hasPlaylist: Boolean(listId),
      isAutoMix: Boolean(listId && /^RD/i.test(listId)),
      isAlbumPlaylist: Boolean(listId && /^OLAK5uy_/i.test(listId)),
      videoId,
      listId,
    };
  } catch {
    return {
      isYouTube: false,
      hasVideoId: false,
      hasPlaylist: false,
      isAutoMix: false,
      isAlbumPlaylist: false,
    };
  }
}

export function cleanPlaylistAlbumTitle(playlistTitle?: string): string | undefined {
  const trimmed = playlistTitle?.trim();
  if (!trimmed) return undefined;
  if (/^\s*Mix\s*[-–—]\s*/i.test(trimmed)) return undefined;
  const cleaned = trimmed.replace(/^\s*Album\s*[-–—]\s*/i, '').trim();
  return cleaned || undefined;
}

const NOISE_PATTERNS: RegExp[] = [
  /\s*[\(\[]\s*(?:official\s*(?:music\s*)?(?:video|audio|lyric(?:s)?\s*video|visualizer|hd|4k|mv)|lyric(?:s)?\s*video|lyrics?|audio\s*only|visualizer|hd|4k|hq|remastered(?:\s+\d{4})?|explicit|clean)\s*[\)\]]/gi,
  /\s*【[^】]*】/g,
  /\s*-\s*(?:official\s*(?:music\s*)?(?:video|audio)|lyrics?)$/gi,
];

const WINDOWS_RESERVED_NAMES = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

export function cleanUploaderName(rawUploader?: string): string {
  if (!rawUploader) return 'Unknown Artist';
  return rawUploader
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/\s+Official$/i, '')
    .trim() || 'Unknown Artist';
}

export function cleanYouTubeMetadata(
  rawTitle: string,
  rawUploader?: string,
  rawAlbum?: string,
): CleanedMetadata {
  let cleaned = rawTitle.trim();
  for (const pattern of NOISE_PATTERNS) {
    cleaned = cleaned.replace(pattern, '');
  }
  cleaned = cleaned.replace(/\s{2,}/g, ' ').trim();

  const uploaderArtist = cleanUploaderName(rawUploader);
  let artist = uploaderArtist;
  let title = cleaned;

  const dashMatch = cleaned.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dashMatch) {
    artist = dashMatch[1].trim();
    title = dashMatch[2].trim();
  }

  const album = rawAlbum?.trim() || title || 'Singles';

  return {
    artist: artist || 'Unknown Artist',
    album,
    title: title || rawTitle.trim() || 'Untitled Track',
  };
}

export function sanitizePathSegment(segment: string, fallback = 'Unknown'): string {
  const cleaned = segment
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\.\.+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback;
  }

  const safe = WINDOWS_RESERVED_NAMES.test(cleaned) ? `_${cleaned}` : cleaned;
  return safe.slice(0, 120).trim() || fallback;
}

export function resolveOutputDirectory(
  libraryRoot: string,
  opts: {
    organizeByArtistAlbum: boolean;
    artist: string;
    album: string;
    customSubfolder?: string;
  },
): string {
  const root = path.resolve(libraryRoot);
  const parts: string[] = [];

  if (opts.customSubfolder?.trim()) {
    for (const seg of opts.customSubfolder.split(/[/\\]+/)) {
      const trimmed = seg.trim();
      if (trimmed) parts.push(sanitizePathSegment(trimmed, 'Imports'));
    }
  } else if (opts.organizeByArtistAlbum) {
    parts.push(sanitizePathSegment(opts.artist, 'Unknown Artist'));
    parts.push(sanitizePathSegment(opts.album, 'Singles'));
  } else {
    parts.push('Imports');
  }

  const target = path.resolve(root, ...parts);
  const relative = path.relative(root, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Resolved path escapes MUSIC_LIBRARY_PATH');
  }
  return target;
}

export function buildYtdlpArgs(params: {
  url: string;
  outputTemplate: string;
  ffmpegPath?: string;
  options: YtdlpPresetOptions;
  metadata?: YtdlpMetadataOverrides;
}): string[] {
  const { url, outputTemplate, ffmpegPath, options, metadata } = params;
  const args: string[] = [
    '--no-playlist',
    '--newline',
    '--no-warnings',
    '--progress-template',
    'download:PROGRESS|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
    '--print',
    'after_move:FINAL_PATH|%(filepath)s',
    '-x',
  ];

  if (ffmpegPath && (ffmpegPath.includes('/') || ffmpegPath.includes('\\'))) {
    args.push('--ffmpeg-location', ffmpegPath);
  }

  switch (options.audioFormat) {
    case 'opus':
      args.push('--audio-format', 'opus', '--audio-quality', '0');
      break;
    case 'mp3':
      args.push('--audio-format', 'mp3', '--audio-quality', '0');
      break;
    case 'm4a':
      args.push('--audio-format', 'm4a', '--audio-quality', '0');
      break;
    case 'flac':
      args.push('--audio-format', 'flac');
      break;
    case 'best':
    default:
      args.push('--audio-format', 'best');
      break;
  }

  if (options.embedMetadata) {
    args.push('--embed-metadata');
    if (metadata) {
      const metaTokens: string[] = [
        '-metadata',
        `title=${metadata.title}`,
        '-metadata',
        `artist=${metadata.artist}`,
        '-metadata',
        `album_artist=${metadata.albumArtist || metadata.artist}`,
        '-metadata',
        `album=${metadata.album}`,
      ];
      if (metadata.trackNumber && metadata.trackNumber > 0) {
        metaTokens.push('-metadata', `track=${metadata.trackNumber}`);
      }
      args.push('--ppa', `Metadata:${metaTokens.map(quoteShlexArg).join(' ')}`);
    }
  }

  if (options.embedThumbnail) {
    args.push('--embed-thumbnail', '--convert-thumbnails', 'jpg');
    if (options.squareCropThumbnail) {
      // Single-quote filter args inside double quotes so Python shlex preserves commas for ffmpeg AVFilterGraph
      args.push('--ppa', `ThumbnailsConvertor:-vf "crop='min(iw,ih)':'min(iw,ih)'"`);
    }
  }

  if (options.writeSyncedLyrics) {
    args.push('--write-subs', '--write-auto-subs', '--sub-langs', 'en.*,-live_chat', '--convert-subs', 'lrc');
  }

  if (options.sponsorBlock) {
    args.push('--sponsorblock-remove', 'music_offtopic,sponsor,intro,outro,selfpromo');
  }

  args.push('-o', outputTemplate, url);
  return args;
}
