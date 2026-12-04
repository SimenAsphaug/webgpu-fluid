// MLS-MPM fluid solver (2D).
//
// Every substep runs five kernels:
//   clearGrid  -> zero the background grid
//   p2g1       -> particles scatter mass + APIC momentum to the 3x3 cells around them
//   p2g2       -> particles gather their density from that fresh grid mass, turn it into
//                 pressure + viscous stress, and scatter the resulting impulse as momentum
//   updateGrid -> momentum / mass = velocity; add gravity, the pointer, and walls
//   g2p        -> particles gather velocity (and its gradient C) back and move
//
// (Using last substep's density to merge p2g1 + p2g2 saves ~40% of the atomics, but the
//  lag destabilises the stiff equation of state, so the fluid boils. Two passes it is.)
//
// Positions live in grid units (1.0 = one cell). The kernel is the quadratic B-spline,
// so each particle touches 3x3 cells. WGSL has no float atomics, so the scatter passes
// add fixed-point i32 values; updateGrid decodes them and stores f32 in the same memory.
// Going to 3D means vec3 / mat3x3 / 3x3x3 loops; the structure stays the same.

struct Particle { pos: vec2f, vel: vec2f, C: mat2x2f }

struct Sim {
  grid: vec2u,          // grid size in cells
  count: u32,           // active particles
  dt: f32,              // substep length (sim time units)
  gravity: vec2f,
  stiffness: f32,       // equation-of-state stiffness (how hard the fluid resists compression)
  viscosity: f32,       // dynamic viscosity
  pointerPos: vec2f,    // pointer segment this frame (grid units)...
  pointerVel: vec2f,    // ...and its velocity (cells per sim time unit)
  restDensity: f32,     // particles per cell at rest
  pointerRadius: f32,
  pointerStrength: f32, // 0 = not pressed
  maxSpeed: f32,        // CFL clamp: never move more than ~1 cell per substep
  pointerPrev: vec2f,
  apicDamp: f32,        // 0..1: blend APIC towards PIC (extra, stable numerical viscosity)
}

@group(0) @binding(0) var<uniform> sim: Sim;
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;
// Same buffer, two views: 4 x atomic<i32> per cell during scatter, vec4f(vel, mass, _) after.
@group(0) @binding(2) var<storage, read_write> gridA: array<atomic<i32>>;
@group(0) @binding(3) var<storage, read_write> gridF: array<vec4f>;

const FIXED = 1e5;  // fixed-point scale: 1e-5 precision, about 2e4 of headroom per cell

fn enc(x: f32) -> i32 { return i32(round(x * FIXED)); }
fn cellIndex(c: vec2i) -> u32 { return u32(c.y) * sim.grid.x + u32(c.x); }

// Quadratic B-spline weights for the 3 cells around `pos` on one axis each.
fn weights(pos: vec2f) -> array<vec2f, 3> {
  let d = pos - floor(pos) - 0.5;
  return array<vec2f, 3>(0.5 * (0.5 - d) * (0.5 - d), 0.75 - d * d, 0.5 * (0.5 + d) * (0.5 + d));
}

@compute @workgroup_size(256)
fn clearGrid(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < sim.grid.x * sim.grid.y) { gridF[id.x] = vec4f(0.0); }
}

// P2G pass 1: mass and APIC momentum, m * (v + C * dist).
@compute @workgroup_size(256)
fn p2g1(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= sim.count) { return; }
  let p = particles[id.x];
  var w = weights(p.pos);
  let base = vec2i(floor(p.pos)) - 1;
  for (var gx = 0; gx < 3; gx++) {
    for (var gy = 0; gy < 3; gy++) {
      let cell = base + vec2i(gx, gy);
      let weight = w[gx].x * w[gy].y;
      let mom = weight * (p.vel + p.C * (vec2f(cell) + 0.5 - p.pos));  // particle mass = 1
      let i = cellIndex(cell) * 4u;
      atomicAdd(&gridA[i], enc(mom.x));
      atomicAdd(&gridA[i + 1u], enc(mom.y));
      atomicAdd(&gridA[i + 2u], enc(weight));
    }
  }
}

// P2G pass 2: density -> pressure (Tait equation of state) + viscosity -> stress.
// The stress becomes a momentum change on each neighbouring cell (MLS-MPM eq. 16).
@compute @workgroup_size(256)
fn p2g2(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= sim.count) { return; }
  let p = particles[id.x];
  var w = weights(p.pos);
  let base = vec2i(floor(p.pos)) - 1;
  var density = 0.0;
  for (var gx = 0; gx < 3; gx++) {
    for (var gy = 0; gy < 3; gy++) {
      let m = f32(atomicLoad(&gridA[cellIndex(base + vec2i(gx, gy)) * 4u + 2u])) / FIXED;
      density += w[gx].x * w[gy].y * m;
    }
  }
  let volume = 1.0 / max(density, 1e-3);
  // Negative pressure is clamped small: a little cohesion, no tearing into vacuum.
  let pressure = max(-0.1, sim.stiffness * (pow(density / sim.restDensity, 4.0) - 1.0));
  let stress = mat2x2f(-pressure, 0.0, 0.0, -pressure) + sim.viscosity * (p.C + transpose(p.C));
  let term = -volume * 4.0 * sim.dt * stress;
  for (var gx = 0; gx < 3; gx++) {
    for (var gy = 0; gy < 3; gy++) {
      let cell = base + vec2i(gx, gy);
      let mom = (w[gx].x * w[gy].y) * (term * (vec2f(cell) + 0.5 - p.pos));
      let i = cellIndex(cell) * 4u;
      atomicAdd(&gridA[i], enc(mom.x));
      atomicAdd(&gridA[i + 1u], enc(mom.y));
    }
  }
}

fn segmentDistance(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let ab = b - a;
  let t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  return distance(p, a + ab * t);
}

// Grid update: momentum -> velocity, external forces, boundary conditions.
@compute @workgroup_size(256)
fn updateGrid(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= sim.grid.x * sim.grid.y) { return; }
  let raw = bitcast<vec4i>(gridF[id.x]);
  let mass = f32(raw.z) / FIXED;
  var v = vec2f(0.0);
  if (mass > 1e-4) {
    v = vec2f(raw.xy) / FIXED / mass + sim.gravity * sim.dt;
    let x = id.x % sim.grid.x;
    let y = id.x / sim.grid.x;
    // Pointer: drag nearby fluid toward the pointer's velocity. Using the distance to the
    // segment the pointer swept this frame means fast strokes leave no gaps.
    if (sim.pointerStrength > 0.0) {
      let d = segmentDistance(vec2f(f32(x), f32(y)) + 0.5, sim.pointerPrev, sim.pointerPos);
      let f = saturate(1.0 - d / sim.pointerRadius);
      v = mix(v, sim.pointerVel, saturate(sim.pointerStrength * f * f));
    }
    // Free-slip walls two cells thick: remove only the velocity pointing into the wall.
    if ((x < 2u && v.x < 0.0) || (x > sim.grid.x - 3u && v.x > 0.0)) { v.x = 0.0; }
    if ((y < 2u && v.y < 0.0) || (y > sim.grid.y - 3u && v.y > 0.0)) { v.y = 0.0; }
  }
  gridF[id.x] = vec4f(v, mass, 0.0);
}

// G2P: gather velocity and its affine part C (APIC), then advect.
@compute @workgroup_size(256)
fn g2p(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= sim.count) { return; }
  var p = particles[id.x];
  var w = weights(p.pos);
  let base = vec2i(floor(p.pos)) - 1;
  var v = vec2f(0.0);
  var B = mat2x2f(0.0, 0.0, 0.0, 0.0);
  for (var gx = 0; gx < 3; gx++) {
    for (var gy = 0; gy < 3; gy++) {
      let cell = base + vec2i(gx, gy);
      let wv = (w[gx].x * w[gy].y) * gridF[cellIndex(cell)].xy;
      let dist = vec2f(cell) + 0.5 - p.pos;
      v += wv;
      B += mat2x2f(wv * dist.x, wv * dist.y);  // outer product wv * dist^T
    }
  }
  let speed = length(v);
  if (speed > sim.maxSpeed) { v *= sim.maxSpeed / speed; }
  // 4 = inverse of the quadratic kernel's inertia tensor (1/4 per cell^2).
  // Explicit viscosity goes unstable past ~0.7 at this timestep, so thick fluids (honey,
  // lava) also damp C: less sub-cell rotation and shear carried, which reads as viscous.
  p.C = B * (4.0 * (1.0 - sim.apicDamp));
  p.pos += v * sim.dt;

  // Soft walls: if the particle would be inside the wall band soon, nudge it back out.
  // This keeps particles from piling up against the boundary.
  let size = vec2f(sim.grid);
  let ahead = p.pos + v * sim.dt * 4.0;
  let lo = vec2f(3.0);
  let hi = size - 4.0;
  v += (max(lo - ahead, vec2f(0.0)) - max(ahead - hi, vec2f(0.0))) / (sim.dt * 8.0);
  p.vel = v;
  p.pos = clamp(p.pos, vec2f(1.0), size - 1.001);
  particles[id.x] = p;
}

// ---- Spawning ---------------------------------------------------------------------------
// Emitters add particles at the end of the active range on a jittered lattice at rest
// spacing: a block (the opening column) or a jet (a strip in front of a nozzle). Random
// placement would clump particles, and clumps mean pressure spikes that explode the stream.
// Runs at most once per frame.

struct Emitter { pos: vec2f, vel: vec2f, size: vec2f, mode: u32, count: u32 }
struct Spawn { start: u32, seed: u32, spacing: f32, emitters: u32, e: array<Emitter, 4> }
@group(0) @binding(4) var<uniform> spawnP: Spawn;

fn hash(x: u32) -> u32 {  // PCG-style integer hash
  var s = x * 747796405u + 2891336453u;
  s = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (s >> 22u) ^ s;
}
fn rand(x: u32) -> f32 { return f32(hash(x)) / 4294967295.0; }

@compute @workgroup_size(256)
fn spawn(@builtin(global_invocation_id) id: vec3u) {
  var i = id.x;
  var k = 0u;
  loop {
    if (k >= spawnP.emitters) { return; }
    if (i < spawnP.e[k].count) { break; }
    i -= spawnP.e[k].count;
    k++;
  }
  let e = spawnP.e[k];
  let r = vec2f(rand(id.x * 2u + spawnP.seed), rand(id.x * 2u + 1u + spawnP.seed * 7u));
  let cols = max(1u, u32(e.size.x / spawnP.spacing));
  let lattice = (vec2f(f32(i % cols), f32(i / cols)) + 0.5 + 0.3 * (r - 0.5)) * spawnP.spacing;
  var pos = e.pos + lattice;              // block: rows upward from the corner
  if (e.mode == 1u) {                     // jet: columns across the nozzle, rows along the flow
    let dir = normalize(e.vel);
    pos = e.pos + vec2f(dir.y, -dir.x) * (lattice.x - 0.5 * e.size.x) + dir * lattice.y;
  }
  pos = clamp(pos, vec2f(3.0), vec2f(sim.grid) - 4.0);
  particles[spawnP.start + id.x] = Particle(pos, e.vel, mat2x2f(0.0, 0.0, 0.0, 0.0));
}
