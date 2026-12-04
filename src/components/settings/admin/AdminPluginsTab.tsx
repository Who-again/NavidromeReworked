import { AlertTriangle, Plug, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import {
  usePluginsQuery,
  useReloadPluginsMutation,
  useTogglePluginMutation,
} from '@/lib/api/queries';
import { ModuleEmptyState, SectionCard } from '@/components/shared/ModulePrimitives';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';

export function AdminPluginsTab() {
  const { data: plugins = [], isPending } = usePluginsQuery();
  const reloadPlugins = useReloadPluginsMutation();
  const togglePlugin = useTogglePluginMutation();

  const handleReload = async () => {
    try {
      const res = await reloadPlugins.mutateAsync();
      toast.success(`Reloaded plugins (${res.externalCount} external)`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to reload plugins');
    }
  };

  const handleToggle = async (id: string, name: string, nextEnabled: boolean) => {
    try {
      await togglePlugin.mutateAsync({ id, enabled: nextEnabled });
      toast.success(`${name} ${nextEnabled ? 'enabled' : 'disabled'}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Failed to toggle ${name}`);
    }
  };

  return (
    <SectionCard
      title="Plugins & Extensions"
      description="Enable or disable built-in tools and external manifest hooks inside DATA_DIR/plugins."
      icon={Plug}
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 text-xs"
          disabled={reloadPlugins.isPending}
          onClick={handleReload}
        >
          <RefreshCw className={reloadPlugins.isPending ? 'size-3.5 animate-spin' : 'size-3.5'} />
          Reload Plugins
        </Button>
      }
    >
      {isPending ? (
        <div className="flex items-center gap-2 py-6 text-muted-foreground">
          <Spinner /> Loading plugins...
        </div>
      ) : plugins.length === 0 ? (
        <ModuleEmptyState
          icon={Plug}
          title="No plugins registered"
          description="Drop plugin manifests into DATA_DIR/plugins and click Reload Plugins."
        />
      ) : (
        <div className="divide-y divide-border rounded-lg border border-border bg-background/50">
          {plugins.map((plugin) => (
            <div
              key={plugin.id}
              className="flex flex-col gap-3 px-3.5 py-3 sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-foreground">{plugin.name}</span>
                  <code className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-secondary-foreground">
                    {plugin.id}
                  </code>
                  <Badge variant="outline" className="font-mono text-[10px]">
                    v{plugin.version}
                  </Badge>
                  <Badge variant="secondary" className="font-mono text-[10px] capitalize">
                    {plugin.kind}
                  </Badge>
                </div>

                {plugin.description && (
                  <p className="text-[11px] text-muted-foreground">{plugin.description}</p>
                )}

                {(plugin.events.length > 0 || plugin.capabilities.length > 0) && (
                  <div className="flex flex-wrap gap-1">
                    {plugin.capabilities.map((cap) => (
                      <Badge key={`cap-${cap}`} variant="outline" className="font-mono text-[10px]">
                        {cap}
                      </Badge>
                    ))}
                    {plugin.events.map((ev) => (
                      <Badge key={`ev-${ev}`} variant="secondary" className="font-mono text-[10px]">
                        on:{ev}
                      </Badge>
                    ))}
                  </div>
                )}

                {plugin.errorCount > 0 && (
                  <div className="flex items-center gap-1.5 text-[11px] text-danger">
                    <AlertTriangle className="size-3.5 shrink-0" />
                    <span>
                      {plugin.errorCount} error(s)
                      {plugin.lastError ? `: ${plugin.lastError}` : ''}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2 pt-0.5">
                <span className="font-mono text-[11px] text-muted-foreground">
                  {plugin.enabled ? 'Enabled' : 'Disabled'}
                </span>
                <Switch
                  aria-label={`Toggle ${plugin.name}`}
                  checked={plugin.enabled}
                  disabled={togglePlugin.isPending}
                  onCheckedChange={(checked) => handleToggle(plugin.id, plugin.name, checked)}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  );
}
