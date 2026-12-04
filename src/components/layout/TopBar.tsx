import { Fragment } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, Keyboard, PanelRight, Search } from 'lucide-react';
import { useScanStatusQuery } from '@/lib/subsonic/queries';
import { usePlayerStore } from '@/stores/playerStore';
import { Badge } from '@/components/ui/badge';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Separator } from '@/components/ui/separator';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

interface Crumb {
  label: string;
  to?: string;
}

function getBreadcrumbs(pathname: string): Crumb[] {
  if (pathname === '/') return [{ label: 'Home' }];
  if (pathname === '/albums') return [{ label: 'Library' }, { label: 'Albums' }];
  if (pathname.startsWith('/albums/'))
    return [{ label: 'Library' }, { label: 'Albums', to: '/albums' }, { label: 'Album Details' }];
  if (pathname === '/artists') return [{ label: 'Library' }, { label: 'Artists' }];
  if (pathname.startsWith('/artists/'))
    return [{ label: 'Library' }, { label: 'Artists', to: '/artists' }, { label: 'Artist Details' }];
  if (pathname === '/songs') return [{ label: 'Library' }, { label: 'Songs' }];
  if (pathname === '/genres') return [{ label: 'Library' }, { label: 'Genres' }];
  if (pathname === '/favorites') return [{ label: 'Library' }, { label: 'Favorites' }];
  if (pathname === '/playlists') return [{ label: 'Library' }, { label: 'Playlists' }];
  if (pathname.startsWith('/playlists/'))
    return [{ label: 'Library' }, { label: 'Playlists', to: '/playlists' }, { label: 'Playlist' }];
  if (pathname === '/radio') return [{ label: 'Library' }, { label: 'Internet Radio' }];
  if (pathname === '/shares') return [{ label: 'Library' }, { label: 'Shared Links' }];
  if (pathname === '/importer') return [{ label: 'Tools' }, { label: 'yt-dlp Importer' }];
  if (pathname === '/settings') return [{ label: 'Tools' }, { label: 'Settings' }];
  return [{ label: 'NavidromeReworked' }];
}

export function TopBar({
  onOpenCommand,
  onOpenShortcuts,
}: {
  onOpenCommand: () => void;
  onOpenShortcuts?: () => void;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const rightPanelTab = usePlayerStore((s) => s.rightPanelTab);
  const setRightPanelTab = usePlayerStore((s) => s.setRightPanelTab);
  const { data: scanStatus } = useScanStatusQuery();

  const crumbs = getBreadcrumbs(pathname);

  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-background/80 px-3 backdrop-blur-sm">
      <div className="flex min-w-0 items-center gap-1.5">
        <SidebarTrigger className="text-muted-foreground hover:text-foreground" />
        <Separator orientation="vertical" className="mx-1 h-4" />

        <div className="hidden items-center gap-0.5 sm:flex">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                className="text-muted-foreground"
                onClick={() => window.history.back()}
                aria-label="Back"
              >
                <ChevronLeft className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Back</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                className="text-muted-foreground"
                onClick={() => window.history.forward()}
                aria-label="Forward"
              >
                <ChevronRight className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Forward</TooltipContent>
          </Tooltip>
        </div>

        <Breadcrumb className="min-w-0 pl-1">
          <BreadcrumbList>
            {crumbs.map((crumb, idx) => {
              const isLast = idx === crumbs.length - 1;
              return (
                <Fragment key={`${crumb.label}-${idx}`}>
                  {idx > 0 && <BreadcrumbSeparator />}
                  <BreadcrumbItem>
                    {isLast ? (
                      <BreadcrumbPage className="truncate font-medium">{crumb.label}</BreadcrumbPage>
                    ) : crumb.to ? (
                      <BreadcrumbLink asChild>
                        <Link to={crumb.to}>{crumb.label}</Link>
                      </BreadcrumbLink>
                    ) : (
                      <span className="text-muted-foreground">{crumb.label}</span>
                    )}
                  </BreadcrumbItem>
                </Fragment>
              );
            })}
          </BreadcrumbList>
        </Breadcrumb>

        {scanStatus?.scanning && (
          <Badge variant="success" className="ml-2 font-mono text-[10px]">
            Scanning ({scanStatus.count ?? 0})
          </Badge>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onOpenCommand}
          className="h-8 w-40 justify-between bg-background/60 px-2.5 text-xs text-muted-foreground hover:text-foreground sm:w-56 md:w-68"
        >
          <span className="flex items-center gap-2 truncate">
            <Search className="size-3.5 shrink-0" />
            <span className="truncate">Search library...</span>
          </span>
          <Kbd className="hidden sm:inline-flex">⌘K</Kbd>
        </Button>

        {onOpenShortcuts && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-8 text-muted-foreground hover:text-foreground"
                onClick={onOpenShortcuts}
                aria-label="Keyboard shortcuts"
              >
                <Keyboard className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Keyboard shortcuts (?)</TooltipContent>
          </Tooltip>
        )}

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={rightPanelTab ? 'secondary' : 'ghost'}
              size="icon"
              className="size-8"
              onClick={() => setRightPanelTab(rightPanelTab ? null : 'queue')}
              aria-label="Toggle Queue / Lyrics Drawer"
            >
              <PanelRight className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Toggle Queue / Lyrics Drawer (Q)</TooltipContent>
        </Tooltip>
      </div>
    </header>
  );
}
