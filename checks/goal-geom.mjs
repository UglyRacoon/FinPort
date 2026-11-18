/** Геометрия «Обзора»: не вылезает ли блок цели за пределы соседнего блока. */
import { chromium } from "playwright-core";
const BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const browser = await chromium.launch({ executablePath: EXE, headless: true });
for (const w of [1024, 1280, 1440, 1680, 1920]) {
  const page = await browser.newPage({ viewport: { width: w, height: 1000 } });
  await page.goto(`${BASE}/#overview`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  const r = await page.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height), left: Math.round(b.left), right: Math.round(b.right) };
    };
    const goal = box(".goal-card");
    const assets = box(".assets-panel");
    const grid = box(".overview-lower");
    return { goal, assets, grid };
  });
  const overhang = r.goal && r.assets ? r.goal.bottom - r.assets.bottom : null;
  console.log(
    `${w}px: цель ${r.goal?.top}-${r.goal?.bottom} (h=${r.goal?.h}) | активы ${r.assets?.top}-${r.assets?.bottom} (h=${r.assets?.h}) | выступ цели: ${overhang}px`,
  );
  await page.close();
}
await browser.close();
