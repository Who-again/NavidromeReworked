// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { isEditableTarget } from '../src/hooks/useGlobalShortcuts';
import { usePlayerStore } from '../src/stores/playerStore';

describe('playerStore drawer tabs, floating dock state, and shortcut guards', () => {
  it('switches rightPanelTab cleanly without toggling closed on repeated/tab clicks', () => {
    usePlayerStore.setState({ rightPanelTab: 'queue' });

    usePlayerStore.getState().setRightPanelTab('lyrics');
    expect(usePlayerStore.getState().rightPanelTab).toBe('lyrics');

    usePlayerStore.getState().setRightPanelTab('lyrics');
    expect(usePlayerStore.getState().rightPanelTab).toBe('lyrics');

    usePlayerStore.getState().setRightPanelTab('details');
    expect(usePlayerStore.getState().rightPanelTab).toBe('details');

    usePlayerStore.getState().setRightPanelTab(null);
    expect(usePlayerStore.getState().rightPanelTab).toBeNull();
  });

  it('toggles rightPanelTab via toggleRightPanelTab', () => {
    usePlayerStore.setState({ rightPanelTab: 'queue' });

    usePlayerStore.getState().toggleRightPanelTab('lyrics');
    expect(usePlayerStore.getState().rightPanelTab).toBe('lyrics');

    usePlayerStore.getState().toggleRightPanelTab('lyrics');
    expect(usePlayerStore.getState().rightPanelTab).toBeNull();
  });

  it('toggles playerPinned and increments playerPeekNonce', () => {
    usePlayerStore.setState({ playerPinned: false, playerPeekNonce: 0 });

    usePlayerStore.getState().togglePlayerPinned();
    expect(usePlayerStore.getState().playerPinned).toBe(true);

    usePlayerStore.getState().bumpPlayerPeek();
    expect(usePlayerStore.getState().playerPeekNonce).toBe(1);
  });

  it('ignores shortcuts inside editable inputs and dialogs', () => {
    expect(isEditableTarget(null)).toBe(false);

    const div = document.createElement('div');
    expect(isEditableTarget(div)).toBe(false);

    const input = document.createElement('input');
    expect(isEditableTarget(input)).toBe(true);

    const textarea = document.createElement('textarea');
    expect(isEditableTarget(textarea)).toBe(true);

    const select = document.createElement('select');
    expect(isEditableTarget(select)).toBe(true);

    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    expect(isEditableTarget(editable)).toBe(true);

    const slider = document.createElement('div');
    slider.setAttribute('role', 'slider');
    expect(isEditableTarget(slider)).toBe(true);
  });

  it('patches starred and userRating across currentTrack, queue, and originalQueue', () => {
    const trackA = { id: 'song-1', title: 'Track A', userRating: 0 };
    const trackB = { id: 'song-2', title: 'Track B', userRating: 2 };
    usePlayerStore.setState({
      currentTrack: trackA,
      queue: [trackA, trackB],
      originalQueue: [trackA, trackB],
    });

    usePlayerStore.getState().patchTrackMetadata('song-1', { userRating: 5, starred: '2026-11-28T00:00:00Z' });

    const state = usePlayerStore.getState();
    expect(state.currentTrack?.userRating).toBe(5);
    expect(state.currentTrack?.starred).toBe('2026-11-28T00:00:00Z');
    expect(state.queue[0]?.userRating).toBe(5);
    expect(state.originalQueue[0]?.starred).toBe('2026-11-28T00:00:00Z');
    expect(state.queue[1]?.userRating).toBe(2);
  });
});
