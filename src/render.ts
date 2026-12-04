// Render passes:
//   1. splat        particles -> half-res rgba16float (density, momentum, curl), additive
//   2. blur H, V    half-res Gaussian: the particle blobs merge into one smooth field
//   3. bloom        quarter-res glow from fast, dense fluid, then blurred H + V
//   4. composite    surface threshold, normals, refraction, specular, bloom, tonemap -> canvas
//   (raw mode)      background only from the composite pass, then a point per particle on top

import common from './shaders/common.wgsl?raw';
import particlesCode from './shaders/particles.wgsl?raw';
import blurCode from './shaders/blur.wgsl?raw';
import compositeCode from './shaders/composite.wgsl?raw';

const HDR: GPUTextureFormat = 'rgba16float';

export interface ViewUniforms {
  gridToNdc: [number, number]; gridBias: [number, number]; splatRadius: number; pointRadius: number; interiorDensity: number;
  speedScale: number; time: number; bloom: number; raw: boolean; refraction: number;
  palette: number[];  // 5 x (r, g, b, stop)
  particleCount: number;
}

interface Target { tex: GPUTexture; view: GPUTextureView }

export class Renderer {
  private viewBuf: GPUBuffer;
  private blurBufs: GPUBuffer[] = [];
  private sampler: GPUSampler;
  private pipes!: Record<'splat' | 'points' | 'blur' | 'bloom' | 'composite', GPURenderPipeline>;
  private targets: Record<'fluidA' | 'fluidB' | 'bloomA' | 'bloomB', Target> | null = null;
  private groups: Record<string, GPUBindGroup> = {};
  private u = new ArrayBuffer(144);
  private count = 0;
  private raw = false;
  width = 0;
  height = 0;

  private constructor(private device: GPUDevice, private format: GPUTextureFormat, private particles: GPUBuffer) {
    this.viewBuf = device.createBuffer({ size: this.u.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    for (let i = 0; i < 4; i++) {
      this.blurBufs.push(device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    }
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  }

  static async create(device: GPUDevice, format: GPUTextureFormat, particles: GPUBuffer): Promise<Renderer> {
    const r = new Renderer(device, format, particles);
    const mod = (code: string, label: string) => device.createShaderModule({ code: common + code, label });
    const pm = mod(particlesCode, 'particles');
    const bm = mod(blurCode, 'blur');
    const cm = mod(compositeCode, 'composite');
    const add: GPUBlendState = {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    };
    const pipe = (module: GPUShaderModule, vs: string, fs: string, fmt: GPUTextureFormat, blend?: GPUBlendState, strip = false) =>
      device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module, entryPoint: vs },
        fragment: { module, entryPoint: fs, targets: [{ format: fmt, blend }] },
        primitive: { topology: strip ? 'triangle-strip' : 'triangle-list' },
      });
    const [splat, points, blur, bloom, composite] = await Promise.all([
      pipe(pm, 'vsSplat', 'fsSplat', HDR, add, true),
      pipe(pm, 'vsPoints', 'fsPoints', format, undefined, true),
      pipe(bm, 'vsFullscreen', 'fsBlur', HDR),
      pipe(cm, 'vsFullscreen', 'fsBloom', HDR),
      pipe(cm, 'vsFullscreen', 'fsComposite', format),
    ]);
    r.pipes = { splat, points, blur, bloom, composite };
    return r;
  }

  /** (Re)creates the offscreen targets for a canvas of w x h device pixels. */
  resize(w: number, h: number): void {
    if (w === this.width && h === this.height && this.targets) return;
    this.width = w; this.height = h;
    if (this.targets) Object.values(this.targets).forEach((t) => t.tex.destroy());
    const make = (div: number): Target => {
      const tex = this.device.createTexture({
        size: [Math.max(1, Math.ceil(w / div)), Math.max(1, Math.ceil(h / div))],
        format: HDR,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      return { tex, view: tex.createView() };
    };
    const t = (this.targets = { fluidA: make(2), fluidB: make(2), bloomA: make(4), bloomB: make(4) });
    const d = this.device;
    const bg = (pipe: GPURenderPipeline, entries: [number, GPUBindingResource][]) =>
      d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: entries.map(([binding, resource]) => ({ binding, resource })) });
    const v: [number, GPUBindingResource] = [0, { buffer: this.viewBuf }];
    const s: [number, GPUBindingResource] = [3, this.sampler];
    const blur = (i: number, src: Target) => bg(this.pipes.blur, [[1, { buffer: this.blurBufs[i] }], [2, src.view], s]);
    this.groups = {
      splat: bg(this.pipes.splat, [v, [1, { buffer: this.particles }]]),
      points: bg(this.pipes.points, [v, [1, { buffer: this.particles }]]),
      blurH: blur(0, t.fluidA), blurV: blur(1, t.fluidB),
      bloom: bg(this.pipes.bloom, [v, [2, t.fluidA.view], s]),
      bloomH: blur(2, t.bloomA), bloomV: blur(3, t.bloomB),
      composite: bg(this.pipes.composite, [v, [2, t.fluidA.view], s, [4, t.bloomA.view]]),
    };
    // Blur step sizes in uv: ~1.3 half-res texels for the fluid, wider for the bloom.
    const steps = [[1 / t.fluidA.tex.width, 0], [0, 1 / t.fluidA.tex.height], [2 / t.bloomA.tex.width, 0], [0, 2 / t.bloomA.tex.height]];
    steps.forEach((st, i) => d.queue.writeBuffer(this.blurBufs[i], 0, new Float32Array([st[0] * 1.6, st[1] * 1.6, 0, 0])));
  }

  setUniforms(p: ViewUniforms): void {
    const f = new Float32Array(this.u);
    f.set(p.gridToNdc, 0); f.set(p.gridBias, 2);
    f[4] = this.width; f[5] = this.height;
    f[6] = p.splatRadius; f[7] = p.pointRadius; f[8] = p.interiorDensity; f[9] = p.speedScale;
    f[10] = p.time; f[11] = p.bloom; new Uint32Array(this.u)[12] = p.raw ? 1 : 0; f[13] = p.refraction;
    f.set(p.palette.slice(0, 20), 16);
    this.count = p.particleCount;
    this.raw = p.raw;
    this.device.queue.writeBuffer(this.viewBuf, 0, this.u);
  }

  draw(encoder: GPUCommandEncoder, out: GPUTextureView, timer?: (begin: boolean, end: boolean) => GPURenderPassTimestampWrites): void {
    const t = this.targets!;
    const g = this.groups;
    let first = true;
    const pass = (view: GPUTextureView, last: boolean, fn: (p: GPURenderPassEncoder) => void) => {
      const p = encoder.beginRenderPass({
        colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
        timestampWrites: timer && (first || last) ? timer(first, last) : undefined,
      });
      first = false;
      fn(p);
      p.end();
    };
    const fullscreen = (pipe: GPURenderPipeline, group: GPUBindGroup) => (p: GPURenderPassEncoder) => {
      p.setPipeline(pipe); p.setBindGroup(0, group); p.draw(3);
    };
    if (!this.raw) {
      pass(t.fluidA.view, false, (p) => {
        p.setPipeline(this.pipes.splat); p.setBindGroup(0, g.splat); p.draw(4, this.count);
      });
      pass(t.fluidB.view, false, fullscreen(this.pipes.blur, g.blurH));
      pass(t.fluidA.view, false, fullscreen(this.pipes.blur, g.blurV));
      pass(t.bloomA.view, false, fullscreen(this.pipes.bloom, g.bloom));
      pass(t.bloomB.view, false, fullscreen(this.pipes.blur, g.bloomH));
      pass(t.bloomA.view, false, fullscreen(this.pipes.blur, g.bloomV));
    }
    pass(out, true, (p) => {
      fullscreen(this.pipes.composite, g.composite)(p);
      if (this.raw) {
        p.setPipeline(this.pipes.points); p.setBindGroup(0, g.points); p.draw(4, this.count);
      }
    });
  }
}
