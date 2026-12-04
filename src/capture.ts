// PNG snapshots and WebM recording of the canvas.

function download(blob: Blob, name: string): void {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Call right after submitting a frame. A WebGPU canvas is only readable until the task ends. */
export function capturePng(canvas: HTMLCanvasElement, name: string): void {
  canvas.toBlob((b) => b && download(b, name), 'image/png');
}

export class Recorder {
  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private timer = 0;
  constructor(private canvas: HTMLCanvasElement, private maxSeconds = 15) {}

  get active(): boolean { return this.rec?.state === 'recording'; }

  toggle(name: string): void {
    if (this.active) { this.stop(); return; }
    const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4']
      .find((t) => MediaRecorder.isTypeSupported(t));
    if (!type) return;
    this.chunks = [];
    this.rec = new MediaRecorder(this.canvas.captureStream(60), { mimeType: type, videoBitsPerSecond: 12_000_000 });
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.rec.onstop = () => download(new Blob(this.chunks, { type }), type.includes('mp4') ? name.replace('.webm', '.mp4') : name);
    this.rec.start(250);
    this.timer = window.setTimeout(() => this.stop(), this.maxSeconds * 1000);  // keep clips short
  }

  stop(): void {
    clearTimeout(this.timer);
    if (this.active) this.rec!.stop();
  }
}
