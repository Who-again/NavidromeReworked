import { useState } from 'react';
import { ListPlus, Plus } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  useCreatePlaylistMutation,
  usePlaylistsQuery,
  useUpdatePlaylistMutation,
} from '@/lib/subsonic/queries';
import { useCurrentUserQuery } from '@/lib/api/queries';
import { useAuthStore } from '@/stores/authStore';

export function AddToPlaylistDialog({
  open,
  onOpenChange,
  songIds,
  titleLabel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  songIds: string[];
  titleLabel?: string;
}) {
  const { data: playlists = [] } = usePlaylistsQuery();
  const { data: currentUserData } = useCurrentUserQuery();
  const activeSession = useAuthStore((s) => s.getActiveSession());
  const updatePlaylist = useUpdatePlaylistMutation();
  const createPlaylist = useCreatePlaylistMutation();
  const [newName, setNewName] = useState('');

  const isAdmin = Boolean(currentUserData?.user?.isAdmin);
  const editablePlaylists = playlists.filter((pl) =>
    Boolean(
      isAdmin ||
        !pl.owner ||
        !activeSession?.username ||
        pl.owner.toLowerCase() === activeSession.username.toLowerCase(),
    ),
  );
  const isPending = updatePlaylist.isPending || createPlaylist.isPending;

  const handleAdd = async (playlistId: string) => {
    if (isPending) return;
    try {
      await updatePlaylist.mutateAsync({ playlistId, songIdToAdd: songIds });
      onOpenChange(false);
    } catch {
      // Error toast is handled by useUpdatePlaylistMutation; keep dialog open
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || isPending) return;
    try {
      await createPlaylist.mutateAsync({ name: newName.trim(), songIds });
      setNewName('');
      onOpenChange(false);
    } catch {
      // Error toast is handled by useCreatePlaylistMutation; keep dialog open
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Add to Playlist</DialogTitle>
          <DialogDescription>
            {titleLabel || `${songIds.length} track${songIds.length === 1 ? '' : 's'} selected`}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleCreate} className="flex gap-2">
          <Input
            placeholder="New playlist name..."
            value={newName}
            disabled={isPending}
            onChange={(e) => setNewName(e.target.value)}
          />
          <Button type="submit" size="sm" disabled={!newName.trim() || isPending}>
            <Plus className="h-3.5 w-3.5" />
            Create
          </Button>
        </form>

        <ScrollArea className="max-h-60 pr-2">
          <div className="space-y-1">
            {editablePlaylists.map((pl) => (
              <button
                key={pl.id}
                type="button"
                disabled={isPending}
                onClick={() => handleAdd(pl.id)}
                className="flex w-full items-center justify-between rounded-md border border-transparent px-3 py-2 text-left text-xs hover:border-border hover:bg-accent cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <span className="flex items-center gap-2 font-medium text-foreground truncate">
                  <ListPlus className="h-3.5 w-3.5 text-muted-foreground" />
                  {pl.name}
                </span>
                <span className="font-mono text-[11px] text-muted-foreground">{pl.songCount}</span>
              </button>
            ))}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
