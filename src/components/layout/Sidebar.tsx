import { useState } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import {
  ChevronsUpDown,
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
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sidebar as ShadcnSidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSeparator,
} from '@/components/ui/sidebar';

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
    <>
      <ShadcnSidebar
        variant="floating"
        collapsible="icon"
        className="select-none [&_[data-slot=sidebar-inner]]:rounded-xl [&_[data-slot=sidebar-inner]]:border [&_[data-slot=sidebar-inner]]:border-border/80 [&_[data-slot=sidebar-inner]]:ring-0"
      >
        {/* Server Switcher Header */}
        <SidebarHeader className="border-b border-border/80">
          <SidebarMenu>
            <SidebarMenuItem>
              <div className="flex items-center gap-1">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <SidebarMenuButton
                      size="lg"
                      tooltip={activeSession?.name ?? 'Navidrome'}
                      className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
                    >
                      <Avatar className="size-7 rounded-md border border-border">
                        <AvatarFallback className="rounded-md bg-secondary text-brand">
                          <Disc3 className="size-3.5" />
                        </AvatarFallback>
                      </Avatar>
                      <div className="grid flex-1 text-left text-xs leading-tight">
                        <span className="truncate font-semibold text-foreground">
                          {activeSession?.name ?? 'Navidrome'}
                        </span>
                        <span className="truncate font-mono text-[10px] text-muted-foreground">
                          {activeSession?.username}
                        </span>
                      </div>
                      <ChevronsUpDown className="ml-auto size-3.5 text-muted-foreground group-data-[collapsible=icon]:hidden" />
                    </SidebarMenuButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-56">
                    <DropdownMenuLabel>Connected Servers</DropdownMenuLabel>
                    {sessions.map((s) => (
                      <DropdownMenuItem key={s.id} onClick={() => switchSession(s.id)}>
                        <div className="flex flex-col">
                          <span className="font-medium text-foreground">{s.name}</span>
                          <span className="font-mono text-[10px] text-muted-foreground">
                            {s.serverUrl}
                          </span>
                        </div>
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={logout} className="text-danger focus:text-danger">
                      <LogOut className="size-3.5" /> Switch / Sign Out
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>

                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="shrink-0 text-muted-foreground group-data-[collapsible=icon]:hidden"
                  title={scanStatus?.scanning ? 'Scanning library...' : 'Scan library'}
                  aria-label="Scan library"
                  onClick={() => startScan.mutate()}
                  disabled={startScan.isPending || scanStatus?.scanning}
                >
                  <RefreshCw
                    className={cn('size-3.5', scanStatus?.scanning && 'animate-spin text-brand')}
                  />
                </Button>
              </div>
            </SidebarMenuItem>
          </SidebarMenu>

          {/* Multi-Library Selector */}
          {folders.length > 1 && (
            <div className="pt-1 group-data-[collapsible=icon]:hidden">
              <Select
                value={activeSession?.musicFolderId ?? 'all'}
                onValueChange={(val) => setMusicFolderId(val === 'all' ? undefined : val)}
              >
                <SelectTrigger className="h-7 text-xs">
                  <Library className="mr-1.5 size-3 text-muted-foreground" />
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
        </SidebarHeader>

        <SidebarContent>
          {/* Primary Library Nav */}
          <SidebarGroup>
            <SidebarGroupLabel>Library</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {PRIMARY_NAV.map((item) => {
                  const active =
                    item.to === '/'
                      ? pathname === '/'
                      : pathname === item.to || pathname.startsWith(`${item.to}/`);
                  const Icon = item.icon;
                  return (
                    <SidebarMenuItem key={item.to}>
                      <SidebarMenuButton
                        asChild
                        size="sm"
                        isActive={active}
                        tooltip={item.label}
                        className={cn(
                          'relative text-xs',
                          active &&
                            'before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-0.5 before:rounded-full before:bg-brand',
                        )}
                      >
                        <Link to={item.to}>
                          <Icon className={cn('transition-colors', active && 'text-brand')} />
                          <span>{item.label}</span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>

          <SidebarSeparator />

          {/* Studio Tools */}
          <SidebarGroup>
            <SidebarGroupLabel>Tools</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    asChild
                    size="sm"
                    isActive={pathname.startsWith('/importer')}
                    tooltip="yt-dlp Importer"
                    className={cn(
                      'relative text-xs',
                      pathname.startsWith('/importer') &&
                        'before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-0.5 before:rounded-full before:bg-brand',
                    )}
                  >
                    <Link to="/importer">
                      <DownloadCloud className={cn('transition-colors', pathname.startsWith('/importer') && 'text-brand')} />
                      <span>yt-dlp Importer</span>
                    </Link>
                  </SidebarMenuButton>
                  <SidebarMenuBadge className="rounded bg-secondary px-1.5 font-mono text-[9px] text-secondary-foreground">
                    DL
                  </SidebarMenuBadge>
                </SidebarMenuItem>

                <SidebarMenuItem>
                  <SidebarMenuButton
                    asChild
                    size="sm"
                    isActive={pathname.startsWith('/settings')}
                    tooltip="Settings"
                    className={cn(
                      'relative text-xs',
                      pathname.startsWith('/settings') &&
                        'before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-0.5 before:rounded-full before:bg-brand',
                    )}
                  >
                    <Link to="/settings">
                      <Settings className={cn('transition-colors', pathname.startsWith('/settings') && 'text-brand')} />
                      <span>Settings</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>

          <SidebarSeparator />

          {/* Playlists */}
          <SidebarGroup>
            <SidebarGroupLabel asChild>
              <Link to="/playlists" className="hover:text-foreground">
                Playlists ({playlists.length})
              </Link>
            </SidebarGroupLabel>
            <SidebarGroupAction
              onClick={() => setNewPlOpen(true)}
              title="Create playlist"
              aria-label="Create playlist"
            >
              <Plus />
            </SidebarGroupAction>
            <SidebarGroupContent>
              <SidebarMenu>
                {playlists.map((pl) => {
                  const active = pathname === `/playlists/${pl.id}`;
                  return (
                    <SidebarMenuItem key={pl.id}>
                      <SidebarMenuButton
                        asChild
                        size="sm"
                        isActive={active}
                        tooltip={pl.name}
                        className="text-xs"
                      >
                        <Link to="/playlists/$playlistId" params={{ playlistId: pl.id }}>
                          <ListMusic className={cn('transition-colors', active ? 'text-brand' : 'opacity-70')} />
                          <span>{pl.name}</span>
                        </Link>
                      </SidebarMenuButton>
                      <SidebarMenuBadge className="font-mono text-[10px] text-muted-foreground">
                        {pl.songCount}
                      </SidebarMenuBadge>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>

        <SidebarFooter className="border-t border-border/60 p-2 group-data-[collapsible=icon]:hidden">
          <div className="flex items-center justify-between px-1 text-[10px] font-mono text-muted-foreground">
            <span>OpenSubsonic</span>
            <span>v1.16.1</span>
          </div>
        </SidebarFooter>
      </ShadcnSidebar>

      <Dialog open={newPlOpen} onOpenChange={setNewPlOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>New Playlist</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreatePlaylist} className="space-y-4">
            <Field>
              <FieldLabel htmlFor="new-playlist-name">Playlist Name</FieldLabel>
              <Input
                id="new-playlist-name"
                placeholder="Late Night Synth..."
                value={newPlName}
                onChange={(e) => setNewPlName(e.target.value)}
                autoFocus
              />
            </Field>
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
    </>
  );
}
