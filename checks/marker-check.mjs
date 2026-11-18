/** Подпись средней цены должна оставаться внутри графика. */
import { chromium } from "playwright-core";
const BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const say = (ok, m) => console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);
const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await page.goto(`${BASE}/#portfolio`, { waitUntil: "networkidle" });
await page.waitForTimeout(900);

for (const i of [0, 1, 4, 8]) {
  await page.click(`.asset-table .security >> nth=${i}`);
  await page.waitForTimeout(500);
  const r = await page.evaluate(() => {
    const plot = document.querySelector(".modal .chart-plot");
    const m = document.querySelector(".modal .chart-marker");
    if (!plot || !m) return null;
    const p = plot.getBoundingClientRect();
    const b = m.getBoundingClientRect();
    return {
      inside: b.top >= p.top - 1 && b.bottom <= p.bottom + 1,
      ticker: document.querySelector(".modal .asset-detail-head p")?.textContent?.split("·")[0].trim(),
      value: m.querySelector("b")?.textContent?.trim(),
      pos: m.getAttribute("data-pos"),
      topGap: Math.round(b.top - p.top),
      bottomGap: Math.round(p.bottom - b.bottom),
    };
  });
  say(
    !!r && r.inside,
    `${r?.ticker}: «${r?.value}» pos=${r?.pos}, отступ сверху ${r?.topGap}, снизу ${r?.bottomGap}`,
  );
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
}
await browser.close();
