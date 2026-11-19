/**
 * Скриншоты для README — в демонстрационном портфеле, чтобы в публичном
 * репозитории не оказалось личных сумм. В конце возвращает личный портфель.
 */
import { chromium } from "playwright-core";
import { auth, api, deviceKey } from "./api.mjs";
import { mkdirSync, copyFileSync } from "node:fs";

const BASE = process.argv[2] || "http://127.0.0.1:8787";
const MOCK = "http://127.0.0.1:8799/v1";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const OUT = "docs/img";
mkdirSync(OUT, { recursive: true });
copyFileSync("public/favicon.svg", OUT + "/icon.svg");

const shots = [
  { route: "overview", name: "overview" },
  { route: "portfolio", name: "portfolio" },
  { route: "analytics", name: "analytics" },
  { route: "events", name: "calendar" },
  { route: "ai", name: "assistant" },
  { route: "settings", name: "settings" },
];

const browser = await chromium.launch({ executablePath: EXE, headless: true });

/* демо-режим, чтобы на снимках не было личных сумм */
const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
const page = await ctx.newPage();
await page.goto(`${BASE}/#overview`, { waitUntil: "networkidle" });
await page.waitForTimeout(1200);
await page.click(".account-select");
await page.waitForTimeout(300);
await page.click('.picker-menu button:has-text("Основной портфель")');
await page.waitForTimeout(1500);
const demoValue = (await page.textContent(".balance-number"))?.trim();
console.log("демо-портфель:", demoValue);

/* ИИ на моке, чтобы на снимке был диалог */
await api("/api/ai/config", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ baseUrl: MOCK, model: "gpt-4o-mini", apiKey: "demo-key" }),
});
await page.goto(`${BASE}/#ai`, { waitUntil: "networkidle" });
await page.waitForTimeout(1200);
await page.fill(".ai-form input", "Что в портфеле самое рискованное?");
await page.click('.ai-form button[aria-label="Отправить"]');
await page.waitForTimeout(2500);

for (const s of shots) {
  await page.goto(`${BASE}/#${s.route}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(s.route === "ai" ? 1500 : 900);
  if (s.route === "ai") {
    // диалог живёт в состоянии страницы — восстанавливаем после перехода
    await page.fill(".ai-form input", "Что в портфеле самое рискованное?");
    await page.click('.ai-form button[aria-label="Отправить"]');
    await page.waitForTimeout(2500);
  }
  /* Панель брокера не снимаем: в публичном репозитории не должно быть
     даже частичных номеров счетов. */
  if (s.route === "settings")
    await page.addStyleTag({
      content: ".settings-panel:first-of-type{display:none}",
    });
  await page.screenshot({ path: `${OUT}/${s.name}-desktop.png`, fullPage: false });
  console.log("снято:", s.name, "desktop");
}

/* мобильные */
const m = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
});
const mp = await m.newPage();
for (const s of shots.slice(0, 5)) {
  await mp.goto(`${BASE}/#${s.route}`, { waitUntil: "networkidle" });
  await mp.waitForTimeout(900);
  await mp.screenshot({ path: `${OUT}/${s.name}-mobile.png`, fullPage: false });
  console.log("снято:", s.name, "mobile");
}

/* уборка: ИИ отключаем, портфель возвращаем личный */
await api("/api/ai/config", { method: "DELETE" });
await page.goto(`${BASE}/#overview`, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.click(".account-select");
await page.waitForTimeout(300);
await page.click('.picker-menu button:has-text("Мой портфель")');
await page.waitForTimeout(1500);
const back = (await page.textContent(".balance-number"))?.trim();
console.log("вернули личный портфель:", back);
await browser.close();
