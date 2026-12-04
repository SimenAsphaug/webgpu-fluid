// Captures marketing media from the running app:
//   public/og.png    1200x630 Open Graph / Twitter card image
//   public/demo.webm looping clip for the no-WebGPU fallback (MediaRecorder on the canvas)
//   docs/demo.gif    README animation
// Usage: node scripts/media.mjs [url]
import puppeteer from 'puppeteer-core';
import { writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import gifenc from 'gifenc';
const { GIFEncoder, quantize, applyPalette } = gifenc;
import pngjs from 'pngjs';
const { PNG } = pngjs;

const url = process.argv[2] ?? 'http://localhost:5173/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new', args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage();
mkdirSync('docs', { recursive: true });

async function open(w, h, dpr, hash = '') {
  await page.setViewport({ width: w, height: h, deviceScaleFactor: dpr });
  await page.goto('about:blank');
  await page.goto(url + hash, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('html.ready');
  await page.keyboard.press('h');  // hide UI
}

// 1. OG image: mid-splash moment.
await open(1200, 630, 2);
await sleep(2300);
await page.screenshot({ path: 'public/og.png' });
execFileSync('sips', ['-z', '630', '1200', 'public/og.png']);
console.log('public/og.png');

// 2. Fallback video: record the opening plus a few preset changes.
await open(1280, 720, 1);
const b64 = await page.evaluate(async () => {
  const canvas = document.querySelector('canvas');
  const rec = new MediaRecorder(canvas.captureStream(30), { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 2_500_000 });
  const chunks = [];
  rec.ondataavailable = (e) => chunks.push(e.data);
  const done = new Promise((r) => (rec.onstop = r));
  rec.start();
  const key = (k) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k }));
  await new Promise((r) => setTimeout(r, 4500)); key('5');
  await new Promise((r) => setTimeout(r, 3500)); key('2');
  await new Promise((r) => setTimeout(r, 3000));
  rec.stop();
  await done;
  const buf = await new Blob(chunks).arrayBuffer();
  let s = ''; const u = new Uint8Array(buf);
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
});
writeFileSync('public/demo.webm', Buffer.from(b64, 'base64'));
console.log('public/demo.webm', Math.round(b64.length * 0.75 / 1024), 'KB');

// 3. README GIF: screenshots at ~10 fps.
await open(640, 400, 1);
const gif = GIFEncoder();
for (let i = 0; i < 55; i++) {
  const t = Date.now();
  const png = PNG.sync.read(Buffer.from(await page.screenshot({ type: 'png' })));
  const palette = quantize(png.data, 128);
  gif.writeFrame(applyPalette(png.data, palette), png.width, png.height, { palette, delay: 100 });
  await sleep(Math.max(0, 100 - (Date.now() - t)));
}
gif.finish();
writeFileSync('docs/demo.gif', gif.bytes());
console.log('docs/demo.gif', Math.round(gif.bytes().length / 1024), 'KB');
await browser.close();
