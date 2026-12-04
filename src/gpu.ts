// WebGPU device/context setup and GPU timing via timestamp queries.

export interface Gpu {
  device: GPUDevice;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  timer: GpuTimer | null;
}

export async function initGpu(canvas: HTMLCanvasElement): Promise<Gpu> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter');
  const hasTimer = adapter.features.has('timestamp-query');
  const device = await adapter.requestDevice({ requiredFeatures: hasTimer ? ['timestamp-query'] : [] });
  const context = canvas.getContext('webgpu');
  if (!context) throw new Error('No WebGPU canvas context');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });
  return { device, context, format, timer: hasTimer ? new GpuTimer(device) : null };
}

/**
 * Measures GPU time per frame across named spans (each span is one or more passes).
 * Results come back asynchronously a few frames later. If the readback buffer is still
 * mapped, that frame is skipped, so timing never stalls the frame loop.
 */
export class GpuTimer {
  static readonly spans = ['sim', 'render'] as const;
  readonly ms: Record<string, number> = { sim: 0, render: 0 };
  private querySet: GPUQuerySet;
  private resolve: GPUBuffer;
  private readback: GPUBuffer;
  private busy = false;

  constructor(private device: GPUDevice) {
    const n = GpuTimer.spans.length * 2;
    this.querySet = device.createQuerySet({ type: 'timestamp', count: n });
    this.resolve = device.createBuffer({ size: n * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    this.readback = device.createBuffer({ size: n * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  }

  /** timestampWrites for a pass; `begin`/`end` mark whether the pass opens/closes the span. */
  writes(span: number, begin: boolean, end: boolean): GPUComputePassTimestampWrites {
    const w: GPUComputePassTimestampWrites = { querySet: this.querySet };
    if (begin) w.beginningOfPassWriteIndex = span * 2;
    if (end) w.endOfPassWriteIndex = span * 2 + 1;
    return w;
  }

  /** Call after encoding all passes and before finish(). Returns false if this frame isn't measured. */
  resolveInto(encoder: GPUCommandEncoder): boolean {
    if (this.busy) return false;
    encoder.resolveQuerySet(this.querySet, 0, GpuTimer.spans.length * 2, this.resolve, 0);
    encoder.copyBufferToBuffer(this.resolve, 0, this.readback, 0, this.resolve.size);
    return true;
  }

  /** Call after queue.submit() when resolveInto returned true. */
  collect(): void {
    this.busy = true;
    this.readback.mapAsync(GPUMapMode.READ).then(() => {
      const t = new BigInt64Array(this.readback.getMappedRange());
      GpuTimer.spans.forEach((name, i) => {
        const dt = Number(t[i * 2 + 1] - t[i * 2]) / 1e6;
        if (dt >= 0 && dt < 1000) this.ms[name] += (dt - this.ms[name]) * 0.1;  // EMA
      });
      this.readback.unmap();
      this.busy = false;
    }, () => { /* device lost while mapping */ });
  }
}
