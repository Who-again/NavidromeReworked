import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { RotateCcw, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { getVisibleSettingsSections } from '@/lib/modules/registry';
import { useModuleContext } from '@/lib/modules/useModuleContext';
import { useSettingsStore } from '@/stores/settingsStore';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group';

export function SettingsView() {
  const routeSearch = useSearch({ strict: false }) as { section?: string };
  const navigate = useNavigate();
  const { ctx } = useModuleContext();
  const [search, setSearch] = useState('');
  const [activeId, setActiveId] = useState<string>(routeSearch.section ?? 'appearance');
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const resetAllSettings = useSettingsStore((s) => s.resetAllSettings);

  useEffect(() => {
    setActiveId(routeSearch.section ?? 'appearance');
  }, [routeSearch.section]);

  const selectSection = (id: string) => {
    setActiveId(id);
    void navigate({ to: '/settings', search: { section: id }, replace: true });
  };

  const filteredSections = useMemo(
    () => getVisibleSettingsSections(ctx, search),
    [ctx, search],
  );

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
          <InputGroup className="h-8 w-full sm:w-56">
            <InputGroupAddon align="inline-start">
              <Search className="size-3.5" />
            </InputGroupAddon>
            <InputGroupInput
              id="settings-search"
              name="settingsSearch"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search settings..."
              aria-label="Search settings"
              className="text-xs"
            />
            {search && (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  size="icon-xs"
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                >
                  <X className="size-3.5" />
                </InputGroupButton>
              </InputGroupAddon>
            )}
          </InputGroup>

          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            onClick={() => setConfirmResetAll(true)}
          >
            <RotateCcw className="size-3.5" /> Revert All to Original
          </Button>
        </div>
      </div>

      {filteredSections.length === 0 || !activeSection || !ActiveComponent ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Search />
            </EmptyMedia>
            <EmptyTitle>No settings match “{search}”</EmptyTitle>
            <EmptyDescription>
              Try searching for theme, accent, playback, or server.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button type="button" variant="outline" size="sm" onClick={() => setSearch('')}>
              Clear Search
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="flex flex-col gap-6 md:flex-row md:items-start">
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
                  onClick={() => selectSection(section.id)}
                  className={cn(
                    'relative flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors cursor-pointer',
                    isActive
                      ? 'bg-accent text-foreground md:before:absolute md:before:left-0 md:before:top-2 md:before:bottom-2 md:before:w-0.5 md:before:rounded-full md:before:bg-brand'
                      : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                  )}
                >
                  <Icon className={cn('size-4 shrink-0', isActive && 'text-brand')} />
                  <span className="truncate">{section.shortTitle}</span>
                </button>
              );
            })}
          </nav>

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
                  <RotateCcw className="size-3" /> {activeSection.resetLabel ?? 'Revert Section'}
                </Button>
              )}
            </div>

            <ActiveComponent />
          </div>
        </div>
      )}

      <AlertDialog open={confirmResetAll} onOpenChange={setConfirmResetAll}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revert All Settings?</AlertDialogTitle>
            <AlertDialogDescription>
              This will restore the original Dark Mode theme (<code className="font-mono">#09090b</code> /{' '}
              <code className="font-mono">#BCFF1F</code>), clear manual overrides and custom CSS, and reset audio playback &amp; ReplayGain settings to their defaults. Your server sign-in session will not be affected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleConfirmResetAll}>
              Revert Everything
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
