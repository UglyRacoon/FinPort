/** Проверка страницы ИИ в интерфейсе и панели в настройках. */
import { chromium } from "playwright-core";
const BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const say = (ok, m) => console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

await page.goto(`${BASE}/#ai`, { waitUntil: "networkidle" });
await page.waitForTimeout(1200);
const h1 = (await page.textContent("h1"))?.trim();
say(h1 === "ИИ-помощник", `заголовок страницы: ${h1}`);
const empty = await page.locator(".ai-empty").count();
say(empty === 1, "показано состояние «не подключён»");
const facts = await page.locator(".ai-facts .detail-row").count();
say(facts === 3, `факты о возможностях: ${facts}`);

/* переход в настройки из пустого состояния */
await page.click('.ai-empty button:has-text("Перейти в настройки")');
await page.waitForTimeout(900);
const h1s = (await page.textContent("h1"))?.trim();
say(h1s === "Настройки", "кнопка ведёт в настройки");
const aiPanel = await page.locator('.settings-panel:has-text("ИИ-помощник")').count();
say(aiPanel === 1, "панель ИИ есть в настройках");
const fields = await page.evaluate(() => {
  const panel = [...document.querySelectorAll(".settings-panel")].find((p) =>
    p.textContent.includes("ИИ-помощник"),
  );
  return panel ? [...panel.querySelectorAll("input")].map((i) => i.type) : [];
});
say(fields.length === 3, `полей в панели: ${fields.length} (${fields.join(", ")})`);

/* мобильная версия */
const m = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 2 });
await m.goto(`${BASE}/#ai`, { waitUntil: "networkidle" });
await m.waitForTimeout(1000);
const overflow = await m.evaluate(
  () => document.documentElement.scrollWidth - window.innerWidth,
);
say(overflow <= 0, `горизонтальное переполнение на 390px: ${overflow}px`);
await m.screenshot({ path: "checks/shots/phone-ai.png", fullPage: true });

/* пункт меню */
await page.goto(`${BASE}/#overview`, { waitUntil: "networkidle" });
await page.waitForTimeout(600);
const navItem = await page.locator('.nav-link:has-text("ИИ-помощник")').count();
say(navItem >= 1, "пункт в боковом меню есть");

console.log("ошибки:", errors.length ? errors.slice(0, 3) : "нет");
await browser.close();
