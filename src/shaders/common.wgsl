// Shared by every render shader (prepended as text in render.ts).

struct View {
  gridToNdc: vec2f,     // grid units -> clip space: clip = pos * gridToNdc + gridBias
  gridBias: vec2f,      // (the 2-cell wall band sits just off-screen)
  resolution: vec2f,    // canvas size in device pixels
  splatRadius: f32,     // grid units
  pointRadius: f32,     // grid units (raw particle view)
  threshold: f32,       // density at which the fluid surface sits
  speedScale: f32,      // maps speed to palette position
  time: f32,
  bloom: f32,
  mode: u32,            // 0 = fluid, 1 = raw particles
  refraction: f32,
  _pad: vec2f,
  palette: array<vec4f, 5>,  // rgb + stop position
}

@group(0) @binding(0) var<uniform> view: View;

// Piecewise-linear gradient through the 5 palette stops.
fn palette(t: f32) -> vec3f {
  var c = view.palette[0].rgb;
  for (var i = 1; i < 5; i++) {
    let a = view.palette[i - 1];
    let b = view.palette[i];
    c = mix(c, b.rgb, smoothstep(a.w, b.w, t));
  }
  return c;
}

struct FullscreenOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f }

// One triangle that covers the screen; uv (0,0) is the top-left corner.
@vertex
fn vsFullscreen(@builtin(vertex_index) i: u32) -> FullscreenOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return FullscreenOut(vec4f(p * 2.0 - 1.0, 0.0, 1.0), vec2f(p.x, 1.0 - p.y));
}
