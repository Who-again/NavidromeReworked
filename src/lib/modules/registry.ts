import {
  BarChart3,
  Copy,
  Disc3,
  DownloadCloud,
  Heart,
  Home,
  Keyboard,
  Maximize2,
  Music2,
  Palette,
  Radio,
  RefreshCw,
  Search,
  Server,
  Settings,
  Share2,
  Shield,
  Tags,
  Users,
  Volume2,
} from 'lucide-react';
import { AppearanceSettingsSection } from '@/components/settings/AppearanceSettingsSection';
import { PlaybackSettingsSection } from '@/components/settings/PlaybackSettingsSection';
import { ServerSettingsSection } from '@/components/settings/ServerSettingsSection';
import { ShortcutsSettingsSection } from '@/components/settings/ShortcutsSettingsSection';
import { AdminSettingsSection } from '@/components/settings/admin/AdminSettingsSection';
import { usePlayerStore } from '@/stores/playerStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { ADMIN_TABS } from './adminTabs';
import {
  isVisibleInContext,
  type AdminTabDefinition,
  type AppModule,
  type CommandDefinition,
  type ModuleContext,
  type NavItemDefinition,
  type SettingsSectionDefinition,
} from './types';

export const DEFAULT_MODULE_CONTEXT: ModuleContext = {
  isAdmin: false,
  isNativeApi: true,
  enabledPlugins: new Set(['builtin.ytdlp']),
};

export const libraryModule: AppModule = {
  id: 'core.library',
  name: 'Library & Discovery',
  navItems: [
    { id: 'home', to: '/', label: 'Home', icon: Home, group: 'library', order: 10, exact: true },
    { id: 'albums', to: '/albums', label: 'Albums', icon: Disc3, group: 'library', order: 20 },
    { id: 'artists', to: '/artists', label: 'Artists', icon: Users, group: 'library', order: 30 },
    { id: 'songs', to: '/songs', label: 'Songs', icon: Music2, group: 'library', order: 40 },
    { id: 'genres', to: '/genres', label: 'Genres', icon: Tags, group: 'library', order: 50 },
    { id: 'favorites', to: '/favorites', label: 'Favorites', icon: Heart, group: 'library', order: 60 },
    { id: 'radio', to: '/radio', label: 'Internet Radio', icon: Radio, group: 'library', order: 70 },
    { id: 'shares', to: '/shares', label: 'Shares', icon: Share2, group: 'library', order: 80 },
    { id: 'stats', to: '/stats', label: 'Listening Stats', icon: BarChart3, group: 'library', order: 90 },
    {
      id: 'duplicates',
      to: '/duplicates',
      label: 'Duplicates',
      icon: Copy,
      group: 'tools',
      order: 15,
      requiresNativeApi: true,
    },
    {
      id: 'jam',
      to: '/jam',
      label: 'Jam Rooms',
      icon: Radio,
      group: 'tools',
      order: 18,
      requiresNativeApi: true,
    },
  ],
  commands: [
    {
      id: 'scan-library',
      label: 'Scan Navidrome Library',
      icon: RefreshCw,
      group: 'Quick Actions',
      order: 20,
      actionId: 'scanLibrary',
      when: (ctx) => !ctx.isNativeApi || ctx.isAdmin,
    },
    {
      id: 'open-fullscreen',
      label: 'Open Fullscreen Player',
      icon: Maximize2,
      group: 'Quick Actions',
      order: 30,
      actionId: 'openFullscreen',
    },
    {
      id: 'browse-songs',
      label: 'Browse All Songs',
      icon: Search,
      group: 'Quick Actions',
      order: 40,
      to: '/songs',
    },
    {
      id: 'open-stats',
      label: 'Open Listening Stats',
      icon: BarChart3,
      group: 'Quick Actions',
      order: 42,
      to: '/stats',
    },
    {
      id: 'open-duplicates',
      label: 'Find Duplicate Tracks',
      icon: Copy,
      group: 'Quick Actions',
      order: 44,
      to: '/duplicates',
      requiresNativeApi: true,
    },
    {
      id: 'open-jam',
      label: 'Open Jam Rooms',
      icon: Radio,
      group: 'Quick Actions',
      order: 46,
      to: '/jam',
      requiresNativeApi: true,
    },
  ],
};

export const importerModule: AppModule = {
  id: 'plugin.ytdlp',
  name: 'yt-dlp Importer',
  navItems: [
    {
      id: 'importer',
      to: '/importer',
      label: 'yt-dlp Importer',
      icon: DownloadCloud,
      group: 'tools',
      order: 10,
      badge: 'DL',
      requiresNativeApi: true,
      pluginId: 'builtin.ytdlp',
    },
  ],
  commands: [
    {
      id: 'open-importer',
      label: 'Open yt-dlp Importer',
      icon: DownloadCloud,
      group: 'Quick Actions',
      order: 10,
      to: '/importer',
      requiresNativeApi: true,
      pluginId: 'builtin.ytdlp',
    },
  ],
};

export const settingsModule: AppModule = {
  id: 'core.settings',
  name: 'Settings & Preferences',
  navItems: [
    {
      id: 'settings',
      to: '/settings',
      label: 'Settings',
      icon: Settings,
      group: 'tools',
      order: 20,
    },
  ],
  settingsSections: [
    {
      id: 'appearance',
      title: 'Appearance & Theme',
      shortTitle: 'Appearance',
      description:
        'Brand accent, adaptive base shade scale, built-in presets, token overrides, and custom CSS',
      icon: Palette,
      order: 10,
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
      description:
        'Streaming quality, transcoding presets, ReplayGain normalization, and pre-amp gain',
      icon: Volume2,
      order: 20,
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
      id: 'shortcuts',
      title: 'Keyboard Shortcuts',
      shortTitle: 'Shortcuts',
      description:
        'Customize global playback, audio, queue, and navigation key bindings',
      icon: Keyboard,
      order: 25,
      keywords: [
        'shortcuts',
        'keyboard',
        'keybind',
        'keybinds',
        'hotkey',
        'hotkeys',
        'rebind',
        'keys',
        'controls',
      ],
      component: ShortcutsSettingsSection,
      resetLabel: 'Reset Shortcuts',
      onReset: () => useSettingsStore.getState().resetShortcuts(),
    },
    {
      id: 'server',
      title: 'Server & Account',
      shortTitle: 'Server',
      description:
        'Active Subsonic / OpenSubsonic session, account email & password, and sign out',
      icon: Server,
      order: 30,
      keywords: [
        'server',
        'subsonic',
        'opensubsonic',
        'session',
        'account',
        'password',
        'email',
        'extensions',
        'logout',
        'sign out',
      ],
      component: ServerSettingsSection,
    },
  ],
  commands: [
    {
      id: 'open-settings',
      label: 'Open Settings',
      icon: Settings,
      group: 'Quick Actions',
      order: 50,
      to: '/settings',
    },
    {
      id: 'open-shortcuts',
      label: 'Keyboard Shortcuts',
      icon: Keyboard,
      group: 'Quick Actions',
      order: 55,
      to: '/settings',
      search: { section: 'shortcuts' },
    },
  ],
};

export const adminModule: AppModule = {
  id: 'core.admin',
  name: 'Admin & Server Management',
  settingsSections: [
    {
      id: 'admin',
      title: 'Admin & Server Management',
      shortTitle: 'Admin',
      description:
        'Manage local user accounts, public registration & invite codes, and server plugins',
      icon: Shield,
      order: 40,
      keywords: [
        'admin',
        'users',
        'accounts',
        'family',
        'invite',
        'signup',
        'register',
        'registration',
        'plugins',
        'roles',
        'permissions',
        'maintenance',
        'concurrency',
        'cache',
        'backup',
        'archive',
        'rescan',
      ],
      requiresAdmin: true,
      requiresNativeApi: true,
      component: AdminSettingsSection,
    },
  ],
  adminTabs: ADMIN_TABS,
  commands: [
    {
      id: 'open-admin',
      label: 'Open Admin Panel',
      icon: Shield,
      group: 'Quick Actions',
      order: 60,
      to: '/settings',
      search: { section: 'admin' },
      requiresAdmin: true,
      requiresNativeApi: true,
    },
  ],
};

export const APP_MODULES: readonly AppModule[] = [
  libraryModule,
  importerModule,
  settingsModule,
  adminModule,
] as const;

export function getVisibleNavItems(
  ctx: ModuleContext,
  group?: 'library' | 'tools',
): NavItemDefinition[] {
  return APP_MODULES.flatMap((m) => m.navItems ?? [])
    .filter((item) => (!group || item.group === group) && isVisibleInContext(item, ctx))
    .sort((a, b) => a.order - b.order);
}

export function getVisibleSettingsSections(
  ctx: ModuleContext,
  query = '',
): SettingsSectionDefinition[] {
  const q = query.trim().toLowerCase();
  return APP_MODULES.flatMap((m) => m.settingsSections ?? [])
    .filter((section) => isVisibleInContext(section, ctx))
    .filter((section) => {
      if (!q) return true;
      return (
        section.title.toLowerCase().includes(q) ||
        section.shortTitle.toLowerCase().includes(q) ||
        section.description.toLowerCase().includes(q) ||
        section.keywords.some((kw) => kw.toLowerCase().includes(q))
      );
    })
    .sort((a, b) => a.order - b.order);
}

export function getVisibleAdminTabs(ctx: ModuleContext): AdminTabDefinition[] {
  return APP_MODULES.flatMap((m) => m.adminTabs ?? [])
    .filter((tab) => isVisibleInContext(tab, ctx))
    .sort((a, b) => a.order - b.order);
}

export function getVisibleCommands(ctx: ModuleContext): CommandDefinition[] {
  return APP_MODULES.flatMap((m) => m.commands ?? [])
    .filter((cmd) => isVisibleInContext(cmd, ctx))
    .sort((a, b) => a.order - b.order);
}
