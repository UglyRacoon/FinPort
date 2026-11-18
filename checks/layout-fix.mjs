/** Проверка: выступ блока цели и компактность легенды. */
import { chromium } from "playwright-core";
const BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const say = (ok, m) => console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);
const browser = await chromium.launch({ executablePath: EXE, headless: true });

console.log("=== 1. Блоки нижнего ряда на одной линии ===");
for (const w of [1024, 1280, 1440, 1680, 1920]) {
  const page = await browser.newPage({ viewport: { width: w, height: 1000 } });
  await page.goto(`${BASE}/#overview`, { waitUntil: "networkidle" });
  await page.waitForTimeout(700);
  const r = await page.evaluate(() => {
    const g = document.querySelector(".goal-card")?.getBoundingClientRect();
    const a = document.querySelector(".assets-panel")?.getBoundingClientRect();
    const foot = document.querySelector(".assets-panel .table-foot")?.getBoundingClientRect();
    const row = document.querySelector(".lower-grid")?.getBoundingClientRect();
    return {
      goalBottom: g ? Math.round(g.bottom) : null,
      assetsBottom: a ? Math.round(a.bottom) : null,
      rowBottom: row ? Math.round(row.bottom) : null,
      footBottom: foot ? Math.round(foot.bottom) : null,
      assetsH: a ? Math.round(a.height) : null,
    };
  });
  const diff = r.goalBottom - r.assetsBottom;
  say(Math.abs(diff) <= 1, `${w}px: цель ${r.goalBottom} vs активы ${r.assetsBottom} (разница ${diff}px), кнопка внизу ${a2(r)}`);
  await page.close();
}
function a2(r) {
  return r.footBottom && r.assetsBottom ? `${r.assetsBottom - r.footBottom}px от края` : "—";
}

console.log("\n=== 2. Легенда на телефоне ===");
for (const w of [320, 360, 390]) {
  const m = await browser.newPage({ viewport: { width: w, height: 844 }, isMobile: true });
  await m.goto(`${BASE}/#analytics`, { waitUntil: "networkidle" });
  await m.waitForTimeout(800);
  const r = await m.evaluate(() => {
    const items = [...document.querySelectorAll(".legend > div")].map((d) => {
      const dot = d.querySelector(".dot")?.getBoundingClientRect();
      const b = d.querySelector("b")?.getBoundingClientRect();
      const box = d.getBoundingClientRect();
      return {
        text: d.textContent.trim(),
        gap: dot && b ? Math.round(b.left - dot.right) : null,
        width: Math.round(box.width),
      };
    });
    const legend = document.querySelector(".legend")?.getBoundingClientRect();
    return { items, w: legend ? Math.round(legend.width) : 0, overflow: document.documentElement.scrollWidth - window.innerWidth };
  });
  const maxGap = Math.max(...r.items.map((i) => i.gap || 0));
  say(
    maxGap < 110 && r.overflow <= 0,
    `${w}px: ширины ${r.items.map((i) => i.width).join("/")} | макс. разрыв подпись→значение ${maxGap}px | переполнение ${r.overflow}px`,
  );
  if (w === 390) await m.screenshot({ path: "checks/shots/mobile-legend-after.png" });
  await m.close();
}
await browser.close();
