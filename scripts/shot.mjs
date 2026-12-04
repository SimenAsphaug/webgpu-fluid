// Dev helper: open the app in Chrome (WebGPU enabled), print console errors, and save
// screenshots at a few points in time.
// Usage: node scripts/shot.mjs [url] [outDir] [times in ms, comma-separated] [--drag] [--stats] [--mobile]
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';

const [url = 'http://localhost:5173/', out = 'shots', times = '100,1000,3000'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const flag = (f) => process.argv.includes(f);
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: flag('--headed') ? false : 'new',
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage();
if (flag('--mobile')) await page.emulate({ viewport: { width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true }, userAgent: 'Mozilla/5.0 (iPhone)' });
else await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 2 });
page.on('console', (m) => ['error', 'warn', 'warning'].includes(m.type()) && console.log(`[${m.type()}]`, m.text()));
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
if (flag('--nogpu')) await page.evaluateOnNewDocument(() => { delete Object.getPrototypeOf(navigator).gpu; });
const t0 = Date.now();
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('html.ready, html.fallback', { timeout: 15000 });
console.log('ready after', Date.now() - t0, 'ms');
if (flag('--stats')) await page.keyboard.press('f');
for (const a of process.argv) if (a.startsWith('--key=')) await page.keyboard.press(a.slice(6));
if (flag('--open')) await page.click('.toggle');
for (const t of times.split(',').map(Number)) {
  const wait = t - (Date.now() - t0);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  if (flag('--drag') && t > 1500) {
    await page.mouse.move(300, 500); await page.mouse.down();
    for (let i = 0; i < 20; i++) { await page.mouse.move(300 + i * 35, 500 - i * 12); await new Promise((r) => setTimeout(r, 16)); }
    await page.mouse.up();
  }
  await page.screenshot({ path: `${out}/t${t}.png` });
  console.log('shot', `${out}/t${t}.png`);
}
const info = await page.evaluate(() => document.querySelector('.stats')?.textContent ?? '');
if (info) console.log(info);
await browser.close();
