import { Link } from '@tanstack/react-router';
import { Heart, Play, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import type { SubsonicAlbum } from '@/lib/subsonic/types';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { useToggleStarMutation } from '@/lib/subsonic/queries';
import { Artwork } from './Artwork';
import { Button } from '@/components/ui/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';

export function AlbumCard({ album }: { album: SubsonicAlbum }) {
  const client = useAuthStore((s) => s.getClient());
  const playTracks = usePlayerStore((s) => s.playTracks);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const toggleStar = useToggleStarMutation();

  const loadAndPlay = async (e?: React.MouseEvent) => {
    e?.preventDefault();
    e?.stopPropagation();
    if (!client) return;
    try {
      const full = await client.getAlbum(album.id);
      if (full?.song && full.song.length > 0) {
        playTracks(full.song, 0);
      }
    } catch {
      toast.error('Failed to load album tracks');
    }
  };

  const handleQueue = async () => {
    if (!client) return;
    const full = await client.getAlbum(album.id);
    if (full?.song?.length) {
      addToQueue(full.song);
      toast.success(`Added "${album.name}" to queue`);
    }
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <Link
          to="/albums/$albumId"
          params={{ albumId: album.id }}
          className="group flex flex-col gap-2 rounded-lg border border-transparent bg-card/40 p-2.5 transition-colors hover:border-border hover:bg-card"
        >
          <div className="relative overflow-hidden rounded-md">
            <Artwork
              coverArtId={album.coverArt ?? album.id}
              alt={album.name}
              size={360}
              className="w-full transition-transform duration-300 group-hover:scale-[1.03]"
            />
            <Button
              type="button"
              size="icon"
              onClick={loadAndPlay}
              className="absolute bottom-2 right-2 h-8 w-8 rounded-full bg-brand text-brand-foreground opacity-0 shadow-lg transition-all translate-y-1 group-hover:translate-y-0 group-hover:opacity-100 hover:bg-brand/90"
              title="Play album"
            >
              <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
            </Button>
          </div>
          <div className="min-w-0 space-y-0.5 px-0.5">
            <p className="truncate text-sm font-medium text-zinc-100">{album.name}</p>
            <p className="truncate text-xs text-muted-foreground">
              {album.displayArtist ?? album.artist ?? 'Unknown Artist'}
              {album.year ? ` · ${album.year}` : ''}
            </p>
          </div>
        </Link>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={() => loadAndPlay()}>
          <Play className="h-3.5 w-3.5" /> Play Album
        </ContextMenuItem>
        <ContextMenuItem onClick={handleQueue}>
          <Sparkles className="h-3.5 w-3.5" /> Add Album to Queue
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          onClick={() => toggleStar.mutate({ albumId: album.id, currentlyStarred: Boolean(album.starred) })}
        >
          <Heart className="h-3.5 w-3.5" /> {album.starred ? 'Remove Favorite' : 'Favorite Album'}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
