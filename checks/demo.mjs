/** Проверка демо-режима: переключение не ломает новые блоки. */
import { chromium } from "playwright-core";
const BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const say = (ok, m) => console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

await page.goto(`${BASE}/#overview`, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
const personal = (await page.textContent(".balance-number"))?.replace(/\s+/g, " ").trim();

/* переключаемся на демо */
await page.click(".account-select");
await page.waitForTimeout(300);
await page.click('.picker-menu button:has-text("Основной портфель")');
await page.waitForTimeout(1500);
const demo = (await page.textContent(".balance-number"))?.replace(/\s+/g, " ").trim();
say(!!demo && demo !== personal, `демо-портфель загрузился: ${demo} (был ${personal})`);
const demoLabel = await page.locator(".demo-label").count();
say(demoLabel > 0, "метка ДЕМО показана");

await page.goto(`${BASE}/#events`, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
const grid = await page.locator(".calendar-grid").count();
say(grid === 1, "в демо-режиме календарь сеткой, как раньше");
const kpi = await page.locator(".kpi").count();
say(kpi === 0, "KPI-карточки не показываются для демо");

/* возвращаемся на свой портфель */
await page.goto(`${BASE}/#overview`, { waitUntil: "networkidle" });
await page.waitForTimeout(600);
await page.click(".account-select");
await page.waitForTimeout(300);
await page.click('.picker-menu button:has-text("Мой портфель")');
await page.waitForTimeout(1500);
const back = (await page.textContent(".balance-number"))?.replace(/\s+/g, " ").trim();
say(back === personal, `вернулись на свой портфель: ${back}`);

await page.goto(`${BASE}/#events`, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
const kpi2 = await page.locator(".kpi").count();
say(kpi2 === 3, "KPI снова на месте после возврата");
console.log("ошибки:", errors.length ? errors.slice(0, 3) : "нет");
await browser.close();
