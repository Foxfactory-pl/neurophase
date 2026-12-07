#!/usr/bin/env node
// Headless smoke test: boots the game in Chromium (software WebGL), plays a bit, saves screenshots.
// Usage: node tools/smoke.mjs [url] [outDir]
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const url = process.argv[2] || 'http://localhost:5173/';
const out = process.argv[3] || 'smoke-out';
fs.mkdirSync(out, { recursive: true });
const exe = process.env.CHROME || '/snap/bin/chromium';
const browser = await chromium.launch({
  executablePath: exe,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
});
const errors = [];
async function run(name, viewport, isMobile) {
  const page = await browser.newPage({ viewport, isMobile, hasTouch: isMobile, deviceScaleFactor: 1 });
  page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(`[${name}] ${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`[${name}] pageerror: ${e.message}`));
  await page.goto(url);
  await page.waitForSelector('.screen[data-screen="title"].active', { timeout: 30000 });
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${out}/${name}-1-title.png` });
  await page.click('[data-action="enter"]');
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${out}/${name}-2-menu.png` });
  await page.click('.screen.active [data-action="single"]');
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press(i % 3 === 0 ? 'ArrowLeft' : i % 3 === 1 ? 'ArrowRight' : 'ArrowUp');
    await page.waitForTimeout(250);
    if (i % 4 === 3) await page.keyboard.press('Space');
  }
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${out}/${name}-3-game.png` });
  const state = await page.evaluate(() => document.querySelector('#h-score')?.textContent);
  console.log(name, 'score shown:', state);
  await page.close();
}
await run('desktop', { width: 1280, height: 800 }, false);
await run('phone', { width: 412, height: 915 }, true);
await browser.close();
console.log(errors.length ? errors.join('\n') : 'no console errors');
