/** Проверка графики: SVG-линии, дуги структуры, спарклайны. */
import { chromium } from "playwright-core";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const say = (ok, m) => console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

await page.goto(`${BASE}/#overview`, { waitUntil: "networkidle" });
await page.waitForTimeout(600);

const chart = await page.evaluate(() => {
  const plot = document.querySelector(".balance .chart-area");
  if (!plot) return null;
  const paths = [...plot.querySelectorAll("path")].map((p) => p.getAttribute("d") || "");
  const circles = plot.querySelectorAll("circle").length;
  const labels = [...plot.querySelectorAll(".x-axis span")].map((s) => s.textContent);
  return {
    paths: paths.filter((d) => d.length > 40).length,
    longest: Math.max(0, ...paths.map((d) => d.length)),
    circles,
    labels,
    height: Math.round(plot.getBoundingClientRect().height),
  };
});
say(!!chart && chart.paths >= 2 && chart.longest > 200, `график стоимости: линий ${chart?.paths}, длина ${chart?.longest}, точки ${chart?.circles}, высота ${chart?.height}px`);
say(chart?.labels?.length === 5, `подписи оси X: ${chart?.labels?.join(" · ")}`);

const totalLabel = await page.textContent(".balance-number");
say(/1\s?580\s?339/.test(totalLabel || ""), `итог на экране: ${totalLabel?.trim()}`);

const donut = await page.evaluate(() => {
  const arcs = [...document.querySelectorAll(".donut circle")].filter(
    (c) => (c.getAttribute("stroke-dasharray") || "") !== "100 0",
  );
  const legend = [...document.querySelectorAll(".legend > div")].map((d) => d.textContent.trim());
  return { arcs: arcs.length, legend };
});
say(donut.arcs >= 3, `структура портфеля: дуг ${donut.arcs}`);
say(donut.legend.length === 4, `легенда: ${donut.legend.join(" | ")}`);

await page.goto(`${BASE}/#portfolio`, { waitUntil: "networkidle" });
await page.waitForTimeout(400);
const sparks = await page.evaluate(() => {
  const svgs = [...document.querySelectorAll(".asset-table .spark")];
  return svgs.filter((s) => (s.querySelector("path")?.getAttribute("d") || "").length > 60).length;
});
say(sparks >= 30, `спарклайны у активов: ${sparks}`);

await page.goto(`${BASE}/#analytics`, { waitUntil: "networkidle" });
await page.waitForTimeout(400);
const sectors = await page.evaluate(() =>
  [...document.querySelectorAll(".sector")].map((s) => s.querySelector("span")?.textContent),
);
say(sectors.length >= 4, `секторы: ${sectors.join(", ")}`);
const riskRows = await page.evaluate(() =>
  [...document.querySelectorAll(".detail-row")].map((r) => r.textContent.replace(/\s+/g, " ").trim()).filter((t) => /Волатильность|Шарп|просадка|HHI/i.test(t)),
);
say(riskRows.length >= 3, `риск-метрики: ${riskRows.slice(0, 4).join(" | ")}`);

await browser.close();

console.log("\n=== Скриншоты ===");
const dir = "checks/shots";
for (const f of readdirSync(dir).filter((n) => n.endsWith(".png"))) {
  const b = readFileSync(join(dir, f));
  const w = b.readUInt32BE(16);
  const h = b.readUInt32BE(20);
  const size = statSync(join(dir, f)).size;
  // грубая проверка на пустой кадр: размер < 25 КБ при большой высоте
  const blank = size < 25000;
  if (blank || f.startsWith("phone-overview") || f.startsWith("desktop-overview"))
    console.log(`  ${f}: ${w}x${h}, ${(size / 1024).toFixed(0)} КБ${blank ? "  ← подозрительно пусто" : ""}`);
}
