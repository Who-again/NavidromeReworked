import {
  DEFAULT_MODULE_CONTEXT,
  getVisibleSettingsSections,
  settingsModule,
} from '@/lib/modules/registry';
import type { ModuleContext, SettingsSectionDefinition } from '@/lib/modules/types';

export type { SettingsSectionDefinition };

/**
 * Legacy compatibility facade backed by the unified AppModule registry.
 */
export const SETTINGS_SECTIONS: readonly SettingsSectionDefinition[] =
  settingsModule.settingsSections ?? [];

export function filterSettingsSections(
  query: string,
  ctx: ModuleContext = DEFAULT_MODULE_CONTEXT,
): SettingsSectionDefinition[] {
  return getVisibleSettingsSections(ctx, query);
}
