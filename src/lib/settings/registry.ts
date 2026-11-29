import type { ComponentType } from 'react';
import { Palette, Server, Volume2, type LucideIcon } from 'lucide-react';
import { AppearanceSettingsSection } from '@/components/settings/AppearanceSettingsSection';
import { PlaybackSettingsSection } from '@/components/settings/PlaybackSettingsSection';
import { ServerSettingsSection } from '@/components/settings/ServerSettingsSection';
import { usePlayerStore } from '@/stores/playerStore';
import { useSettingsStore } from '@/stores/settingsStore';

export interface SettingsSectionDefinition {
  id: string;
  title: string;
  shortTitle: string;
  description: string;
  icon: LucideIcon;
  keywords: string[];
  component: ComponentType;
  resetLabel?: string;
  onReset?: () => void;
}

/**
 * Declarative Settings Registry.
 * Add new settings categories here to automatically integrate them into navigation,
 * search filtering, and section reset controls.
 */
export const SETTINGS_SECTIONS: readonly SettingsSectionDefinition[] = [
  {
    id: 'appearance',
    title: 'Appearance & Theme',
    shortTitle: 'Appearance',
    description: 'Brand accent, adaptive base shade scale, built-in presets, token overrides, and custom CSS',
    icon: Palette,
    keywords: [
      'theme',
      'color',
      'colour',
      'accent',
      'brand',
      'base',
      'dark',
      'light',
      'preset',
      'shade',
      'override',
      'css',
      'custom',
      'import',
      'export',
      'ui',
      'ux',
    ],
    component: AppearanceSettingsSection,
    resetLabel: 'Revert Appearance',
    onReset: () => useSettingsStore.getState().resetAppearance(),
  },
  {
    id: 'playback',
    title: 'Audio & Playback',
    shortTitle: 'Playback',
    description: 'Streaming quality, transcoding presets, ReplayGain normalization, and pre-amp gain',
    icon: Volume2,
    keywords: [
      'audio',
      'stream',
      'quality',
      'transcoding',
      'opus',
      'mp3',
      'lossless',
      'replaygain',
      'pre-amp',
      'loudness',
    ],
    component: PlaybackSettingsSection,
    resetLabel: 'Revert Playback',
    onReset: () => usePlayerStore.getState().resetPlaybackSettings(),
  },
  {
    id: 'server',
    title: 'Server & Account',
    shortTitle: 'Server',
    description: 'Active Subsonic / OpenSubsonic server session, detected extensions, and sign out',
    icon: Server,
    keywords: ['server', 'subsonic', 'opensubsonic', 'session', 'account', 'extensions', 'logout', 'sign out'],
    component: ServerSettingsSection,
  },
] as const;

export function filterSettingsSections(query: string): SettingsSectionDefinition[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...SETTINGS_SECTIONS];
  return SETTINGS_SECTIONS.filter(
    (section) =>
      section.title.toLowerCase().includes(q) ||
      section.shortTitle.toLowerCase().includes(q) ||
      section.description.toLowerCase().includes(q) ||
      section.keywords.some((kw) => kw.toLowerCase().includes(q)),
  );
}
