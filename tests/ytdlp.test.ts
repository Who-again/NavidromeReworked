import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildYtdlpArgs,
  classifyYouTubeUrl,
  cleanPlaylistAlbumTitle,
  cleanYouTubeMetadata,
  quoteShlexArg,
  resolveOutputDirectory,
  sanitizePathSegment,
} from '../server/metadataCleaner';
import { normalizeSyncedLyricsFile } from '../server/ytdlpService';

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

  it('quotes shlex args safely and cleans YT Music playlist album titles', () => {
    expect(quoteShlexArg("Album: Vol. 1's\nMix")).toBe("'Album: Vol. 1'\"'\"'s Mix'");
    expect(cleanPlaylistAlbumTitle('Album - Terraria (Soundtrack)')).toBe('Terraria (Soundtrack)');
    expect(cleanPlaylistAlbumTitle('Mix - Flower In A Hurricane')).toBeUndefined();
  });

  it('classifies YouTube Music Mix URLs vs Album playlists accurately', () => {
    const mix1 = classifyYouTubeUrl(
      'https://music.youtube.com/watch?v=JWxoRY7AFSw&list=RDAMVMJWxoRY7AFSw',
    );
    expect(mix1.isYouTube).toBe(true);
    expect(mix1.hasVideoId).toBe(true);
    expect(mix1.hasPlaylist).toBe(true);
    expect(mix1.isAutoMix).toBe(true);
    expect(mix1.isAlbumPlaylist).toBe(false);

    const album = classifyYouTubeUrl(
      'https://music.youtube.com/playlist?list=OLAK5uy_mPd3bgeYqn1kYq4WcMkK81W_Ah0aEQypE',
    );
    expect(album.isYouTube).toBe(true);
    expect(album.hasVideoId).toBe(false);
    expect(album.hasPlaylist).toBe(true);
    expect(album.isAutoMix).toBe(false);
    expect(album.isAlbumPlaylist).toBe(true);

    const mix2 = classifyYouTubeUrl(
      'https://music.youtube.com/watch?v=Nsl_mGi2gwM&list=RDAMVMNsl_mGi2gwM',
    );
    expect(mix2.isAutoMix).toBe(true);
    expect(mix2.videoId).toBe('Nsl_mGi2gwM');
  });

  it('maps user checkboxes and metadata overrides into exact yt-dlp CLI arguments', () => {
    const args = buildYtdlpArgs({
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      outputTemplate: '/music/Artist/Album/Track.%(ext)s',
      ffmpegPath: 'ffmpeg',
      metadata: {
        title: 'Flower In A Hurricane [100%: Test]',
        artist: 'Justice & 𝐌𝐔𝐒𝐈𝐂 𝐕𝐈𝐁𝐄',
        album: "Vol. 1's Score",
        trackNumber: 3,
      },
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

    expect(args).not.toContain('--ffmpeg-location');
    expect(args).toContain('--embed-metadata');
    expect(args).toContain('--embed-thumbnail');
    expect(args).toContain(`ThumbnailsConvertor:-vf "crop='min(iw,ih)':'min(iw,ih)'"`);
    const metaPpa = args.find((a) => a.startsWith('Metadata:'));
    expect(metaPpa).toContain("'title=Flower In A Hurricane [100%: Test]'");
    expect(metaPpa).toContain("'artist=Justice & 𝐌𝐔𝐒𝐈𝐂 𝐕𝐈𝐁𝐄'");
    expect(metaPpa).toContain("'track=3'");
    expect(args).toContain('--convert-subs');
    expect(args).toContain('en.*,-live_chat');
    expect(args).toContain('lrc');
    expect(args).toContain('--sponsorblock-remove');
    expect(args).toContain('opus');
    expect(args[args.length - 1]).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');

    const withExplicitFfmpeg = buildYtdlpArgs({
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      outputTemplate: '/music/Artist/Album/Track.%(ext)s',
      ffmpegPath: '/usr/bin/ffmpeg',
      options: {
        audioFormat: 'opus',
        embedMetadata: false,
        embedThumbnail: false,
        squareCropThumbnail: false,
        writeSyncedLyrics: false,
        sponsorBlock: false,
        organizeByArtistAlbum: true,
        autoScan: true,
      },
    });
    expect(withExplicitFfmpeg).toContain('--ffmpeg-location');
    expect(withExplicitFfmpeg).toContain('/usr/bin/ffmpeg');
  });

  it('normalizes duplicate language-tagged .lrc files to <TrackTitle>.lrc', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'nd-lrc-test-'));
    try {
      const audioPath = path.join(tmp, 'PAPARAZZI.opus');
      await fs.writeFile(audioPath, '');
      await fs.writeFile(path.join(tmp, 'PAPARAZZI.en-orig.lrc'), '[00:01.00]orig');
      await fs.writeFile(path.join(tmp, 'PAPARAZZI.en.lrc'), '[00:01.00]en');

      const finalLrc = await normalizeSyncedLyricsFile(audioPath);
      expect(finalLrc).toBe(path.join(tmp, 'PAPARAZZI.lrc'));
      const remaining = await fs.readdir(tmp);
      expect(remaining.sort()).toEqual(['PAPARAZZI.lrc', 'PAPARAZZI.opus']);
      expect(await fs.readFile(path.join(tmp, 'PAPARAZZI.lrc'), 'utf8')).toBe('[00:01.00]en');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
