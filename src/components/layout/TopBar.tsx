import { useRouterState } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, Keyboard, PanelRight, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { usePlayerStore } from '@/stores/playerStore';
import { useScanStatusQuery } from '@/lib/subsonic/queries';
import { Badge } from '@/components/ui/badge';

const ROUTE_TITLES: Record<string, string> = {
  '/': 'Home',
  '/albums': 'Albums',
  '/artists': 'Artists',
  '/songs': 'Songs',
  '/genres': 'Genres',
  '/favorites': 'Favorites',
  '/playlists': 'Playlists',
  '/radio': 'Internet Radio',
  '/shares': 'Shared Links',
  '/importer': 'yt-dlp Importer',
  '/settings': 'Settings',
};

export function TopBar({
  onOpenCommand,
  onOpenShortcuts,
}: {
  onOpenCommand: () => void;
  onOpenShortcuts?: () => void;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { rightPanelTab, setRightPanelTab } = usePlayerStore();
  const { data: scanStatus } = useScanStatusQuery();

  const title =
    ROUTE_TITLES[pathname] ??
    (pathname.startsWith('/albums/')
      ? 'Album Details'
      : pathname.startsWith('/artists/')
        ? 'Artist Details'
        : pathname.startsWith('/playlists/')
          ? 'Playlist'
          : 'NavidromeReworked');

  return (
    <header className="flex h-12 shrink-0 items-center justify-between border-b border-border bg-background/80 px-4 backdrop-blur-sm">
      <div className="flex items-center gap-2">
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-muted-foreground"
            onClick={() => window.history.back()}
            title="Back"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-muted-foreground"
            onClick={() => window.history.forward()}
            title="Forward"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        <h2 className="text-sm font-medium text-zinc-100">{title}</h2>
        {scanStatus?.scanning && (
          <Badge variant="success" className="font-mono text-[10px]">
            Scanning ({scanStatus.count ?? 0})
          </Badge>
        )}
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onOpenCommand}
          className="flex h-8 w-56 md:w-72 items-center justify-between rounded-md border border-border bg-zinc-950 px-2.5 text-xs text-muted-foreground transition-colors hover:border-zinc-700 hover:text-zinc-200 cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Search className="h-3.5 w-3.5" />
            Search library...
          </span>
          <kbd className="rounded border border-border bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
            ⌘K
          </kbd>
        </button>

        {onOpenShortcuts && (
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground hover:text-zinc-100"
            onClick={onOpenShortcuts}
            title="Keyboard shortcuts (?)"
          >
            <Keyboard className="h-4 w-4" />
          </Button>
        )}

        <Button
          variant={rightPanelTab ? 'secondary' : 'ghost'}
          size="icon"
          className="h-8 w-8"
          onClick={() => setRightPanelTab(rightPanelTab ? null : 'queue')}
          title="Toggle Queue / Lyrics Drawer (Q)"
        >
          <PanelRight className="h-4 w-4" />
        </Button>
      </div>
    </header>
  );
}
