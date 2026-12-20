import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ImagePlus,
  Info,
  Loader2,
  Shield,
  Tags,
  Upload,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest } from '@/lib/api/client';
import { useModuleContext } from '@/lib/modules/useModuleContext';
import { useLyricsQuery } from '@/lib/subsonic/queries';
import type { StructuredLyrics, SubsonicSong } from '@/lib/subsonic/types';
import { cn, formatFileSize } from '@/lib/utils';
import { usePlayerStore } from '@/stores/playerStore';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Textarea } from '@/components/ui/textarea';
import { Artwork } from './Artwork';

const MAX_COVER_ART_BYTES = 5 * 1024 * 1024;
const MAX_BATCH_SONG_IDS = 200;
const MAX_SHORT_TEXT_BYTES = 4_000;
const MAX_COMMENT_BYTES = 16_000;
const MAX_LYRICS_BYTES = 512_000;

type AllowedCoverMime = 'image/jpeg' | 'image/png' | 'image/webp';

const ALLOWED_COVER_MIMES = new Set<string>(['image/jpeg', 'image/png', 'image/webp']);

interface BackendTagUpdatePatch {
  title?: string;
  artist?: string;
  albumArtist?: string;
  album?: string;
  year?: number;
  track?: number;
  discNumber?: number;
  genre?: string;
  comment?: string;
  lyrics?: string;
  coverArtBase64?: string;
  coverArtMime?: AllowedCoverMime;
}

interface BatchTagFailure {
  songId: string;
  error: string;
}

interface BatchTagUpdateResponse {
  updated: SubsonicSong[];
  failed: BatchTagFailure[];
}

interface CoverSelection {
  dataUrl: string;
  mime: AllowedCoverMime;
  fileName: string;
  sizeBytes: number;
}

interface FormValues {
  title: string;
  artist: string;
  albumArtist: string;
  album: string;
  year: string;
  track: string;
  discNumber: string;
  genre: string;
  comment: string;
  lyrics: string;
}

interface MixedFlags {
  artist: boolean;
  albumArtist: boolean;
  album: boolean;
  year: boolean;
  genre: boolean;
  comment: boolean;
}

const utf8Encoder = new TextEncoder();

function byteLength(value: string): number {
  return utf8Encoder.encode(value).length;
}

function getAlbumArtist(song: SubsonicSong): string {
  return song.displayAlbumArtist ?? song.albumArtists?.[0]?.name ?? '';
}

function getCommonString(
  songs: SubsonicSong[],
  pick: (song: SubsonicSong) => string,
): { value: string; mixed: boolean } {
  if (songs.length === 0) return { value: '', mixed: false };
  const first = pick(songs[0]);
  for (let i = 1; i < songs.length; i++) {
    if (pick(songs[i]) !== first) {
      return { value: '', mixed: true };
    }
  }
  return { value: first, mixed: false };
}

function buildInitialState(songs: SubsonicSong[]): { values: FormValues; mixed: MixedFlags } {
  if (songs.length === 1) {
    const song = songs[0];
    return {
      values: {
        title: song.title ?? '',
        artist: song.artist ?? '',
        albumArtist: getAlbumArtist(song),
        album: song.album ?? '',
        year: song.year && song.year > 0 ? String(song.year) : '',
        track: song.track && song.track > 0 ? String(song.track) : '',
        discNumber: song.discNumber && song.discNumber > 0 ? String(song.discNumber) : '',
        genre: song.genre ?? '',
        comment: song.comment ?? '',
        lyrics: '',
      },
      mixed: {
        artist: false,
        albumArtist: false,
        album: false,
        year: false,
        genre: false,
        comment: false,
      },
    };
  }

  const artist = getCommonString(songs, (s) => s.artist ?? '');
  const albumArtist = getCommonString(songs, getAlbumArtist);
  const album = getCommonString(songs, (s) => s.album ?? '');
  const year = getCommonString(songs, (s) => (s.year && s.year > 0 ? String(s.year) : ''));
  const genre = getCommonString(songs, (s) => s.genre ?? '');
  const comment = getCommonString(songs, (s) => s.comment ?? '');

  return {
    values: {
      title: '',
      artist: artist.value,
      albumArtist: albumArtist.value,
      album: album.value,
      year: year.value,
      track: '',
      discNumber: '',
      genre: genre.value,
      comment: comment.value,
      lyrics: '',
    },
    mixed: {
      artist: artist.mixed,
      albumArtist: albumArtist.mixed,
      album: album.mixed,
      year: year.mixed,
      genre: genre.mixed,
      comment: comment.mixed,
    },
  };
}

function formatLrcTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms));
  const totalSeconds = Math.floor(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const centiseconds = Math.floor((clamped % 1000) / 10);
  return `[${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centiseconds).padStart(2, '0')}]`;
}

function formatStructuredLyrics(lyrics: StructuredLyrics | null | undefined): string {
  if (!lyrics || !Array.isArray(lyrics.line) || lyrics.line.length === 0) {
    return '';
  }
  return lyrics.line
    .map((line) => {
      if (lyrics.synced && typeof line.start === 'number' && Number.isFinite(line.start)) {
        return `${formatLrcTimestamp(line.start)}${line.value}`;
      }
      return line.value;
    })
    .join('\n');
}

function resolveAllowedCoverMime(file: File): AllowedCoverMime | null {
  const mime = file.type.trim().toLowerCase();
  if (ALLOWED_COVER_MIMES.has(mime)) {
    return mime as AllowedCoverMime;
  }
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) return 'image/jpeg';
  if (lowerName.endsWith('.png')) return 'image/png';
  if (lowerName.endsWith('.webp')) return 'image/webp';
  return null;
}

function parseUnsignedInt(raw: string, label: string, max: number): { value?: number; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  if (!/^\d+$/.test(trimmed)) {
    return { error: `${label} must be a whole number.` };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > max) {
    return { error: `${label} must be between 0 and ${max}.` };
  }
  return { value: parsed };
}

function buildTagPatch(params: {
  form: FormValues;
  initial: FormValues;
  isBatch: boolean;
  lyricsDirty: boolean;
  coverSelection: CoverSelection | null;
}): { patch: BackendTagUpdatePatch; hasChanges: boolean; error: string | null } {
  const { form, initial, isBatch, lyricsDirty, coverSelection } = params;
  const patch: BackendTagUpdatePatch = {};

  if (!isBatch) {
    const title = form.title.trim();
    if (!title) return { patch, hasChanges: true, error: 'Title cannot be empty.' };
    if (byteLength(title) > MAX_SHORT_TEXT_BYTES) {
      return { patch, hasChanges: true, error: 'Title exceeds maximum allowed length.' };
    }
    if (title !== initial.title.trim()) {
      patch.title = title;
    }
  }

  const artist = form.artist.trim();
  if (!isBatch) {
    if (!artist) return { patch, hasChanges: true, error: 'Artist cannot be empty.' };
    if (byteLength(artist) > MAX_SHORT_TEXT_BYTES) {
      return { patch, hasChanges: true, error: 'Artist exceeds maximum allowed length.' };
    }
    if (artist !== initial.artist.trim()) {
      patch.artist = artist;
    }
  } else if (artist && artist !== initial.artist.trim()) {
    if (byteLength(artist) > MAX_SHORT_TEXT_BYTES) {
      return { patch, hasChanges: true, error: 'Artist exceeds maximum allowed length.' };
    }
    patch.artist = artist;
  }

  const album = form.album.trim();
  if (!isBatch) {
    if (!album) return { patch, hasChanges: true, error: 'Album cannot be empty.' };
    if (byteLength(album) > MAX_SHORT_TEXT_BYTES) {
      return { patch, hasChanges: true, error: 'Album exceeds maximum allowed length.' };
    }
    if (album !== initial.album.trim()) {
      patch.album = album;
    }
  } else if (album && album !== initial.album.trim()) {
    if (byteLength(album) > MAX_SHORT_TEXT_BYTES) {
      return { patch, hasChanges: true, error: 'Album exceeds maximum allowed length.' };
    }
    patch.album = album;
  }

  const albumArtist = form.albumArtist.trim();
  if (byteLength(albumArtist) > MAX_SHORT_TEXT_BYTES) {
    return { patch, hasChanges: true, error: 'Album Artist exceeds maximum allowed length.' };
  }
  if (!isBatch) {
    if (albumArtist !== initial.albumArtist.trim()) {
      patch.albumArtist = albumArtist;
    }
  } else if (albumArtist && albumArtist !== initial.albumArtist.trim()) {
    patch.albumArtist = albumArtist;
  }

  const genre = form.genre.trim();
  if (byteLength(genre) > MAX_SHORT_TEXT_BYTES) {
    return { patch, hasChanges: true, error: 'Genre exceeds maximum allowed length.' };
  }
  if (!isBatch) {
    if (genre !== initial.genre.trim()) {
      patch.genre = genre;
    }
  } else if (genre && genre !== initial.genre.trim()) {
    patch.genre = genre;
  }

  const comment = form.comment.trim();
  if (byteLength(comment) > MAX_COMMENT_BYTES) {
    return { patch, hasChanges: true, error: 'Comment exceeds maximum allowed length.' };
  }
  if (!isBatch) {
    if (comment !== initial.comment.trim()) {
      patch.comment = comment;
    }
  } else if (comment && comment !== initial.comment.trim()) {
    patch.comment = comment;
  }

  const yearRaw = form.year.trim();
  if (yearRaw !== initial.year.trim()) {
    if (!yearRaw) {
      if (!isBatch && initial.year.trim()) {
        patch.year = 0;
      }
    } else {
      const parsed = parseUnsignedInt(yearRaw, 'Year', 9999);
      if (parsed.error) return { patch, hasChanges: true, error: parsed.error };
      if (parsed.value !== undefined) {
        patch.year = parsed.value;
      }
    }
  }

  if (!isBatch) {
    const trackRaw = form.track.trim();
    if (trackRaw !== initial.track.trim()) {
      if (!trackRaw) {
        if (initial.track.trim()) patch.track = 0;
      } else {
        const parsed = parseUnsignedInt(trackRaw, 'Track #', 999_999);
        if (parsed.error) return { patch, hasChanges: true, error: parsed.error };
        if (parsed.value !== undefined) {
          patch.track = parsed.value;
        }
      }
    }

    const discRaw = form.discNumber.trim();
    if (discRaw !== initial.discNumber.trim()) {
      if (!discRaw) {
        if (initial.discNumber.trim()) patch.discNumber = 0;
      } else {
        const parsed = parseUnsignedInt(discRaw, 'Disc #', 9_999);
        if (parsed.error) return { patch, hasChanges: true, error: parsed.error };
        if (parsed.value !== undefined) {
          patch.discNumber = parsed.value;
        }
      }
    }

    if (lyricsDirty) {
      if (byteLength(form.lyrics) > MAX_LYRICS_BYTES) {
        return { patch, hasChanges: true, error: 'Lyrics exceed maximum allowed length.' };
      }
      patch.lyrics = form.lyrics;
    }
  }

  if (coverSelection) {
    patch.coverArtBase64 = coverSelection.dataUrl;
    patch.coverArtMime = coverSelection.mime;
  }

  return {
    patch,
    hasChanges: Object.keys(patch).length > 0,
    error: null,
  };
}

function invalidateCatalogQueries(qc: ReturnType<typeof useQueryClient>, includeLyrics: boolean) {
  void qc.invalidateQueries({ queryKey: ['songs'] });
  void qc.invalidateQueries({ queryKey: ['album'] });
  void qc.invalidateQueries({ queryKey: ['albums'] });
  void qc.invalidateQueries({ queryKey: ['allAlbums'] });
  void qc.invalidateQueries({ queryKey: ['genreAlbumIds'] });
  void qc.invalidateQueries({ queryKey: ['artists'] });
  void qc.invalidateQueries({ queryKey: ['artist'] });
  void qc.invalidateQueries({ queryKey: ['playlist'] });
  void qc.invalidateQueries({ queryKey: ['playlists'] });
  void qc.invalidateQueries({ queryKey: ['search3'] });
  void qc.invalidateQueries({ queryKey: ['topSongs'] });
  void qc.invalidateQueries({ queryKey: ['genres'] });
  void qc.invalidateQueries({ queryKey: ['starred'] });
  if (includeLyrics) {
    void qc.invalidateQueries({ queryKey: ['lyrics'] });
  }
}

export interface EditMetadataDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  songs: SubsonicSong[];
  onSaved?: (updatedSongs: SubsonicSong[]) => void;
}

export function EditMetadataDialog({
  open,
  onOpenChange,
  songs,
  onSaved,
}: EditMetadataDialogProps) {
  const qc = useQueryClient();
  const { ctx, isLoading: authLoading } = useModuleContext();
  const isSingle = songs.length === 1;
  const isBatch = songs.length > 1;
  const singleSong = isSingle ? songs[0] : undefined;
  const canEdit = ctx.isAdmin && ctx.isNativeApi && !authLoading && songs.length > 0;

  const songsKey = useMemo(() => songs.map((s) => s.id).join('\0'), [songs]);
  const songsRef = useRef<SubsonicSong[]>(songs);

  useEffect(() => {
    songsRef.current = songs;
  }, [songs]);

  const [initialValues, setInitialValues] = useState<FormValues>(() => buildInitialState(songs).values);
  const [mixedFlags, setMixedFlags] = useState<MixedFlags>(() => buildInitialState(songs).mixed);
  const [form, setForm] = useState<FormValues>(() => buildInitialState(songs).values);
  const [lyricsDirty, setLyricsDirty] = useState(false);
  const [coverSelection, setCoverSelection] = useState<CoverSelection | null>(null);
  const [coverError, setCoverError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [batchFailures, setBatchFailures] = useState<BatchTagFailure[]>([]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lyricsHydratedForIdRef = useRef<string | null>(null);
  const readSeqRef = useRef(0);

  const lyricsQuery = useLyricsQuery(
    open && isSingle ? singleSong?.id : undefined,
    singleSong?.artist,
    singleSong?.title,
  );

  // Reset form only when dialog opens or the target song ID set changes
  // so parent re-renders passing a new inline array do not discard edits.
  useEffect(() => {
    if (!open) {
      readSeqRef.current += 1;
      lyricsHydratedForIdRef.current = null;
      return;
    }
    const next = buildInitialState(songsRef.current);
    setInitialValues(next.values);
    setMixedFlags(next.mixed);
    setForm(next.values);
    setLyricsDirty(false);
    setCoverSelection(null);
    setCoverError(null);
    setFormError(null);
    setBatchFailures([]);
    lyricsHydratedForIdRef.current = null;
    readSeqRef.current += 1;
  }, [open, songsKey]);

  useEffect(() => {
    return () => {
      readSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!open || !isSingle || !singleSong || lyricsDirty || lyricsQuery.isPending || lyricsQuery.isFetching) {
      return;
    }
    if (lyricsHydratedForIdRef.current === singleSong.id) return;
    lyricsHydratedForIdRef.current = singleSong.id;
    const formatted = formatStructuredLyrics(lyricsQuery.data);
    setInitialValues((prev) => ({ ...prev, lyrics: formatted }));
    setForm((prev) => ({ ...prev, lyrics: formatted }));
  }, [
    open,
    isSingle,
    singleSong,
    lyricsDirty,
    lyricsQuery.isPending,
    lyricsQuery.isFetching,
    lyricsQuery.data,
  ]);

  // Direct backend route contract (`/api/tracks/{songId}/tags` & `POST /api/tracks/batch-tags`)
  // matching `server/src/app.rs` and `server/src/tag_editor.rs`.
  const updateSingleMutation = useMutation({
    mutationFn: ({ songId, patch }: { songId: string; patch: BackendTagUpdatePatch }) =>
      apiRequest<SubsonicSong>(`/api/tracks/${encodeURIComponent(songId)}/tags`, {
        method: 'PUT',
        body: JSON.stringify(patch),
      }),
    onSuccess: (updatedSong, vars) => {
      if (updatedSong?.id) {
        usePlayerStore.getState().patchTrackDetails(updatedSong.id, updatedSong);
      }
      invalidateCatalogQueries(qc, vars.patch.lyrics !== undefined);
    },
  });

  const updateBatchMutation = useMutation({
    mutationFn: ({ songIds, patch }: { songIds: string[]; patch: BackendTagUpdatePatch }) =>
      apiRequest<BatchTagUpdateResponse>('/api/tracks/batch-tags', {
        method: 'POST',
        body: JSON.stringify({ songIds, patch }),
      }),
    onSuccess: (res) => {
      const patchTrackDetails = usePlayerStore.getState().patchTrackDetails;
      for (const updatedSong of res.updated) {
        if (updatedSong?.id) {
          patchTrackDetails(updatedSong.id, updatedSong);
        }
      }
      invalidateCatalogQueries(qc, false);
    },
  });

  const isPending = updateSingleMutation.isPending || updateBatchMutation.isPending;

  const patchPreview = useMemo(
    () =>
      buildTagPatch({
        form,
        initial: initialValues,
        isBatch,
        lyricsDirty,
        coverSelection,
      }),
    [form, initialValues, isBatch, lyricsDirty, coverSelection],
  );

  const songTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const song of songs) {
      map.set(song.id, song.title);
    }
    return map;
  }, [songs]);

  const handleFieldChange = (field: keyof FormValues, value: string) => {
    setFormError(null);
    if (field === 'lyrics') {
      setLyricsDirty(true);
    }
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const handleCoverPick = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !canEdit || isPending) return;

    const resolvedMime = resolveAllowedCoverMime(file);
    if (!resolvedMime) {
      const msg = 'Cover art must be a JPEG, PNG, or WebP image.';
      setCoverError(msg);
      toast.error(msg);
      return;
    }
    if (file.size <= 0) {
      const msg = 'Selected image file is empty.';
      setCoverError(msg);
      toast.error(msg);
      return;
    }
    if (file.size > MAX_COVER_ART_BYTES) {
      const msg = 'Cover art must be 5 MB or smaller.';
      setCoverError(msg);
      toast.error(msg);
      return;
    }

    const seq = ++readSeqRef.current;
    const reader = new FileReader();
    reader.onload = () => {
      if (readSeqRef.current !== seq) return;
      const result = typeof reader.result === 'string' ? reader.result : '';
      const match = result.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/i);
      if (!match) {
        const msg = 'Selected file could not be encoded as JPEG, PNG, or WebP.';
        setCoverError(msg);
        toast.error(msg);
        return;
      }
      const normalizedMime = match[1].toLowerCase() as AllowedCoverMime;
      setCoverError(null);
      setFormError(null);
      setCoverSelection({
        dataUrl: result,
        mime: normalizedMime,
        fileName: file.name,
        sizeBytes: file.size,
      });
    };
    reader.onerror = () => {
      if (readSeqRef.current !== seq) return;
      const msg = 'Failed to read the selected image file.';
      setCoverError(msg);
      toast.error(msg);
    };
    reader.readAsDataURL(file);
  };

  const handleClearCover = () => {
    readSeqRef.current += 1;
    setCoverSelection(null);
    setCoverError(null);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canEdit || isPending) return;

    setFormError(null);
    setBatchFailures([]);

    if (isBatch && songs.length > MAX_BATCH_SONG_IDS) {
      setFormError(`You can edit at most ${MAX_BATCH_SONG_IDS} tracks at once.`);
      return;
    }

    const { patch, hasChanges, error } = buildTagPatch({
      form,
      initial: initialValues,
      isBatch,
      lyricsDirty,
      coverSelection,
    });

    if (error) {
      setFormError(error);
      return;
    }
    if (!hasChanges) {
      setFormError('No metadata changes to save.');
      return;
    }

    try {
      if (isSingle && singleSong) {
        const updated = await updateSingleMutation.mutateAsync({
          songId: singleSong.id,
          patch,
        });
        toast.success(`Updated metadata for "${updated.title}"`);
        onSaved?.([updated]);
        onOpenChange(false);
      } else {
        const songIds = songs.map((s) => s.id);
        const res = await updateBatchMutation.mutateAsync({ songIds, patch });
        if (res.failed.length === 0) {
          toast.success(`Updated metadata for ${res.updated.length} tracks`);
          onSaved?.(res.updated);
          onOpenChange(false);
        } else if (res.updated.length > 0) {
          setBatchFailures(res.failed);
          toast.warning(
            `Updated ${res.updated.length} track${res.updated.length === 1 ? '' : 's'}, ${res.failed.length} failed`,
          );
          onSaved?.(res.updated);
        } else {
          setBatchFailures(res.failed);
          const msg = res.failed[0]?.error || 'Failed to update track metadata';
          setFormError(msg);
          toast.error(msg);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save metadata';
      setFormError(msg);
      toast.error(msg);
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (isPending && !next) return;
    onOpenChange(next);
  };

  const disabledClass = !canEdit ? 'opacity-55' : undefined;
  const existingCoverId = isSingle
    ? singleSong?.coverArt
    : songs.length > 0 && songs.every((s) => s.coverArt && s.coverArt === songs[0].coverArt)
      ? songs[0].coverArt
      : undefined;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogHeader className="shrink-0 border-b border-border/80 px-5 pt-5 pr-12 pb-3">
          <DialogTitle className="flex items-center gap-2 text-foreground">
            <Tags className="h-4 w-4 text-brand" />
            {isBatch ? `Edit Metadata (${songs.length} tracks)` : 'Edit Metadata'}
          </DialogTitle>
          <DialogDescription>
            {isSingle && singleSong
              ? `Update embedded tags, sidecar lyrics, and cover art for "${singleSong.title}".`
              : isBatch
                ? 'Apply shared tags or cover art to the selected tracks. Leave any field blank to keep each track’s existing value.'
                : 'Select one or more tracks to edit metadata.'}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ScrollArea className="min-h-0 flex-1">
            <div className="space-y-4 px-5 py-4">
              {!authLoading && !ctx.isNativeApi && (
                <Alert variant="warning">
                  <Info className="h-4 w-4" />
                  <AlertTitle>Read-only connection</AlertTitle>
                  <AlertDescription>
                    In-place tag editing requires the built-in standalone server backend.
                  </AlertDescription>
                </Alert>
              )}

              {!authLoading && ctx.isNativeApi && !ctx.isAdmin && (
                <Alert variant="warning">
                  <Shield className="h-4 w-4" />
                  <AlertTitle>Read-only access</AlertTitle>
                  <AlertDescription>
                    Administrator privileges are required to edit track tags and cover art.
                  </AlertDescription>
                </Alert>
              )}

              {formError && (
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              )}

              {batchFailures.length > 0 && (
                <Alert variant="warning">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>Some tracks could not be updated</AlertTitle>
                  <AlertDescription>
                    <ul className="mt-1 space-y-1 text-xs">
                      {batchFailures.slice(0, 5).map((failure) => (
                        <li key={`${failure.songId}-${failure.error}`} className="truncate">
                          <span className="font-medium text-foreground">
                            {songTitleById.get(failure.songId) ?? failure.songId}:
                          </span>{' '}
                          {failure.error}
                        </li>
                      ))}
                      {batchFailures.length > 5 && (
                        <li className="text-muted-foreground">
                          And {batchFailures.length - 5} more failure
                          {batchFailures.length - 5 === 1 ? '' : 's'}.
                        </li>
                      )}
                    </ul>
                  </AlertDescription>
                </Alert>
              )}

              {/* Cover Art Picker */}
              <div
                className={cn(
                  'flex flex-col gap-3 rounded-lg border border-border/80 bg-muted/30 p-3 sm:flex-row sm:items-center',
                  disabledClass,
                )}
              >
                <div className="shrink-0">
                  {coverSelection ? (
                    <img
                      src={coverSelection.dataUrl}
                      alt="Selected cover art preview"
                      className="h-20 w-20 rounded-md border border-border object-cover"
                    />
                  ) : existingCoverId ? (
                    <Artwork
                      coverArtId={existingCoverId}
                      alt={isSingle ? singleSong?.title ?? 'Current cover art' : 'Shared cover art'}
                      size={160}
                      className="h-20 w-20"
                    />
                  ) : (
                    <div className="flex h-20 w-20 items-center justify-center rounded-md border border-dashed border-border bg-background/60 text-muted-foreground">
                      <ImagePlus className="h-6 w-6" />
                    </div>
                  )}
                </div>

                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="text-xs font-medium text-foreground">Cover Art</div>
                  <p className="text-xs text-muted-foreground">
                    JPEG, PNG, or WebP · Max 5 MB. Embedded directly into the audio file.
                  </p>
                  {coverSelection && (
                    <p className="truncate font-mono text-[11px] text-foreground tabular-nums">
                      {coverSelection.fileName} · {formatFileSize(coverSelection.sizeBytes)}
                    </p>
                  )}
                  {coverError && (
                    <p className="text-xs text-danger-text">{coverError}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={!canEdit || isPending}
                      onChange={handleCoverPick}
                      className="sr-only"
                      tabIndex={-1}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!canEdit || isPending}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Upload className="h-3.5 w-3.5" />
                      {coverSelection ? 'Replace Image' : 'Choose Image'}
                    </Button>
                    {coverSelection && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={!canEdit || isPending}
                        onClick={handleClearCover}
                      >
                        <X className="h-3.5 w-3.5" />
                        Revert
                      </Button>
                    )}
                  </div>
                </div>
              </div>

              {/* Metadata Fields */}
              <div className={cn('grid grid-cols-1 gap-3.5 sm:grid-cols-2', disabledClass)}>
                {isSingle && (
                  <Field className="sm:col-span-2">
                    <FieldLabel htmlFor="nr-meta-title">Title</FieldLabel>
                    <Input
                      id="nr-meta-title"
                      value={form.title}
                      disabled={!canEdit || isPending}
                      onChange={(e) => handleFieldChange('title', e.target.value)}
                      placeholder="Track title"
                      required
                    />
                  </Field>
                )}

                <Field>
                  <FieldLabel htmlFor="nr-meta-artist">Artist</FieldLabel>
                  <Input
                    id="nr-meta-artist"
                    value={form.artist}
                    disabled={!canEdit || isPending}
                    onChange={(e) => handleFieldChange('artist', e.target.value)}
                    placeholder={
                      isBatch && mixedFlags.artist
                        ? 'Multiple values — leave blank to keep'
                        : 'Track artist'
                    }
                    required={isSingle}
                  />
                </Field>

                <Field>
                  <FieldLabel htmlFor="nr-meta-album-artist">Album Artist</FieldLabel>
                  <Input
                    id="nr-meta-album-artist"
                    value={form.albumArtist}
                    disabled={!canEdit || isPending}
                    onChange={(e) => handleFieldChange('albumArtist', e.target.value)}
                    placeholder={
                      isBatch && mixedFlags.albumArtist
                        ? 'Multiple values — leave blank to keep'
                        : 'Album artist (optional)'
                    }
                  />
                </Field>

                <Field className="sm:col-span-2">
                  <FieldLabel htmlFor="nr-meta-album">Album</FieldLabel>
                  <Input
                    id="nr-meta-album"
                    value={form.album}
                    disabled={!canEdit || isPending}
                    onChange={(e) => handleFieldChange('album', e.target.value)}
                    placeholder={
                      isBatch && mixedFlags.album
                        ? 'Multiple values — leave blank to keep'
                        : 'Album name'
                    }
                    required={isSingle}
                  />
                </Field>

                <Field>
                  <FieldLabel htmlFor="nr-meta-genre">Genre</FieldLabel>
                  <Input
                    id="nr-meta-genre"
                    value={form.genre}
                    disabled={!canEdit || isPending}
                    onChange={(e) => handleFieldChange('genre', e.target.value)}
                    placeholder={
                      isBatch && mixedFlags.genre
                        ? 'Multiple values — leave blank to keep'
                        : 'Genre (optional)'
                    }
                  />
                </Field>

                <Field>
                  <FieldLabel htmlFor="nr-meta-year">Year</FieldLabel>
                  <Input
                    id="nr-meta-year"
                    type="text"
                    inputMode="numeric"
                    className="font-mono tabular-nums"
                    value={form.year}
                    disabled={!canEdit || isPending}
                    onChange={(e) => handleFieldChange('year', e.target.value)}
                    placeholder={
                      isBatch && mixedFlags.year
                        ? 'Mixed — leave blank'
                        : 'e.g. 2024'
                    }
                  />
                </Field>

                {isSingle && (
                  <>
                    <Field>
                      <FieldLabel htmlFor="nr-meta-track">Track #</FieldLabel>
                      <Input
                        id="nr-meta-track"
                        type="text"
                        inputMode="numeric"
                        className="font-mono tabular-nums"
                        value={form.track}
                        disabled={!canEdit || isPending}
                        onChange={(e) => handleFieldChange('track', e.target.value)}
                        placeholder="e.g. 1"
                      />
                    </Field>

                    <Field>
                      <FieldLabel htmlFor="nr-meta-disc">Disc #</FieldLabel>
                      <Input
                        id="nr-meta-disc"
                        type="text"
                        inputMode="numeric"
                        className="font-mono tabular-nums"
                        value={form.discNumber}
                        disabled={!canEdit || isPending}
                        onChange={(e) => handleFieldChange('discNumber', e.target.value)}
                        placeholder="e.g. 1"
                      />
                    </Field>
                  </>
                )}

                <Field className="sm:col-span-2">
                  <FieldLabel htmlFor="nr-meta-comment">Comment</FieldLabel>
                  <Input
                    id="nr-meta-comment"
                    value={form.comment}
                    disabled={!canEdit || isPending}
                    onChange={(e) => handleFieldChange('comment', e.target.value)}
                    placeholder={
                      isBatch && mixedFlags.comment
                        ? 'Multiple values — leave blank to keep'
                        : 'Comment or notes (optional)'
                    }
                  />
                </Field>

                {isSingle && (
                  <Field className="sm:col-span-2">
                    <div className="flex items-center justify-between gap-2">
                      <FieldLabel htmlFor="nr-meta-lyrics">Lyrics</FieldLabel>
                      {lyricsQuery.isFetching && !lyricsDirty && (
                        <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          Loading lyrics...
                        </span>
                      )}
                    </div>
                    <Textarea
                      id="nr-meta-lyrics"
                      value={form.lyrics}
                      disabled={!canEdit || isPending}
                      onChange={(e) => handleFieldChange('lyrics', e.target.value)}
                      placeholder={'[00:12.00]Optional synced LRC or plain lyrics...'}
                      className="min-h-32 max-h-60 resize-y font-mono text-xs leading-relaxed"
                    />
                    <FieldDescription className="text-xs">
                      Saved as a sidecar <code className="font-mono">.lrc</code> file next to the
                      audio track. Clearing and saving removes the sidecar file.
                    </FieldDescription>
                  </Field>
                )}
              </div>
            </div>
          </ScrollArea>

          <DialogFooter className="mx-0 mb-0 shrink-0 border-border/80 bg-card/80 px-5 py-3">
            <Button
              type="button"
              variant="outline"
              disabled={isPending}
              onClick={() => handleOpenChange(false)}
            >
              {canEdit ? 'Cancel' : 'Close'}
            </Button>
            <Button
              type="submit"
              disabled={!canEdit || isPending || !patchPreview.hasChanges}
              className="bg-brand text-brand-foreground hover:bg-brand/90"
            >
              {isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {isPending
                ? 'Saving...'
                : isBatch
                  ? `Save ${songs.length} Tracks`
                  : 'Save Metadata'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
