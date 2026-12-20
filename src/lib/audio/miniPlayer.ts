import { toast } from 'sonner';
import { formatDuration, safeExternalUrl } from '@/lib/utils';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { useSettingsStore } from '@/stores/settingsStore';

interface DocumentPictureInPictureOptions {
  width?: number;
  height?: number;
  disallowReturnToOpener?: boolean;
}

interface DocumentPictureInPictureAPI {
  window: Window | null;
  requestWindow(options?: DocumentPictureInPictureOptions): Promise<Window>;
}

type MiniPlayerOpenResult = 'opened' | 'closed' | 'fallback' | 'unsupported';

const SVG_NS = 'http://www.w3.org/2000/svg';

const MINI_PLAYER_CSS = `
  :root {
    --mp-bg: #0c0c0f;
    --mp-fg: #fafafa;
    --mp-muted: #a1a1aa;
    --mp-surface: #18181b;
    --mp-border: #27272a;
    --mp-brand: #bcff1f;
    --mp-brand-fg: #09090b;
    color-scheme: dark;
  }
  * {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
  }
  html, body {
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--mp-bg);
    color: var(--mp-fg);
    font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
    user-select: none;
  }
  .mp-root {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    height: 100%;
    padding: 12px;
    background: var(--mp-bg);
  }
  .mp-main {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }
  .mp-art-wrap {
    position: relative;
    width: 68px;
    height: 68px;
    flex-shrink: 0;
    border-radius: 10px;
    overflow: hidden;
    border: 1px solid var(--mp-border);
    background: var(--mp-surface);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--mp-muted);
  }
  .mp-art-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .mp-meta {
    min-width: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .mp-title-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .mp-dot {
    width: 7px;
    height: 7px;
    border-radius: 9999px;
    flex-shrink: 0;
    background: var(--mp-muted);
    transition: background-color 150ms ease;
  }
  .mp-dot[data-playing="true"] {
    background: var(--mp-brand);
  }
  .mp-title {
    font-size: 13px;
    font-weight: 600;
    line-height: 1.3;
    color: var(--mp-fg);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mp-artist {
    font-size: 11px;
    line-height: 1.3;
    color: var(--mp-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mp-controls {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-top: 6px;
  }
  .mp-btn {
    appearance: none;
    border: 1px solid transparent;
    background: transparent;
    color: var(--mp-fg);
    width: 28px;
    height: 28px;
    border-radius: 9999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 150ms ease, color 150ms ease, transform 120ms ease;
  }
  .mp-btn:hover {
    background: var(--mp-surface);
  }
  .mp-btn:active {
    transform: translateY(1px);
  }
  .mp-btn:focus-visible {
    outline: 2px solid var(--mp-brand);
    outline-offset: 1px;
  }
  .mp-btn-play {
    background: var(--mp-brand);
    color: var(--mp-brand-fg);
    width: 30px;
    height: 30px;
  }
  .mp-btn-play:hover {
    opacity: 0.92;
    background: var(--mp-brand);
  }
  .mp-btn-muted {
    color: var(--mp-muted);
  }
  .mp-btn-spacer {
    flex: 1;
  }
  .mp-progress-wrap {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .mp-progress-track {
    position: relative;
    width: 100%;
    height: 10px;
    display: flex;
    align-items: center;
    cursor: pointer;
  }
  .mp-progress-track[data-disabled="true"] {
    cursor: default;
    opacity: 0.6;
  }
  .mp-progress-rail {
    position: relative;
    width: 100%;
    height: 4px;
    border-radius: 9999px;
    background: var(--mp-surface);
    overflow: hidden;
  }
  .mp-progress-fill {
    height: 100%;
    width: 0%;
    border-radius: 9999px;
    background: var(--mp-brand);
    transition: width 120ms linear;
  }
  .mp-times {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 10px;
    font-variant-numeric: tabular-nums;
    color: var(--mp-muted);
  }
  .mp-mode-note {
    font-family: ui-sans-serif, system-ui, sans-serif;
    font-size: 10px;
    color: var(--mp-muted);
  }
`;

let activeWindow: Window | null = null;
let cleanupActive: (() => void) | null = null;
const stateListeners = new Set<(open: boolean) => void>();

function getDocPip(): DocumentPictureInPictureAPI | null {
  if (typeof window === 'undefined') return null;
  const candidate = (window as unknown as { documentPictureInPicture?: DocumentPictureInPictureAPI })
    .documentPictureInPicture;
  if (!candidate || typeof candidate.requestWindow !== 'function') {
    return null;
  }
  return candidate;
}

function notifyStateListeners(): void {
  const open = isMiniPlayerOpen();
  for (const listener of stateListeners) {
    listener(open);
  }
}

function sanitizeImageUrl(url?: string | null): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) return trimmed;
  return safeExternalUrl(trimmed);
}

function createIconSvg(doc: Document, size: number, paths: Array<{ tag: 'path' | 'polygon' | 'rect' | 'line' | 'circle'; attrs: Record<string, string> }>): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  for (const item of paths) {
    const node = doc.createElementNS(SVG_NS, item.tag);
    for (const [k, v] of Object.entries(item.attrs)) {
      node.setAttribute(k, v);
    }
    svg.appendChild(node);
  }
  return svg;
}

function setPlayIcon(doc: Document, btn: HTMLButtonElement, isPlaying: boolean): void {
  if (isPlaying) {
    btn.replaceChildren(
      createIconSvg(doc, 14, [
        { tag: 'rect', attrs: { x: '6', y: '4', width: '4', height: '16', rx: '1', fill: 'currentColor', stroke: 'none' } },
        { tag: 'rect', attrs: { x: '14', y: '4', width: '4', height: '16', rx: '1', fill: 'currentColor', stroke: 'none' } },
      ]),
    );
    btn.setAttribute('aria-label', 'Pause');
    btn.title = 'Pause';
  } else {
    btn.replaceChildren(
      createIconSvg(doc, 14, [
        { tag: 'polygon', attrs: { points: '7,4 20,12 7,20', fill: 'currentColor', stroke: 'none' } },
      ]),
    );
    btn.setAttribute('aria-label', 'Play');
    btn.title = 'Play';
  }
}

function setMuteIcon(doc: Document, btn: HTMLButtonElement, muted: boolean): void {
  if (muted) {
    btn.replaceChildren(
      createIconSvg(doc, 14, [
        { tag: 'polygon', attrs: { points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' } },
        { tag: 'line', attrs: { x1: '22', y1: '9', x2: '16', y2: '15' } },
        { tag: 'line', attrs: { x1: '16', y1: '9', x2: '22', y2: '15' } },
      ]),
    );
    btn.setAttribute('aria-label', 'Unmute');
    btn.title = 'Unmute';
    btn.classList.add('mp-btn-muted');
  } else {
    btn.replaceChildren(
      createIconSvg(doc, 14, [
        { tag: 'polygon', attrs: { points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' } },
        { tag: 'path', attrs: { d: 'M15.54 8.46a5 5 0 0 1 0 7.07' } },
        { tag: 'path', attrs: { d: 'M19.07 4.93a10 10 0 0 1 0 14.14' } },
      ]),
    );
    btn.setAttribute('aria-label', 'Mute');
    btn.title = 'Mute';
    btn.classList.remove('mp-btn-muted');
  }
}

function applyThemeTokens(doc: Document): void {
  const { mode, tokens } = useSettingsStore.getState().resolvedTheme;
  const rootStyle = doc.documentElement.style;
  rootStyle.setProperty('--mp-bg', tokens.card);
  rootStyle.setProperty('--mp-fg', tokens.foreground);
  rootStyle.setProperty('--mp-muted', tokens.mutedForeground);
  rootStyle.setProperty('--mp-surface', tokens.secondary);
  rootStyle.setProperty('--mp-border', tokens.border);
  rootStyle.setProperty('--mp-brand', tokens.brand);
  rootStyle.setProperty('--mp-brand-fg', tokens.brandForeground);
  rootStyle.colorScheme = mode;
}

function mountMiniPlayer(targetWin: Window, isPopupFallback: boolean): void {
  cleanupActive?.();
  activeWindow = targetWin;

  const doc = targetWin.document;
  doc.title = 'NavidromeReworked Mini-Player';

  const head = doc.head ?? doc.documentElement;
  const body = doc.body ?? doc.createElement('body');
  if (!doc.body) {
    doc.documentElement.appendChild(body);
  }
  head.replaceChildren();
  body.replaceChildren();

  const metaCharset = doc.createElement('meta');
  metaCharset.setAttribute('charset', 'utf-8');
  head.appendChild(metaCharset);

  const styleEl = doc.createElement('style');
  styleEl.textContent = MINI_PLAYER_CSS;
  head.appendChild(styleEl);

  applyThemeTokens(doc);

  const root = doc.createElement('div');
  root.className = 'mp-root';

  const mainRow = doc.createElement('div');
  mainRow.className = 'mp-main';

  const artWrap = doc.createElement('div');
  artWrap.className = 'mp-art-wrap';

  const artImg = doc.createElement('img');
  artImg.className = 'mp-art-img';
  artImg.alt = '';
  artImg.decoding = 'async';

  const artFallback = createIconSvg(doc, 26, [
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '9' } },
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '2.5' } },
  ]);
  artWrap.appendChild(artFallback);

  let currentArtUrl: string | null = null;
  let artFailed = false;

  const syncArtFallback = () => {
    if (!currentArtUrl || artFailed) {
      if (artWrap.firstChild !== artFallback) {
        artWrap.replaceChildren(artFallback);
      }
    } else if (artWrap.firstChild !== artImg) {
      artWrap.replaceChildren(artImg);
    }
  };

  artImg.addEventListener('error', () => {
    artFailed = true;
    syncArtFallback();
  });

  const meta = doc.createElement('div');
  meta.className = 'mp-meta';

  const titleRow = doc.createElement('div');
  titleRow.className = 'mp-title-row';

  const statusDot = doc.createElement('span');
  statusDot.className = 'mp-dot';

  const titleEl = doc.createElement('div');
  titleEl.className = 'mp-title';

  titleRow.append(statusDot, titleEl);

  const artistEl = doc.createElement('div');
  artistEl.className = 'mp-artist';

  const controls = doc.createElement('div');
  controls.className = 'mp-controls';

  const prevBtn = doc.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'mp-btn';
  prevBtn.setAttribute('aria-label', 'Previous track');
  prevBtn.title = 'Previous track';
  prevBtn.appendChild(
    createIconSvg(doc, 14, [
      { tag: 'polygon', attrs: { points: '19 20 9 12 19 4 19 20' } },
      { tag: 'line', attrs: { x1: '5', y1: '19', x2: '5', y2: '5' } },
    ]),
  );
  prevBtn.addEventListener('click', () => {
    usePlayerStore.getState().previous();
  });

  const playBtn = doc.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'mp-btn mp-btn-play';
  playBtn.addEventListener('click', () => {
    usePlayerStore.getState().togglePlay();
  });

  const nextBtn = doc.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'mp-btn';
  nextBtn.setAttribute('aria-label', 'Next track');
  nextBtn.title = 'Next track';
  nextBtn.appendChild(
    createIconSvg(doc, 14, [
      { tag: 'polygon', attrs: { points: '5 4 15 12 5 20 5 4' } },
      { tag: 'line', attrs: { x1: '19', y1: '5', x2: '19', y2: '19' } },
    ]),
  );
  nextBtn.addEventListener('click', () => {
    usePlayerStore.getState().next();
  });

  const spacer = doc.createElement('div');
  spacer.className = 'mp-btn-spacer';

  const muteBtn = doc.createElement('button');
  muteBtn.type = 'button';
  muteBtn.className = 'mp-btn';
  muteBtn.addEventListener('click', () => {
    usePlayerStore.getState().toggleMute();
  });

  controls.append(prevBtn, playBtn, nextBtn, spacer, muteBtn);
  meta.append(titleRow, artistEl, controls);
  mainRow.append(artWrap, meta);

  const progressWrap = doc.createElement('div');
  progressWrap.className = 'mp-progress-wrap';

  const progressTrack = doc.createElement('div');
  progressTrack.className = 'mp-progress-track';
  progressTrack.setAttribute('role', 'slider');
  progressTrack.setAttribute('aria-label', 'Seek track');
  progressTrack.setAttribute('aria-valuemin', '0');

  const progressRail = doc.createElement('div');
  progressRail.className = 'mp-progress-rail';

  const progressFill = doc.createElement('div');
  progressFill.className = 'mp-progress-fill';

  progressRail.appendChild(progressFill);
  progressTrack.appendChild(progressRail);

  const handleTrackSeek = (event: MouseEvent) => {
    const state = usePlayerStore.getState();
    if (state.radioStation || !state.currentTrack || state.duration <= 0) return;
    const rect = progressTrack.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    state.seek(ratio * state.duration);
  };
  progressTrack.addEventListener('click', handleTrackSeek);

  const timesRow = doc.createElement('div');
  timesRow.className = 'mp-times';

  const elapsedEl = doc.createElement('span');
  const rightMetaEl = doc.createElement('span');
  timesRow.append(elapsedEl, rightMetaEl);

  progressWrap.append(progressTrack, timesRow);
  root.append(mainRow, progressWrap);
  body.appendChild(root);

  let lastIsPlaying: boolean | null = null;
  let lastMuted: boolean | null = null;

  const renderPlayer = () => {
    const state = usePlayerStore.getState();
    const { currentTrack, radioStation, isPlaying, currentTime, duration, muted, volume } = state;

    const title = currentTrack?.title ?? radioStation?.name ?? 'Nothing Playing';
    const artist = currentTrack
      ? currentTrack.displayArtist ?? currentTrack.artist ?? 'Unknown Artist'
      : radioStation
        ? 'Internet Radio'
        : isPopupFallback
          ? 'Pop-out mode (not always-on-top)'
          : 'Select a track to play';

    titleEl.textContent = title;
    artistEl.textContent = artist;
    doc.title = currentTrack ? `${title} · ${artist}` : title;
    statusDot.setAttribute('data-playing', isPlaying ? 'true' : 'false');

    const client = useAuthStore.getState().getClient();
    const rawArtUrl = currentTrack
      ? client?.getCoverArtUrl(currentTrack.coverArt ?? currentTrack.albumId, 200)
      : null;
    const nextArtUrl = sanitizeImageUrl(rawArtUrl);
    if (nextArtUrl !== currentArtUrl) {
      currentArtUrl = nextArtUrl;
      artFailed = false;
      if (nextArtUrl) {
        artImg.alt = title;
        artImg.src = nextArtUrl;
      }
      syncArtFallback();
    }

    if (lastIsPlaying !== isPlaying) {
      lastIsPlaying = isPlaying;
      setPlayIcon(doc, playBtn, isPlaying);
    }

    const effectiveMuted = muted || volume === 0;
    if (lastMuted !== effectiveMuted) {
      lastMuted = effectiveMuted;
      setMuteIcon(doc, muteBtn, effectiveMuted);
    }

    const isLive = Boolean(radioStation);
    const safeDur = Number.isFinite(duration) && duration > 0 ? duration : 0;
    const safeCur = Number.isFinite(currentTime) && currentTime > 0 ? Math.min(currentTime, safeDur || currentTime) : 0;
    const ratio = !isLive && safeDur > 0 ? Math.max(0, Math.min(1, safeCur / safeDur)) : 0;

    progressTrack.setAttribute('data-disabled', isLive || !currentTrack || safeDur <= 0 ? 'true' : 'false');
    progressTrack.setAttribute('aria-valuemax', String(Math.round(safeDur)));
    progressTrack.setAttribute('aria-valuenow', String(Math.round(safeCur)));
    progressFill.style.width = isLive ? '100%' : `${(ratio * 100).toFixed(2)}%`;

    elapsedEl.textContent = isLive ? 'LIVE' : formatDuration(safeCur);
    rightMetaEl.textContent = isLive
      ? isPopupFallback
        ? 'Pop-out'
        : 'Stream'
      : isPopupFallback && !currentTrack
        ? 'Pop-out'
        : formatDuration(safeDur);
  };

  const handleKeydown = (e: KeyboardEvent) => {
    if (e.code === 'Space') {
      e.preventDefault();
      usePlayerStore.getState().togglePlay();
    } else if (e.code === 'ArrowLeft') {
      const s = usePlayerStore.getState();
      if (!s.radioStation && s.duration > 0) {
        e.preventDefault();
        s.seek(Math.max(0, s.currentTime - 5));
      }
    } else if (e.code === 'ArrowRight') {
      const s = usePlayerStore.getState();
      if (!s.radioStation && s.duration > 0) {
        e.preventDefault();
        s.seek(Math.min(s.duration, s.currentTime + 5));
      }
    }
  };

  const unsubscribePlayer = usePlayerStore.subscribe(renderPlayer);
  const unsubscribeSettings = useSettingsStore.subscribe(() => applyThemeTokens(doc));
  targetWin.addEventListener('keydown', handleKeydown);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    unsubscribePlayer();
    unsubscribeSettings();
    targetWin.removeEventListener('keydown', handleKeydown);
    targetWin.removeEventListener('pagehide', cleanup);
    window.removeEventListener('pagehide', handleOpenerUnload);
    if (activeWindow === targetWin) {
      activeWindow = null;
      cleanupActive = null;
    }
    notifyStateListeners();
  };

  const handleOpenerUnload = () => {
    if (!targetWin.closed) {
      targetWin.close();
    }
    cleanup();
  };

  targetWin.addEventListener('pagehide', cleanup);
  window.addEventListener('pagehide', handleOpenerUnload);
  cleanupActive = cleanup;

  renderPlayer();
  notifyStateListeners();
}

export function isMiniPlayerSupported(): boolean {
  return getDocPip() !== null;
}

export function isMiniPlayerOpen(): boolean {
  return activeWindow !== null && !activeWindow.closed;
}

export function subscribeMiniPlayerState(listener: (open: boolean) => void): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

export function closeMiniPlayer(): void {
  const win = activeWindow;
  cleanupActive?.();
  if (win && !win.closed) {
    win.close();
  }
  activeWindow = null;
  notifyStateListeners();
}

export async function openMiniPlayer(): Promise<MiniPlayerOpenResult> {
  if (typeof window === 'undefined') {
    return 'unsupported';
  }

  if (isMiniPlayerOpen()) {
    activeWindow?.focus();
    return 'opened';
  }

  const docPip = getDocPip();
  if (docPip) {
    try {
      const pipWindow = await docPip.requestWindow({
        width: 380,
        height: 156,
      });
      mountMiniPlayer(pipWindow, false);
      return 'opened';
    } catch {
      // Fall through to popup fallback when PiP request fails or is rejected.
    }
  }

  try {
    const popup = window.open(
      '',
      'nr-mini-player',
      'popup=yes,width=380,height=156,resizable=yes',
    );
    if (popup && popup.document) {
      mountMiniPlayer(popup, true);
      toast.info('Opened pop-out mini-player (Document PiP unavailable in this browser/origin)');
      return 'fallback';
    }
  } catch {
    // Popup blocked or disallowed.
  }

  toast.info(
    'Always-on-top Mini-Player requires Document Picture-in-Picture (Chrome/Edge on HTTPS or localhost).',
  );
  return 'unsupported';
}

export async function toggleMiniPlayer(): Promise<MiniPlayerOpenResult> {
  if (isMiniPlayerOpen()) {
    closeMiniPlayer();
    return 'closed';
  }
  return openMiniPlayer();
}
