import { defineConfig } from 'vite';

// `base: './'` keeps asset URLs relative so the build works on GitHub Pages sub-paths.
export default defineConfig({
  base: './',
  build: { target: 'es2022', assetsInlineLimit: 0 },
});
