import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Disc3, Music2, User } from 'lucide-react';
import { toast } from 'sonner';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import { getVisibleCommands } from '@/lib/modules/registry';
import type { CommandDefinition } from '@/lib/modules/types';
import { useModuleContext } from '@/lib/modules/useModuleContext';
import { useSearchQuery, useStartScanMutation } from '@/lib/subsonic/queries';
import { usePlayerStore } from '@/stores/playerStore';
import { formatDuration } from '@/lib/utils';

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');

  const { data: results } = useSearchQuery(debounced);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const setFullscreenOpen = usePlayerStore((s) => s.setFullscreenOpen);
  const startScan = useStartScanMutation();
  const { ctx } = useModuleContext();
  const visibleCommands = useMemo(() => getVisibleCommands(ctx), [ctx]);

  const filteredCommands = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return visibleCommands;
    return visibleCommands.filter(
      (cmd) =>
        cmd.label.toLowerCase().includes(q) ||
        (cmd.group ?? '').toLowerCase().includes(q),
    );
  }, [visibleCommands, query]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setDebounced('');
    }
  }, [open]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 180);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, [open, onOpenChange]);

  const runAndClose = (fn: () => void) => {
    fn();
    onOpenChange(false);
  };

  const executeCommand = (cmd: CommandDefinition) => {
    if (cmd.actionId === 'scanLibrary') {
      runAndClose(() => startScan.mutate());
      return;
    }
    if (cmd.actionId === 'openFullscreen') {
      if (!usePlayerStore.getState().currentTrack) {
        toast.info('Play a track first to open fullscreen player');
        return;
      }
      runAndClose(() => setFullscreenOpen(true));
      return;
    }
    if (cmd.to) {
      runAndClose(() => navigate({ to: cmd.to, search: cmd.search as never }));
    }
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} shouldFilter={false}>
      <CommandInput
        placeholder="Search songs, albums, artists, or jump to an action..."
        value={query}
        onValueChange={setQuery}
      />
      <CommandList>
        <CommandEmpty>No matching results.</CommandEmpty>

        {results?.song && results.song.length > 0 && (
          <CommandGroup heading="Songs">
            {results.song.slice(0, 6).map((song) => (
              <CommandItem
                key={`song-${song.id}`}
                value={`song-${song.id}`}
                onSelect={() => runAndClose(() => playTrack(song))}
              >
                <Music2 className="h-3.5 w-3.5 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium">{song.title}</p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {song.displayArtist ?? song.artist} · {song.album}
                  </p>
                </div>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {formatDuration(song.duration)}
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {results?.album && results.album.length > 0 && (
          <CommandGroup heading="Albums">
            {results.album.slice(0, 5).map((album) => (
              <CommandItem
                key={`album-${album.id}`}
                value={`album-${album.id}`}
                onSelect={() =>
                  runAndClose(() => navigate({ to: '/albums/$albumId', params: { albumId: album.id } }))
                }
              >
                <Disc3 className="h-3.5 w-3.5 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium">{album.name}</p>
                  <p className="truncate text-[11px] text-muted-foreground">{album.artist}</p>
                </div>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {results?.artist && results.artist.length > 0 && (
          <CommandGroup heading="Artists">
            {results.artist.slice(0, 5).map((artist) => (
              <CommandItem
                key={`artist-${artist.id}`}
                value={`artist-${artist.id}`}
                onSelect={() =>
                  runAndClose(() => navigate({ to: '/artists/$artistId', params: { artistId: artist.id } }))
                }
              >
                <User className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="text-xs font-medium">{artist.name}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {filteredCommands.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Quick Actions">
              {filteredCommands.map((cmd) => {
                const Icon = cmd.icon;
                return (
                  <CommandItem
                    key={cmd.id}
                    value={`cmd-${cmd.id}`}
                    onSelect={() => executeCommand(cmd)}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span className="text-xs">{cmd.label}</span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}
