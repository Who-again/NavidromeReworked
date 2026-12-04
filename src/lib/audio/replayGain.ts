import type { ReplayGainInfo } from '@/lib/subsonic/types';

export type ReplayGainMode = 'off' | 'track' | 'album';

export function computeReplayGainLinear(
  rg: ReplayGainInfo | undefined,
  mode: ReplayGainMode,
  preAmpDb = 0,
): number {
  if (mode === 'off') return 1;

  const safePreAmp = Number.isFinite(preAmpDb) ? preAmpDb : 0;
  if (!rg) {
    return Math.pow(10, safePreAmp / 20);
  }

  const gainDb =
    mode === 'album'
      ? (rg.albumGain ?? rg.trackGain ?? rg.baseGain ?? rg.fallbackGain)
      : (rg.trackGain ?? rg.albumGain ?? rg.baseGain ?? rg.fallbackGain);

  if (gainDb === undefined || !Number.isFinite(gainDb)) {
    return Math.pow(10, safePreAmp / 20);
  }

  const peak =
    mode === 'album'
      ? (rg.albumPeak ?? rg.trackPeak ?? 1)
      : (rg.trackPeak ?? rg.albumPeak ?? 1);

  const linear = Math.pow(10, (gainDb + safePreAmp) / 20);
  if (peak > 0 && Number.isFinite(peak)) {
    return Math.min(linear, 1 / peak);
  }
  return linear;
}
