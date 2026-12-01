import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ListMusic, Plus, Trash2 } from 'lucide-react';
import { formatDuration } from '@/lib/utils';
import {
  useCreatePlaylistMutation,
  useDeletePlaylistMutation,
  usePlaylistsQuery,
} from '@/lib/subsonic/queries';
import { Artwork } from '@/components/shared/Artwork';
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
  const { data: playlists = [], isLoading } = usePlaylistsQuery();
  const createPlaylist = useCreatePlaylistMutation();
  const deletePlaylist = useDeletePlaylistMutation();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    await createPlaylist.mutateAsync({ name: name.trim() });
    setName('');
    setOpen(false);
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Playlists</h1>
          <p className="text-xs text-muted-foreground">{playlists.length} playlists</p>
        </div>
        <Button size="sm" onClick={() => setOpen(true)}>
          <Plus className="h-3.5 w-3.5" /> New Playlist
        </Button>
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
          {playlists.map((pl) => (
            <div
              key={pl.id}
              className="group flex items-center justify-between rounded-lg border border-border bg-card/50 p-3 transition-colors hover:border-zinc-700 hover:bg-card"
            >
              <Link
                to="/playlists/$playlistId"
                params={{ playlistId: pl.id }}
                className="flex min-w-0 flex-1 items-center gap-3"
              >
                <Artwork coverArtId={pl.coverArt} alt={pl.name} size={120} className="h-14 w-14 shrink-0" />
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-zinc-100">{pl.name}</p>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {pl.songCount} tracks · {formatDuration(pl.duration)}
                  </p>
                </div>
              </Link>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-zinc-500 opacity-0 group-hover:opacity-100 hover:text-danger"
                onClick={() => deletePlaylist.mutate(pl.id)}
                title="Delete playlist"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
        </div>
      )}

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
              <Button type="submit" disabled={!name.trim()}>
                Create
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
