import { describe, expect, it } from 'vitest';
import { computeReplayGainLinear } from '../src/lib/audio/replayGain';

describe('computeReplayGainLinear', () => {
  it('returns 1 when mode is off or replayGain is absent', () => {
    expect(computeReplayGainLinear({ trackGain: -6, trackPeak: 1 }, 'off')).toBe(1);
    expect(computeReplayGainLinear(undefined, 'track')).toBe(1);
  });

  it('converts negative trackGain dB to linear gain', () => {
    const linear = computeReplayGainLinear({ trackGain: -6.0206, trackPeak: 0.9 }, 'track');
    expect(linear).toBeCloseTo(0.5, 3);
  });

  it('uses albumGain in album mode and clamps to prevent peak clipping', () => {
    const linear = computeReplayGainLinear(
      { trackGain: -2, albumGain: 6, trackPeak: 0.8, albumPeak: 0.8 },
      'album',
    );
    // 6 dB is ~2.0 linear, but peak=0.8 limits max gain to 1/0.8 = 1.25
    expect(linear).toBeCloseTo(1.25, 4);
  });

  it('applies preAmpDb before peak limiting', () => {
    const linear = computeReplayGainLinear({ trackGain: -6, trackPeak: 0.5 }, 'track', 3);
    expect(linear).toBeCloseTo(Math.pow(10, -3 / 20), 4);
  });
});
