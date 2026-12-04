// Particle drawing: each particle is an instanced quad read straight from the sim buffer.
//  - fsSplat:  soft kernel written additively into a half-res float target
//              (r = density, gb = velocity * density, a = vorticity * density)
//  - fsPoints: raw debug view, a small round dot coloured by speed

struct Particle { pos: vec2f, vel: vec2f, C: mat2x2f }
@group(0) @binding(1) var<storage, read> particles: array<Particle>;

struct QuadOut {
  @builtin(position) pos: vec4f,
  @location(0) offset: vec2f,
  @location(1) @interpolate(flat) vel: vec2f,
  @location(2) @interpolate(flat) curl: f32,
}

fn quad(vi: u32, ii: u32, radius: f32) -> QuadOut {
  let corner = vec2f(f32(vi & 1u), f32((vi >> 1u) & 1u)) * 2.0 - 1.0;  // triangle strip
  let p = particles[ii];
  let clip = (p.pos + corner * radius) * view.gridToNdc + view.gridBias;
  return QuadOut(vec4f(clip, 0.0, 1.0), corner, p.vel, p.C[0].y - p.C[1].x);
}

@vertex fn vsSplat(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> QuadOut {
  return quad(vi, ii, view.splatRadius);
}
@vertex fn vsPoints(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> QuadOut {
  return quad(vi, ii, view.pointRadius);
}

@fragment fn fsSplat(in: QuadOut) -> @location(0) vec4f {
  let r2 = dot(in.offset, in.offset);
  if (r2 > 1.0) { discard; }
  let k = (1.0 - r2) * (1.0 - r2);  // smooth, compact kernel
  return vec4f(1.0, in.vel, in.curl) * k;
}

@fragment fn fsPoints(in: QuadOut) -> @location(0) vec4f {
  let r2 = dot(in.offset, in.offset);
  if (r2 > 1.0) { discard; }
  let c = palette(length(in.vel) * view.speedScale);
  return vec4f(c * (1.0 - r2 * 0.6), 1.0);
}
