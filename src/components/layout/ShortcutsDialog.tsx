import { useMemo } from 'react';
import {
  formatShortcutKeys,
  SHORTCUT_GROUP_ORDER,
  SHORTCUT_META,
} from '@/hooks/useGlobalShortcuts';
import { DEFAULT_SHORTCUTS, useSettingsStore } from '@/stores/settingsStore';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Kbd, KbdGroup } from '@/components/ui/kbd';

const BUILT_IN_NAV_ITEMS = [
  { id: 'cmdPalette', keys: ['⌘K'], label: 'Open Command Palette search' },
  { id: 'sidebar', keys: ['Ctrl / ⌘', 'B'], label: 'Collapse / Expand Sidebar' },
];

export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const customShortcuts = useSettingsStore((s) => s.customShortcuts);

  const groups = useMemo(
    () =>
      SHORTCUT_GROUP_ORDER.map((title) => {
        const dynamicItems = SHORTCUT_META.filter((m) => m.group === title).map((m) => {
          const binding = customShortcuts?.[m.id] ?? DEFAULT_SHORTCUTS[m.id];
          return {
            id: m.id,
            label: m.label,
            keys: formatShortcutKeys(binding),
          };
        });
        const items =
          title === 'Navigation & Dock'
            ? [...BUILT_IN_NAV_ITEMS, ...dynamicItems]
            : dynamicItems;
        return { title, items };
      }),
    [customShortcuts],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-shortcuts-dialog="true" className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Keyboard Shortcuts</DialogTitle>
          <DialogDescription>
            Quick controls active anywhere outside text inputs and dialogs. Customize bindings in Settings.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1 pt-1">
          {groups.map((group) => (
            <div key={group.title} className="space-y-2">
              <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                {group.title}
              </p>
              <div className="divide-y divide-border/50 rounded-lg border border-border bg-background/60">
                {group.items.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                  >
                    <span className="text-foreground">{item.label}</span>
                    <KbdGroup className="shrink-0">
                      {item.keys.map((k, idx) => (
                        <Kbd key={`${item.id}-${k}-${idx}`}>{k}</Kbd>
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
