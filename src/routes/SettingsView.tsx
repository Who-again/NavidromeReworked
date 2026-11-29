import { useMemo, useState } from 'react';
import { RotateCcw, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { filterSettingsSections, SETTINGS_SECTIONS } from '@/lib/settings/registry';
import { useSettingsStore } from '@/stores/settingsStore';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

export function SettingsView() {
  const [search, setSearch] = useState('');
  const [activeId, setActiveId] = useState<string>(SETTINGS_SECTIONS[0].id);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const resetAllSettings = useSettingsStore((s) => s.resetAllSettings);

  const filteredSections = useMemo(() => filterSettingsSections(search), [search]);

  const activeSection =
    filteredSections.find((s) => s.id === activeId) ?? filteredSections[0] ?? null;
  const ActiveComponent = activeSection?.component;

  const handleConfirmResetAll = () => {
    resetAllSettings();
    setConfirmResetAll(false);
    toast.success('All settings reverted to original defaults');
  };

  return (
    <div className="max-w-5xl space-y-6">
      {/* Header + Search + Global Revert */}
      <div className="flex flex-col gap-4 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">Settings</h1>
          <p className="text-xs text-muted-foreground">
            Customize UI appearance, audio playback, and active Subsonic server preferences
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="settings-search"
              name="settingsSearch"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search settings..."
              aria-label="Search settings"
              className="h-8 pl-8 pr-7 text-xs"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            onClick={() => setConfirmResetAll(true)}
          >
            <RotateCcw className="h-3.5 w-3.5" /> Revert All to Original
          </Button>
        </div>
      </div>

      {filteredSections.length === 0 || !activeSection || !ActiveComponent ? (
        <div className="rounded-xl border border-dashed border-border p-10 text-center space-y-2">
          <p className="text-sm font-medium text-foreground">No settings match “{search}”</p>
          <p className="text-xs text-muted-foreground">Try searching for theme, accent, playback, or server.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => setSearch('')}>
            Clear Search
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-6 md:flex-row md:items-start">
          {/* Category Navigation (horizontal pills on mobile, vertical rail on md+) */}
          <nav
            aria-label="Settings categories"
            className="flex flex-row gap-1 overflow-x-auto pb-1 md:w-56 md:shrink-0 md:flex-col md:overflow-visible md:pb-0"
          >
            {filteredSections.map((section) => {
              const Icon = section.icon;
              const isActive = section.id === activeSection.id;
              return (
                <button
                  key={section.id}
                  type="button"
                  data-testid={`settings-tab-${section.id}`}
                  onClick={() => setActiveId(section.id)}
                  className={cn(
                    'relative flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors cursor-pointer',
                    isActive
                      ? 'bg-accent text-foreground md:before:absolute md:before:left-0 md:before:top-2 md:before:bottom-2 md:before:w-0.5 md:before:rounded-full md:before:bg-brand'
                      : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                  )}
                >
                  <Icon className={cn('h-4 w-4 shrink-0', isActive && 'text-brand')} />
                  <span className="truncate">{section.shortTitle}</span>
                </button>
              );
            })}
          </nav>

          {/* Active Category Content */}
          <div className="min-w-0 flex-1 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold tracking-tight text-foreground">
                  {activeSection.title}
                </h2>
                <p className="text-xs text-muted-foreground">{activeSection.description}</p>
              </div>
              {activeSection.onReset && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    activeSection.onReset?.();
                    toast.success(`${activeSection.shortTitle} reverted to original defaults`);
                  }}
                >
                  <RotateCcw className="h-3 w-3" /> {activeSection.resetLabel ?? 'Revert Section'}
                </Button>
              )}
            </div>

            <ActiveComponent />
          </div>
        </div>
      )}

      <Dialog open={confirmResetAll} onOpenChange={setConfirmResetAll}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Revert All Settings?</DialogTitle>
            <DialogDescription className="text-xs">
              This will restore the original Dark Mode theme (<code className="font-mono">#09090b</code> /{' '}
              <code className="font-mono">#BCFF1F</code>), clear manual overrides and custom CSS, and reset audio playback &amp; ReplayGain settings to their defaults. Your server sign-in session will not be affected.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmResetAll(false)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" onClick={handleConfirmResetAll}>
              Revert Everything
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
