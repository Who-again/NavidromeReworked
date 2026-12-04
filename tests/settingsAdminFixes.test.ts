// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import SparkMD5 from 'spark-md5';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockNavigate = vi.fn();
let mockRouteSearch: { section?: string; tab?: string } = {};

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
  useSearch: () => mockRouteSearch,
}));

const mockUpdateAdminUser = vi.fn();
let mockCurrentUser: {
  id: string;
  username: string;
  email: string | null;
  isAdmin: boolean;
} | null = null;
let mockUsers: Array<{
  id: string;
  username: string;
  email: string | null;
  isAdmin: boolean;
}> = [];

vi.mock('@/lib/api/queries', () => ({
  useCurrentUserQuery: () => ({
    data: { user: mockCurrentUser, isNativeApi: true },
    isPending: false,
  }),
  usePluginsQuery: () => ({
    data: [],
    isPending: false,
  }),
  useAdminUsersQuery: () => ({
    data: mockUsers,
    isPending: false,
  }),
  useCreateAdminUserMutation: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useUpdateAdminUserMutation: () => ({
    mutateAsync: mockUpdateAdminUser,
    isPending: false,
  }),
  useDeleteAdminUserMutation: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('@/components/settings/AppearanceSettingsSection', () => ({
  AppearanceSettingsSection: () => React.createElement('div', { 'data-testid': 'section-appearance' }),
}));
vi.mock('@/components/settings/PlaybackSettingsSection', () => ({
  PlaybackSettingsSection: () => React.createElement('div', { 'data-testid': 'section-playback' }),
}));
vi.mock('@/components/settings/ServerSettingsSection', () => ({
  ServerSettingsSection: () => React.createElement('div', { 'data-testid': 'section-server' }),
}));
vi.mock('@/components/settings/admin/AdminSettingsSection', () => ({
  AdminSettingsSection: () => React.createElement('div', { 'data-testid': 'section-admin' }),
}));

import { AdminUsersTab } from '@/components/settings/admin/AdminUsersTab';
import { createSubsonicToken } from '@/lib/subsonic/auth';
import { SettingsView } from '@/routes/SettingsView';
import { getSubsonicAuthHeaders, useAuthStore } from '@/stores/authStore';

function setupDomPolyfills() {
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Task 15: AdminUsersTab self-password refresh & SettingsView URL sync', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    setupDomPolyfills();
    localStorage.clear();
    mockNavigate.mockReset();
    mockRouteSearch = {};
    mockUpdateAdminUser.mockReset().mockResolvedValue({});
    mockCurrentUser = {
      id: 'u-admin',
      username: 'admin',
      email: 'admin@example.com',
      isAdmin: true,
    };
    mockUsers = [
      mockCurrentUser,
      {
        id: 'u-member',
        username: 'listener',
        email: 'listener@example.com',
        isAdmin: false,
      },
    ];

    const { salt, token } = createSubsonicToken('initial-pass');
    useAuthStore.setState({
      sessions: [
        {
          id: 'http://localhost:4533::admin',
          name: 'Local',
          serverUrl: 'http://localhost:4533',
          username: 'admin',
          salt,
          token,
        },
      ],
      activeSessionId: 'http://localhost:4533::admin',
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('AdminUsersTab does NOT rotate active session credentials when editing another user password', async () => {
    const initialSession = useAuthStore.getState().getActiveSession()!;
    const initialClient = useAuthStore.getState().getClient();
    const initialHeaders = getSubsonicAuthHeaders();

    await act(async () => {
      root.render(React.createElement(AdminUsersTab));
    });

    const editButtons = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('Edit'),
    );
    expect(editButtons.length).toBe(2);

    // Click Edit on second user ('listener')
    await act(async () => {
      editButtons[1].click();
    });

    const passwordInput = document.body.querySelector('#admin-edit-password') as HTMLInputElement | null;
    expect(passwordInput).not.toBeNull();

    await act(async () => {
      setInputValue(passwordInput!, 'listener-new-pass');
    });

    const saveBtn = Array.from(document.body.querySelectorAll('button[type="submit"]')).find((b) =>
      b.textContent?.includes('Save Changes'),
    ) as HTMLButtonElement | undefined;
    expect(saveBtn).toBeDefined();

    await act(async () => {
      saveBtn!.click();
    });

    expect(mockUpdateAdminUser).toHaveBeenCalledWith({
      id: 'u-member',
      email: 'listener@example.com',
      password: 'listener-new-pass',
      isAdmin: false,
    });

    const afterSession = useAuthStore.getState().getActiveSession()!;
    expect(afterSession.salt).toBe(initialSession.salt);
    expect(afterSession.token).toBe(initialSession.token);
    expect(getSubsonicAuthHeaders()).toEqual(initialHeaders);
    expect(useAuthStore.getState().getClient()).toBe(initialClient);
  });

  it('AdminUsersTab refreshes active session salt/token and SubsonicClient when editing self with a new password', async () => {
    const initialSession = useAuthStore.getState().getActiveSession()!;
    const initialClient = useAuthStore.getState().getClient();

    await act(async () => {
      root.render(React.createElement(AdminUsersTab));
    });

    const editButtons = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('Edit'),
    );
    expect(editButtons.length).toBe(2);

    // Click Edit on first user ('admin' = self)
    await act(async () => {
      editButtons[0].click();
    });

    const passwordInput = document.body.querySelector('#admin-edit-password') as HTMLInputElement | null;
    expect(passwordInput).not.toBeNull();

    await act(async () => {
      setInputValue(passwordInput!, 'my-brand-new-pass');
    });

    const saveBtn = Array.from(document.body.querySelectorAll('button[type="submit"]')).find((b) =>
      b.textContent?.includes('Save Changes'),
    ) as HTMLButtonElement | undefined;
    expect(saveBtn).toBeDefined();

    await act(async () => {
      saveBtn!.click();
    });

    expect(mockUpdateAdminUser).toHaveBeenCalledWith({
      id: 'u-admin',
      email: 'admin@example.com',
      password: 'my-brand-new-pass',
      isAdmin: true,
    });

    const afterSession = useAuthStore.getState().getActiveSession()!;
    expect(afterSession.salt).not.toBe(initialSession.salt);
    expect(afterSession.token).toBe(SparkMD5.hash(`my-brand-new-pass${afterSession.salt}`));
    expect(getSubsonicAuthHeaders()).toEqual({
      'x-subsonic-server': 'http://localhost:4533',
      'x-subsonic-user': 'admin',
      'x-subsonic-token': afterSession.token,
      'x-subsonic-salt': afterSession.salt,
    });
    expect(useAuthStore.getState().getClient()).not.toBe(initialClient);
  });

  it('AdminUsersTab does NOT rotate active session credentials when editing self with empty password', async () => {
    const initialSession = useAuthStore.getState().getActiveSession()!;

    await act(async () => {
      root.render(React.createElement(AdminUsersTab));
    });

    const editButtons = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('Edit'),
    );
    await act(async () => {
      editButtons[0].click();
    });

    const emailInput = document.body.querySelector('#admin-edit-email') as HTMLInputElement | null;
    expect(emailInput).not.toBeNull();
    await act(async () => {
      setInputValue(emailInput!, 'updated@example.com');
    });

    const saveBtn = Array.from(document.body.querySelectorAll('button[type="submit"]')).find((b) =>
      b.textContent?.includes('Save Changes'),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      saveBtn!.click();
    });

    expect(mockUpdateAdminUser).toHaveBeenCalledWith({
      id: 'u-admin',
      email: 'updated@example.com',
      password: undefined,
      isAdmin: true,
    });

    const afterSession = useAuthStore.getState().getActiveSession()!;
    expect(afterSession.salt).toBe(initialSession.salt);
    expect(afterSession.token).toBe(initialSession.token);
  });

  it('SettingsView updates URL ?section= via navigate when clicking a category tab', async () => {
    mockRouteSearch = {};

    await act(async () => {
      root.render(React.createElement(SettingsView));
    });

    expect(container.querySelector('h2')?.textContent).toBe('Appearance & Theme');

    const playbackTab = container.querySelector('[data-testid="settings-tab-playback"]') as HTMLButtonElement | null;
    expect(playbackTab).not.toBeNull();

    await act(async () => {
      playbackTab!.click();
    });

    expect(container.querySelector('h2')?.textContent).toBe('Audio & Playback');
    expect(mockNavigate).toHaveBeenCalledWith({
      to: '/settings',
      search: { section: 'playback' },
      replace: true,
    });
  });

  it('SettingsView resets active section to appearance when URL ?section= is cleared to undefined', async () => {
    mockRouteSearch = { section: 'server' };

    await act(async () => {
      root.render(React.createElement(SettingsView));
    });

    expect(container.querySelector('h2')?.textContent).toBe('Server & Account');

    mockRouteSearch = {};
    await act(async () => {
      root.render(React.createElement(SettingsView));
    });

    expect(container.querySelector('h2')?.textContent).toBe('Appearance & Theme');
  });
});
