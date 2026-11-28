import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildYtdlpArgs,
  cleanYouTubeMetadata,
  resolveOutputDirectory,
  sanitizePathSegment,
} from '../server/metadataCleaner';

describe('yt-dlp metadata cleaner & safety helpers', () => {
  it('strips video noise tags and splits Artist - Title cleanly', () => {
    const cleaned = cleanYouTubeMetadata(
      'Radiohead - Creep (Official Music Video) [4K]',
      'RadioheadVEVO',
    );
    expect(cleaned.artist).toBe('Radiohead');
    expect(cleaned.title).toBe('Creep');
  });

  it('cleans - Topic suffix from uploader when title has no separator', () => {
    const cleaned = cleanYouTubeMetadata('Midnight City (Remastered 2021)', 'M83 - Topic', 'Hurry Up');
    expect(cleaned.artist).toBe('M83');
    expect(cleaned.title).toBe('Midnight City');
    expect(cleaned.album).toBe('Hurry Up');
  });

  it('sanitizes traversal attempts, forbidden Windows characters, and reserved names', () => {
    expect(sanitizePathSegment('../../../etc/passwd')).toBe('etc passwd');
    expect(sanitizePathSegment('AC/DC: Back*In?Black')).toBe('AC DC Back In Black');
    expect(sanitizePathSegment('CON')).toBe('_CON');
    expect(sanitizePathSegment('   ...   ', 'Fallback')).toBe('Fallback');
  });

  it('keeps resolved output paths strictly inside MUSIC_LIBRARY_PATH', () => {
    const root = path.resolve('./music-test');
    const out = resolveOutputDirectory(root, {
      organizeByArtistAlbum: true,
      artist: '../Evil',
      album: 'Album: 1',
    });
    expect(out.startsWith(root)).toBe(true);
  });

  it('maps user checkboxes into exact yt-dlp CLI arguments', () => {
    const args = buildYtdlpArgs({
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      outputTemplate: '/music/Artist/Album/Track.%(ext)s',
      ffmpegPath: 'ffmpeg',
      options: {
        audioFormat: 'opus',
        embedMetadata: true,
        embedThumbnail: true,
        squareCropThumbnail: true,
        writeSyncedLyrics: true,
        sponsorBlock: true,
        organizeByArtistAlbum: true,
        autoScan: true,
      },
    });

    expect(args).toContain('--embed-metadata');
    expect(args).toContain('--embed-thumbnail');
    expect(args).toContain('ThumbnailsConvertor:-vf crop=min(iw\\,ih):min(iw\\,ih)');
    expect(args).toContain('--convert-subs');
    expect(args).toContain('lrc');
    expect(args).toContain('--sponsorblock-remove');
    expect(args).toContain('opus');
    expect(args[args.length - 1]).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  });
});
