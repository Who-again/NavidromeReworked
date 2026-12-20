import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Disc,
  Heart,
  ListEnd,
  ListPlus,
  Play,
  Radio,
  Share2,
  SkipForward,
  Tags,
  Trash2,
  User,
} from 'lucide-react';
import { toast } from 'sonner';
import type { SubsonicSong } from '@/lib/subsonic/types';
import { useModuleContext } from '@/lib/modules/useModuleContext';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { useToggleStarMutation } from '@/lib/subsonic/queries';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { AddToPlaylistDialog } from './AddToPlaylistDialog';
import { CreateShareDialog } from './CreateShareDialog';
import { EditMetadataDialog } from './EditMetadataDialog';

export interface TrackPlaylistActions {
  canMoveUp: boolean;
  canMoveDown: boolean;
  canRemove?: boolean;
  disabled?: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onMoveToTop: () => void;
  onMoveToBottom: () => void;
  onRemove?: () => void;
}

export function TrackContextMenu({
  song,
  onPlayNow,
  playlistActions,
  children,
}: {
  song: SubsonicSong;
  onPlayNow?: () => void;
  playlistActions?: TrackPlaylistActions;
  children: React.ReactNode;
}) {
  const navigate = useNavigate();
  const client = useAuthStore((s) => s.getClient());
  const playTrack = usePlayerStore((s) => s.playTrack);
  const playTracks = usePlayerStore((s) => s.playTracks);
  const playNext = usePlayerStore((s) => s.playNext);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const toggleStar = useToggleStarMutation();
  const { ctx } = useModuleContext();
  const canEditMetadata = ctx.isAdmin && ctx.isNativeApi;

  const [playlistOpen, setPlaylistOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);

  const handleInstantMix = async () => {
    if (!client) return;
    try {
      const similar = await client.getSimilarSongs2(song.id, 25);
      playTracks([song, ...similar.filter((s) => s.id !== song.id)], 0);
      toast.success(`Started instant mix from "${song.title}"`);
    } catch {
      toast.error('Unable to generate instant mix');
    }
  };

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
        <ContextMenuContent className="w-52">
          <ContextMenuItem onClick={() => (onPlayNow ? onPlayNow() : playTrack(song))}>
            <Play className="h-3.5 w-3.5" /> Play Now
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => {
              playNext(song);
              toast.success(`Playing "${song.title}" next`);
            }}
          >
            <SkipForward className="h-3.5 w-3.5" /> Play Next
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => {
              addToQueue(song);
              toast.success(`Added "${song.title}" to queue`);
            }}
          >
            <ListEnd className="h-3.5 w-3.5" /> Add to Queue
          </ContextMenuItem>
          <ContextMenuItem onClick={handleInstantMix}>
            <Radio className="h-3.5 w-3.5" /> Start Instant Mix
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => setPlaylistOpen(true)}>
            <ListPlus className="h-3.5 w-3.5" /> Add to Playlist...
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => toggleStar.mutate({ id: song.id, currentlyStarred: Boolean(song.starred) })}
          >
            <Heart className="h-3.5 w-3.5" /> {song.starred ? 'Remove Favorite' : 'Add to Favorites'}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => setShareOpen(true)}>
            <Share2 className="h-3.5 w-3.5" /> Create Share Link...
          </ContextMenuItem>
          {canEditMetadata && (
            <ContextMenuItem onClick={() => setEditOpen(true)}>
              <Tags className="h-3.5 w-3.5" /> Edit Metadata...
            </ContextMenuItem>
          )}
          {playlistActions && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem
                disabled={playlistActions.disabled || !playlistActions.canMoveUp}
                onClick={playlistActions.onMoveUp}
              >
                <ArrowUp className="h-3.5 w-3.5" /> Move Up
              </ContextMenuItem>
              <ContextMenuItem
                disabled={playlistActions.disabled || !playlistActions.canMoveDown}
                onClick={playlistActions.onMoveDown}
              >
                <ArrowDown className="h-3.5 w-3.5" /> Move Down
              </ContextMenuItem>
              <ContextMenuItem
                disabled={playlistActions.disabled || !playlistActions.canMoveUp}
                onClick={playlistActions.onMoveToTop}
              >
                <ArrowUpToLine className="h-3.5 w-3.5" /> Move to Top
              </ContextMenuItem>
              <ContextMenuItem
                disabled={playlistActions.disabled || !playlistActions.canMoveDown}
                onClick={playlistActions.onMoveToBottom}
              >
                <ArrowDownToLine className="h-3.5 w-3.5" /> Move to Bottom
              </ContextMenuItem>
              {playlistActions.onRemove && (
                <ContextMenuItem
                  disabled={playlistActions.disabled || playlistActions.canRemove === false}
                  onClick={playlistActions.onRemove}
                  className="text-danger focus:text-danger"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Remove from Playlist
                </ContextMenuItem>
              )}
            </>
          )}
          {(song.albumId || song.artistId) && <ContextMenuSeparator />}
          {song.albumId && (
            <ContextMenuItem onClick={() => navigate({ to: '/albums/$albumId', params: { albumId: song.albumId! } })}>
              <Disc className="h-3.5 w-3.5" /> Go to Album
            </ContextMenuItem>
          )}
          {song.artistId && (
            <ContextMenuItem onClick={() => navigate({ to: '/artists/$artistId', params: { artistId: song.artistId! } })}>
              <User className="h-3.5 w-3.5" /> Go to Artist
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      </ContextMenu>

      {playlistOpen && (
        <AddToPlaylistDialog
          open={playlistOpen}
          onOpenChange={setPlaylistOpen}
          songIds={[song.id]}
          titleLabel={song.title}
        />
      )}
      {shareOpen && (
        <CreateShareDialog
          open={shareOpen}
          onOpenChange={setShareOpen}
          itemIds={[song.id]}
          defaultDescription={`${song.artist ?? ''} - ${song.title}`}
        />
      )}
      {editOpen && (
        <EditMetadataDialog
          open={editOpen}
          onOpenChange={setEditOpen}
          songs={[song]}
        />
      )}
    </>
  );
}
