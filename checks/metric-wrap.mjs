/** Воспроизведение: как ведёт себя ₽ в карточках метрик на разных ширинах. */
import { chromium } from "playwright-core";
const BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";

const browser = await chromium.launch({ executablePath: EXE, headless: true });
for (const w of [320, 360, 390, 480, 600, 700, 768, 900, 1024, 1280, 1440]) {
  const page = await browser.newPage({ viewport: { width: w, height: 900 } });
  await page.goto(`${BASE}/#portfolio`, { waitUntil: "networkidle" });
  await page.waitForTimeout(700);
  const r = await page.evaluate(() => {
    const metrics = [...document.querySelectorAll(".metric")].map((m) => {
      const b = m.querySelector("b");
      const span = m.querySelector("span");
      return {
        label: span?.textContent?.trim(),
        text: b?.textContent,
        height: Math.round(b.getBoundingClientRect().height),
        cardW: Math.round(m.getBoundingClientRect().width),
        cardH: Math.round(m.getBoundingClientRect().height),
        lines: b ? Math.round(b.getBoundingClientRect().height / parseFloat(getComputedStyle(b).lineHeight || "1")) : 0,
      };
    });
    return { metrics, stripCols: getComputedStyle(document.querySelector(".metric-strip")).gridTemplateColumns };
  });
  const wrapped = r.metrics.filter((m) => m.height > 40);
  console.log(
    `${String(w).padStart(4)}px  колонки: ${r.stripCols}`,
    wrapped.length ? ` ← ПЕРЕНОС: ${wrapped.map((m) => `${m.label} h=${m.height}`).join(", ")}` : "",
  );
  if (w === 480 || w === 700 || w === 320) {
    for (const m of r.metrics) console.log(`      ${m.label}: "${m.text}" b=${m.height}px card=${m.cardW}x${m.cardH}`);
  }
  await page.close();
}
await browser.close();
