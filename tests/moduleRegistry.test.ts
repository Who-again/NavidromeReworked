// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  getVisibleAdminTabs,
  getVisibleCommands,
  getVisibleNavItems,
  getVisibleSettingsSections,
} from '@/lib/modules/registry';
import { isVisibleInContext, type ModuleContext } from '@/lib/modules/types';

const ADMIN_FULL_CTX: ModuleContext = {
  isAdmin: true,
  isNativeApi: true,
  enabledPlugins: new Set(['builtin.ytdlp']),
};

const MEMBER_FULL_CTX: ModuleContext = {
  isAdmin: false,
  isNativeApi: true,
  enabledPlugins: new Set(['builtin.ytdlp']),
};

const MEMBER_NO_YTDLP_CTX: ModuleContext = {
  isAdmin: false,
  isNativeApi: true,
  enabledPlugins: new Set(),
};

const EXTERNAL_SUBSONIC_CTX: ModuleContext = {
  isAdmin: false,
  isNativeApi: false,
  enabledPlugins: new Set(['builtin.ytdlp']),
};

describe('moduleRegistry visibility & filtering', () => {
  it('evaluates visibility guards accurately', () => {
    expect(isVisibleInContext({ requiresAdmin: true }, MEMBER_FULL_CTX)).toBe(false);
    expect(isVisibleInContext({ requiresAdmin: true }, ADMIN_FULL_CTX)).toBe(true);
    expect(isVisibleInContext({ requiresNativeApi: true }, EXTERNAL_SUBSONIC_CTX)).toBe(false);
    expect(isVisibleInContext({ pluginId: 'builtin.ytdlp' }, MEMBER_NO_YTDLP_CTX)).toBe(false);
    expect(isVisibleInContext({ pluginId: 'builtin.ytdlp' }, MEMBER_FULL_CTX)).toBe(true);
  });

  it('filters sidebar tool nav items by plugin state and native API support', () => {
    expect(getVisibleNavItems(MEMBER_FULL_CTX, 'tools').map((n) => n.id)).toEqual([
      'importer',
      'duplicates',
      'jam',
      'settings',
    ]);
    expect(getVisibleNavItems(MEMBER_NO_YTDLP_CTX, 'tools').map((n) => n.id)).toEqual([
      'duplicates',
      'jam',
      'settings',
    ]);
    expect(getVisibleNavItems(EXTERNAL_SUBSONIC_CTX, 'tools').map((n) => n.id)).toEqual([
      'settings',
    ]);
    expect(getVisibleNavItems(EXTERNAL_SUBSONIC_CTX, 'library').length).toBeGreaterThanOrEqual(8);
  });

  it('exposes Admin settings section & tabs strictly for native admins', () => {
    expect(getVisibleSettingsSections(ADMIN_FULL_CTX).map((s) => s.id)).toEqual([
      'appearance',
      'playback',
      'shortcuts',
      'server',
      'admin',
    ]);
    expect(getVisibleSettingsSections(MEMBER_FULL_CTX).map((s) => s.id)).toEqual([
      'appearance',
      'playback',
      'shortcuts',
      'server',
    ]);
    expect(getVisibleSettingsSections(ADMIN_FULL_CTX, 'invite').map((s) => s.id)).toEqual([
      'admin',
    ]);
    expect(getVisibleSettingsSections(MEMBER_FULL_CTX, 'invite')).toEqual([]);

    expect(getVisibleAdminTabs(ADMIN_FULL_CTX).map((t) => t.id)).toEqual([
      'users',
      'registration',
      'plugins',
      'maintenance',
    ]);
    expect(getVisibleAdminTabs(MEMBER_FULL_CTX)).toEqual([]);
  });

  it('filters Command Palette actions according to role, plugins, and server type', () => {
    expect(getVisibleCommands(ADMIN_FULL_CTX).map((c) => c.id)).toContain('open-admin');
    expect(getVisibleCommands(MEMBER_FULL_CTX).map((c) => c.id)).not.toContain('open-admin');
    expect(getVisibleCommands(MEMBER_FULL_CTX).map((c) => c.id)).toContain('open-importer');
    expect(getVisibleCommands(MEMBER_NO_YTDLP_CTX).map((c) => c.id)).not.toContain(
      'open-importer',
    );
    expect(getVisibleCommands(EXTERNAL_SUBSONIC_CTX).map((c) => c.id)).not.toContain(
      'open-importer',
    );
  });
});
