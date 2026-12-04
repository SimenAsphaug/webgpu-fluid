// Screen-space fluid shading.
//
//   fluid tex (half res, blurred): r = density, gb = velocity * density, a = curl * density
//   fsBloom     -> quarter-res glow source: fast, dense fluid emits light
//   fsComposite -> threshold density into a surface, derive normals from its gradient,
//                  shade with refraction + specular + fresnel rim, add bloom, tonemap

@group(0) @binding(2) var fluidTex: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;
@group(0) @binding(4) var bloomTex: texture_2d<f32>;

struct Field { density: f32, vel: vec2f, curl: f32 }

fn field(uv: vec2f) -> Field {
  let f = textureSampleLevel(fluidTex, samp, uv, 0.0);
  let inv = 1.0 / max(f.r, 1e-3);
  // view.threshold holds the interior density, so a normalised density of 1 means "deep inside".
  return Field(f.r / view.threshold, f.gb * inv, f.a * inv);
}

// Background: deep navy vignette with a faint dot grid, which gives refraction something to bend.
fn background(px: vec2f) -> vec3f {
  let uv = px / view.resolution;
  let v = length((uv - vec2f(0.5, 0.42)) * vec2f(view.resolution.x / view.resolution.y, 1.0));
  var c = mix(vec3f(0.045, 0.06, 0.12), vec3f(0.008, 0.024, 0.09), smoothstep(0.0, 0.9, v));
  let spacing = view.resolution.y / 34.0;
  let cell = (fract(px / spacing) - 0.5) * spacing;
  let dotMask = smoothstep(1.6, 0.6, length(cell) / max(1.0, spacing / 26.0));
  return c + dotMask * 0.05;
}

@fragment fn fsBloom(in: FullscreenOut) -> @location(0) vec4f {
  let f = field(in.uv);
  let t = length(f.vel) * view.speedScale;
  let glow = smoothstep(0.25, 0.8, f.density) * (0.12 + 0.9 * smoothstep(0.35, 1.3, t));
  return vec4f(palette(t) * glow, 1.0);
}

// Soft-knee tone curve: values below the knee stay as they are, highlights roll off smoothly.
fn tonemap(c: vec3f) -> vec3f {
  let k = 0.7;
  return select(c, k + (1.0 - k) * (1.0 - exp(-(c - k) / (1.0 - k))), c > vec3f(k));
}

@fragment fn fsComposite(in: FullscreenOut) -> @location(0) vec4f {
  let px = in.uv * view.resolution;
  var color = background(px);

  if (view.mode == 0u) {
    let f = field(in.uv);
    // Surface normal from the density gradient (the density field acts like a heightfield).
    let e = 4.0 / view.resolution;  // ~2 half-res texels: smooths out per-particle bumps
    let dx = field(in.uv + vec2f(e.x, 0.0)).density - field(in.uv - vec2f(e.x, 0.0)).density;
    let dy = field(in.uv + vec2f(0.0, e.y)).density - field(in.uv - vec2f(0.0, e.y)).density;
    let n = normalize(vec3f(-dx, dy, 0.4));  // uv.y points down, so flip dy

    let mask = smoothstep(0.32, 0.5, f.density);
    let deep = smoothstep(0.5, 1.6, f.density);
    let t = length(f.vel) * view.speedScale;
    let body = palette(t);

    // Refraction: look up the background offset along the normal, more where the fluid is thick.
    let bg = background(px - n.xy * view.refraction * view.resolution.y * (0.4 + deep));
    var fluid = bg * mix(vec3f(1.0), body, 0.8) * 0.55 + body * (0.18 + 0.5 * deep);

    let L = normalize(vec3f(-0.45, 0.65, 0.62));
    let H = normalize(L + vec3f(0.0, 0.0, 1.0));
    let spec = pow(max(dot(n, H), 0.0), 70.0) * 0.85;
    let rim = pow(1.0 - n.z, 2.0) * 0.55;
    let foam = smoothstep(0.7, 1.5, t) * (1.0 - deep) * 0.45 + smoothstep(0.5, 2.0, abs(f.curl) * view.speedScale) * 0.12;
    let edge = mask * (1.0 - smoothstep(0.5, 0.8, f.density)) * 0.35;  // thin bright meniscus
    fluid += spec + rim * mix(body, vec3f(1.0), 0.5) + foam + edge * mix(body, vec3f(1.0), 0.6);

    color = mix(color, fluid, mask);
    color += textureSampleLevel(bloomTex, samp, in.uv, 0.0).rgb * view.bloom;
  }

  // Dither by ±0.5/255 so the dark gradients don't band.
  let noise = fract(sin(dot(px, vec2f(12.9898, 78.233))) * 43758.5453) - 0.5;
  return vec4f(tonemap(color) + noise / 255.0, 1.0);
}
