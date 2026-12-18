import type { ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';

export interface ModuleContext {
  isAdmin: boolean;
  isNativeApi: boolean;
  enabledPlugins: ReadonlySet<string>;
}

export interface ModuleVisibility {
  requiresAdmin?: boolean;
  requiresNativeApi?: boolean;
  pluginId?: string;
  when?: (ctx: ModuleContext) => boolean;
}

export interface NavItemDefinition extends ModuleVisibility {
  id: string;
  to: string;
  label: string;
  icon: LucideIcon;
  group: 'library' | 'tools';
  order: number;
  badge?: string;
  exact?: boolean;
}

export interface SettingsSectionDefinition extends ModuleVisibility {
  id: string;
  title: string;
  shortTitle: string;
  description: string;
  icon: LucideIcon;
  keywords: string[];
  order: number;
  component: ComponentType;
  resetLabel?: string;
  onReset?: () => void;
}

export interface AdminTabDefinition extends ModuleVisibility {
  id: string;
  label: string;
  description: string;
  icon: LucideIcon;
  order: number;
  component: ComponentType;
}

export type CommandActionId = 'scanLibrary' | 'openFullscreen';

export interface CommandDefinition extends ModuleVisibility {
  id: string;
  label: string;
  icon: LucideIcon;
  group?: string;
  order: number;
  to?: string;
  search?: Record<string, unknown>;
  actionId?: CommandActionId;
}

export interface AppModule {
  id: string;
  name: string;
  navItems?: readonly NavItemDefinition[];
  settingsSections?: readonly SettingsSectionDefinition[];
  adminTabs?: readonly AdminTabDefinition[];
  commands?: readonly CommandDefinition[];
}

export function isVisibleInContext(
  item: ModuleVisibility,
  ctx: ModuleContext,
): boolean {
  if (item.requiresNativeApi && !ctx.isNativeApi) {
    return false;
  }
  if (item.requiresAdmin && !ctx.isAdmin) {
    return false;
  }
  if (item.when && !item.when(ctx)) {
    return false;
  }
  if (item.pluginId && !ctx.enabledPlugins.has(item.pluginId)) {
    return false;
  }
  return true;
}
