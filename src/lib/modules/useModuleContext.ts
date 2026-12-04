import { useMemo } from 'react';
import { useCurrentUserQuery, usePluginsQuery } from '@/lib/api/queries';
import type { ModuleContext } from './types';

const DEFAULT_PENDING_PLUGINS: ReadonlySet<string> = new Set(['builtin.ytdlp']);
const EMPTY_PLUGINS: ReadonlySet<string> = new Set();

export function useModuleContext() {
  const currentUserQuery = useCurrentUserQuery();
  const isNativeApi = currentUserQuery.isPending
    ? true
    : (currentUserQuery.data?.isNativeApi ?? false);

  const pluginsQuery = usePluginsQuery(currentUserQuery.isPending || isNativeApi);
  const currentUser = currentUserQuery.data?.user ?? null;

  const enabledPlugins = useMemo<ReadonlySet<string>>(() => {
    if (!isNativeApi) return EMPTY_PLUGINS;
    if (pluginsQuery.isPending) return DEFAULT_PENDING_PLUGINS;
    if (!pluginsQuery.data) return EMPTY_PLUGINS;
    return new Set(pluginsQuery.data.filter((p) => p.enabled).map((p) => p.id));
  }, [isNativeApi, pluginsQuery.isPending, pluginsQuery.data]);

  const ctx = useMemo<ModuleContext>(
    () => ({
      isAdmin: Boolean(currentUser?.isAdmin),
      isNativeApi,
      enabledPlugins,
    }),
    [currentUser?.isAdmin, isNativeApi, enabledPlugins],
  );

  return {
    ctx,
    currentUser,
    isLoading: currentUserQuery.isPending,
  };
}
