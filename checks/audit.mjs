/**
 * Аудит вёрстки без визуального просмотра: геометрия, обрезка текста,
 * наложения, читаемость ключевых значений и целостность данных.
 *
 *   node checks/audit.mjs [url]
 */
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const OUT = resolve("checks/shots");
mkdirSync(OUT, { recursive: true });

const widths = [
  { name: "desktop", w: 1440, h: 950, mobile: false },
  { name: "phone", w: 390, h: 844, mobile: true },
  { name: "narrow", w: 320, h: 700, mobile: true },
];
const routes = ["overview", "portfolio", "analytics", "events", "trades", "reports", "settings", "goals"];

const auditFn = () => {
  const lum = (c) => {
    const [r, g, b] = c.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const bgOf = (el) => {
    let node = el;
    while (node && node !== document.documentElement) {
      const bg = getComputedStyle(node).backgroundColor;
      if (bg && !/rgba\(0, 0, 0, 0\)|transparent/.test(bg)) {
        const a = bg.match(/[\d.]+/g);
        if (!a[3] || Number(a[3]) > 0.5) return bg;
      }
      node = node.parentElement;
    }
    return "rgb(16,23,34)";
  };
  const isText = (el) =>
    [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1);

  const clipped = [];
  const lowContrast = [];
  const overflowBox = [];
  const texts = [...document.querySelectorAll("body *")].filter(
    (el) => isText(el) && el.getBoundingClientRect().width > 0,
  );
  for (const el of texts) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (!el.textContent.trim()) continue;
    if (
      el.scrollWidth > el.clientWidth + 2 &&
      el.clientWidth > 0 &&
      cs.overflow !== "visible" &&
      cs.textOverflow !== "ellipsis" &&
      cs.overflowX !== "auto" &&
      cs.overflowX !== "scroll"
    )
      clipped.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} "${el.textContent.trim().slice(0, 24)}"`);
    if (r.right > window.innerWidth + 2)
      overflowBox.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} "${el.textContent.trim().slice(0, 20)}"`);
    if (r.width > 4 && r.height > 4 && cs.visibility !== "hidden" && Number(cs.opacity) > 0.5) {
      const ratio =
        (Math.max(lum(cs.color), lum(bgOf(el))) + 0.05) /
        (Math.min(lum(cs.color), lum(bgOf(el))) + 0.05);
      if (ratio < 2.2 && Number(cs.fontSize.replace("px", "")) < 20)
        lowContrast.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} "${el.textContent.trim().slice(0, 18)}" ${ratio.toFixed(2)}`);
    }
  }

  // наложения соседних панелей не считаем ошибкой, но наложение текста — да
  const overlaps = [];
  const boxes = texts
    .filter((el) => !el.closest(".bottom-nav, .toast, .backdrop"))
    /* Повёрнутые подписи всегда дают «наложение» прямоугольников — пропускаем. */
    .filter((el) => getComputedStyle(el).transform === "none")
    .map((el) => ({ el, r: el.getBoundingClientRect(), t: el.textContent.trim().slice(0, 18) }))
    .filter((b) => b.r.width > 8 && b.r.height > 8);
  for (let i = 0; i < boxes.length; i++) {
    for (let k = i + 1; k < boxes.length; k++) {
      const a = boxes[i].r;
      const b = boxes[k].r;
      if (boxes[i].el.contains(boxes[k].el) || boxes[k].el.contains(boxes[i].el)) continue;
      const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ix > 6 && iy > 6) {
        overlaps.push(`${boxes[i].t} / ${boxes[k].t}`);
        if (overlaps.length > 6) break;
      }
    }
    if (overlaps.length > 6) break;
  }

  const bad = [];
  for (const el of document.querySelectorAll("body *")) {
    if (!isText(el)) continue;
    const t = el.textContent.trim();
    if (/undefined|NaN|\[object|Infinity/.test(t)) bad.push(t.slice(0, 40));
  }
  return {
    clipped: clipped.slice(0, 8),
    overflowBox: overflowBox.slice(0, 8),
    lowContrast: lowContrast.slice(0, 6),
    overlaps: overlaps.slice(0, 6),
    bad: [...new Set(bad)].slice(0, 8),
    balance: document.querySelector(".balance-number")?.textContent?.trim(),
    total: document.querySelectorAll(".metric b")[0]?.textContent?.trim(),
    rows: document.querySelectorAll(".security, .list-line, .event-row").length,
  };
};

const browser = await chromium.launch({ executablePath: EXE, headless: true });
let problems = 0;
for (const v of widths) {
  const ctx = await browser.newContext({
    viewport: { width: v.w, height: v.h },
    deviceScaleFactor: v.mobile ? 2 : 1,
    isMobile: v.mobile,
    hasTouch: v.mobile,
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 120)));
  console.log(`\n=== ${v.name} (${v.w}px) ===`);
  for (const route of routes) {
    await page.goto(`${BASE}/#${route}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(300);
    const r = await page.evaluate(auditFn);
    await page.screenshot({ path: `${OUT}/${v.name}-${route}.png`, fullPage: true });
    const issues = [];
    if (r.clipped.length) issues.push("обрезан текст: " + r.clipped.join("; "));
    if (r.overflowBox.length) issues.push("выход за экран: " + r.overflowBox.join("; "));
    if (r.lowContrast.length) issues.push("низкий контраст: " + r.lowContrast.join("; "));
    if (r.overlaps.length) issues.push("наложение текста: " + r.overlaps.join("; "));
    if (r.bad.length) issues.push("битые значения: " + r.bad.join("; "));
    problems += issues.length;
    console.log(
      `/${route.padEnd(9)} элементов=${String(r.rows).padStart(3)}` +
        (r.balance ? ` | баланс=${r.balance.replace(/\s+/g, " ")}` : "") +
        (issues.length ? "\n   " + issues.join("\n   ") : " | ок"),
    );
  }
  if (errors.length) {
    problems += 1;
    console.log("  ошибки страницы:", [...new Set(errors)].slice(0, 3));
  }
  await ctx.close();
}
await browser.close();
console.log(`\nвсего замечаний: ${problems}`);
console.log("полностраничные скриншоты:", OUT);
