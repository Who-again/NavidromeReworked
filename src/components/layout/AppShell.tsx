import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Outlet } from '@tanstack/react-router';
import { cn } from '@/lib/utils';
import { useGlobalShortcuts } from '@/hooks/useGlobalShortcuts';
import { apiRequest } from '@/lib/api/client';
import { connectApi } from '@/lib/api/features';
import { useCurrentUserQuery } from '@/lib/api/queries';
import { registerServiceWorker } from '@/lib/audio/offlineCache';
import { playerEngine } from '@/lib/audio/playerEngine';
import { buildSubsonicUrl } from '@/lib/subsonic/auth';
import type { SubsonicResponse, SubsonicSong } from '@/lib/subsonic/types';
import { pickContrastingText } from '@/lib/theme/colorMath';
import { ensureAccessibleAccent, extractDominantHexFromUrl } from '@/lib/theme/coverPalette';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { SidebarInset, SidebarProvider, useSidebar } from '@/components/ui/sidebar';
import { CommandPalette } from './CommandPalette';
import { PlayerBar } from './PlayerBar';
import { RightDrawer } from './RightDrawer';
import { ShortcutsDialog } from './ShortcutsDialog';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';

const LazyFullscreenPlayer = lazy(() =>
  import('./FullscreenPlayer').then((m) => ({ default: m.FullscreenPlayer })),
);

const LEFT_WIDTH_KEY = 'nr-left-sidebar-width';
const RIGHT_WIDTH_KEY = 'nr-right-sidebar-width';
const LEFT_DEFAULT_WIDTH = 248;
const LEFT_MIN_WIDTH = 196;
const LEFT_MAX_WIDTH = 380;
const RIGHT_DEFAULT_WIDTH = 320;
const RIGHT_MIN_WIDTH = 240;
const RIGHT_MAX_WIDTH = 520;

const THEME_VARS_ELEMENT_ID = 'nr-theme-vars';
const ADAPTIVE_THEME_ELEMENT_ID = 'nr-adaptive-theme';
const CUSTOM_CSS_ELEMENT_ID = 'nr-custom-css';
const CONNECT_DEVICE_ID_KEY = 'nr-connect-device-id';
const CONNECT_REPORT_INTERVAL_MS = 5_000;
const CONNECT_IDLE_HEARTBEAT_MS = 45_000;

function applyAdaptiveThemeStyle(accentHex: string, mode: 'dark' | 'light'): void {
  if (typeof document === 'undefined') return;
  const accessible = ensureAccessibleAccent(accentHex, mode);
  const foreground = pickContrastingText(accessible, '#09090b', '#fafafa');
  const css = `:root {\n  --nr-brand: ${accessible};\n  --nr-brand-foreground: ${foreground};\n  --sidebar-primary: ${accessible};\n  --sidebar-primary-foreground: ${foreground};\n}`;

  let el = document.getElementById(ADAPTIVE_THEME_ELEMENT_ID);
  if (!el) {
    el = document.createElement('style');
    el.id = ADAPTIVE_THEME_ELEMENT_ID;
  }

  const customCssEl = document.getElementById(CUSTOM_CSS_ELEMENT_ID);
  const themeVarsEl = document.getElementById(THEME_VARS_ELEMENT_ID);
  if (customCssEl && customCssEl.parentNode === document.head) {
    document.head.insertBefore(el, customCssEl);
  } else if (themeVarsEl && themeVarsEl.parentNode === document.head) {
    if (themeVarsEl.nextSibling) {
      document.head.insertBefore(el, themeVarsEl.nextSibling);
    } else {
      document.head.appendChild(el);
    }
  } else if (el.parentNode !== document.head) {
    document.head.appendChild(el);
  }
  el.textContent = css;
}

function clearAdaptiveThemeStyle(): void {
  if (typeof document === 'undefined') return;
  document.getElementById(ADAPTIVE_THEME_ELEMENT_ID)?.remove();
}

function getOrCreateConnectDeviceId(): string {
  try {
    const existing = window.localStorage.getItem(CONNECT_DEVICE_ID_KEY)?.trim();
    if (existing && existing.length <= 80) return existing;
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  const suffix =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 12)
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const id = `web-${suffix}`;
  try {
    window.localStorage.setItem(CONNECT_DEVICE_ID_KEY, id);
  } catch {
    // Ignore storage quota errors.
  }
  return id;
}

function getBrowserDeviceName(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua)
      ? 'macOS'
      : /Android/.test(ua)
        ? 'Android'
        : /iPhone|iPad/.test(ua)
          ? 'iOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : 'Web';
  return `${browser} on ${os}`.slice(0, 80);
}

function buildConnectStateSignature(): string {
  const s = usePlayerStore.getState();
  return [
    s.isPlaying ? '1' : '0',
    s.currentTrack?.id ?? '',
    s.muted ? '1' : '0',
    s.volume.toFixed(2),
    String(s.queue.length),
  ].join('|');
}

function useAdaptiveThemeSync(): void {
  const adaptiveThemeEnabled = useSettingsStore((s) => s.adaptiveThemeEnabled);
  const themeMode = useSettingsStore((s) => s.resolvedTheme.mode);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const activeSession = useAuthStore((s) => s.getActiveSession());

  const coverArtId = currentTrack?.coverArt ?? currentTrack?.albumId ?? null;

  useEffect(() => {
    if (!adaptiveThemeEnabled || !coverArtId || !activeSession) {
      clearAdaptiveThemeStyle();
      return;
    }

    const client = useAuthStore.getState().getClient();
    const coverUrl = client?.getCoverArtUrl(coverArtId, 200);
    if (!coverUrl) {
      clearAdaptiveThemeStyle();
      return;
    }

    let cancelled = false;
    void extractDominantHexFromUrl(coverUrl)
      .then((hex) => {
        if (cancelled) return;
        if (hex) {
          applyAdaptiveThemeStyle(hex, themeMode);
        } else {
          clearAdaptiveThemeStyle();
        }
      })
      .catch(() => {
        if (!cancelled) {
          clearAdaptiveThemeStyle();
        }
      });

    return () => {
      cancelled = true;
    };
  }, [adaptiveThemeEnabled, coverArtId, activeSession, themeMode]);

  useEffect(() => () => clearAdaptiveThemeStyle(), []);
}

function useConnectSync(): void {
  const activeSession = useAuthStore((s) => s.getActiveSession());
  const currentUserQuery = useCurrentUserQuery();
  const isNativeSession = Boolean(activeSession && currentUserQuery.data?.isNativeApi);

  useEffect(() => {
    if (!isNativeSession || !activeSession || typeof window === 'undefined') {
      return;
    }

    const deviceId = getOrCreateConnectDeviceId();
    const deviceName = getBrowserDeviceName();
    let cancelled = false;
    let lastReportAt = 0;
    let lastSignature = '';
    let pendingChangeTimer: ReturnType<typeof setTimeout> | null = null;
    let reportInterval: ReturnType<typeof setInterval> | null = null;
    let unsubscribeEvents: (() => void) | null = null;
    let unsubscribeStore: (() => void) | null = null;

    const sendState = () => {
      if (cancelled) return;
      const state = usePlayerStore.getState();
      const sig = buildConnectStateSignature();
      lastSignature = sig;
      lastReportAt = Date.now();
      const payload = {
        deviceId,
        name: deviceName,
        isPlaying: state.isPlaying,
        currentTrackId: state.currentTrack?.id,
        currentTrackTitle: state.currentTrack?.title,
        currentTrackArtist: state.currentTrack?.displayArtist ?? state.currentTrack?.artist,
        currentTrackCoverArt: state.currentTrack?.coverArt ?? state.currentTrack?.albumId,
        currentTime:
          Number.isFinite(state.currentTime) && state.currentTime >= 0 ? state.currentTime : 0,
        duration: Number.isFinite(state.duration) && state.duration >= 0 ? state.duration : 0,
        volume: Number.isFinite(state.volume)
          ? Math.max(0, Math.min(1, state.muted ? 0 : state.volume))
          : 1,
        queueIds: state.queue
          .slice(0, 200)
          .map((song) => song.id)
          .filter((id) => typeof id === 'string' && id.length > 0),
      };
      void apiRequest('/api/connect/state', {
        method: 'POST',
        body: JSON.stringify(payload),
      }).catch(() => undefined);
    };

    const handleCommand = (raw: unknown) => {
      if (cancelled || !raw || typeof raw !== 'object') return;
      const cmd = raw as {
        targetDeviceId?: unknown;
        command?: unknown;
        type?: unknown;
        value?: unknown;
        position?: unknown;
        volume?: unknown;
        trackId?: unknown;
        songId?: unknown;
        song?: unknown;
      };
      if (typeof cmd.targetDeviceId !== 'string' || cmd.targetDeviceId !== deviceId) return;

      const kind =
        typeof cmd.command === 'string'
          ? cmd.command.toLowerCase()
          : typeof cmd.type === 'string'
            ? cmd.type.toLowerCase()
            : '';

      const player = usePlayerStore.getState();
      switch (kind) {
        case 'play': {
          if (!player.isPlaying) {
            if (typeof playerEngine.play === 'function') {
              playerEngine.play();
            } else {
              player.togglePlay();
            }
          }
          break;
        }
        case 'pause': {
          if (player.isPlaying) {
            playerEngine.pause();
          }
          break;
        }
        case 'toggle':
        case 'toggleplay': {
          player.togglePlay();
          break;
        }
        case 'next': {
          player.next();
          break;
        }
        case 'previous':
        case 'prev': {
          player.previous();
          break;
        }
        case 'seek': {
          const pos =
            typeof cmd.value === 'number'
              ? cmd.value
              : typeof cmd.position === 'number'
                ? cmd.position
                : Number.NaN;
          if (Number.isFinite(pos) && pos >= 0) {
            player.seek(pos);
          }
          break;
        }
        case 'volume':
        case 'setvolume': {
          const vol =
            typeof cmd.value === 'number'
              ? cmd.value
              : typeof cmd.volume === 'number'
                ? cmd.volume
                : Number.NaN;
          if (Number.isFinite(vol)) {
            player.setVolume(Math.max(0, Math.min(1, vol)));
          }
          break;
        }
        case 'transfer':
        case 'transferhere': {
          const seekPos =
            typeof cmd.value === 'number' && Number.isFinite(cmd.value) && cmd.value > 0
              ? cmd.value
              : typeof cmd.position === 'number' && Number.isFinite(cmd.position) && cmd.position > 0
                ? cmd.position
                : 0;
          if (
            cmd.song &&
            typeof cmd.song === 'object' &&
            typeof (cmd.song as Partial<SubsonicSong>).id === 'string'
          ) {
            player.playTrack(cmd.song as SubsonicSong);
            if (seekPos > 0) {
              player.seek(seekPos);
            }
            break;
          }
          const trackId =
            typeof cmd.trackId === 'string' && cmd.trackId.trim()
              ? cmd.trackId.trim()
              : typeof cmd.songId === 'string' && cmd.songId.trim()
                ? cmd.songId.trim()
                : '';
          if (!trackId) break;
          const url = buildSubsonicUrl(activeSession, 'getSong', { id: trackId });
          void fetch(url)
            .then(async (res) => {
              if (cancelled || !res.ok) return;
              const json = (await res.json()) as SubsonicResponse<{ song?: SubsonicSong }>;
              const body = json['subsonic-response'];
              if (cancelled || body?.status !== 'ok' || !body.song) return;
              usePlayerStore.getState().playTrack(body.song);
              if (seekPos > 0) {
                usePlayerStore.getState().seek(seekPos);
              }
            })
            .catch(() => undefined);
          break;
        }
        default:
          break;
      }
    };

    void apiRequest('/api/connect/register', {
      method: 'POST',
      body: JSON.stringify({ deviceId, name: deviceName }),
    })
      .then(() => {
        if (cancelled) return;
        sendState();

        unsubscribeEvents = connectApi.subscribeEvents({
          onCommand: handleCommand,
        });

        unsubscribeStore = usePlayerStore.subscribe(() => {
          if (cancelled) return;
          const sig = buildConnectStateSignature();
          if (sig === lastSignature) return;
          if (pendingChangeTimer) clearTimeout(pendingChangeTimer);
          pendingChangeTimer = setTimeout(() => {
            pendingChangeTimer = null;
            sendState();
          }, 200);
        });

        reportInterval = setInterval(() => {
          if (cancelled) return;
          const state = usePlayerStore.getState();
          const sig = buildConnectStateSignature();
          const elapsed = Date.now() - lastReportAt;
          if (state.isPlaying || sig !== lastSignature || elapsed >= CONNECT_IDLE_HEARTBEAT_MS) {
            sendState();
          }
        }, CONNECT_REPORT_INTERVAL_MS);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      if (pendingChangeTimer) clearTimeout(pendingChangeTimer);
      if (reportInterval) clearInterval(reportInterval);
      unsubscribeStore?.();
      unsubscribeEvents?.();
    };
  }, [isNativeSession, activeSession]);
}

function clampWidth(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    return clampWidth(parsed, min, max);
  } catch {
    return fallback;
  }
}

function persistWidth(key: string, width: number) {
  try {
    window.localStorage.setItem(key, String(Math.round(width)));
  } catch {
    // Ignore storage quota or restricted context errors
  }
}

function useIsDesktopLarge() {
  const [isLarge, setIsLarge] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );

  useEffect(() => {
    const mql = window.matchMedia('(min-width: 1024px)');
    const onChange = () => setIsLarge(mql.matches);
    mql.addEventListener('change', onChange);
    onChange();
    return () => mql.removeEventListener('change', onChange);
  }, []);

  return isLarge;
}

interface WorkspaceLayoutProps {
  leftWidth: number;
  setLeftWidth: (width: number) => void;
  rightWidth: number;
  setRightWidth: (width: number) => void;
  resizingSide: 'left' | 'right' | null;
  setResizingSide: (side: 'left' | 'right' | null) => void;
  showDesktopDrawer: boolean;
  isDesktopLarge: boolean;
  onOpenCommand: () => void;
  onOpenShortcuts: () => void;
}

function WorkspaceLayout({
  leftWidth,
  setLeftWidth,
  rightWidth,
  setRightWidth,
  resizingSide,
  setResizingSide,
  showDesktopDrawer,
  isDesktopLarge,
  onOpenCommand,
  onOpenShortcuts,
}: WorkspaceLayoutProps) {
  const { state: sidebarState, isMobile } = useSidebar();
  const rightPanelRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    side: 'left' | 'right';
    startX: number;
    startWidth: number;
    latestWidth: number;
  } | null>(null);

  useLayoutEffect(() => {
    const el = rightPanelRef.current;
    if (!el) return;
    if (!showDesktopDrawer) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && el.contains(active)) {
        active.blur();
      }
      el.setAttribute('aria-hidden', 'true');
      el.inert = true;
    } else {
      el.removeAttribute('aria-hidden');
      el.inert = false;
      el.removeAttribute('inert');
    }
  }, [showDesktopDrawer]);

  const leftHandleActive = sidebarState === 'expanded' && !isMobile;

  const startResize = useCallback(
    (side: 'left' | 'right', e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const startWidth = side === 'left' ? leftWidth : rightWidth;
      dragRef.current = {
        side,
        startX: e.clientX,
        startWidth,
        latestWidth: startWidth,
      };
      setResizingSide(side);
    },
    [leftWidth, rightWidth, setResizingSide],
  );

  const moveResize = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      const deltaX = e.clientX - drag.startX;
      if (drag.side === 'left') {
        const viewportMax = Math.max(LEFT_MIN_WIDTH, window.innerWidth - (showDesktopDrawer ? rightWidth : 0) - 360);
        const maxWidth = Math.min(LEFT_MAX_WIDTH, viewportMax);
        const next = clampWidth(drag.startWidth + deltaX, LEFT_MIN_WIDTH, maxWidth);
        drag.latestWidth = next;
        setLeftWidth(next);
      } else {
        const occupiedLeft = sidebarState === 'expanded' ? leftWidth : 64;
        const viewportMax = Math.max(RIGHT_MIN_WIDTH, window.innerWidth - occupiedLeft - 360);
        const maxWidth = Math.min(RIGHT_MAX_WIDTH, viewportMax);
        const next = clampWidth(drag.startWidth - deltaX, RIGHT_MIN_WIDTH, maxWidth);
        drag.latestWidth = next;
        setRightWidth(next);
      }
    },
    [leftWidth, rightWidth, setLeftWidth, setRightWidth, showDesktopDrawer, sidebarState],
  );

  const endResize = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      persistWidth(drag.side === 'left' ? LEFT_WIDTH_KEY : RIGHT_WIDTH_KEY, drag.latestWidth);
      dragRef.current = null;
      setResizingSide(null);
    },
    [setResizingSide],
  );

  return (
    <SidebarInset className="h-svh min-h-0 min-w-0 flex-1 overflow-hidden bg-transparent p-2 md:pl-0">
      <div className="flex h-full w-full min-w-0 items-stretch">
        <div
          data-testid="left-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize left sidebar"
          aria-valuemin={LEFT_MIN_WIDTH}
          aria-valuemax={LEFT_MAX_WIDTH}
          aria-valuenow={leftWidth}
          tabIndex={leftHandleActive ? 0 : -1}
          onPointerDown={(e) => {
            if (!leftHandleActive) return;
            startResize('left', e);
          }}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onLostPointerCapture={endResize}
          onDoubleClick={() => {
            if (!leftHandleActive) return;
            setLeftWidth(LEFT_DEFAULT_WIDTH);
            persistWidth(LEFT_WIDTH_KEY, LEFT_DEFAULT_WIDTH);
          }}
          onKeyDown={(e) => {
            if (!leftHandleActive) return;
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              const delta = e.key === 'ArrowRight' ? 16 : -16;
              const viewportMax = Math.max(
                LEFT_MIN_WIDTH,
                window.innerWidth - (showDesktopDrawer ? rightWidth : 0) - 360,
              );
              const maxWidth = Math.min(LEFT_MAX_WIDTH, viewportMax);
              const next = clampWidth(leftWidth + delta, LEFT_MIN_WIDTH, maxWidth);
              setLeftWidth(next);
              persistWidth(LEFT_WIDTH_KEY, next);
            }
          }}
          className={cn(
            'group relative z-20 hidden w-2 shrink-0 touch-none select-none items-center justify-center md:flex',
            leftHandleActive
              ? 'cursor-col-resize opacity-100'
              : 'pointer-events-none opacity-0',
          )}
        >
          <span
            className={cn(
              'h-8 w-0.5 rounded-full transition-colors',
              resizingSide === 'left' ? 'bg-brand' : 'bg-transparent group-hover:bg-border',
            )}
          />
        </div>

        <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border/80 bg-background shadow-sm">
          <TopBar onOpenCommand={onOpenCommand} onOpenShortcuts={onOpenShortcuts} />
          <ScrollArea className="min-h-0 flex-1">
            <div className="mx-auto max-w-7xl p-6 pb-28">
              <Outlet />
            </div>
          </ScrollArea>
        </div>

        <div
          data-testid="right-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize right drawer"
          aria-valuemin={RIGHT_MIN_WIDTH}
          aria-valuemax={RIGHT_MAX_WIDTH}
          aria-valuenow={rightWidth}
          tabIndex={showDesktopDrawer ? 0 : -1}
          onPointerDown={(e) => {
            if (!showDesktopDrawer) return;
            startResize('right', e);
          }}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onLostPointerCapture={endResize}
          onDoubleClick={() => {
            if (!showDesktopDrawer) return;
            setRightWidth(RIGHT_DEFAULT_WIDTH);
            persistWidth(RIGHT_WIDTH_KEY, RIGHT_DEFAULT_WIDTH);
          }}
          onKeyDown={(e) => {
            if (!showDesktopDrawer) return;
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              const delta = e.key === 'ArrowLeft' ? 16 : -16;
              const occupiedLeft = sidebarState === 'expanded' ? leftWidth : 64;
              const viewportMax = Math.max(RIGHT_MIN_WIDTH, window.innerWidth - occupiedLeft - 360);
              const maxWidth = Math.min(RIGHT_MAX_WIDTH, viewportMax);
              const next = clampWidth(rightWidth + delta, RIGHT_MIN_WIDTH, maxWidth);
              setRightWidth(next);
              persistWidth(RIGHT_WIDTH_KEY, next);
            }
          }}
          className={cn(
            'group hidden shrink-0 touch-none select-none items-center justify-center lg:flex',
            resizingSide !== 'right' && 'transition-[width,opacity] duration-200 ease-linear',
            showDesktopDrawer
              ? 'w-2 cursor-col-resize opacity-100'
              : 'pointer-events-none w-0 opacity-0',
          )}
        >
          <span
            className={cn(
              'h-8 w-0.5 rounded-full transition-colors',
              resizingSide === 'right' ? 'bg-brand' : 'bg-transparent group-hover:bg-border',
            )}
          />
        </div>

        <div
          ref={rightPanelRef}
          data-testid="right-sidebar-panel"
          style={{ width: showDesktopDrawer ? `${rightWidth}px` : '0px' }}
          className={cn(
            'hidden h-full shrink-0 overflow-hidden lg:block',
            resizingSide !== 'right' && 'transition-[width,opacity] duration-200 ease-linear',
            showDesktopDrawer ? 'opacity-100' : 'pointer-events-none opacity-0',
          )}
        >
          <div
            className="h-full overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm"
            style={{ width: `${rightWidth}px` }}
          >
            {isDesktopLarge && <RightDrawer />}
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}

export function AppShell() {
  const rightPanelTab = usePlayerStore((s) => s.rightPanelTab);
  const setRightPanelTab = usePlayerStore((s) => s.setRightPanelTab);
  const fullscreenOpen = usePlayerStore((s) => s.fullscreenOpen);
  const isDesktopLarge = useIsDesktopLarge();
  const [commandOpen, setCommandOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [leftWidth, setLeftWidth] = useState(() =>
    readStoredWidth(LEFT_WIDTH_KEY, LEFT_DEFAULT_WIDTH, LEFT_MIN_WIDTH, LEFT_MAX_WIDTH),
  );
  const [rightWidth, setRightWidth] = useState(() =>
    readStoredWidth(RIGHT_WIDTH_KEY, RIGHT_DEFAULT_WIDTH, RIGHT_MIN_WIDTH, RIGHT_MAX_WIDTH),
  );
  const [resizingSide, setResizingSide] = useState<'left' | 'right' | null>(null);

  useGlobalShortcuts({
    onToggleShortcuts: () => setShortcutsOpen((v) => !v),
  });

  useEffect(() => {
    void registerServiceWorker();
  }, []);

  useAdaptiveThemeSync();
  useConnectSync();

  const showDesktopDrawer = Boolean(rightPanelTab) && isDesktopLarge;
  const showMobileDrawer = Boolean(rightPanelTab) && !isDesktopLarge;

  return (
    <div
      className={cn(
        'relative h-svh w-screen overflow-hidden bg-frame text-foreground',
        resizingSide && 'select-none',
      )}
    >
      <SidebarProvider
        style={{ '--sidebar-width': `${leftWidth}px` } as CSSProperties}
        className={cn(
          'h-svh min-h-0 overflow-hidden bg-frame [&_[data-slot=sidebar-container]]:md:pr-0!',
          resizingSide === 'left' &&
            '[&_[data-slot=sidebar-gap]]:transition-none [&_[data-slot=sidebar-container]]:transition-none',
        )}
      >
        <Sidebar />

        <WorkspaceLayout
          leftWidth={leftWidth}
          setLeftWidth={setLeftWidth}
          rightWidth={rightWidth}
          setRightWidth={setRightWidth}
          resizingSide={resizingSide}
          setResizingSide={setResizingSide}
          showDesktopDrawer={showDesktopDrawer}
          isDesktopLarge={isDesktopLarge}
          onOpenCommand={() => setCommandOpen(true)}
          onOpenShortcuts={() => setShortcutsOpen(true)}
        />
      </SidebarProvider>

      {/* Mobile / Tablet Right Drawer via official @shadcn/sheet */}
      <Sheet
        open={showMobileDrawer}
        onOpenChange={(open) => {
          if (!open) setRightPanelTab(null);
        }}
      >
        <SheetContent side="right" className="w-80 p-0 sm:max-w-sm [&>button]:hidden">
          <SheetHeader className="sr-only">
            <SheetTitle>Queue, Lyrics and Specs</SheetTitle>
            <SheetDescription>Audio queue, synced lyrics, and track specifications.</SheetDescription>
          </SheetHeader>
          {!isDesktopLarge && <RightDrawer />}
        </SheetContent>
      </Sheet>

      <PlayerBar />
      <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} />
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      {fullscreenOpen && (
        <Suspense fallback={null}>
          <LazyFullscreenPlayer />
        </Suspense>
      )}
    </div>
  );
}
