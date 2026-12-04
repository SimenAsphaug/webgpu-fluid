// Shown when WebGPU is missing or fails to start: a looping recording of the demo,
// a plain-language explanation, and links. It never leaves a blank page.

export function showFallback(reason: 'no-webgpu' | 'init-failed'): void {
  const el = document.querySelector<HTMLElement>('#fallback')!;
  el.querySelector('[data-reason]')!.textContent = reason === 'no-webgpu'
    ? "Your browser doesn't support WebGPU yet, so here's a recording instead."
    : "WebGPU is available, but your GPU couldn't start it, so here's a recording instead.";
  document.documentElement.classList.add('fallback');
  const video = el.querySelector('video');
  video?.play().catch(() => { /* autoplay blocked: the poster image stays */ });
}
