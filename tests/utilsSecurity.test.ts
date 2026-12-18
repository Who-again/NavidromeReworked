// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/lib/audio/playerEngine', () => ({
  STREAM_QUALITY_PRESETS: [
    { id: 'raw', label: 'Original (Lossless / Raw)', shortLabel: 'RAW' },
    { id: 'opus-192', label: 'Opus 192 kbps', shortLabel: '192k' },
  ],
  playerEngine: {
    playSong: vi.fn(),
    playRadio: vi.fn(),
    togglePlay: vi.fn(),
    pause: vi.fn(),
    stop: vi.fn(),
    seek: vi.fn(),
    setVolume: vi.fn(),
    setStreamQuality: vi.fn(),
    setReplayGain: vi.fn(),
    bindCallbacks: vi.fn(),
    getFrequencyData: vi.fn(() => false),
  },
}));

const mockGetSimilarSongs2 = vi.fn();
const mockArtistData = {
  value: null as {
    id: string;
    name: string;
    starred?: string;
    album?: Array<{ id: string; name: string }>;
  } | null,
};
const mockArtistInfoData = {
  value: null as {
    biography?: string;
    largeImageUrl?: string;
    similarArtist?: Array<{ id: string; name: string }>;
  } | null,
};
const mockTopSongsData = {
  value: [] as Array<{ id: string; title: string; artist?: string; album?: string; duration?: number }>,
};
const mockRadioStations = {
  value: [] as Array<{ id: string; name: string; streamUrl: string; homePageUrl?: string }>,
};
const mockCreateRadioMutateAsync = vi.fn();
const mockRemoveRadioMutate = vi.fn();
const mockRemoveRadioPending = { value: false };
const mockCreateShareMutateAsync = vi.fn();
const mockAdminInvitesData = {
  value: [] as Array<{
    id: string;
    code: string;
    label: string | null;
    createdBy: string;
    createdByUsername: string | null;
    maxUses: number | null;
    useCount: number;
    expiresAt: string | null;
    createdAt: string;
  }>,
};
const mockSharesData = {
  value: [] as Array<{
    id: string;
    url: string;
    description?: string;
    created: string;
    expires?: string;
    visitCount: number;
  }>,
};

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to: _to, params: _params, ...rest }: Record<string, unknown>) =>
    React.createElement('a', rest, children as React.ReactNode),
  useParams: () => ({ artistId: 'artist-1' }),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('@/stores/authStore', () => ({
  registerSessionResetListener: () => () => {},
  useAuthStore: (selector: (s: { getClient: () => { getSimilarSongs2: typeof mockGetSimilarSongs2 } }) => unknown) =>
    selector({
      getClient: () => ({
        getSimilarSongs2: mockGetSimilarSongs2,
      }),
    }),
}));

vi.mock('@/lib/api/queries', () => ({
  useCurrentUserQuery: () => ({
    data: { user: { id: 'u-admin', username: 'admin', isAdmin: true }, isNativeApi: true },
    isPending: false,
  }),
  usePluginsQuery: () => ({ data: [], isPending: false }),
  useAdminSettingsQuery: () => ({ data: { allowPublicSignup: false }, isPending: false }),
  useUpdateAdminSettingsMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useAdminInvitesQuery: () => ({ data: mockAdminInvitesData.value, isPending: false }),
  useCreateAdminInviteMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteAdminInviteMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/lib/subsonic/queries', () => ({
  useArtistQuery: () => ({ data: mockArtistData.value, isLoading: false }),
  useArtistInfoQuery: () => ({ data: mockArtistInfoData.value }),
  useTopSongsQuery: () => ({ data: mockTopSongsData.value }),
  useToggleStarMutation: () => ({ mutate: vi.fn() }),
  useRadioStationsQuery: () => ({ data: mockRadioStations.value, isLoading: false }),
  useRadioMutations: () => ({
    create: { mutateAsync: mockCreateRadioMutateAsync, isPending: false },
    update: { mutateAsync: vi.fn(), isPending: false },
    remove: { mutate: mockRemoveRadioMutate, isPending: mockRemoveRadioPending.value },
  }),
  useShareMutations: () => ({
    create: { mutateAsync: mockCreateShareMutateAsync, isPending: false },
    remove: { mutate: vi.fn(), isPending: false },
  }),
  useSharesQuery: () => ({ data: mockSharesData.value, isLoading: false }),
}));

vi.mock('@/components/shared/AlbumCard', () => ({
  AlbumCard: ({ album }: { album: { id: string; name: string } }) =>
    React.createElement('div', { 'data-testid': `album-${album.id}` }, album.name),
}));

vi.mock('@/components/shared/VirtualizedSongTable', () => ({
  VirtualizedSongTable: () => React.createElement('div', { 'data-testid': 'song-table' }),
}));

import { toast } from 'sonner';
import { playerEngine } from '@/lib/audio/playerEngine';
import { copyTextToClipboard, safeExternalUrl, stripHtmlToText } from '@/lib/utils';
import { usePlayerStore } from '@/stores/playerStore';
import { ArtistDetailView } from '@/routes/ArtistDetailView';
import { RadioView } from '@/routes/RadioView';
import { CreateShareDialog } from '@/components/shared/CreateShareDialog';
import { SharesView } from '@/routes/SharesView';
import { AdminRegistrationTab } from '@/components/settings/admin/AdminRegistrationTab';
import { AppearanceSettingsSection } from '@/components/settings/AppearanceSettingsSection';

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

describe('Task 16: Security utilities, clipboard fallback, and view hardening', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    setupDomPolyfills();
    vi.clearAllMocks();
    mockArtistData.value = { id: 'artist-1', name: 'Daft Punk', album: [] };
    mockArtistInfoData.value = null;
    mockTopSongsData.value = [];
    mockRadioStations.value = [];
    mockRemoveRadioPending.value = false;
    mockSharesData.value = [];
    mockAdminInvitesData.value = [];
    usePlayerStore.setState({
      queue: [],
      originalQueue: [],
      currentIndex: -1,
      currentTrack: null,
      radioStation: null,
      isPlaying: false,
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  describe('stripHtmlToText', () => {
    it('strips scripts, styles, anchors, and arbitrary tags without touching DOM innerHTML', () => {
      const innerHtmlSetterSpy = vi.spyOn(Element.prototype, 'innerHTML', 'set');
      const createElementSpy = vi.spyOn(document, 'createElement');

      const raw =
        'Daft Punk were a French duo.<script>window.__xss = true; alert(1);</script><style>.x{color:red}</style>' +
        ' <img src=x onerror=alert(1)><b>Electronic</b> &amp; <i>House</i> &quot;icons&quot;&#39;s &apos;97 &lt;test&gt;&nbsp;&#65;&#x42;&#99999999;' +
        ' <a href="https://www.last.fm/music/Daft+Punk">Read more on Last.fm</a>.';

      const result = stripHtmlToText(raw);

      expect(innerHtmlSetterSpy).not.toHaveBeenCalled();
      expect(createElementSpy).not.toHaveBeenCalled();
      expect(result).not.toContain('alert(1)');
      expect(result).not.toContain('window.__xss');
      expect(result).not.toContain('.x{color:red}');
      expect(result).not.toContain('Read more on Last.fm');
      expect(result).not.toContain('<img');
      expect(result).toContain('Daft Punk were a French duo.');
      expect(result).toContain('Electronic & House "icons"\'s \'97 <test>');
      expect(result).toContain('AB');
    });

    it('neutralizes nested, obfuscated, and incomplete tag payloads and rejects UTF-16 surrogate entities', () => {
      const p1 = stripHtmlToText('<scr<script>ipt>alert(1)</script>');
      expect(p1).not.toContain('alert(1)');
      expect(p1).not.toContain('<');
      expect(p1).not.toContain('>');

      const p2 = stripHtmlToText('<scr<script></script>ipt>alert(1)</scr</script>ipt>');
      expect(p2).not.toContain('alert(1)');
      expect(p2).not.toContain('<');
      expect(p2).not.toContain('>');

      const p3 = stripHtmlToText('<<img src=x>script>alert(1)</script>');
      expect(p3).not.toContain('alert(1)');
      expect(p3).not.toContain('<');
      expect(p3).not.toContain('>');

      const p4 = stripHtmlToText('<script>alert(1)</script >');
      expect(p4).not.toContain('alert(1)');
      expect(p4).not.toContain('<');
      expect(p4).not.toContain('>');

      const p5 = stripHtmlToText('hello <div');
      expect(p5).toBe('hello');
      expect(p5).not.toContain('<');

      const surrogates = stripHtmlToText('safe &#55296; &#xDFFF; text');
      expect(surrogates).toBe('safe text');
    });
  });

  describe('safeExternalUrl', () => {
    it('accepts http and https URLs and rejects dangerous or invalid schemes', () => {
      expect(safeExternalUrl('https://somafm.com/groovesalad')).toBe('https://somafm.com/groovesalad');
      expect(safeExternalUrl('  http://radio.example.org:8000/stream  ')).toBe('http://radio.example.org:8000/stream');
      expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
      expect(safeExternalUrl('JAVASCRIPT:alert(1)')).toBeNull();
      expect(safeExternalUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
      expect(safeExternalUrl('vbscript:msgbox(1)')).toBeNull();
      expect(safeExternalUrl('file:///etc/passwd')).toBeNull();
      expect(safeExternalUrl('/relative/path')).toBeNull();
      expect(safeExternalUrl('')).toBeNull();
      expect(safeExternalUrl('   ')).toBeNull();
      expect(safeExternalUrl(null)).toBeNull();
      expect(safeExternalUrl(undefined)).toBeNull();
      expect(safeExternalUrl('not a url')).toBeNull();
    });
  });

  describe('copyTextToClipboard', () => {
    it('uses navigator.clipboard.writeText when available and succeeds', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText },
      });

      const ok = await copyTextToClipboard('https://music.local/share/1');
      expect(ok).toBe(true);
      expect(writeText).toHaveBeenCalledWith('https://music.local/share/1');
    });

    it('falls back to execCommand("copy") when navigator.clipboard is unavailable or rejects and cleans up textarea', async () => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: undefined,
      });

      const execCommandMock = vi.fn().mockReturnValue(true);
      Object.defineProperty(document, 'execCommand', {
        configurable: true,
        writable: true,
        value: execCommandMock,
      });

      const initialTextareas = document.body.querySelectorAll('textarea').length;
      const okWhenMissing = await copyTextToClipboard('http://192.168.1.50:4533/share/abc');
      expect(okWhenMissing).toBe(true);
      expect(execCommandMock).toHaveBeenCalledWith('copy');
      expect(document.body.querySelectorAll('textarea').length).toBe(initialTextareas);

      // Also test rejection from navigator.clipboard.writeText (e.g. non-HTTPS origin)
      const writeTextReject = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: writeTextReject },
      });
      execCommandMock.mockClear();

      const okWhenRejected = await copyTextToClipboard('http://192.168.1.50:4533/share/def');
      expect(okWhenRejected).toBe(true);
      expect(writeTextReject).toHaveBeenCalledTimes(1);
      expect(execCommandMock).toHaveBeenCalledWith('copy');
      expect(document.body.querySelectorAll('textarea').length).toBe(initialTextareas);

      // Returns false when execCommand returns false
      execCommandMock.mockReturnValue(false);
      const failed = await copyTextToClipboard('http://192.168.1.50:4533/share/fail');
      expect(failed).toBe(false);
      expect(document.body.querySelectorAll('textarea').length).toBe(initialTextareas);
    });
  });

  describe('ArtistDetailView', () => {
    it('renders sanitized plain-text biography without HTML injection', () => {
      mockArtistInfoData.value = {
        biography:
          'Pioneering <b>electronic</b> duo.<script>window.__injectedBio=true</script>' +
          '<img src=x onerror="window.__imgXss=true">' +
          '<a href="https://last.fm">Read more on Last.fm</a>',
      };

      act(() => {
        root.render(React.createElement(ArtistDetailView));
      });

      expect((window as unknown as { __injectedBio?: boolean }).__injectedBio).toBeUndefined();
      expect((window as unknown as { __imgXss?: boolean }).__imgXss).toBeUndefined();
      expect(container.querySelector('script')).toBeNull();
      expect(container.querySelector('img')).toBeNull();
      expect(container.querySelector('b')).toBeNull();
      expect(container.textContent).toContain('Pioneering electronic duo.');
      expect(container.textContent).not.toContain('Read more on Last.fm');
    });

    it('deduplicates Artist Radio tracks by id and handles errors without unhandled rejection', async () => {
      const s1 = { id: 's1', title: 'One More Time' };
      const s2 = { id: 's2', title: 'Aerodynamic' };
      const s3 = { id: 's3', title: 'Digital Love' };
      mockTopSongsData.value = [s1, s2];
      mockGetSimilarSongs2.mockResolvedValueOnce([s2, s3, s1]);

      act(() => {
        root.render(React.createElement(ArtistDetailView));
      });

      const radioBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Artist Radio'),
      ) as HTMLButtonElement;
      expect(radioBtn).toBeTruthy();

      await act(async () => {
        radioBtn.click();
        await Promise.resolve();
      });

      expect(usePlayerStore.getState().queue.map((t) => t.id)).toEqual(['s1', 's2', 's3']);

      // Loading state disables Artist Radio button while request is pending
      let resolvePending!: (val: Array<{ id: string; title: string }>) => void;
      mockGetSimilarSongs2.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePending = resolve;
          }),
      );
      act(() => {
        radioBtn.click();
      });
      expect(radioBtn.disabled).toBe(true);
      await act(async () => {
        resolvePending([s3]);
        await Promise.resolve();
      });
      expect(radioBtn.disabled).toBe(false);

      // Error handling: rejects cleanly with toast.error
      mockGetSimilarSongs2.mockRejectedValueOnce(new Error('Similar songs unavailable'));
      await act(async () => {
        radioBtn.click();
        await Promise.resolve();
      });

      expect(toast.error).toHaveBeenCalledWith('Similar songs unavailable');
    });
  });

  describe('RadioView', () => {
    it('omits unsafe javascript: links, keeps valid https links with noopener noreferrer, toggles active station play/pause, and sets aria-labels', async () => {
      const station1 = {
        id: 'rad-1',
        name: 'Unsafe Station',
        streamUrl: 'https://stream.example.com/1',
        homePageUrl: 'javascript:alert(1)',
      };
      const station2 = {
        id: 'rad-2',
        name: 'SomaFM',
        streamUrl: 'https://stream.example.com/2',
        homePageUrl: 'https://somafm.com/',
      };
      mockRadioStations.value = [station1, station2];

      act(() => {
        root.render(React.createElement(RadioView));
      });

      const links = Array.from(container.querySelectorAll('a'));
      expect(links.some((a) => a.getAttribute('href')?.startsWith('javascript:'))).toBe(false);
      const validLink = links.find((a) => a.getAttribute('href') === 'https://somafm.com/');
      expect(validLink).toBeTruthy();
      expect(validLink?.getAttribute('rel')).toContain('noopener');
      expect(validLink?.getAttribute('rel')).toContain('noreferrer');

      const playUnsafeBtn = container.querySelector('button[aria-label="Play Unsafe Station"]') as HTMLButtonElement;
      const deleteUnsafeBtn = container.querySelector('button[aria-label="Delete Unsafe Station"]') as HTMLButtonElement;
      const playSomaBtn = container.querySelector('button[aria-label="Play SomaFM"]') as HTMLButtonElement;
      expect(playUnsafeBtn).toBeTruthy();
      expect(deleteUnsafeBtn).toBeTruthy();
      expect(playSomaBtn).toBeTruthy();

      // Click SomaFM to start playing it
      act(() => {
        playSomaBtn.click();
      });
      expect(usePlayerStore.getState().radioStation?.id).toBe('rad-2');
      expect(playerEngine.playRadio).toHaveBeenCalledTimes(1);

      // Simulate playerEngine reporting active playback
      act(() => {
        usePlayerStore.setState({ isPlaying: true });
      });

      // Button label should now be Pause SomaFM; clicking it toggles pause instead of restarting
      const pauseSomaBtn = container.querySelector('button[aria-label="Pause SomaFM"]') as HTMLButtonElement;
      expect(pauseSomaBtn).toBeTruthy();
      act(() => {
        pauseSomaBtn.click();
      });
      expect(playerEngine.togglePlay).toHaveBeenCalledTimes(1);
      expect(playerEngine.playRadio).toHaveBeenCalledTimes(1);
    });

    it('disables delete while remove is pending and catches add station errors cleanly', async () => {
      mockRadioStations.value = [
        { id: 'rad-1', name: 'Station One', streamUrl: 'https://stream.example.com/1' },
      ];
      mockRemoveRadioPending.value = true;
      mockCreateRadioMutateAsync.mockRejectedValueOnce(new Error('Station creation failed'));

      act(() => {
        root.render(React.createElement(RadioView));
      });

      const deleteBtn = container.querySelector('button[aria-label="Delete Station One"]') as HTMLButtonElement;
      expect(deleteBtn.disabled).toBe(true);

      const addBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Add Station'),
      ) as HTMLButtonElement;
      await act(async () => {
        addBtn.click();
        await Promise.resolve();
      });

      const nameInput = document.body.querySelector('#radio-name') as HTMLInputElement;
      const urlInput = document.body.querySelector('#radio-url') as HTMLInputElement;
      await act(async () => {
        setInputValue(nameInput, 'Test Station');
        setInputValue(urlInput, 'https://stream.example.com/test');
      });

      const form = document.body.querySelector('form') as HTMLFormElement;
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(toast.error).toHaveBeenCalledWith('Station creation failed');
    });
  });

  describe('CreateShareDialog & SharesView', () => {
    it('syncs description on reopen, resets createdUrl on Done, and handles clipboard errors cleanly', async () => {
      const onOpenChange = vi.fn();

      act(() => {
        root.render(
          React.createElement(CreateShareDialog, {
            open: true,
            onOpenChange,
            itemIds: ['song-1'],
            defaultDescription: 'First Mix',
          }),
        );
      });

      const input1 = document.body.querySelector('#shareDesc') as HTMLInputElement;
      expect(input1.value).toBe('First Mix');

      mockCreateShareMutateAsync.mockResolvedValueOnce({ id: 'sh-1', url: 'http://192.168.1.50/share/1' });

      const form = document.body.querySelector('form') as HTMLFormElement;
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });

      const createdInput = document.body.querySelector('input[readonly]') as HTMLInputElement;
      expect(createdInput?.value).toBe('http://192.168.1.50/share/1');

      // Simulate clipboard failure in both navigator.clipboard and execCommand
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      Object.defineProperty(document, 'execCommand', {
        configurable: true,
        writable: true,
        value: vi.fn().mockReturnValue(false),
      });

      const copyBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Copy'),
      ) as HTMLButtonElement;
      await act(async () => {
        copyBtn.click();
        await Promise.resolve();
      });

      expect(toast.error).toHaveBeenCalledWith('Failed to copy share URL');
      expect(copyBtn.textContent).not.toContain('Copied');

      // Clicking "Done" calls onOpenChange(false) AND resets createdUrl even if parent keeps open/reopens later
      const doneBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Done'),
      ) as HTMLButtonElement;
      act(() => {
        doneBtn.click();
      });
      expect(onOpenChange).toHaveBeenCalledWith(false);
      // Even before parent updates open=false, Done resets createdUrl back to form view
      expect(document.body.querySelector('input[readonly]')).toBeNull();

      // Re-render closed then reopened with new defaultDescription
      await act(async () => {
        root.render(
          React.createElement(CreateShareDialog, {
            open: false,
            onOpenChange,
            itemIds: ['song-2'],
            defaultDescription: 'Second Mix',
          }),
        );
        await Promise.resolve();
      });
      await act(async () => {
        root.render(
          React.createElement(CreateShareDialog, {
            open: true,
            onOpenChange,
            itemIds: ['song-2'],
            defaultDescription: 'Second Mix',
          }),
        );
        await Promise.resolve();
      });

      expect(document.body.querySelector('input[readonly]')).toBeNull();
      const input2 = document.body.querySelector('#shareDesc') as HTMLInputElement;
      expect(input2.value).toBe('Second Mix');
      await act(async () => {
        setInputValue(input2, 'Edited Mix');
      });
      expect(input2.value).toBe('Edited Mix');

      // Error handling on create.mutateAsync rejection
      mockCreateShareMutateAsync.mockRejectedValueOnce(new Error('Share quota exceeded'));
      const form2 = document.body.querySelector('form') as HTMLFormElement;
      await act(async () => {
        form2.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(toast.error).toHaveBeenCalledWith('Share quota exceeded');
    });

    it('SharesView copies via fallback and toasts error if clipboard fails', async () => {
      mockSharesData.value = [
        {
          id: 'sh-2',
          url: 'http://192.168.1.50/share/2',
          description: 'LAN Share',
          created: new Date().toISOString(),
          visitCount: 3,
        },
      ];

      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      const execCommandMock = vi.fn().mockReturnValue(true);
      Object.defineProperty(document, 'execCommand', {
        configurable: true,
        writable: true,
        value: execCommandMock,
      });

      act(() => {
        root.render(React.createElement(SharesView));
      });

      const copyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Copy'),
      ) as HTMLButtonElement;
      await act(async () => {
        copyBtn.click();
        await Promise.resolve();
      });

      expect(execCommandMock).toHaveBeenCalledWith('copy');
      expect(toast.success).toHaveBeenCalledWith('Copied share URL');

      execCommandMock.mockReturnValue(false);
      await act(async () => {
        copyBtn.click();
        await Promise.resolve();
      });
      expect(toast.error).toHaveBeenCalledWith('Failed to copy share URL');
    });
  });

  describe('AdminRegistrationTab & AppearanceSettingsSection clipboard fallback', () => {
    it('AdminRegistrationTab copies invite code and link via execCommand("copy") when navigator.clipboard is undefined', async () => {
      mockAdminInvitesData.value = [
        {
          id: 'inv-1',
          code: 'FAMILY-2026',
          label: 'Family',
          createdBy: 'u-admin',
          createdByUsername: 'admin',
          maxUses: 5,
          useCount: 1,
          expiresAt: null,
          createdAt: '2026-01-01T00:00:00Z',
        },
      ];

      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      const execCommandMock = vi.fn().mockReturnValue(true);
      Object.defineProperty(document, 'execCommand', {
        configurable: true,
        writable: true,
        value: execCommandMock,
      });

      act(() => {
        root.render(React.createElement(AdminRegistrationTab));
      });

      const copyCodeBtn = container.querySelector('button[title="Copy invite code"]') as HTMLButtonElement;
      const copyLinkBtn = container.querySelector('button[title="Copy direct invite sign-up URL"]') as HTMLButtonElement;
      expect(copyCodeBtn).toBeTruthy();
      expect(copyLinkBtn).toBeTruthy();

      await act(async () => {
        copyCodeBtn.click();
        await Promise.resolve();
      });
      expect(execCommandMock).toHaveBeenCalledWith('copy');
      expect(toast.success).toHaveBeenCalledWith('Copied FAMILY-2026');

      execCommandMock.mockClear();
      await act(async () => {
        copyLinkBtn.click();
        await Promise.resolve();
      });
      expect(execCommandMock).toHaveBeenCalledWith('copy');
      expect(toast.success).toHaveBeenCalledWith('Copied invite link');

      execCommandMock.mockReturnValue(false);
      vi.mocked(toast.success).mockClear();
      await act(async () => {
        copyCodeBtn.click();
        await Promise.resolve();
      });
      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith('Clipboard copy unavailable');

      await act(async () => {
        copyLinkBtn.click();
        await Promise.resolve();
      });
      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith('Clipboard copy unavailable');
    });

    it('AppearanceSettingsSection copies theme JSON via execCommand("copy") when navigator.clipboard is undefined', async () => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      const execCommandMock = vi.fn().mockReturnValue(true);
      Object.defineProperty(document, 'execCommand', {
        configurable: true,
        writable: true,
        value: execCommandMock,
      });

      act(() => {
        root.render(React.createElement(AppearanceSettingsSection));
      });

      const copyJsonBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Copy JSON'),
      ) as HTMLButtonElement | undefined;
      expect(copyJsonBtn).toBeTruthy();

      await act(async () => {
        copyJsonBtn!.click();
        await Promise.resolve();
      });
      expect(execCommandMock).toHaveBeenCalledWith('copy');
      expect(toast.success).toHaveBeenCalledWith('Theme JSON copied to clipboard');

      execCommandMock.mockReturnValue(false);
      vi.mocked(toast.success).mockClear();
      await act(async () => {
        copyJsonBtn!.click();
        await Promise.resolve();
      });
      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith('Clipboard access denied');
    });
  });
});
