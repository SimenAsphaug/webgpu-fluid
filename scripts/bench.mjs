// Measures GPU sim/render time at several particle counts (needs timestamp-query: Chrome/Edge).
// Usage: node scripts/bench.mjs [url] [counts, comma-separated]
import puppeteer from 'puppeteer-core';
const [url = 'http://localhost:5173/', counts = '50000,100000,150000'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: process.argv.includes('--headed') ? false : 'new', args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(process.argv.includes('--uncapped') ? ['--disable-frame-rate-limit', '--disable-gpu-vsync'] : [])],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
for (const n of counts.split(',')) {
  await page.goto('about:blank');
  await page.goto(`${url}?bench#Tide&count=${n}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('html.ready');
  await page.keyboard.press('f');
  await new Promise((r) => setTimeout(r, 7000));  // let the pour finish and timings settle
  const s = await page.evaluate(() => document.querySelector('.stats')?.textContent ?? '');
  console.log(`--- count=${n}\n${s}`);
}
await browser.close();
