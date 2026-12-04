// GPU MLS-MPM simulation: owns the particle and grid buffers and dispatches the kernels in
// mpm.wgsl. Nothing is read back to the CPU.

import mpmCode from './shaders/mpm.wgsl?raw';

export const PARTICLE_BYTES = 32;           // vec2 pos, vec2 vel, mat2x2 C
export const MAX_PARTICLES = 1 << 18;       // 262k: storage is allocated once at this size
export const MAX_CELLS = 1 << 17;
const WG = 256;

export interface SimUniforms {
  gridW: number; gridH: number; count: number; dt: number;
  gravity: [number, number]; stiffness: number; viscosity: number;
  pointerPos: [number, number]; pointerPrev: [number, number]; pointerVel: [number, number];
  restDensity: number; pointerRadius: number; pointerStrength: number; maxSpeed: number; apicDamp: number;
}

export interface Emitter {
  pos: [number, number]; vel: [number, number]; size: [number, number];
  mode: 0 | 1; count: number;  // mode 0 = resting block, 1 = jet
}

type Kernel = 'clearGrid' | 'p2g1' | 'p2g2' | 'updateGrid' | 'g2p' | 'spawn';

export class Sim {
  readonly particles: GPUBuffer;
  private grid: GPUBuffer;
  private uniforms: GPUBuffer;
  private spawnBuf: GPUBuffer;
  private u = new ArrayBuffer(80);
  private s = new ArrayBuffer(144);
  private pipes = {} as Record<Kernel, GPUComputePipeline>;
  private groups = {} as Record<Kernel, GPUBindGroup>;
  private spawnSeed = 1;
  gridW = 0;
  gridH = 0;
  count = 0;

  private constructor(private device: GPUDevice) {
    const S = GPUBufferUsage.STORAGE;
    this.particles = device.createBuffer({ size: MAX_PARTICLES * PARTICLE_BYTES, usage: S | GPUBufferUsage.VERTEX });
    this.grid = device.createBuffer({ size: MAX_CELLS * 16, usage: S });
    this.uniforms = device.createBuffer({ size: this.u.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.spawnBuf = device.createBuffer({ size: this.s.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** Compiles every kernel up front so the first interaction never waits on a pipeline. */
  static async create(device: GPUDevice): Promise<Sim> {
    const sim = new Sim(device);
    const module = device.createShaderModule({ code: mpmCode, label: 'mpm' });
    const kernels: Kernel[] = ['clearGrid', 'p2g1', 'p2g2', 'updateGrid', 'g2p', 'spawn'];
    const resources: Record<number, GPUBindingResource> = {
      0: { buffer: sim.uniforms }, 1: { buffer: sim.particles }, 2: { buffer: sim.grid },
      3: { buffer: sim.grid }, 4: { buffer: sim.spawnBuf },
    };
    // Bindings each kernel actually uses (auto layouts include only those).
    const used: Record<Kernel, number[]> = {
      clearGrid: [0, 3], p2g1: [0, 1, 2], p2g2: [0, 1, 2], updateGrid: [0, 3], g2p: [0, 1, 3], spawn: [0, 1, 4],
    };
    await Promise.all(kernels.map(async (k) => {
      sim.pipes[k] = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: k } });
      sim.groups[k] = device.createBindGroup({
        layout: sim.pipes[k].getBindGroupLayout(0),
        entries: used[k].map((b) => ({ binding: b, resource: resources[b] })),
      });
    }));
    return sim;
  }

  setUniforms(p: SimUniforms): void {
    this.gridW = p.gridW; this.gridH = p.gridH; this.count = p.count;
    const f = new Float32Array(this.u);
    const i = new Uint32Array(this.u);
    i[0] = p.gridW; i[1] = p.gridH; i[2] = p.count; f[3] = p.dt;
    f.set(p.gravity, 4); f[6] = p.stiffness; f[7] = p.viscosity;
    f.set(p.pointerPos, 8); f.set(p.pointerVel, 10);
    f[12] = p.restDensity; f[13] = p.pointerRadius; f[14] = p.pointerStrength; f[15] = p.maxSpeed;
    f.set(p.pointerPrev, 16); f[18] = p.apicDamp;
    this.device.queue.writeBuffer(this.uniforms, 0, this.u);
  }

  /**
   * Appends particles from up to 4 emitters, starting at index `start`. Returns how many
   * were added. The spawn kernel reads the grid size from this frame's sim uniforms.
   */
  spawn(encoder: GPUCommandEncoder, start: number, spacing: number, emitters: Emitter[]): number {
    const f = new Float32Array(this.s);
    const i = new Uint32Array(this.s);
    let total = 0;
    const list = emitters.slice(0, 4).map((e) => {
      const count = Math.max(0, Math.min(e.count, MAX_PARTICLES - start - total));
      total += count;
      return { ...e, count };
    });
    if (total === 0) return 0;
    i[0] = start; i[1] = this.spawnSeed++; f[2] = spacing; i[3] = list.length;
    list.forEach((e, k) => {
      const o = 4 + k * 8;
      f.set(e.pos, o); f.set(e.vel, o + 2); f.set(e.size, o + 4); i[o + 6] = e.mode; i[o + 7] = e.count;
    });
    this.device.queue.writeBuffer(this.spawnBuf, 0, this.s);
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipes.spawn);
    pass.setBindGroup(0, this.groups.spawn);
    pass.dispatchWorkgroups(Math.ceil(total / WG));
    pass.end();
    return total;
  }

  /** Encodes `substeps` full MPM steps into one compute pass. */
  step(encoder: GPUCommandEncoder, substeps: number, timestampWrites?: GPUComputePassTimestampWrites): void {
    const pass = encoder.beginComputePass({ timestampWrites });
    const cells = Math.ceil((this.gridW * this.gridH) / WG);
    const parts = Math.ceil(this.count / WG);
    if (parts > 0) {
      for (let s = 0; s < substeps; s++) {
        for (const [k, n] of [['clearGrid', cells], ['p2g1', parts], ['p2g2', parts], ['updateGrid', cells], ['g2p', parts]] as const) {
          pass.setPipeline(this.pipes[k]);
          pass.setBindGroup(0, this.groups[k]);
          pass.dispatchWorkgroups(n);
        }
      }
    }
    pass.end();
  }
}
