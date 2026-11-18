/** Замеры блоков страницы выплат: пропорции и порядок. */
import { chromium } from "playwright-core";
const BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const browser = await chromium.launch({ executablePath: EXE, headless: true });
for (const [w, h, mobile] of [[1360, 900, false], [390, 844, true]]) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, isMobile: mobile });
  await page.goto(`${BASE}/#events`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  const m = await page.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    };
    return {
      kpi: [...document.querySelectorAll(".kpi")].map((k) => {
        const r = k.getBoundingClientRect();
        return `${Math.round(r.width)}x${Math.round(r.height)}`;
      }),
      chart: box(".income-chart"),
      bars: box(".bars"),
      list: box(".income-group"),
      pageHeight: Math.round(document.documentElement.scrollHeight),
    };
  });
  console.log(`${w}px: KPI ${m.kpi.join(", ")} | диаграмма ${m.chart?.w}x${m.chart?.h} (полотно ${m.bars?.h}px) | страница ${m.pageHeight}px`);
  await page.close();
}
await browser.close();
