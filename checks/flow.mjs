/**
 * Функциональные проверки интерфейса: навигация, фильтры, карточки,
 * подключение T-Invest, экспорт, переключение портфелей.
 *
 *   node checks/flow.mjs [url]
 */
import { chromium } from "playwright-core";

const BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? " — " + detail : ""}`);
};

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  acceptDownloads: true,
});
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 140)));

await page.goto(`${BASE}/#overview`, { waitUntil: "networkidle" });
await page.waitForTimeout(400);

/* 1. Импортированный портфель открыт по умолчанию */
const balance = (await page.textContent(".balance-number"))?.replace(/\s+/g, " ").trim();
/* Сумма меняется при обновлении цен — проверяем порядок и что это не демо. */
const balanceValue = Number((balance || "").replace(/[^\d]/g, ""));
check(
  "Обзор показывает импортированный портфель",
  balanceValue > 1000000 && balanceValue !== 2450680,
  balance,
);

/* 2. Данные не демонстрационные */
const footer = (await page.textContent("footer"))?.replace(/\s+/g, " ").trim();
check("В подвале статус личного портфеля", /вашего портфеля/i.test(footer || ""), footer?.slice(0, 60));

/* 3. Переключение периодов графика работает (реальный ряд) */
const before = await page.getAttribute(".balance .chart-plot", "aria-label").catch(() => null);
const chartSvg = await page.$(".balance .chart-area svg");
check("График построен по истории", !!chartSvg);
await page.click('.periods button:has-text("Все")');
await page.waitForTimeout(250);
const periodActive = await page.textContent(".periods button.active");
check("Переключение периода на «Все»", periodActive === "Все", periodActive || "");

/* 4. Навигация по всем разделам */
for (const [hash, heading] of [
  ["portfolio", "Мой портфель"],
  ["analytics", "Аналитика"],
  ["events", "История выплат"],
  ["trades", "История сделок"],
  ["reports", "Мои отчёты"],
  ["settings", "Настройки"],
]) {
  await page.goto(`${BASE}/#${hash}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(250);
  const h1 = (await page.textContent("h1"))?.trim();
  check(`Раздел ${hash}`, h1 === heading, h1 || "нет h1");
}

/* 5. Портфель: поиск, фильтр по типу, сортировка */
await page.goto(`${BASE}/#portfolio`, { waitUntil: "networkidle" });
await page.waitForTimeout(300);
const allRows = await page.locator(".asset-table .security").count();
check("В портфеле 41 актив", allRows === 41, String(allRows));
await page.fill('.search input', "SBER");
await page.waitForTimeout(300);
const qty = await page.locator(".asset-table .security").count();
check("Поиск по тикеру сужает список", qty === 1, String(qty));
await page.fill('.search input', "");
await page.waitForTimeout(200);
await page.click('.tabs button:has-text("Облигации")');
await page.waitForTimeout(300);
const bonds = await page.locator(".asset-table .security").count();
check("Фильтр «Облигации»", bonds === 28, String(bonds));
await page.click('.tabs button:has-text("Все")');
await page.waitForTimeout(200);

/* 6. Карточка актива */
await page.click(".asset-table .security >> nth=0");
await page.waitForTimeout(300);
const modal = await page.textContent(".modal h2");
const detailRows = await page.locator(".modal .detail-row").count();
check("Карточка актива открывается", !!modal && detailRows >= 6, `${modal} · строк ${detailRows}`);
await page.click(".modal .icon-button");
await page.waitForTimeout(200);

/* 7. История выплат: фильтр и группировка по месяцам */
await page.goto(`${BASE}/#events`, { waitUntil: "networkidle" });
await page.waitForTimeout(300);
const groups = await page.locator(".income-group").count();
const evRows = await page.locator(".event-row").count();
check("История выплат сгруппирована по месяцам", groups >= 3 && evRows > 15, `месяцев ${groups}, выплат ${evRows}`);
await page.click('.tabs button:has-text("Купоны и погашения")');
await page.waitForTimeout(300);
const coupons = await page.locator(".event-row").count();
check("Фильтр купонов применяется", coupons > 0, `купонов ${coupons} из ${evRows}`);
await page.click('.tabs button:has-text("Все")');

/* 8. Операции: фильтры и «показать ещё» */
await page.goto(`${BASE}/#trades`, { waitUntil: "networkidle" });
await page.waitForTimeout(300);
const opsCount = await page.locator(".list-line").count();
check("Журнал операций (60 на страницу)", opsCount === 60, String(opsCount));
await page.click('.tabs button:has-text("Выплаты")');
await page.waitForTimeout(300);
const payRows = await page.locator(".list-line").count();
check("Фильтр выплат", payRows > 10 && payRows <= 60, String(payRows));
await page.click('.tabs button:has-text("Все")');
await page.waitForTimeout(200);
await page.click(".table-foot");
await page.waitForTimeout(300);
const more = await page.locator(".list-line").count();
check("«Показать ещё» добавляет операции", more === 120, String(more));

/* 9. Настройки: подключение T-Invest */
await page.goto(`${BASE}/#settings`, { waitUntil: "networkidle" });
await page.waitForTimeout(500);
const tokenBefore = await page.evaluate(async () => (await (await fetch("/api/tinvest/status", { headers: { Authorization: "Bearer " + (localStorage.getItem("pf_device_key") || "") } })).json()));
const hadToken = !!tokenBefore.configured;
const statusText = (await page.textContent(".provider p"))?.replace(/\s+/g, " ");
check(
  "Состояние соединения показано верно",
  hadToken ? /подключено/i.test(statusText || "") : /не задан/i.test(statusText || ""),
  (hadToken ? "подключено: " : "без токена: ") + (statusText || ""),
);
await page.fill('.settings-panel input[type="password"]', "t." + "B".repeat(60));
await page.click('button:has-text("Подключить")');
await page.waitForTimeout(3000);
const errText = (await page.textContent(".settings-panel .error").catch(() => "")) || "";
check("Неверный токен даёт понятную ошибку", /не приняли токен|не принят/i.test(errText), errText.slice(0, 80));
const tokenAfter = await page.evaluate(async () => (await (await fetch("/api/tinvest/status", { headers: { Authorization: "Bearer " + (localStorage.getItem("pf_device_key") || "") } })).json()));
check(
  hadToken ? "Неверный токен не заменил рабочий" : "После отказа токен не сохранён",
  hadToken
    ? !!tokenAfter.configured && (tokenAfter.accounts?.length || 0) === (tokenBefore.accounts?.length || 0)
    : !tokenAfter.configured,
  tokenAfter.configured ? `подключено, счётов ${tokenAfter.accounts?.length || 0}` : "токена нет",
);

/* 10. Обновление котировок без токена */
await page.click('button:has-text("Обновить котировки")');
await page.waitForTimeout(1500);
const syncMsg = (await page.textContent(".settings-panel .notice").catch(() => "")) || "";
check("Котировки обновляются без токена (MOEX)", /Котировки обновлены|обновлены/i.test(syncMsg), syncMsg.slice(0, 90));

/* 11. Экспорт CSV */
await page.goto(`${BASE}/#reports`, { waitUntil: "networkidle" });
await page.waitForTimeout(300);
const [download] = await Promise.all([
  page.waitForEvent("download", { timeout: 8000 }).catch(() => null),
  page.click('button:has-text("Скачать CSV")'),
]);
check("Экспорт CSV скачивается", !!download, download?.suggestedFilename() || "нет файла");

/* 12. Нижнее меню открывается на телефоне */
await page.goto(`${BASE}/#overview`, { waitUntil: "networkidle" });
await page.waitForTimeout(300);
/* Панель прячется при прокрутке вниз — возвращаемся наверх, как пользователь. */
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForTimeout(500);
await page.click(".bottom-nav button:has-text('Меню')");
await page.waitForTimeout(350);
const menuOpen = await page.locator(".sidebar.mobile-open").count();
check("Мобильное меню открывается", menuOpen === 1);
await page.click(".nav-link:has-text('Портфель')");
await page.waitForTimeout(300);
check("Переход из меню работает", (await page.textContent("h1"))?.trim() === "Мой портфель");

/* 13. Контент не прячется под нижней панелью */
await page.goto(`${BASE}/#trades`, { waitUntil: "networkidle" });
await page.waitForTimeout(300);
await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
await page.waitForTimeout(400);
const gap = await page.evaluate(() => {
  const nav = document.querySelector(".bottom-nav")?.getBoundingClientRect();
  const items = [...document.querySelectorAll("main *")].filter((el) => el.getBoundingClientRect().height > 10);
  const last = items.reduce((m, el) => Math.max(m, el.getBoundingClientRect().bottom), 0);
  return nav ? Math.round(nav.top - last) : null;
});
check("Последний блок не перекрыт нижней панелью", gap !== null && gap >= -2, `зазор ${gap}px`);

await ctx.close();
await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\nпроверок: ${results.length}, провалено: ${failed.length}`);
if (errors.length) console.log("ошибки страницы:", [...new Set(errors)].slice(0, 5));
process.exit(failed.length ? 1 : 0);
