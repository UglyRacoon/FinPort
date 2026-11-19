/** Проверка чата в интерфейсе на мок-провайдере + очистка. */
import { chromium } from "playwright-core";
import { auth, api, deviceKey } from "./api.mjs";
const BASE = process.argv[2] || "http://127.0.0.1:8787";
const MOCK = "http://127.0.0.1:8799/v1";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const say = (ok, m) => console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);

await api("/api/ai/config", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ baseUrl: MOCK, model: "mock-model", apiKey: "test-key" }),
});

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

await page.goto(`${BASE}/#ai`, { waitUntil: "networkidle" });
await page.waitForTimeout(1200);
const chat = await page.locator(".ai-chat").count();
say(chat === 1, "подключённый ИИ показывает чат");
const chips = await page.locator(".ai-suggestions button").count();
say(chips === 4, `подсказок для старта: ${chips}`);

/* вопрос через поле ввода */
await page.fill(".ai-form input", "Что в портфеле самое рискованное?");
await page.click('.ai-form button[aria-label="Отправить"]');
await page.waitForTimeout(2500);
const msgs = await page.locator(".ai-msg").count();
say(msgs >= 2, `сообщений в диалоге: ${msgs} (вопрос и ответ)`);
const bubbles = await page.locator(".ai-text").count();
say(bubbles >= 1, "ответ отрисован");
const bold = await page.locator(".ai-text b").count();
say(bold >= 1, `жирный текст в ответе: ${bold} фрагментов`);
const lists = await page.locator(".ai-text li").count();
say(lists >= 2, `пунктов списка: ${lists}`);

/* кнопка разбора */
await page.click('button:has-text("Разобрать портфель")');
await page.waitForTimeout(3000);
const after = await page.locator(".ai-msg").count();
say(after > msgs, `после разбора сообщений: ${after}`);
await page.screenshot({ path: "checks/shots/desktop-ai.png", fullPage: false });

await api("/api/ai/config", { method: "DELETE" });
console.log("ошибки:", errors.length ? errors.slice(0, 3) : "нет");
await browser.close();
