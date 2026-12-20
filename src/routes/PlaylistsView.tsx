import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ListMusic, Pencil, Plus, Sliders, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { SubsonicPlaylist } from '@/lib/subsonic/types';
import { formatDuration } from '@/lib/utils';
import { useCurrentUserQuery } from '@/lib/api/queries';
import {
  useDeleteSmartPlaylistMutation,
  useSmartPlaylistsQuery,
  type SmartPlaylist,
} from '@/lib/api/features';
import { useAuthStore } from '@/stores/authStore';
import {
  useCreatePlaylistMutation,
  useDeletePlaylistMutation,
  usePlaylistsQuery,
} from '@/lib/subsonic/queries';
import { Artwork } from '@/components/shared/Artwork';
import { ConfirmActionDialog } from '@/components/shared/ModulePrimitives';
import { SmartPlaylistDialog } from '@/components/shared/SmartPlaylistDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

export function PlaylistsView() {
  const activeSession = useAuthStore((s) => s.getActiveSession());
  const { data: currentUserData } = useCurrentUserQuery();
  const isAdmin = Boolean(currentUserData?.user?.isAdmin);
  const currentUserId = currentUserData?.user?.id;
  const { data: playlists = [], isLoading } = usePlaylistsQuery();
  const createPlaylist = useCreatePlaylistMutation();
  const deletePlaylist = useDeletePlaylistMutation();

  const smartPlaylistsQuery = useSmartPlaylistsQuery();
  const smartPlaylists = smartPlaylistsQuery.data ?? [];
  const deleteSmartPlaylist = useDeleteSmartPlaylistMutation();

  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<SubsonicPlaylist | null>(null);

  const [smartDialogOpen, setSmartDialogOpen] = useState(false);
  const [editingSmart, setEditingSmart] = useState<SmartPlaylist | null>(null);
  const [deleteSmartTarget, setDeleteSmartTarget] = useState<SmartPlaylist | null>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || createPlaylist.isPending) return;
    try {
      await createPlaylist.mutateAsync({ name: name.trim() });
      setName('');
      setOpen(false);
    } catch {
      // Error toast is handled by useCreatePlaylistMutation; keep dialog open
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deletePlaylist.isPending) return;
    try {
      await deletePlaylist.mutateAsync(deleteTarget.id);
      setDeleteTarget(null);
    } catch {
      // Error toast is handled by useDeletePlaylistMutation
    }
  };

  const handleConfirmDeleteSmart = async () => {
    if (!deleteSmartTarget || deleteSmartPlaylist.isPending) return;
    try {
      await deleteSmartPlaylist.mutateAsync(deleteSmartTarget.id);
      toast.success('Smart playlist deleted');
      setDeleteSmartTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete smart playlist');
    }
  };

  const openCreateSmart = () => {
    setEditingSmart(null);
    setSmartDialogOpen(true);
  };

  const openEditSmart = (sp: SmartPlaylist) => {
    setEditingSmart(sp);
    setSmartDialogOpen(true);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Playlists</h1>
          <p className="text-xs text-muted-foreground">
            {playlists.length} playlists
            {smartPlaylists.length > 0 ? ` · ${smartPlaylists.length} smart` : ''}
          </p>
        </div>
        <Button size="sm" onClick={() => setOpen(true)}>
          <Plus className="h-3.5 w-3.5" /> New Playlist
        </Button>
      </div>

      <section className="space-y-3" aria-labelledby="smart-playlists-heading">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sliders className="size-4 text-brand shrink-0" />
            <h2 id="smart-playlists-heading" className="text-sm font-semibold tracking-tight text-foreground">
              Smart Playlists
            </h2>
            <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
              {smartPlaylists.length}
            </Badge>
          </div>
          <Button size="sm" variant="outline" onClick={openCreateSmart}>
            <Plus className="size-3.5" /> New Smart Playlist
          </Button>
        </div>

        {smartPlaylistsQuery.isLoading ? (
          <div className="text-xs text-muted-foreground">Loading smart playlists...</div>
        ) : smartPlaylistsQuery.isError ? (
          <div className="rounded-lg border border-dashed border-border bg-card/30 px-4 py-3 text-xs text-muted-foreground">
            Smart playlists are unavailable on this server.
          </div>
        ) : smartPlaylists.length === 0 ? (
          <div className="flex flex-col items-start justify-between gap-3 rounded-lg border border-dashed border-border bg-card/30 px-4 py-3 sm:flex-row sm:items-center">
            <div className="space-y-0.5">
              <p className="text-xs font-medium text-foreground">No smart playlists yet</p>
              <p className="text-xs text-muted-foreground">
                Build rule-based playlists that update automatically as your library grows.
              </p>
            </div>
            <Button size="sm" variant="outline" onClick={openCreateSmart}>
              <Plus className="size-3.5" /> New Smart Playlist
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {smartPlaylists.map((sp) => {
              const canManage =
                isAdmin ||
                !sp.owner ||
                (currentUserId && sp.owner === currentUserId) ||
                (activeSession?.username &&
                  sp.owner.toLowerCase() === activeSession.username.toLowerCase());
              const count = sp.songCount ?? 0;
              return (
                <div
                  key={sp.id}
                  className="group flex items-center justify-between gap-2 rounded-lg border border-border bg-card/50 p-3 transition-colors hover:border-ring/50 hover:bg-card"
                >
                  <Link
                    to="/smart-playlists/$smartPlaylistId"
                    params={{ smartPlaylistId: sp.id }}
                    className="flex min-w-0 flex-1 items-center gap-3"
                  >
                    <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-md border border-border bg-muted/60">
                      <Sliders className="size-5 text-brand" />
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <p className="truncate text-sm font-medium text-foreground">{sp.name}</p>
                      <p className="font-mono text-[11px] text-muted-foreground tabular-nums">
                        {count} {count === 1 ? 'track' : 'tracks'} · {sp.rules.length}{' '}
                        {sp.rules.length === 1 ? 'rule' : 'rules'} ·{' '}
                        {sp.matchMode === 'any' ? 'any' : 'all'}
                      </p>
                    </div>
                  </Link>
                  {canManage && (
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-foreground"
                        onClick={() => openEditSmart(sp)}
                        title="Edit smart playlist"
                        aria-label={`Edit ${sp.name}`}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-danger"
                        onClick={() => setDeleteSmartTarget(sp)}
                        disabled={deleteSmartPlaylist.isPending}
                        title="Delete smart playlist"
                        aria-label={`Delete ${sp.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="space-y-3" aria-labelledby="standard-playlists-heading">
        <div className="flex items-center gap-2">
          <ListMusic className="size-4 text-muted-foreground shrink-0" />
          <h2 id="standard-playlists-heading" className="text-sm font-semibold tracking-tight text-foreground">
            Standard Playlists
          </h2>
          <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
            {playlists.length}
          </Badge>
        </div>

        {isLoading ? (
          <div className="text-xs text-muted-foreground">Loading playlists...</div>
        ) : playlists.length === 0 ? (
          <Empty className="border border-dashed border-border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ListMusic />
              </EmptyMedia>
              <EmptyTitle>No playlists yet</EmptyTitle>
              <EmptyDescription>Create your first playlist to organize tracks.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button size="sm" onClick={() => setOpen(true)}>
                <Plus className="size-3.5" /> New Playlist
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {playlists.map((pl) => {
              const canDelete =
                isAdmin ||
                !pl.owner ||
                !activeSession?.username ||
                pl.owner.toLowerCase() === activeSession.username.toLowerCase();
              return (
                <div
                  key={pl.id}
                  className="group flex items-center justify-between rounded-lg border border-border bg-card/50 p-3 transition-colors hover:border-ring/50 hover:bg-card"
                >
                  <Link
                    to="/playlists/$playlistId"
                    params={{ playlistId: pl.id }}
                    className="flex min-w-0 flex-1 items-center gap-3"
                  >
                    <Artwork coverArtId={pl.coverArt} alt={pl.name} size={120} className="h-14 w-14 shrink-0" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">{pl.name}</p>
                      <p className="font-mono text-[11px] text-muted-foreground">
                        {pl.songCount} tracks · {formatDuration(pl.duration)}
                      </p>
                    </div>
                  </Link>
                  {canDelete && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-danger"
                      onClick={() => setDeleteTarget(pl)}
                      disabled={deletePlaylist.isPending}
                      title="Delete playlist"
                      aria-label={`Delete ${pl.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Create Playlist</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreate} className="space-y-4">
            <Field>
              <FieldLabel htmlFor="playlist-view-create-name">Playlist Name</FieldLabel>
              <Input
                id="playlist-view-create-name"
                placeholder="Playlist name..."
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!name.trim() || createPlaylist.isPending}>
                Create
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {smartDialogOpen && (
        <SmartPlaylistDialog
          open={smartDialogOpen}
          onOpenChange={(next) => {
            setSmartDialogOpen(next);
            if (!next) setEditingSmart(null);
          }}
          playlist={editingSmart}
        />
      )}

      <ConfirmActionDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null);
        }}
        title={`Delete "${deleteTarget?.name ?? ''}"?`}
        description="This permanently deletes the playlist. Audio files in your library are untouched."
        confirmLabel={deletePlaylist.isPending ? 'Deleting...' : 'Delete Playlist'}
        pending={deletePlaylist.isPending}
        onConfirm={handleConfirmDelete}
      />

      <ConfirmActionDialog
        open={Boolean(deleteSmartTarget)}
        onOpenChange={(next) => {
          if (!next && !deleteSmartPlaylist.isPending) setDeleteSmartTarget(null);
        }}
        title={`Delete "${deleteSmartTarget?.name ?? ''}"?`}
        description="This permanently deletes the smart playlist definition. Audio files in your library are untouched."
        confirmLabel={deleteSmartPlaylist.isPending ? 'Deleting...' : 'Delete Smart Playlist'}
        pending={deleteSmartPlaylist.isPending}
        onConfirm={handleConfirmDeleteSmart}
      />
    </div>
  );
}
