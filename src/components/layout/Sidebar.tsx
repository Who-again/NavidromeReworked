import { useState } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import {
  Disc3,
  DownloadCloud,
  Heart,
  Home,
  Library,
  ListMusic,
  LogOut,
  Music2,
  Plus,
  Radio,
  RefreshCw,
  Settings,
  Share2,
  Tags,
  Users,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/stores/authStore';
import {
  useCreatePlaylistMutation,
  useMusicFoldersQuery,
  usePlaylistsQuery,
  useScanStatusQuery,
  useStartScanMutation,
} from '@/lib/subsonic/queries';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

const PRIMARY_NAV = [
  { to: '/', label: 'Home', icon: Home },
  { to: '/albums', label: 'Albums', icon: Disc3 },
  { to: '/artists', label: 'Artists', icon: Users },
  { to: '/songs', label: 'Songs', icon: Music2 },
  { to: '/genres', label: 'Genres', icon: Tags },
  { to: '/favorites', label: 'Favorites', icon: Heart },
  { to: '/radio', label: 'Internet Radio', icon: Radio },
  { to: '/shares', label: 'Shares', icon: Share2 },
] as const;

export function Sidebar() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { sessions, getActiveSession, setMusicFolderId, switchSession, logout } = useAuthStore();
  const activeSession = getActiveSession();

  const { data: folders = [] } = useMusicFoldersQuery();
  const { data: playlists = [] } = usePlaylistsQuery();
  const { data: scanStatus } = useScanStatusQuery();
  const startScan = useStartScanMutation();
  const createPlaylist = useCreatePlaylistMutation();

  const [newPlOpen, setNewPlOpen] = useState(false);
  const [newPlName, setNewPlName] = useState('');

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlName.trim()) return;
    await createPlaylist.mutateAsync({ name: newPlName.trim() });
    setNewPlName('');
    setNewPlOpen(false);
  };

  return (
    <div className="flex h-full flex-col bg-card text-card-foreground select-none">
      {/* Server Switcher Header */}
      <div className="flex h-12 items-center justify-between border-b border-border px-3">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-accent cursor-pointer"
            >
              <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-border bg-zinc-900">
                <Disc3 className="h-3.5 w-3.5 text-zinc-100" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-zinc-100">
                  {activeSession?.name ?? 'Navidrome'}
                </p>
                <p className="truncate font-mono text-[10px] text-muted-foreground">
                  {activeSession?.username}
                </p>
              </div>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            <DropdownMenuLabel>Connected Servers</DropdownMenuLabel>
            {sessions.map((s) => (
              <DropdownMenuItem key={s.id} onClick={() => switchSession(s.id)}>
                <div className="flex flex-col">
                  <span className="font-medium text-zinc-100">{s.name}</span>
                  <span className="font-mono text-[10px] text-muted-foreground">{s.serverUrl}</span>
                </div>
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={logout} className="text-red-400 focus:text-red-300">
              <LogOut className="h-3.5 w-3.5" /> Switch / Sign Out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0 text-muted-foreground"
          title={scanStatus?.scanning ? 'Scanning library...' : 'Scan Navidrome library'}
          onClick={() => startScan.mutate()}
          disabled={startScan.isPending || scanStatus?.scanning}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', scanStatus?.scanning && 'animate-spin text-brand')} />
        </Button>
      </div>

      {/* Multi-Library Selector */}
      {folders.length > 1 && (
        <div className="border-b border-border px-3 py-2">
          <Select
            value={activeSession?.musicFolderId ?? 'all'}
            onValueChange={(val) => setMusicFolderId(val === 'all' ? undefined : val)}
          >
            <SelectTrigger className="h-7 text-xs">
              <Library className="mr-1.5 h-3 w-3 text-muted-foreground" />
              <SelectValue placeholder="All Libraries" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Libraries</SelectItem>
              {folders.map((f) => (
                <SelectItem key={String(f.id)} value={String(f.id)}>
                  {f.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      <ScrollArea className="flex-1 px-2 py-3">
        <div className="space-y-4">
          {/* Primary Library Nav */}
          <div className="space-y-0.5">
            <p className="px-2.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              Library
            </p>
            {PRIMARY_NAV.map((item) => {
              const active =
                item.to === '/' ? pathname === '/' : pathname === item.to || pathname.startsWith(`${item.to}/`);
              const Icon = item.icon;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={cn(
                    'relative flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                    active
                      ? 'bg-accent text-zinc-50 before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-0.5 before:rounded-full before:bg-brand'
                      : 'text-zinc-400 hover:bg-accent/50 hover:text-zinc-100',
                  )}
                >
                  <Icon className={cn('h-3.5 w-3.5 shrink-0', active && 'text-brand')} />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </div>

          <Separator />

          {/* Studio Tools */}
          <div className="space-y-0.5">
            <p className="px-2.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              Tools
            </p>
            <Link
              to="/importer"
              className={cn(
                'relative flex items-center justify-between rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                pathname.startsWith('/importer')
                  ? 'bg-accent text-zinc-50 before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-0.5 before:rounded-full before:bg-brand'
                  : 'text-zinc-400 hover:bg-accent/50 hover:text-zinc-100',
              )}
            >
              <span className="flex items-center gap-2.5">
                <DownloadCloud className={cn('h-3.5 w-3.5 shrink-0', pathname.startsWith('/importer') && 'text-brand')} />
                yt-dlp Importer
              </span>
              <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[9px] text-zinc-300">
                DL
              </span>
            </Link>
            <Link
              to="/settings"
              className={cn(
                'relative flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                pathname.startsWith('/settings')
                  ? 'bg-accent text-zinc-50 before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-0.5 before:rounded-full before:bg-brand'
                  : 'text-zinc-400 hover:bg-accent/50 hover:text-zinc-100',
              )}
            >
              <Settings className={cn('h-3.5 w-3.5 shrink-0', pathname.startsWith('/settings') && 'text-brand')} />
              <span>Settings</span>
            </Link>
          </div>

          <Separator />

          {/* Playlists */}
          <div className="space-y-1">
            <div className="flex items-center justify-between px-2.5">
              <Link
                to="/playlists"
                className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground hover:text-zinc-200"
              >
                Playlists ({playlists.length})
              </Link>
              <button
                type="button"
                onClick={() => setNewPlOpen(true)}
                className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-zinc-100 cursor-pointer"
                title="Create playlist"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="space-y-0.5">
              {playlists.map((pl) => {
                const active = pathname === `/playlists/${pl.id}`;
                return (
                  <Link
                    key={pl.id}
                    to="/playlists/$playlistId"
                    params={{ playlistId: pl.id }}
                    className={cn(
                      'flex items-center justify-between rounded-md px-2.5 py-1.5 text-xs transition-colors',
                      active
                        ? 'bg-accent font-medium text-zinc-50'
                        : 'text-zinc-400 hover:bg-accent/50 hover:text-zinc-100',
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <ListMusic className="h-3.5 w-3.5 shrink-0 opacity-70" />
                      <span className="truncate">{pl.name}</span>
                    </span>
                    <span className="ml-2 font-mono text-[10px] text-zinc-500">{pl.songCount}</span>
                  </Link>
                );
              })}
            </div>
          </div>
        </div>
      </ScrollArea>

      <Dialog open={newPlOpen} onOpenChange={setNewPlOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>New Playlist</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreatePlaylist} className="space-y-4">
            <Input
              placeholder="Late Night Synth..."
              value={newPlName}
              onChange={(e) => setNewPlName(e.target.value)}
              autoFocus
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setNewPlOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!newPlName.trim() || createPlaylist.isPending}>
                Create
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
