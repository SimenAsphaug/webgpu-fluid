// Tunable parameters, presets, palettes, and URL-hash state.

export interface Params {
  preset: string;
  palette: string;
  viscosity: number;   // 0..1 (mapped to dynamic viscosity)
  stiffness: number;   // 0..1 (mapped to equation-of-state stiffness)
  gravity: number;     // 0..2 x normal gravity
  angle: number;       // gravity direction, degrees (0 = down)
  slosh: number;       // gravity swing amplitude, degrees
  bloom: number;       // 0..1.5
  count: number;       // particle target, 0 = auto
  view: 'fluid' | 'particles';
  tilt: boolean;       // device orientation drives gravity
}

// Palettes: 5 stops of [hex, position]. Index = slow -> fast.
export const PALETTES: Record<string, [string, number][]> = {
  Ocean: [['#0b3a6f', 0], ['#1673c9', 0.2], ['#2fb4e8', 0.45], ['#8ef0f5', 0.75], ['#ffffff', 1.1]],
  Amber: [['#5a2a05', 0], ['#b8650e', 0.25], ['#eda82a', 0.5], ['#ffd56b', 0.8], ['#fff6d8', 1.2]],
  Ink: [['#1b0f4a', 0], ['#4b23b8', 0.2], ['#9b3fe0', 0.45], ['#f06bc5', 0.75], ['#ffd1ea', 1.1]],
  Aurora: [['#06364a', 0], ['#0d8a7a', 0.25], ['#3be08f', 0.5], ['#b4ff6e', 0.8], ['#f4fff0', 1.2]],
  Magma: [['#2a0606', 0], ['#8c1410', 0.2], ['#e84a14', 0.45], ['#ffab2e', 0.75], ['#fff3c0', 1.1]],
  Electric: [['#0a1450', 0], ['#2741e6', 0.22], ['#5aa0ff', 0.48], ['#c7e4ff', 0.78], ['#ffffff', 1.0]],
};

const base: Omit<Params, 'preset'> = {
  palette: 'Ocean', viscosity: 0.1, stiffness: 0.5, gravity: 1, angle: 0, slosh: 0,
  bloom: 0.6, count: 0, view: 'fluid', tilt: false,
};

/** The six presets. Keys 1–6 select them in this order. */
export const PRESETS: Record<string, Partial<Params>> = {
  Tide: {},
  Honey: { palette: 'Amber', viscosity: 0.85, stiffness: 0.35, bloom: 0.45 },
  Ink: { palette: 'Ink', viscosity: 0.02, stiffness: 0.6, gravity: 0.25, bloom: 0.9 },
  'Zero-G': { palette: 'Aurora', viscosity: 0.05, gravity: 0, bloom: 0.8 },
  Storm: { palette: 'Electric', viscosity: 0.0, stiffness: 0.8, gravity: 1.4, slosh: 28, bloom: 1.0 },
  Lava: { palette: 'Magma', viscosity: 0.6, stiffness: 0.45, gravity: 0.8, bloom: 1.2 },
};
export const PRESET_NAMES = Object.keys(PRESETS);

export function presetParams(name: string, keep?: Params): Params {
  // Count, view mode and tilt are user/device choices, so they survive preset changes.
  const keepers = keep ? { count: keep.count, view: keep.view, tilt: keep.tilt } : {};
  return { ...base, ...PRESETS[name], ...keepers, preset: name };
}

/** Palette as a flat array of 5 x (r, g, b, stop) for the shader. */
export function paletteData(name: string): number[] {
  return (PALETTES[name] ?? PALETTES.Ocean).flatMap(([hex, stop]) => {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, stop];
  });
}

// ---- URL hash: "#Honey&viscosity=0.7&palette=Ink" (only values that differ from the preset)

const KEYS = Object.keys(base) as (keyof typeof base)[];

export function encodeHash(p: Params): string {
  const ref = presetParams(p.preset);
  const parts = [encodeURIComponent(p.preset)];
  for (const k of KEYS) {
    if (k === 'tilt' || p[k] === ref[k]) continue;
    const v = p[k];
    parts.push(`${k}=${typeof v === 'number' ? +v.toFixed(3) : encodeURIComponent(String(v))}`);
  }
  return '#' + parts.join('&');
}

export function decodeHash(hash: string): Params {
  const [name, ...rest] = hash.replace(/^#/, '').split('&');
  const preset = PRESET_NAMES.find((n) => n.toLowerCase() === decodeURIComponent(name ?? '').toLowerCase()) ?? 'Tide';
  const p = presetParams(preset) as unknown as Record<string, unknown>;
  for (const kv of rest) {
    const [k, raw = ''] = kv.split('=');
    const v = decodeURIComponent(raw);
    if (!(KEYS as string[]).includes(k) || k === 'tilt') continue;
    if (typeof p[k] === 'number' && Number.isFinite(+v)) p[k] = +v;
    else if (k === 'palette' && v in PALETTES) p[k] = v;
    else if (k === 'view' && (v === 'fluid' || v === 'particles')) p[k] = v;
  }
  return p as unknown as Params;
}
