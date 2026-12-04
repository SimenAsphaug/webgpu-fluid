// Hand-rolled UI: one toggle button, a collapsible glass panel, a first-run hint, and a
// stats overlay (F). Styles are in index.html.

import { encodeHash, PALETTES, PRESET_NAMES, type Params } from './params';

export interface UiHost {
  readonly params: Params;
  setParams(p: Partial<Params>): void;
  setPreset(name: string): void;
  reset(): void;
  togglePause(): void;
  capture(): void;
  record(): void;
  stats(): { fps: number; count: number; target: number; sim?: number; render?: number; grid: string; substeps: number };
  isPaused(): boolean;
  isRecording(): boolean;
}

// Lucide-style 24px stroke icons.
const ICON: Record<string, string> = {
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
  play: '<path d="m6 3 14 9-14 9V3z"/>',
  reset: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
  record: '<circle cx="12" cy="12" r="8"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
};
const icon = (n: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;

type Slider = { key: keyof Params; label: string; min: number; max: number; step: number; fmt: (v: number) => string };
const SLIDERS: Slider[] = [
  { key: 'viscosity', label: 'Viscosity', min: 0, max: 1, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: 'stiffness', label: 'Stiffness', min: 0, max: 1, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: 'gravity', label: 'Gravity', min: 0, max: 2, step: 0.01, fmt: (v) => v.toFixed(2) + '×' },
  { key: 'angle', label: 'Direction', min: -180, max: 180, step: 1, fmt: (v) => v.toFixed(0) + '°' },
  { key: 'slosh', label: 'Slosh', min: 0, max: 45, step: 1, fmt: (v) => v.toFixed(0) + '°' },
  { key: 'bloom', label: 'Glow', min: 0, max: 1.5, step: 0.01, fmt: (v) => v.toFixed(2) },
];
const COUNTS = [0, 25_000, 50_000, 100_000, 150_000, 200_000];

export class Ui {
  private root = document.querySelector<HTMLElement>('#ui')!;
  private panel: HTMLElement;
  private stats: HTMLElement;
  private hint: HTMLElement;
  private statsOn = false;
  private statsAt = 0;

  constructor(private host: UiHost) {
    const h = (tag: string, cls: string, html = '') => Object.assign(document.createElement(tag), { className: cls, innerHTML: html });
    const toggle = h('button', 'toggle glass', icon('sliders'));
    toggle.setAttribute('aria-label', 'Settings');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.onclick = () => this.setOpen(!this.root.classList.contains('open'));

    this.panel = h('section', 'panel glass');
    this.panel.setAttribute('aria-label', 'Fluid settings');
    this.panel.innerHTML = `
      <header><h1>Fluid</h1><button class="icon" data-act="close" aria-label="Close settings">${icon('close')}</button></header>
      <div class="chips" role="group" aria-label="Presets">${PRESET_NAMES.map((n, i) =>
        `<button class="chip" data-preset="${n}" aria-keyshortcuts="${i + 1}">${n}</button>`).join('')}</div>
      ${SLIDERS.map((s) => `<label class="row"><span>${s.label}</span><output data-out="${s.key}"></output>
        <input type="range" data-key="${s.key}" min="${s.min}" max="${s.max}" step="${s.step}"></label>`).join('')}
      <div class="row"><span>Palette</span></div>
      <div class="swatches" role="group" aria-label="Palette">${Object.entries(PALETTES).map(([n, stops]) =>
        `<button class="swatch" data-palette="${n}" aria-label="${n}" title="${n}" style="background:linear-gradient(90deg,${stops.map((s) => s[0]).join(',')})"></button>`).join('')}</div>
      <div class="split">
        <label class="row"><span>View</span><select data-key="view"><option value="fluid">Fluid</option><option value="particles">Particles</option></select></label>
        <label class="row"><span>Particles</span><select data-key="count">${COUNTS.map((c) =>
          `<option value="${c}">${c ? c / 1000 + 'k' : 'Auto'}</option>`).join('')}</select></label>
      </div>
      <label class="row tilt"><span>Tilt to pour</span><input type="checkbox" data-key="tilt"></label>
      <div class="actions">
        <button class="icon" data-act="pause"></button>
        <button class="icon" data-act="reset" aria-label="Reset (R)">${icon('reset')}</button>
        <button class="icon" data-act="capture" aria-label="Save PNG">${icon('camera')}</button>
        <button class="icon" data-act="record"></button>
        <button class="icon" data-act="share" aria-label="Copy link">${icon('link')}</button>
      </div>
      <p class="keys">Space pause · R reset · H hide · F stats · 1–6 presets</p>`;
    if (!('DeviceOrientationEvent' in window) || !matchMedia('(pointer: coarse)').matches) this.panel.querySelector('.tilt')!.remove();

    this.panel.addEventListener('input', (e) => {
      const el = e.target as HTMLInputElement;
      const key = el.dataset.key as keyof Params;
      if (!key) return;
      const v = el.type === 'checkbox' ? el.checked : key === 'view' ? el.value : +el.value;
      host.setParams({ [key]: v } as Partial<Params>);
    });
    this.panel.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b) return;
      const { preset, palette, act } = b.dataset;
      if (preset) host.setPreset(preset);
      if (palette) host.setParams({ palette });
      if (act === 'close') this.setOpen(false);
      if (act === 'pause') host.togglePause();
      if (act === 'reset') host.reset();
      if (act === 'capture') host.capture();
      if (act === 'record') host.record();
      if (act === 'share') this.share(b);
    });

    this.hint = h('div', 'hint', 'Drag to stir');
    this.stats = h('pre', 'stats glass');
    this.stats.setAttribute('aria-live', 'off');
    this.root.append(this.hint, this.stats, this.panel, toggle);
    setTimeout(() => this.dismissHint(), 6000);
    this.sync();
  }

  /** Re-renders control state from the host's params. */
  sync(): void {
    const p = this.host.params;
    for (const el of this.panel.querySelectorAll<HTMLInputElement>('[data-key]')) {
      const v = p[el.dataset.key as keyof Params];
      if (el.type === 'checkbox') el.checked = !!v; else el.value = String(v);
    }
    for (const s of SLIDERS) this.panel.querySelector(`[data-out="${s.key}"]`)!.textContent = s.fmt(p[s.key] as number);
    for (const b of this.panel.querySelectorAll<HTMLElement>('[data-preset]')) b.setAttribute('aria-pressed', String(b.dataset.preset === p.preset));
    for (const b of this.panel.querySelectorAll<HTMLElement>('[data-palette]')) b.setAttribute('aria-pressed', String(b.dataset.palette === p.palette));
    const paused = this.host.isPaused();
    const pause = this.panel.querySelector<HTMLElement>('[data-act="pause"]')!;
    pause.innerHTML = icon(paused ? 'play' : 'pause');
    pause.setAttribute('aria-label', paused ? 'Play (Space)' : 'Pause (Space)');
    const rec = this.panel.querySelector<HTMLElement>('[data-act="record"]')!;
    rec.innerHTML = icon(this.host.isRecording() ? 'stop' : 'record');
    rec.classList.toggle('live', this.host.isRecording());
    rec.setAttribute('aria-label', this.host.isRecording() ? 'Stop recording' : 'Record video');
    if (!('MediaRecorder' in window)) rec.hidden = true;
  }

  /** Called once per frame; updates the stats overlay about 4 times a second. */
  tick(): void {
    if (!this.statsOn || performance.now() - this.statsAt < 250) return;
    this.statsAt = performance.now();
    const s = this.host.stats();
    const ms = (v?: number) => (v === undefined ? 'n/a' : v.toFixed(2) + ' ms');
    this.stats.textContent = `${s.fps.toFixed(0)} fps\n${(s.count / 1000).toFixed(1)}k / ${(s.target / 1000).toFixed(0)}k particles\n` +
      `grid ${s.grid} · ${s.substeps.toFixed(1)} substeps\nsim ${ms(s.sim)}\nrender ${ms(s.render)}`;
  }

  setOpen(open: boolean): void {
    this.root.classList.toggle('open', open);
    this.root.querySelector('.toggle')!.setAttribute('aria-expanded', String(open));
  }
  toggleHidden(): void { this.root.classList.toggle('hidden'); }
  toggleStats(): void { this.statsOn = !this.statsOn; this.root.classList.toggle('show-stats', this.statsOn); this.statsAt = 0; }
  dismissHint(): void { this.hint.classList.add('gone'); }

  private async share(b: HTMLElement): Promise<void> {
    const url = location.href.split('#')[0] + encodeHash(this.host.params);
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title: 'Fluid', url });
      else { await navigator.clipboard.writeText(url); this.flash(b, 'Link copied'); }
    } catch { /* share sheet dismissed */ }
  }

  private flash(el: HTMLElement, text: string): void {
    const t = Object.assign(document.createElement('div'), { className: 'toast', textContent: text });
    t.setAttribute('role', 'status');
    el.closest('.panel')!.append(t);
    setTimeout(() => t.remove(), 1600);
  }
}
