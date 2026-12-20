// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/audio/playerEngine', () => ({
  STREAM_QUALITY_PRESETS: [
    { id: 'raw', label: 'Original (Lossless / Raw)', shortLabel: 'RAW' },
    { id: 'opus-192', label: 'Opus 192 kbps', shortLabel: '192k' },
    { id: 'mp3-320', label: 'MP3 320 kbps', shortLabel: '320k' },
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
    getTimeDomainData: vi.fn(() => false),
  },
}));

import {
  BUILT_IN_EQ_PRESETS,
  EQ_BANDS,
  formatEqFrequency,
} from '@/lib/audio/equalizerPresets';
import { ADMIN_TABS } from '@/lib/modules/adminTabs';
import { settingsModule } from '@/lib/modules/registry';
import type { SubsonicSong } from '@/lib/subsonic/types';
import { usePlayerStore } from '@/stores/playerStore';
import {
  DEFAULT_SHORTCUTS,
  useSettingsStore,
} from '@/stores/settingsStore';

function makeSong(id: string, overrides: Partial<SubsonicSong> = {}): SubsonicSong {
  return {
    id,
    title: `Track ${id}`,
    artist: 'Artist A',
    album: 'Album A',
    duration: 240,
    ...overrides,
  };
}

describe('New features regression suite', () => {
  beforeEach(() => {
    localStorage.clear();
    useSettingsStore.setState({ savedPresets: [], customEqPresets: [] });
    useSettingsStore.getState().resetAllSettings();
    usePlayerStore.getState().clearQueue();
    usePlayerStore.getState().clearLocalHistory();
    usePlayerStore.getState().resetPlaybackSettings();
    usePlayerStore.getState().clearAbLoop();
    usePlayerStore.getState().cancelSleepTimer();
  });

  describe('BUILT_IN_EQ_PRESETS', () => {
    it('contains 8 genre presets and 12 AutoEQ presets with 10 valid bands each', () => {
      expect(EQ_BANDS).toHaveLength(10);
      expect(BUILT_IN_EQ_PRESETS).toHaveLength(20);

      const genrePresets = BUILT_IN_EQ_PRESETS.filter((p) => p.category === 'genre');
      const autoEqPresets = BUILT_IN_EQ_PRESETS.filter((p) => p.category === 'autoeq');
      expect(genrePresets).toHaveLength(8);
      expect(autoEqPresets).toHaveLength(12);

      const ids = new Set(BUILT_IN_EQ_PRESETS.map((p) => p.id));
      expect(ids.size).toBe(BUILT_IN_EQ_PRESETS.length);

      for (const preset of BUILT_IN_EQ_PRESETS) {
        expect(preset.name.trim().length).toBeGreaterThan(0);
        expect(preset.bands).toHaveLength(10);
        expect(Number.isFinite(preset.preAmp)).toBe(true);
        expect(preset.preAmp).toBeGreaterThanOrEqual(-12);
        expect(preset.preAmp).toBeLessThanOrEqual(12);
        for (const db of preset.bands) {
          expect(Number.isFinite(db)).toBe(true);
          expect(db).toBeGreaterThanOrEqual(-12);
          expect(db).toBeLessThanOrEqual(12);
        }
      }

      expect(formatEqFrequency(32)).toBe('32');
      expect(formatEqFrequency(1000)).toBe('1k');
      expect(formatEqFrequency(16000)).toBe('16k');
    });
  });

  describe('useSettingsStore new preferences', () => {
    it('initializes all new preference fields with expected defaults', () => {
      const state = useSettingsStore.getState();
      expect(state.adaptiveThemeEnabled).toBe(false);
      expect(state.visualizerStyle).toBe('bars');
      expect(state.fullscreenMode).toBe('classic');
      expect(state.lyricsFontSize).toBe('md');
      expect(state.waveformScrubberEnabled).toBe(true);
      expect(state.tableDensity).toBe('comfortable');
      expect(state.visibleSongColumns).toEqual(['album', 'format', 'rating']);
      expect(state.albumsViewMode).toBe('grid');
      expect(state.artistsViewMode).toBe('grid');
      expect(state.homeShelves.map((s) => s.id)).toEqual([
        'recent',
        'newest',
        'forgotten',
        'pinnedPlaylists',
        'quickStats',
        'random',
      ]);
      expect(state.homeShelves.every((s) => s.enabled)).toBe(true);
      expect(state.sidebarNavOrder).toEqual([]);
      expect(state.hiddenSidebarItems).toEqual([]);
      expect(state.customShortcuts).toEqual(DEFAULT_SHORTCUTS);
      expect(state.eqEnabled).toBe(false);
      expect(state.eqPresetId).toBe('flat');
      expect(state.eqBands).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      expect(state.eqPreAmp).toBe(0);
      expect(state.customEqPresets).toEqual([]);
      expect(state.offlineCacheBudgetMb).toBe(500);
    });

    it('clamps EQ values and supports saving, applying, and deleting custom EQ presets', () => {
      const store = useSettingsStore.getState();
      store.setEqEnabled(true);
      store.setEqBand(0, 99);
      store.setEqBand(9, -99);
      store.setEqBand(1, Number.NaN);
      store.setEqPreAmp(-20);

      let state = useSettingsStore.getState();
      expect(state.eqEnabled).toBe(true);
      expect(state.eqPresetId).toBe('custom');
      expect(state.eqBands[0]).toBe(12);
      expect(state.eqBands[1]).toBe(0);
      expect(state.eqBands[9]).toBe(-12);
      expect(state.eqPreAmp).toBe(-12);

      expect(store.saveCustomEqPreset('   ')).toBeNull();
      const created = store.saveCustomEqPreset('Late Night');
      expect(created).not.toBeNull();
      expect(created?.name).toBe('Late Night');
      expect(created?.bands[0]).toBe(12);
      expect(created?.bands[9]).toBe(-12);
      expect(created?.preAmp).toBe(-12);

      state = useSettingsStore.getState();
      expect(state.eqPresetId).toBe(created!.id);
      expect(state.customEqPresets).toHaveLength(1);

      store.applyEqPreset('bass-boost');
      expect(useSettingsStore.getState().eqPresetId).toBe('bass-boost');
      expect(useSettingsStore.getState().eqBands[0]).toBe(6);

      store.applyEqPreset(created!.id);
      expect(useSettingsStore.getState().eqPresetId).toBe(created!.id);
      expect(useSettingsStore.getState().eqBands[9]).toBe(-12);

      store.deleteCustomEqPreset(created!.id);
      state = useSettingsStore.getState();
      expect(state.customEqPresets).toEqual([]);
      expect(state.eqPresetId).toBe('custom');
    });

    it('rebinds custom shortcuts, ignores invalid values, and resets to defaults', () => {
      const store = useSettingsStore.getState();
      store.setShortcut('playPause', 'k');
      store.setShortcut('toggleMute', 'Shift+m');
      store.setShortcut('nextTrack', '   ');
      store.setShortcut('prevTrack', 'x'.repeat(41));

      const updated = useSettingsStore.getState().customShortcuts;
      expect(updated.playPause).toBe('k');
      expect(updated.toggleMute).toBe('Shift+m');
      expect(updated.nextTrack).toBe(DEFAULT_SHORTCUTS.nextTrack);
      expect(updated.prevTrack).toBe(DEFAULT_SHORTCUTS.prevTrack);

      store.resetShortcuts();
      expect(useSettingsStore.getState().customShortcuts).toEqual(DEFAULT_SHORTCUTS);
    });

    it('reorders and toggles Home shelves safely', () => {
      const store = useSettingsStore.getState();
      const initialIds = useSettingsStore.getState().homeShelves.map((s) => s.id);

      store.moveHomeShelf(0, 2);
      expect(useSettingsStore.getState().homeShelves.map((s) => s.id)).toEqual([
        initialIds[1],
        initialIds[2],
        initialIds[0],
        initialIds[3],
        initialIds[4],
        initialIds[5],
      ]);

      // Out-of-bounds moves are no-ops
      const beforeInvalid = useSettingsStore.getState().homeShelves;
      store.moveHomeShelf(-1, 2);
      store.moveHomeShelf(0, 99);
      expect(useSettingsStore.getState().homeShelves).toEqual(beforeInvalid);

      store.toggleHomeShelf('forgotten');
      expect(
        useSettingsStore.getState().homeShelves.find((s) => s.id === 'forgotten')?.enabled,
      ).toBe(false);
      store.toggleHomeShelf('forgotten');
      expect(
        useSettingsStore.getState().homeShelves.find((s) => s.id === 'forgotten')?.enabled,
      ).toBe(true);
    });

    it('roundtrips all new settings fields through JSON export/import and rejects bad input', () => {
      const store = useSettingsStore.getState();
      store.setBaseColor('#0b1020');
      store.setAccentColor('#22d3ee');
      store.setAdaptiveThemeEnabled(true);
      store.setVisualizerStyle('mirror');
      store.setFullscreenMode('karaoke');
      store.setLyricsFontSize('xl');
      store.setWaveformScrubberEnabled(false);
      store.setTableDensity('compact');
      store.setVisibleSongColumns(['album', 'bpm', 'year', 'playCount']);
      store.setAlbumsViewMode('list');
      store.setArtistsViewMode('list');
      store.moveHomeShelf(0, 3);
      store.toggleHomeShelf('random');
      store.setSidebarNavOrder(['home', 'stats', 'albums']);
      store.setHiddenSidebarItems(['radio', 'shares']);
      store.setShortcut('toggleQueue', 'Alt+q');
      store.setEqEnabled(true);
      store.setEqBands([3, 2, 1, 0, -1, -2, -1, 0, 1, 2]);
      store.setEqPreAmp(-2.5);
      const customEq = store.saveCustomEqPreset('Studio');
      store.setOfflineCacheBudgetMb(1024);

      const exported = useSettingsStore.getState().exportSettings();
      const rawJson = JSON.stringify(exported);

      // Reset everything before importing
      useSettingsStore.setState({ customEqPresets: [] });
      useSettingsStore.getState().resetAllSettings();
      expect(useSettingsStore.getState().adaptiveThemeEnabled).toBe(false);
      expect(useSettingsStore.getState().customEqPresets).toEqual([]);

      expect(useSettingsStore.getState().importSettings('{bad json').ok).toBe(false);
      expect(
        useSettingsStore.getState().importSettings(
          JSON.stringify({ app: 'OtherApp', baseColor: '#000000', accentColor: '#ffffff' }),
        ).ok,
      ).toBe(false);

      const res = useSettingsStore.getState().importSettings(rawJson);
      expect(res).toEqual({ ok: true });

      const restored = useSettingsStore.getState();
      expect(restored.appearance.baseColor).toBe('#0b1020');
      expect(restored.appearance.accentColor).toBe('#22d3ee');
      expect(restored.adaptiveThemeEnabled).toBe(true);
      expect(restored.visualizerStyle).toBe('mirror');
      expect(restored.fullscreenMode).toBe('karaoke');
      expect(restored.lyricsFontSize).toBe('xl');
      expect(restored.waveformScrubberEnabled).toBe(false);
      expect(restored.tableDensity).toBe('compact');
      expect(restored.visibleSongColumns).toEqual(['album', 'bpm', 'year', 'playCount']);
      expect(restored.albumsViewMode).toBe('list');
      expect(restored.artistsViewMode).toBe('list');
      expect(restored.homeShelves).toEqual(exported.homeShelves);
      expect(restored.sidebarNavOrder).toEqual(['home', 'stats', 'albums']);
      expect(restored.hiddenSidebarItems).toEqual(['radio', 'shares']);
      expect(restored.customShortcuts.toggleQueue).toBe('Alt+q');
      expect(restored.eqEnabled).toBe(true);
      expect(restored.eqPresetId).toBe(customEq!.id);
      expect(restored.eqBands).toEqual([3, 2, 1, 0, -1, -2, -1, 0, 1, 2]);
      expect(restored.eqPreAmp).toBe(-2.5);
      expect(restored.customEqPresets).toHaveLength(1);
      expect(restored.customEqPresets[0].name).toBe('Studio');
      expect(restored.offlineCacheBudgetMb).toBe(1024);
    });
  });

  describe('usePlayerStore new playback features', () => {
    it('clamps crossfadeSeconds to [0, 12] and playbackRate to [0.5, 2.0]', () => {
      const store = usePlayerStore.getState();

      store.setCrossfadeSeconds(-5);
      expect(usePlayerStore.getState().crossfadeSeconds).toBe(0);
      store.setCrossfadeSeconds(30);
      expect(usePlayerStore.getState().crossfadeSeconds).toBe(12);
      store.setCrossfadeSeconds(Number.NaN);
      expect(usePlayerStore.getState().crossfadeSeconds).toBe(0);
      store.setCrossfadeSeconds(6.5);
      expect(usePlayerStore.getState().crossfadeSeconds).toBe(6.5);

      store.setPlaybackRate(0.1);
      expect(usePlayerStore.getState().playbackRate).toBe(0.5);
      store.setPlaybackRate(5);
      expect(usePlayerStore.getState().playbackRate).toBe(2.0);
      store.setPlaybackRate(Number.POSITIVE_INFINITY);
      expect(usePlayerStore.getState().playbackRate).toBe(1);
      store.setPlaybackRate(1.25);
      expect(usePlayerStore.getState().playbackRate).toBe(1.25);
    });

    it('manages A-B loop bounds and clears the loop on track change', () => {
      const s1 = makeSong('1', { duration: 200 });
      const s2 = makeSong('2', { duration: 180 });
      const store = usePlayerStore.getState();

      store.playTracks([s1, s2], 0);
      store.setAbLoopA(30);
      store.setAbLoopB(90);
      expect(usePlayerStore.getState().abLoop).toEqual({ a: 30, b: 90 });

      // B <= A is ignored
      store.setAbLoopB(20);
      expect(usePlayerStore.getState().abLoop).toEqual({ a: 30, b: 90 });

      // Moving A >= B clears B
      store.setAbLoopA(100);
      expect(usePlayerStore.getState().abLoop).toEqual({ a: 100, b: null });

      store.setAbLoopB(150);
      store.next();
      expect(usePlayerStore.getState().currentTrack?.id).toBe('2');
      expect(usePlayerStore.getState().abLoop).toEqual({ a: null, b: null });

      store.setAbLoopA(10);
      store.setAbLoopB(40);
      store.previous();
      expect(usePlayerStore.getState().currentTrack?.id).toBe('1');
      expect(usePlayerStore.getState().abLoop).toEqual({ a: null, b: null });

      store.setAbLoopA(15);
      store.setAbLoopB(45);
      store.jumpToQueueIndex(1);
      expect(usePlayerStore.getState().abLoop).toEqual({ a: null, b: null });

      store.setAbLoopA(5);
      store.setAbLoopB(25);
      store.playTrack(makeSong('3'));
      expect(usePlayerStore.getState().abLoop).toEqual({ a: null, b: null });
    });

    it('sets and cancels sleep timer modes cleanly', () => {
      const store = usePlayerStore.getState();
      const before = Date.now();
      store.setSleepTimer('duration', 15);
      const timer = usePlayerStore.getState().sleepTimer;
      expect(timer.mode).toBe('duration');
      expect(timer.endsAt).not.toBeNull();
      expect(timer.endsAt!).toBeGreaterThanOrEqual(before + 15 * 60_000 - 100);
      expect(timer.endsAt!).toBeLessThanOrEqual(Date.now() + 15 * 60_000 + 100);

      store.setSleepTimer('endOfTrack');
      expect(usePlayerStore.getState().sleepTimer).toEqual({
        mode: 'endOfTrack',
        endsAt: null,
      });

      store.setSleepTimer('endOfAlbum');
      expect(usePlayerStore.getState().sleepTimer).toEqual({
        mode: 'endOfAlbum',
        endsAt: null,
      });

      store.setSleepTimer('duration', 0);
      expect(usePlayerStore.getState().sleepTimer).toEqual({ mode: 'off', endsAt: null });

      store.setSleepTimer('duration', 10);
      store.cancelSleepTimer();
      expect(usePlayerStore.getState().sleepTimer).toEqual({ mode: 'off', endsAt: null });
    });

    it('caps localHistory at 100 entries with newest track first', () => {
      const store = usePlayerStore.getState();
      for (let i = 1; i <= 115; i++) {
        store.playTrack(makeSong(`t${i}`));
      }

      const history = usePlayerStore.getState().localHistory;
      expect(history).toHaveLength(100);
      expect(history[0].song.id).toBe('t115');
      expect(history[99].song.id).toBe('t16');

      store.clearLocalHistory();
      expect(usePlayerStore.getState().localHistory).toEqual([]);
    });
  });

  describe('Module & tab registrations', () => {
    it('includes maintenance tab in ADMIN_TABS guarded by requiresAdmin and requiresNativeApi', () => {
      const maintenance = ADMIN_TABS.find((t) => t.id === 'maintenance');
      expect(maintenance).toBeDefined();
      expect(maintenance?.requiresAdmin).toBe(true);
      expect(maintenance?.requiresNativeApi).toBe(true);
    });

    it('includes shortcuts section in settingsModule.settingsSections with reset hook', () => {
      const shortcuts = settingsModule.settingsSections?.find((s) => s.id === 'shortcuts');
      expect(shortcuts).toBeDefined();
      expect(shortcuts?.shortTitle).toBe('Shortcuts');

      useSettingsStore.getState().setShortcut('playPause', 'k');
      shortcuts?.onReset?.();
      expect(useSettingsStore.getState().customShortcuts.playPause).toBe(
        DEFAULT_SHORTCUTS.playPause,
      );
    });
  });
});
