/** Проверка сохранения: изменение в UI → FinPort.store.json → повторный запуск. */
import { chromium } from "playwright-core";
import { auth, api, deviceKey } from "./api.mjs";
import { existsSync, readFileSync } from "node:fs";

const BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const STORE = "FinPort.store.json";

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const say = (ok, msg) => console.log(`${ok ? "  ok  " : " FAIL "} ${msg}`);

// отклонение мусора
const bad = await api("/api/portfolio", {
  method: "PUT",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify([1, 2, 3]),
});
say(bad.status === 400, `PUT с массивом отклонён (${bad.status})`);

/* Чистое состояние: если бумага уже в избранном, клик снимет отметку. */
const snapshot = await (await api("/api/portfolio")).json();
await api("/api/portfolio", {
  method: "PUT",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ ...snapshot.personal, favorites: [] }),
});

await page.goto(`${BASE}/#portfolio`, { waitUntil: "networkidle" });
await page.waitForTimeout(400);
await page.click(".asset-table .security >> nth=0");
await page.waitForTimeout(300);
const ticker = (await page.textContent(".modal .asset-detail-head p"))?.split("·")[0].trim();
await page.click('.modal button[aria-label="В избранное"]');
await page.waitForTimeout(1200);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
// фильтр избранного
await page.click('button[aria-label="Только избранные"]');
await page.waitForTimeout(400);
const favCount = await page.locator(".asset-table .security").count();
say(favCount === 1, `избранное сохранено в интерфейсе (актив ${ticker}, найдено ${favCount})`);

await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(500);
await page.click('button[aria-label="Только избранные"]');
await page.waitForTimeout(400);
const afterReload = await page.locator(".asset-table .security").count();
say(afterReload === 1, `избранное сохранилось после перезагрузки (${afterReload})`);

say(existsSync(STORE), "создан файл FinPort.store.json");
if (existsSync(STORE)) {
  const store = JSON.parse(readFileSync(STORE, "utf8"));
  say(
    Array.isArray(store.favorites) && store.favorites.includes(ticker),
    `в файле есть избранное: ${JSON.stringify(store.favorites)}`,
  );
  say(store.mode === "imported", `режим портфеля сохранён: ${store.mode}`);
  say((store.holdings || []).length === 41, `в файле ${store.holdings?.length} активов`);
  say((store.ops || []).length === 465, `в файле ${store.ops?.length} операций`);
}

await browser.close();
