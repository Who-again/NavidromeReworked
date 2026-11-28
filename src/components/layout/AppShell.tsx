import { useState } from 'react';
import { Outlet } from '@tanstack/react-router';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { ScrollArea } from '@/components/ui/scroll-area';
import { usePlayerStore } from '@/stores/playerStore';
import { useGlobalShortcuts } from '@/hooks/useGlobalShortcuts';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { RightDrawer } from './RightDrawer';
import { PlayerBar } from './PlayerBar';
import { CommandPalette } from './CommandPalette';
import { FullscreenPlayer } from './FullscreenPlayer';
import { ShortcutsDialog } from './ShortcutsDialog';

export function AppShell() {
  const rightPanelTab = usePlayerStore((s) => s.rightPanelTab);
  const [commandOpen, setCommandOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  useGlobalShortcuts({
    onToggleShortcuts: () => setShortcutsOpen((v) => !v),
  });

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-[#050507] p-2 text-foreground">
      <div className="flex-1 overflow-hidden">
        <ResizablePanelGroup direction="horizontal">
          <ResizablePanel
            id="sidebar"
            order={1}
            defaultSize={18}
            minSize={14}
            maxSize={26}
            className="hidden md:block"
          >
            <div className="h-full overflow-hidden rounded-xl border border-zinc-800/80 bg-card shadow-sm">
              <Sidebar />
            </div>
          </ResizablePanel>

          <ResizableHandle className="hidden md:flex" />

          <ResizablePanel
            id="main"
            order={2}
            defaultSize={rightPanelTab ? 60 : 82}
            minSize={40}
          >
            <div className="flex h-full flex-col overflow-hidden rounded-xl border border-zinc-800/80 bg-background shadow-sm">
              <TopBar
                onOpenCommand={() => setCommandOpen(true)}
                onOpenShortcuts={() => setShortcutsOpen(true)}
              />
              <ScrollArea className="flex-1">
                <main className="mx-auto max-w-7xl p-6 pb-28">
                  <Outlet />
                </main>
              </ScrollArea>
            </div>
          </ResizablePanel>

          {rightPanelTab && (
            <>
              <ResizableHandle className="hidden lg:flex" />
              <ResizablePanel
                id="right-drawer"
                order={3}
                defaultSize={22}
                minSize={18}
                maxSize={32}
                className="hidden lg:block"
              >
                <div className="h-full overflow-hidden rounded-xl border border-zinc-800/80 bg-card shadow-sm">
                  <RightDrawer />
                </div>
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>
      </div>

      <PlayerBar />
      <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} />
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <FullscreenPlayer />
    </div>
  );
}
