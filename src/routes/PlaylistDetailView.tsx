import { useEffect, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { Check, Loader2, Pencil, Pin, Play, Shuffle, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { cn, formatDuration } from '@/lib/utils';
import {
  getPinnedCollections,
  isOfflineCacheSupported,
  pinCollectionOffline,
  unpinCollectionOffline,
} from '@/lib/audio/offlineCache';
import {
  useDeletePlaylistMutation,
  usePlaylistQuery,
  useReorderPlaylistMutation,
  useUpdatePlaylistMutation,
} from '@/lib/subsonic/queries';
import { useCurrentUserQuery } from '@/lib/api/queries';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { Artwork } from '@/components/shared/Artwork';
import { VirtualizedSongTable } from '@/components/shared/VirtualizedSongTable';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

export function PlaylistDetailView() {
  const { playlistId } = useParams({ strict: false }) as { playlistId: string };
  const navigate = useNavigate();
  const activeSession = useAuthStore((s) => s.getActiveSession());
  const { data: currentUserData } = useCurrentUserQuery();
  const isAdmin = Boolean(currentUserData?.user?.isAdmin);
  const { data: playlist, isLoading } = usePlaylistQuery(playlistId);
  const updatePlaylist = useUpdatePlaylistMutation();
  const reorderPlaylist = useReorderPlaylistMutation();
  const deletePlaylist = useDeletePlaylistMutation();
  const playTracks = usePlayerStore((s) => s.playTracks);
  const offlineCacheBudgetMb = useSettingsStore((s) => s.offlineCacheBudgetMb);

  const [editing, setEditing] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [name, setName] = useState('');
  const [comment, setComment] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const collectionId = `playlist:${playlistId}`;
  const offlineSupported = isOfflineCacheSupported();
  const [isPinned, setIsPinned] = useState(() =>
    getPinnedCollections().some((c) => c.id === collectionId),
  );
  const [pinPending, setPinPending] = useState(false);

  useEffect(() => {
    setEditing(false);
    setDeleteDialogOpen(false);
    setIsPinned(getPinnedCollections().some((c) => c.id === collectionId));
  }, [playlistId, collectionId]);

  useEffect(() => {
    if (playlist && !editing) {
      setName(playlist.name);
      setComment(playlist.comment ?? '');
      setIsPublic(Boolean(playlist.public));
    }
  }, [playlist, editing]);

  if (isLoading) return <div className="text-xs text-muted-foreground">Loading playlist...</div>;
  if (!playlist) return <div className="text-xs text-muted-foreground">Playlist not found.</div>;

  const songs = playlist.entry ?? [];
  const canEdit =
    isAdmin ||
    !playlist.owner ||
    !activeSession?.username ||
    playlist.owner.toLowerCase() === activeSession.username.toLowerCase();
  const isMutatingTracks = reorderPlaylist.isPending || updatePlaylist.isPending;

  const resetEditForm = () => {
    setName(playlist.name);
    setComment(playlist.comment ?? '');
    setIsPublic(Boolean(playlist.public));
  };

  const handleReorder = (fromIndex: number, toIndex: number) => {
    if (
      !canEdit ||
      isMutatingTracks ||
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= songs.length ||
      toIndex >= songs.length
    ) {
      return;
    }
    const next = songs.slice();
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    reorderPlaylist.mutate({
      playlistId: playlist.id,
      songIds: next.map((s) => s.id),
      optimisticEntries: next,
    });
  };

  const handleSaveMeta = async () => {
    try {
      await updatePlaylist.mutateAsync({
        playlistId: playlist.id,
        name: name.trim() || playlist.name,
        comment,
        public: isPublic,
      });
      setEditing(false);
      toast.success('Playlist updated');
    } catch {
      // Mutation onError handles toast; keep editing open on failure
    }
  };

  const handleDelete = async () => {
    try {
      await deletePlaylist.mutateAsync(playlist.id);
      setDeleteDialogOpen(false);
      navigate({ to: '/playlists' });
    } catch {
      // Mutation onError handles toast; keep dialog open on failure
    }
  };

  const handleTogglePinOffline = async () => {
    if (pinPending || !offlineSupported) return;
    setPinPending(true);
    try {
      if (isPinned) {
        await unpinCollectionOffline(collectionId);
        setIsPinned(false);
        toast.success('Removed playlist from offline cache');
        return;
      }
      const client = useAuthStore.getState().getClient();
      if (!client || songs.length === 0) return;
      const result = await pinCollectionOffline(
        collectionId,
        playlist.name,
        songs,
        client,
        offlineCacheBudgetMb,
      );
      if (result.cachedCount > 0) {
        setIsPinned(true);
        if (result.overBudget) {
          toast.warning(
            `Pinned ${result.cachedCount} of ${songs.length} tracks (offline budget reached)`,
          );
        } else if (result.skippedCount > 0) {
          toast.warning(
            `Pinned ${result.cachedCount} of ${songs.length} tracks (${result.skippedCount} skipped)`,
          );
        } else {
          toast.success(`Pinned ${result.cachedCount} tracks for offline playback`);
        }
      } else {
        setIsPinned(false);
        toast.error(
          result.overBudget
            ? 'Offline cache budget reached — increase budget in Server settings'
            : 'Could not cache tracks for offline playback',
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update offline cache');
    } finally {
      setPinPending(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-5 rounded-xl border border-border bg-card/60 p-6 sm:flex-row sm:items-end">
        <Artwork coverArtId={playlist.coverArt} alt={playlist.name} size={400} className="h-40 w-40 shrink-0" />
        <div className="min-w-0 flex-1 space-y-3">
          {editing && canEdit ? (
            <div className="space-y-2.5 max-w-md">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Playlist name" />
              <Input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Description" />
              <div className="flex items-center gap-2">
                <Switch checked={isPublic} onCheckedChange={setIsPublic} id="pl-public" />
                <Label htmlFor="pl-public">Public playlist</Label>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" onClick={handleSaveMeta} disabled={updatePlaylist.isPending}>
                  <Check className="h-3.5 w-3.5" /> Save Changes
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={updatePlaylist.isPending}
                  onClick={() => {
                    resetEditForm();
                    setEditing(false);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div>
                <p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                  {playlist.public ? 'Public Playlist' : 'Private Playlist'}
                </p>
                <h1 className="text-2xl font-semibold tracking-tight">{playlist.name}</h1>
                {playlist.comment && <p className="mt-1 text-xs text-muted-foreground">{playlist.comment}</p>}
                <p className="mt-1 font-mono text-xs text-zinc-400">
                  {playlist.songCount} tracks · {formatDuration(playlist.duration)}
                </p>
              </div>
            </>
          )}

          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => playTracks(songs, 0)} disabled={songs.length === 0}>
              <Play className="h-3.5 w-3.5 fill-current" /> Play
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={songs.length === 0}
              onClick={() => playTracks(songs.slice().sort(() => Math.random() - 0.5), 0)}
            >
              <Shuffle className="h-3.5 w-3.5" /> Shuffle
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void handleTogglePinOffline()}
              disabled={!offlineSupported || pinPending || (!isPinned && songs.length === 0)}
              title={
                offlineSupported
                  ? isPinned
                    ? 'Remove playlist from offline cache'
                    : 'Cache playlist tracks for offline playback'
                  : 'Offline caching requires HTTPS or localhost'
              }
              className={cn(
                isPinned && 'border-brand/40 text-brand',
                !offlineSupported && 'opacity-55',
              )}
            >
              {pinPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Pin className={cn('h-3.5 w-3.5', isPinned && 'fill-current')} />
              )}
              {isPinned ? 'Pinned Offline' : 'Pin Offline'}
            </Button>
            {canEdit && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={updatePlaylist.isPending}
                  onClick={() => {
                    resetEditForm();
                    setEditing((v) => !v);
                  }}
                >
                  <Pencil className="size-3.5" /> Edit
                </Button>
                <AlertDialog
                  open={deleteDialogOpen}
                  onOpenChange={(open) => {
                    if (!deletePlaylist.isPending) setDeleteDialogOpen(open);
                  }}
                >
                  <AlertDialogTrigger asChild>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-danger hover:text-danger"
                      disabled={deletePlaylist.isPending}
                    >
                      <Trash2 className="size-3.5" /> Delete
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Delete “{playlist.name}”?</AlertDialogTitle>
                      <AlertDialogDescription>
                        This removes the playlist from your library. Your underlying audio files are not deleted.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={deletePlaylist.isPending}>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        variant="destructive"
                        disabled={deletePlaylist.isPending}
                        onClick={(e) => {
                          e.preventDefault();
                          void handleDelete();
                        }}
                      >
                        Delete Playlist
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </>
            )}
          </div>
        </div>
      </div>

      <VirtualizedSongTable
        songs={songs}
        useRowIndex
        actionsDisabled={isMutatingTracks}
        maxHeight="calc(100vh - 340px)"
        onReorder={canEdit ? handleReorder : undefined}
        onRemoveAtIndex={
          canEdit
            ? (idx) => {
                if (isMutatingTracks) return;
                updatePlaylist.mutate({ playlistId: playlist.id, songIndexToRemove: [idx] });
              }
            : undefined
        }
      />
    </div>
  );
}
