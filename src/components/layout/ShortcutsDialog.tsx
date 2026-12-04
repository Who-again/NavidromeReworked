import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Kbd, KbdGroup } from '@/components/ui/kbd';

const SHORTCUT_GROUPS = [
  {
    title: 'Playback',
    items: [
      { keys: ['Space'], label: 'Play / Pause' },
      { keys: ['←', '→'], label: 'Seek -5s / +5s' },
      { keys: ['Shift', '← / →'], label: 'Previous / Next track' },
      { keys: ['↑', '↓'], label: 'Volume +5% / -5%' },
      { keys: ['M'], label: 'Mute / Unmute' },
    ],
  },
  {
    title: 'Audio & Queue',
    items: [
      { keys: ['S'], label: 'Toggle Shuffle' },
      { keys: ['R'], label: 'Cycle Repeat (Off / All / One)' },
      { keys: ['Q'], label: 'Toggle Queue drawer' },
      { keys: ['L'], label: 'Toggle Synced Lyrics drawer' },
    ],
  },
  {
    title: 'Navigation & Dock',
    items: [
      { keys: ['⌘K'], label: 'Open Command Palette search' },
      { keys: ['Ctrl / ⌘', 'B'], label: 'Collapse / Expand Sidebar' },
      { keys: ['F'], label: 'Toggle Fullscreen Player' },
      { keys: ['P'], label: 'Pin / Auto-Hide Floating Player' },
      { keys: ['?'], label: 'Show / Hide this shortcuts sheet' },
    ],
  },
];

export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-shortcuts-dialog="true" className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Keyboard Shortcuts</DialogTitle>
          <DialogDescription>
            Quick controls active anywhere outside text inputs and dialogs.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 pt-1">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title} className="space-y-2">
              <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                {group.title}
              </p>
              <div className="divide-y divide-border/50 rounded-lg border border-border bg-background/60">
                {group.items.map((item) => (
                  <div key={item.label} className="flex items-center justify-between px-3 py-2 text-xs">
                    <span className="text-foreground">{item.label}</span>
                    <KbdGroup>
                      {item.keys.map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </KbdGroup>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
