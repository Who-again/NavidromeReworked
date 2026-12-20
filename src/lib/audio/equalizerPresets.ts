export const EQ_BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;

export interface EqPreset {
  id: string;
  name: string;
  category: 'genre' | 'autoeq' | 'custom';
  bands: number[];
  preAmp: number;
  description?: string;
}

export const BUILT_IN_EQ_PRESETS: EqPreset[] = [
  // Genre presets (8)
  {
    id: 'flat',
    name: 'Flat',
    category: 'genre',
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    preAmp: 0,
    description: 'Neutral uncolored frequency response.',
  },
  {
    id: 'bass-boost',
    name: 'Bass Boost',
    category: 'genre',
    bands: [6, 5, 3.5, 1.5, 0, 0, 0, 0, 0, 0],
    preAmp: -4,
    description: 'Extra sub-bass and punchy low end.',
  },
  {
    id: 'treble-boost',
    name: 'Treble Boost',
    category: 'genre',
    bands: [0, 0, 0, 0, 0, 1, 2.5, 4, 5, 5.5],
    preAmp: -3.5,
    description: 'Brighter air, sparkle, and high-frequency detail.',
  },
  {
    id: 'vocal',
    name: 'Vocal',
    category: 'genre',
    bands: [-2, -1.5, -1, 0.5, 2.5, 4, 3.5, 1.5, 0, -1],
    preAmp: -2.5,
    description: 'Brings voices forward while gently trimming rumble.',
  },
  {
    id: 'rock',
    name: 'Rock',
    category: 'genre',
    bands: [4, 3, 1.5, -0.5, -1.5, -0.5, 1.5, 3, 3.5, 3.5],
    preAmp: -3,
    description: 'Classic V-shaped lift for drums and electric guitars.',
  },
  {
    id: 'electronic',
    name: 'Electronic',
    category: 'genre',
    bands: [5, 4.5, 2, -0.5, -1.5, 0.5, 1.5, 3, 4, 4.5],
    preAmp: -3.5,
    description: 'Deep sub-bass foundation with crisp synth highs.',
  },
  {
    id: 'jazz',
    name: 'Jazz',
    category: 'genre',
    bands: [2.5, 2, 1, 1.5, -1, -1, 0, 1.5, 2.5, 3],
    preAmp: -2,
    description: 'Warm upright bass and silky cymbal shimmer.',
  },
  {
    id: 'loudness',
    name: 'Loudness',
    category: 'genre',
    bands: [5, 4, 1.5, -1, -1.5, -0.5, 0.5, 2, 4, 4.5],
    preAmp: -3.5,
    description: 'Equal-loudness contour tailored for low-volume listening.',
  },

  // Curated AutoEQ headphone profiles (12)
  {
    id: 'autoeq-xm4',
    name: 'Sony WH-1000XM4',
    category: 'autoeq',
    bands: [-2, -3.5, -4, -2, 0.5, 1.5, 2.5, 3, 1.5, 0],
    preAmp: -3,
    description: 'Tightens mid-bass bloom and opens upper mids.',
  },
  {
    id: 'autoeq-xm5',
    name: 'Sony WH-1000XM5',
    category: 'autoeq',
    bands: [-1.5, -2.5, -3, -1, 0, 1, 2.5, 2.5, 1.5, 0.5],
    preAmp: -2.5,
    description: 'Cleans low-mid warmth and clarifies vocal presence.',
  },
  {
    id: 'autoeq-airpods-pro-2',
    name: 'Apple AirPods Pro 2',
    category: 'autoeq',
    bands: [1, 0.5, -1, -0.5, 0.5, 1, 1.5, 1, 1.5, 0.5],
    preAmp: -1.5,
    description: 'Refined sub-bass polish and balanced upper mids.',
  },
  {
    id: 'autoeq-hd600',
    name: 'Sennheiser HD 600',
    category: 'autoeq',
    bands: [4.5, 3, 0.5, -0.5, -0.5, -0.5, -1, -1.5, 0.5, 1.5],
    preAmp: -4.5,
    description: 'Compensates open-back sub-bass roll-off gently.',
  },
  {
    id: 'autoeq-hd650',
    name: 'Sennheiser HD 650',
    category: 'autoeq',
    bands: [4.5, 3, 0, -1, -0.5, 0, 1, 2, 2.5, 2],
    preAmp: -4.5,
    description: 'Extends sub-bass and lifts upper-treble clarity.',
  },
  {
    id: 'autoeq-m50x',
    name: 'Audio-Technica ATH-M50x',
    category: 'autoeq',
    bands: [1, -1, -3, -1.5, 1, 1.5, 1, -2.5, -2, 0.5],
    preAmp: -1.5,
    description: 'Tames mid-bass hump and bright upper-treble glare.',
  },
  {
    id: 'autoeq-dt770',
    name: 'Beyerdynamic DT 770 Pro',
    category: 'autoeq',
    bands: [1.5, 0, -1.5, 1, 1, 0.5, 2, -2, -4, -1],
    preAmp: -2,
    description: 'Fills low-mids and softens the 8 kHz treble peak.',
  },
  {
    id: 'autoeq-dt990',
    name: 'Beyerdynamic DT 990 Pro',
    category: 'autoeq',
    bands: [4, 2, -2, -1, 0, 0.5, 1.5, -2, -5.5, -2.5],
    preAmp: -4,
    description: 'Adds sub-bass extension and curbs sibilance.',
  },
  {
    id: 'autoeq-blessing2',
    name: 'Moondrop Blessing 2',
    category: 'autoeq',
    bands: [3, 2.5, 1, -0.5, 0, -0.5, -1, -1.5, -1, 0],
    preAmp: -3,
    description: 'Adds a gentle bass shelf while smoothing 4-8 kHz.',
  },
  {
    id: 'autoeq-chu2',
    name: 'Moondrop Chu II',
    category: 'autoeq',
    bands: [-0.5, -1.5, -1.5, 0, 0.5, 0.5, 1, -1, -1.5, 0],
    preAmp: -1,
    description: 'Lightly trims bass warmth and sharp treble edges.',
  },
  {
    id: 'autoeq-qc45',
    name: 'Bose QuietComfort 45',
    category: 'autoeq',
    bands: [0.5, -1, -2, -1, 0, 0.5, 1.5, -2, -3, 0],
    preAmp: -1.5,
    description: 'Balances warm low-mids and softens upper treble.',
  },
  {
    id: 'autoeq-portapro',
    name: 'Koss Porta Pro',
    category: 'autoeq',
    bands: [1.5, -2, -4, -2, 0.5, 1.5, 2.5, 3, 2.5, 1.5],
    preAmp: -3,
    description: 'Reduces mid-bass boom and restores treble openness.',
  },
];

export function formatEqFrequency(hz: number): string {
  if (!Number.isFinite(hz) || hz <= 0) return '0';
  if (hz >= 1000) {
    const khz = hz / 1000;
    return `${Number.isInteger(khz) ? khz : khz.toFixed(1).replace(/\.0$/, '')}k`;
  }
  return `${Math.round(hz)}`;
}
