import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Keyboard, RotateCcw, X } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import {
  canonicalShortcutKey,
  eventToShortcutCombo,
  formatShortcutKeys,
  RESERVED_SYSTEM_SHORTCUTS,
  SHORTCUT_GROUP_ORDER,
  SHORTCUT_META,
} from '@/hooks/useGlobalShortcuts';
import {
  DEFAULT_SHORTCUTS,
  useSettingsStore,
  type ShortcutActionId,
} from '@/stores/settingsStore';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Kbd, KbdGroup } from '@/components/ui/kbd';

const RESERVED_MAP = new Map<string, string>(
  RESERVED_SYSTEM_SHORTCUTS.map((item) => [canonicalShortcutKey(item.combo), item.label]),
);

const ACTION_LABEL_MAP = new Map<ShortcutActionId, string>(
  SHORTCUT_META.map((item) => [item.id, item.label]),
);

export function ShortcutsSettingsSection() {
  const customShortcuts = useSettingsStore((s) => s.customShortcuts);
  const setShortcut = useSettingsStore((s) => s.setShortcut);
  const resetShortcuts = useSettingsStore((s) => s.resetShortcuts);

  const [capturingAction, setCapturingAction] = useState<ShortcutActionId | null>(null);

  useEffect(() => {
    if (!capturingAction) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        setCapturingAction(null);
        return;
      }

      const combo = eventToShortcutCombo(e);
      if (!combo) return;

      setShortcut(capturingAction, combo);
      const label = ACTION_LABEL_MAP.get(capturingAction) ?? capturingAction;
      const canonical = canonicalShortcutKey(combo);
      const reservedLabel = RESERVED_MAP.get(canonical);
      if (reservedLabel) {
        toast.warning(`Bound "${label}", though it overlaps built-in ${reservedLabel}`);
      } else {
        toast.success(`Updated shortcut for "${label}"`);
      }
      setCapturingAction(null);
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [capturingAction, setShortcut]);

  const conflictMap = useMemo(() => {
    const byKey = new Map<string, ShortcutActionId[]>();
    for (const meta of SHORTCUT_META) {
      const binding = customShortcuts?.[meta.id] ?? DEFAULT_SHORTCUTS[meta.id];
      const canonical = canonicalShortcutKey(binding);
      if (!canonical) continue;
      const list = byKey.get(canonical) ?? [];
      list.push(meta.id);
      byKey.set(canonical, list);
    }

    const conflicts = new Map<ShortcutActionId, string[]>();
    for (const [canonical, ids] of byKey.entries()) {
      const reservedLabel = RESERVED_MAP.get(canonical);
      for (const id of ids) {
        const reasons: string[] = [];
        for (const otherId of ids) {
          if (otherId !== id) {
            reasons.push(ACTION_LABEL_MAP.get(otherId) ?? otherId);
          }
        }
        if (reservedLabel) {
          reasons.push(`Built-in: ${reservedLabel}`);
        }
        if (reasons.length > 0) {
          conflicts.set(id, reasons);
        }
      }
    }
    return conflicts;
  }, [customShortcuts]);

  const hasCustomBindings = useMemo(
    () =>
      SHORTCUT_META.some((meta) => {
        const active = customShortcuts?.[meta.id] ?? DEFAULT_SHORTCUTS[meta.id];
        return canonicalShortcutKey(active) !== canonicalShortcutKey(DEFAULT_SHORTCUTS[meta.id]);
      }),
    [customShortcuts],
  );

  const handleResetOne = (id: ShortcutActionId) => {
    setShortcut(id, DEFAULT_SHORTCUTS[id]);
    if (capturingAction === id) setCapturingAction(null);
    toast.success(`Reset "${ACTION_LABEL_MAP.get(id) ?? id}" to default`);
  };

  const handleResetAll = () => {
    resetShortcuts();
    setCapturingAction(null);
    toast.success('All keyboard shortcuts reset to defaults');
  };

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-1.5 text-sm">
                <Keyboard className="h-3.5 w-3.5 text-brand" />
                Keyboard Shortcut Remapper
              </CardTitle>
              <CardDescription className="text-xs">
                Click <span className="font-medium text-foreground">Rebind</span> on any action and press your desired key combination. Press{' '}
                <code className="font-mono">Escape</code> to cancel capturing.
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!hasCustomBindings}
              className={cn(!hasCustomBindings && 'opacity-55')}
              onClick={handleResetAll}
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset All Defaults
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-5">
          {conflictMap.size > 0 && (
            <Alert variant="warning">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle className="text-xs font-semibold">
                Duplicate or reserved shortcut detected
              </AlertTitle>
              <AlertDescription className="text-xs">
                {conflictMap.size} {conflictMap.size === 1 ? 'action has' : 'actions have'} a conflicting key binding. Rebind or reset the highlighted entries below so every shortcut triggers reliably.
              </AlertDescription>
            </Alert>
          )}

          {SHORTCUT_GROUP_ORDER.map((groupTitle) => {
            const items = SHORTCUT_META.filter((m) => m.group === groupTitle);
            return (
              <div key={groupTitle} className="space-y-2">
                <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  {groupTitle}
                </p>
                <div className="divide-y divide-border/60 rounded-lg border border-border bg-background/50">
                  {items.map((meta) => {
                    const binding = customShortcuts?.[meta.id] ?? DEFAULT_SHORTCUTS[meta.id];
                    const isCapturing = capturingAction === meta.id;
                    const isModified =
                      canonicalShortcutKey(binding) !==
                      canonicalShortcutKey(DEFAULT_SHORTCUTS[meta.id]);
                    const conflicts = conflictMap.get(meta.id);
                    const formattedKeys = formatShortcutKeys(binding);

                    return (
                      <div
                        key={meta.id}
                        data-testid={`shortcut-row-${meta.id}`}
                        className={cn(
                          'flex flex-col gap-2 px-3 py-2.5 transition-colors sm:flex-row sm:items-center sm:justify-between',
                          isCapturing && 'bg-accent/50 ring-1 ring-inset ring-brand/60',
                        )}
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="text-xs font-medium text-foreground">{meta.label}</span>
                          {isModified && (
                            <Badge variant="outline" className="h-4 px-1.5 font-mono text-[9px]">
                              Custom
                            </Badge>
                          )}
                          {conflicts && conflicts.length > 0 && (
                            <Badge
                              variant="outline"
                              title={`Conflicts with: ${conflicts.join(', ')}`}
                              className="h-4 gap-1 border-warning-border bg-warning-surface px-1.5 text-[9px] text-warning-text"
                            >
                              <AlertTriangle className="h-2.5 w-2.5" />
                              Conflict: {conflicts.join(', ')}
                            </Badge>
                          )}
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          {isCapturing ? (
                            <span className="rounded-md border border-brand/60 bg-brand/10 px-2 py-1 font-mono text-[11px] font-medium text-foreground">
                              Press key combo… (Esc)
                            </span>
                          ) : (
                            <KbdGroup className="min-w-16 justify-end">
                              {formattedKeys.map((k, idx) => (
                                <Kbd key={`${meta.id}-${k}-${idx}`}>{k}</Kbd>
                              ))}
                            </KbdGroup>
                          )}

                          {isCapturing ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 px-2.5 text-xs"
                              onClick={() => setCapturingAction(null)}
                            >
                              <X className="h-3 w-3" /> Cancel
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 px-2.5 text-xs"
                              onClick={() => setCapturingAction(meta.id)}
                            >
                              Rebind
                            </Button>
                          )}

                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={!isModified}
                            title={`Reset ${meta.label} to default`}
                            aria-label={`Reset ${meta.label} shortcut`}
                            className={cn(
                              'text-muted-foreground hover:text-foreground',
                              !isModified && 'opacity-55',
                            )}
                            onClick={() => handleResetOne(meta.id)}
                          >
                            <RotateCcw className="h-3 w-3" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
