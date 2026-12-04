// Separable Gaussian blur: run once horizontally and once vertically.
// It uses 9 taps folded into 5 bilinear fetches (the "linear sampling" trick).
// It smooths the splatted density into a continuous field (metaballs) and spreads bloom.

struct Blur { step: vec2f, _pad: vec2f }  // texel offset per tap, already scaled by spread
@group(0) @binding(1) var<uniform> blur: Blur;
@group(0) @binding(2) var src: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;

@fragment fn fsBlur(in: FullscreenOut) -> @location(0) vec4f {
  let o1 = 1.3846153846;
  let o2 = 3.2307692308;
  var c = textureSampleLevel(src, samp, in.uv, 0.0) * 0.2270270270;
  c += textureSampleLevel(src, samp, in.uv + blur.step * o1, 0.0) * 0.3162162162;
  c += textureSampleLevel(src, samp, in.uv - blur.step * o1, 0.0) * 0.3162162162;
  c += textureSampleLevel(src, samp, in.uv + blur.step * o2, 0.0) * 0.0702702703;
  c += textureSampleLevel(src, samp, in.uv - blur.step * o2, 0.0) * 0.0702702703;
  return c;
}
