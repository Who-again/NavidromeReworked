import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { createSubsonicToken, normalizeServerUrl, type ServerSession } from '@/lib/subsonic/auth';
import { SubsonicClient } from '@/lib/subsonic/client';

const clientCache = new WeakMap<ServerSession, SubsonicClient>();

function getCachedClient(session: ServerSession | null): SubsonicClient | null {
  if (!session) return null;
  let client = clientCache.get(session);
  if (!client) {
    client = new SubsonicClient(session);
    clientCache.set(session, client);
  }
  return client;
}

interface AuthState {
  sessions: ServerSession[];
  activeSessionId: string | null;
  getActiveSession: () => ServerSession | null;
  getClient: () => SubsonicClient | null;
  login: (input: { name?: string; serverUrl: string; username: string; password: string }) => Promise<ServerSession>;
  refreshActiveSessionPassword: (newPassword: string) => void;
  switchSession: (id: string) => void;
  removeSession: (id: string) => void;
  setMusicFolderId: (musicFolderId?: string) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      sessions: [],
      activeSessionId: null,

      getActiveSession: () => {
        const { sessions, activeSessionId } = get();
        if (!activeSessionId) return null;
        return sessions.find((s) => s.id === activeSessionId) ?? null;
      },

      getClient: () => {
        return getCachedClient(get().getActiveSession());
      },

      login: async ({ name, serverUrl, username, password }) => {
        const cleanUrl = normalizeServerUrl(serverUrl);
        const { salt, token } = createSubsonicToken(password);
        const candidate: ServerSession = {
          id: `${cleanUrl}::${username}`,
          name: name?.trim() || new URL(cleanUrl).host,
          serverUrl: cleanUrl,
          username: username.trim(),
          salt,
          token,
        };

        const client = new SubsonicClient(candidate);
        await client.ping();

        set((state) => {
          const filtered = state.sessions.filter((s) => s.id !== candidate.id);
          return {
            sessions: [candidate, ...filtered],
            activeSessionId: candidate.id,
          };
        });

        return candidate;
      },

      refreshActiveSessionPassword: (newPassword) => {
        const { salt, token } = createSubsonicToken(newPassword);
        set((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === state.activeSessionId ? { ...s, salt, token } : s,
          ),
        }));
      },

      switchSession: (id) => {
        set({ activeSessionId: id });
      },

      removeSession: (id) => {
        set((state) => {
          const remaining = state.sessions.filter((s) => s.id !== id);
          return {
            sessions: remaining,
            activeSessionId:
              state.activeSessionId === id ? (remaining[0]?.id ?? null) : state.activeSessionId,
          };
        });
      },

      setMusicFolderId: (musicFolderId) => {
        set((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === state.activeSessionId ? { ...s, musicFolderId: musicFolderId || undefined } : s,
          ),
        }));
      },

      logout: () => {
        set({ activeSessionId: null });
      },
    }),
    {
      name: 'navidrome-reworked-auth-v1',
    },
  ),
);

export function getSubsonicAuthHeaders(): Record<string, string> {
  const session = useAuthStore.getState().getActiveSession();
  if (!session) return {};
  return {
    'x-subsonic-server': session.serverUrl,
    'x-subsonic-user': session.username,
    'x-subsonic-token': session.token,
    'x-subsonic-salt': session.salt,
  };
}
