// Pointer/touch dragging and device tilt. Positions are in CSS pixels, y down.

export class Pointer {
  x = 0;
  y = 0;
  down = false;
  moved = false;  // true after the first real interaction (used to hide the hint)
  private listeners: ((p: Pointer) => void)[] = [];

  constructor(el: HTMLElement) {
    const set = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      this.x = e.clientX - r.left;
      this.y = e.clientY - r.top;
    };
    el.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary) return;
      el.setPointerCapture(e.pointerId);
      set(e);
      this.down = true;
      this.listeners.forEach((f) => f(this));
    });
    el.addEventListener('pointermove', (e) => {
      if (!e.isPrimary) return;
      set(e);
      if (this.down) this.moved = true;
    });
    const up = (e: PointerEvent) => { if (e.isPrimary) this.down = false; };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  onDown(f: (p: Pointer) => void): void { this.listeners.push(f); }
}

/** Gravity direction from device orientation: [x, y] unit-ish vector in screen space (y up). */
export class Tilt {
  gravity: [number, number] | null = null;
  private handler = (e: DeviceOrientationEvent) => {
    if (e.beta == null || e.gamma == null) return;
    const b = (e.beta * Math.PI) / 180;
    const g = (e.gamma * Math.PI) / 180;
    let x = Math.cos(b) * Math.sin(g);
    let y = -Math.sin(b);
    // Rotate into the current screen orientation.
    const a = ((screen.orientation?.angle ?? 0) * Math.PI) / 180;
    [x, y] = [x * Math.cos(a) + y * Math.sin(a), -x * Math.sin(a) + y * Math.cos(a)];
    this.gravity = [x, y];
  };

  /** Must be called from a user gesture (iOS asks for permission). */
  async enable(): Promise<boolean> {
    const DOE = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
    if (DOE.requestPermission && (await DOE.requestPermission().catch(() => 'denied')) !== 'granted') return false;
    window.addEventListener('deviceorientation', this.handler);
    return true;
  }

  disable(): void {
    window.removeEventListener('deviceorientation', this.handler);
    this.gravity = null;
  }
}
