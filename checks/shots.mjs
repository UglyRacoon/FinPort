/**
 * Снимки экранов и проверка вёрстки на разных ширинах.
 *
 *   node checks/shots.mjs [url]
 *
 * Для каждой ширины: скриншот страницы + проверка горизонтального переполнения
 * (scrollWidth против viewport) и минимальных размеров кликабельных целей.
 */
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const URL_BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const OUT = resolve("checks/shots");
mkdirSync(OUT, { recursive: true });

const devices = [
  { name: "desktop", width: 1440, height: 950, dpr: 1 },
  { name: "laptop", width: 1024, height: 800, dpr: 1 },
  { name: "tablet", width: 768, height: 1024, dpr: 1 },
  { name: "phone-390", width: 390, height: 844, dpr: 2 },
  { name: "phone-360", width: 360, height: 800, dpr: 2 },
  { name: "phone-320", width: 320, height: 720, dpr: 2 },
];
const pages = ["overview", "portfolio", "analytics", "events", "trades", "reports", "settings"];

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const report = [];
for (const d of devices) {
  const ctx = await browser.newContext({
    viewport: { width: d.width, height: d.height },
    deviceScaleFactor: d.dpr,
    isMobile: d.width < 700,
    hasTouch: d.width < 700,
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push("console: " + m.text().slice(0, 160));
  });
  for (const route of pages) {
    await page.goto(`${URL_BASE}/#${route}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(450);
    const info = await page.evaluate(() => {
      const de = document.documentElement;
      const overflow = de.scrollWidth - window.innerWidth;
      const wide = [...document.querySelectorAll("body *")]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.right > window.innerWidth + 1.5 && r.width > 24;
        })
        .slice(0, 4)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} right=${Math.round(r.right)}`;
        });
      const small = [...document.querySelectorAll("button, a, input, select")]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && (r.height < 28 || r.width < 28);
        })
        .slice(0, 5)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} ${Math.round(r.width)}x${Math.round(r.height)}`;
        });
      return {
        overflow,
        scrollWidth: de.scrollWidth,
        innerWidth: window.innerWidth,
        wide,
        small,
        title: document.querySelector("h1")?.textContent || "",
        rows: document.querySelectorAll(".list-line, .security, .event-row").length,
      };
    });
    report.push({ device: d.name, route, ...info });
    if (d.name === "phone-390" || d.name === "desktop") {
      await page.screenshot({
        path: `${OUT}/${d.name}-${route}.png`,
        fullPage: d.name === "phone-390",
      });
    }
  }
  if (errors.length) console.log(d.name, "ОШИБКИ:", errors.slice(0, 4));
  await ctx.close();
}
await browser.close();

const bad = report.filter((r) => r.overflow > 1);
console.log("\n=== Горизонтальное переполнение ===");
if (!bad.length) console.log("нет ни на одной ширине");
for (const r of bad)
  console.log(
    `${r.device} /${r.route}: +${r.overflow}px (scroll ${r.scrollWidth} / viewport ${r.innerWidth})`,
    r.wide.join(" | "),
  );
console.log("\n=== Мелкие кликабельные цели (<28px) ===");
const tiny = report.filter((r) => r.small.length);
if (!tiny.length) console.log("нет");
for (const r of report) if (r.small.length) console.log(`${r.device} /${r.route}:`, r.small.join(" | "));
console.log("\n=== Контент ===");
for (const r of report.filter((x) => ["desktop", "phone-390"].includes(x.device)))
  console.log(`${r.device} /${r.route}: h1=${JSON.stringify(r.title)} строк=${r.rows}`);
console.log("\nскриншоты:", OUT);
