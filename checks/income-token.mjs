/** Проверка: выплаты из T-Invest видны в календаре, сообщение о токене честное. */
import { chromium } from "playwright-core";
const BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const say = (ok, m) => console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 2 });

await page.goto(`${BASE}/#events`, { waitUntil: "networkidle" });
await page.waitForTimeout(4000);

const kpi = await page.evaluate(() => ({
  passive: document.querySelector(".kpi-value")?.textContent?.trim(),
  cards: document.querySelectorAll(".kpi").length,
}));
say(!!kpi.passive && kpi.cards === 3, `KPI на месте: ${kpi.passive}`);

const rows = await page.locator(".event-row").count();
say(rows > 10, `выплат в списке: ${rows}`);

/* вкладка дивидендов */
await page.click('.tabs button:has-text("Дивиденды")');
await page.waitForTimeout(700);
const tokenOn = await page.evaluate(async () => (await (await fetch("/api/tinvest/status", { headers: { Authorization: "Bearer " + (localStorage.getItem("pf_device_key") || "") } })).json()).configured);
const notice = (await page.textContent(".panel .notice").catch(() => "")) || "";
const divRows = await page.locator(".event-row").count();
const hasTokenHint = /подключите токен/i.test(notice);
say(
  tokenOn ? !hasTokenHint : hasTokenHint,
  tokenOn
    ? `с токеном подсказка снята (строк ${divRows})`
    : `без токена предлагает подключить (строк ${divRows})`,
);
if (divRows === 0)
  say(
    /Объявленных выплат|подключите токен/i.test(notice),
    `пустой ответ корректен: ${notice.trim().slice(0, 80)}`,
  );
else say(true, `дивиденды показаны: ${divRows} строк`);

/* нижняя панель: скрывается вниз, возвращается вверх */
await page.click('.tabs button:has-text("Все")');
await page.waitForTimeout(300);
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForTimeout(600);
const before = await page.evaluate(() => {
  const nav = document.querySelector(".bottom-nav");
  return { hidden: document.querySelector(".app").classList.contains("nav-hidden"), transform: getComputedStyle(nav).transform };
});
say(!before.hidden, "до прокрутки панель видна");
await page.evaluate(() => window.scrollTo({ top: 1200, behavior: "instant" }));
await page.waitForTimeout(600);
const after = await page.evaluate(() => {
  const nav = document.querySelector(".bottom-nav");
  return {
    hidden: document.querySelector(".app").classList.contains("nav-hidden"),
    transform: getComputedStyle(nav).transform,
    opacity: getComputedStyle(nav).opacity,
  };
});
say(after.hidden && after.opacity !== "1", `при прокрутке вниз скрыта (opacity ${after.opacity})`);
await page.evaluate(() => window.scrollTo({ top: 300, behavior: "instant" }));
await page.waitForTimeout(600);
const back = await page.evaluate(() => ({
  hidden: document.querySelector(".app").classList.contains("nav-hidden"),
  opacity: getComputedStyle(document.querySelector(".bottom-nav")).opacity,
}));
say(!back.hidden && back.opacity === "1", `при прокрутке вверх вернулась (opacity ${back.opacity})`);

await page.screenshot({ path: "checks/shots/phone-events-token.png", fullPage: false });
await browser.close();
