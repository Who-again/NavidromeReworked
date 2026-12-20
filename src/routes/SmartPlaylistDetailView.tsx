import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, Pencil, Play, Shuffle, Sliders, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { SubsonicSong } from '@/lib/subsonic/types';
import { formatDuration } from '@/lib/utils';
import {
  useDeleteSmartPlaylistMutation,
  useSmartPlaylistQuery,
  useSmartPlaylistSongsQuery,
} from '@/lib/api/features';
import { useCurrentUserQuery } from '@/lib/api/queries';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { Artwork } from '@/components/shared/Artwork';
import { ConfirmActionDialog } from '@/components/shared/ModulePrimitives';
import {
  formatSmartRuleSummary,
  SMART_SORT_LABELS,
  SmartPlaylistDialog,
} from '@/components/shared/SmartPlaylistDialog';
import { VirtualizedSongTable } from '@/components/shared/VirtualizedSongTable';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

function shuffleSongs(songs: SubsonicSong[]): SubsonicSong[] {
  const copy = songs.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function SmartPlaylistDetailView() {
  const { smartPlaylistId } = useParams({ strict: false }) as { smartPlaylistId?: string };
  const navigate = useNavigate();
  const activeSession = useAuthStore((s) => s.getActiveSession());
  const { data: currentUserData } = useCurrentUserQuery();
  const isAdmin = Boolean(currentUserData?.user?.isAdmin);
  const currentUserId = currentUserData?.user?.id;
  const playTracks = usePlayerStore((s) => s.playTracks);

  const playlistQuery = useSmartPlaylistQuery(smartPlaylistId);
  const songsQuery = useSmartPlaylistSongsQuery(smartPlaylistId);
  const deleteMutation = useDeleteSmartPlaylistMutation();

  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  useEffect(() => {
    setEditOpen(false);
    setDeleteOpen(false);
  }, [smartPlaylistId]);

  const playlist = playlistQuery.data;
  const songs = songsQuery.data ?? [];

  const totalDuration = useMemo(
    () => songs.reduce((sum, song) => sum + (song.duration || 0), 0),
    [songs],
  );

  if (playlistQuery.isLoading) {
    return <div className="text-xs text-muted-foreground">Loading smart playlist...</div>;
  }

  if (playlistQuery.isError || !playlist) {
    return (
      <div className="space-y-3">
        <Link
          to="/playlists"
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" /> Back to Playlists
        </Link>
        <div className="rounded-lg border border-border bg-card/50 p-6 text-xs text-muted-foreground">
          {playlistQuery.isError
            ? 'Unable to load this smart playlist.'
            : 'Smart playlist not found.'}
        </div>
      </div>
    );
  }

  const canManage =
    isAdmin ||
    !playlist.owner ||
    (currentUserId && playlist.owner === currentUserId) ||
    (activeSession?.username &&
      playlist.owner.toLowerCase() === activeSession.username.toLowerCase());

  const trackCount = songsQuery.isLoading
    ? (playlist.songCount ?? 0)
    : songs.length;

  const sortLabel = playlist.sortBy ? (SMART_SORT_LABELS[playlist.sortBy] ?? playlist.sortBy) : null;
  const coverArtId = songs[0]?.coverArt;

  const handleConfirmDelete = async () => {
    if (deleteMutation.isPending) return;
    try {
      await deleteMutation.mutateAsync(playlist.id);
      toast.success('Smart playlist deleted');
      setDeleteOpen(false);
      navigate({ to: '/playlists' });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete smart playlist');
    }
  };

  return (
    <div className="space-y-6">
      <Link
        to="/playlists"
        className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="size-3.5" /> Back to Playlists
      </Link>

      <div className="flex flex-col gap-5 rounded-xl border border-border bg-card/60 p-6 sm:flex-row sm:items-end">
        {coverArtId ? (
          <div className="relative h-32 w-32 shrink-0 sm:h-40 sm:w-40">
            <Artwork
              coverArtId={coverArtId}
              alt={playlist.name}
              size={400}
              className="h-full w-full rounded-xl"
            />
            <span
              aria-hidden="true"
              className="absolute right-2 bottom-2 flex size-7 items-center justify-center rounded-md border border-border bg-background/90 text-brand shadow-xs"
            >
              <Sliders className="size-3.5" />
            </span>
          </div>
        ) : (
          <div className="flex h-32 w-32 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/50 sm:h-40 sm:w-40">
            <Sliders className="size-12 text-brand" />
          </div>
        )}

        <div className="min-w-0 flex-1 space-y-3">
          <div className="space-y-1.5">
            <p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              Smart Playlist · {playlist.matchMode === 'any' ? 'Match any rule' : 'Match all rules'}
            </p>
            <h1 className="truncate text-2xl font-semibold tracking-tight text-foreground">
              {playlist.name}
            </h1>
            {playlist.comment && (
              <p className="max-w-2xl text-xs text-muted-foreground">{playlist.comment}</p>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <Badge variant="secondary" className="font-mono text-[11px] tabular-nums">
                {trackCount} {trackCount === 1 ? 'track' : 'tracks'}
              </Badge>
              {!songsQuery.isLoading && songs.length > 0 && (
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {formatDuration(totalDuration)}
                </span>
              )}
              {sortLabel && (
                <span className="font-mono text-[11px] text-muted-foreground">
                  Sort: {sortLabel}
                  {playlist.sortBy !== 'random'
                    ? ` (${playlist.sortDir === 'desc' ? 'desc' : 'asc'})`
                    : ''}
                </span>
              )}
              {playlist.limit !== undefined && playlist.limit !== null && (
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  Limit: {playlist.limit}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5" aria-label="Playlist rules">
            {playlist.rules.length === 0 ? (
              <Badge variant="outline" className="text-[11px] text-muted-foreground">
                Matches all library tracks
              </Badge>
            ) : (
              playlist.rules.map((rule, idx) => (
                <Badge
                  key={`${rule.field}-${String(rule.op)}-${idx}`}
                  variant="outline"
                  className="bg-background/60 font-mono text-[11px]"
                >
                  {formatSmartRuleSummary(rule)}
                </Badge>
              ))
            )}
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              size="sm"
              className="bg-brand text-brand-foreground hover:bg-brand/90"
              onClick={() => playTracks(songs, 0)}
              disabled={songs.length === 0}
            >
              <Play className="size-3.5 fill-current" /> Play All
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={songs.length === 0}
              onClick={() => playTracks(shuffleSongs(songs), 0)}
            >
              <Shuffle className="size-3.5" /> Shuffle
            </Button>
            {canManage && (
              <>
                <Button size="sm" variant="outline" onClick={() => setEditOpen(true)}>
                  <Pencil className="size-3.5" /> Edit
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-danger hover:text-danger"
                  onClick={() => setDeleteOpen(true)}
                  disabled={deleteMutation.isPending}
                >
                  <Trash2 className="size-3.5" /> Delete
                </Button>
              </>
            )}
          </div>
        </div>
      </div>

      {songsQuery.isLoading ? (
        <div className="text-xs text-muted-foreground">Evaluating smart playlist rules...</div>
      ) : songsQuery.isError ? (
        <div className="rounded-lg border border-border bg-card/50 p-4 text-xs text-danger">
          Failed to load matching tracks for this smart playlist.
        </div>
      ) : (
        <VirtualizedSongTable
          songs={songs}
          useRowIndex
          maxHeight="calc(100vh - 380px)"
        />
      )}

      {editOpen && (
        <SmartPlaylistDialog
          open={editOpen}
          onOpenChange={setEditOpen}
          playlist={playlist}
        />
      )}

      <ConfirmActionDialog
        open={deleteOpen}
        onOpenChange={(next) => {
          if (!next && !deleteMutation.isPending) setDeleteOpen(false);
        }}
        title={`Delete "${playlist.name}"?`}
        description="This permanently deletes the smart playlist definition. Audio files in your library are untouched."
        confirmLabel={deleteMutation.isPending ? 'Deleting...' : 'Delete Smart Playlist'}
        pending={deleteMutation.isPending}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
