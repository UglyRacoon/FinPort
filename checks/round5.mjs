/** Проверка всех шести правок этой итерации. */
import { chromium } from "playwright-core";
const BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const say = (ok, m) => console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const errors = [];

/* 2. ₽ не переносится ни на одной ширине */
console.log("=== 2. Знак валюты в карточках ===");
for (const w of [320, 360, 390, 480, 768, 1024, 1440]) {
  const page = await browser.newPage({ viewport: { width: w, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${BASE}/#portfolio`, { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  const r = await page.evaluate(() => {
    const b = document.querySelector(".metric b");
    const em = b?.querySelector("em");
    const span = b?.querySelector("i");
    const h = b?.getBoundingClientRect().height || 0;
    return {
      lines: em ? Math.round(em.getBoundingClientRect().height / parseFloat(getComputedStyle(b).lineHeight)) : 0,
      sameLine: em && span
        ? Math.abs(em.getBoundingClientRect().bottom - span.getBoundingClientRect().bottom) < 6
        : false,
      overflow: b ? b.scrollWidth - b.clientWidth : 0,
      h,
    };
  });
  say(
    r.lines <= 1 && r.sameLine && r.overflow <= 1,
    `${w}px: строк ${r.lines}, символ на той же строке: ${r.sameLine}, переполнение ${r.overflow}px`,
  );
  await page.close();
}

const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on("pageerror", (e) => errors.push(e.message));

/* 3. Период запоминается */
console.log("\n=== 3. Таймфрейм ===");
await page.goto(`${BASE}/#overview`, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.click('.periods button:has-text("Все")');
await page.waitForTimeout(400);
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(900);
const afterReload = await page.textContent(".periods button.active");
say(afterReload === "Все", `после перезагрузки активен «${afterReload}»`);
await page.goto(`${BASE}/#analytics`, { waitUntil: "networkidle" });
await page.waitForTimeout(900);
const onAnalytics = await page.textContent(".periods button.active");
say(onAnalytics === "Все", `на другой вкладке активен «${onAnalytics}»`);
await page.click('.periods button:has-text("1М")');
await page.waitForTimeout(300);

/* 1. Пунктир средней цены в карточке актива */
console.log("\n=== 1. Средняя цена на карточке актива ===");
await page.goto(`${BASE}/#portfolio`, { waitUntil: "networkidle" });
await page.waitForTimeout(900);
await page.click(".asset-table .security >> nth=0");
await page.waitForTimeout(600);
const marker = await page.evaluate(() => {
  const m = document.querySelector(".modal .chart-marker");
  const dash = [...document.querySelectorAll(".modal .chart-area line")].find(
    (l) => (l.getAttribute("stroke-dasharray") || "").includes("7"),
  );
  return {
    hasMarker: !!m,
    label: m?.querySelector("span")?.textContent?.trim(),
    value: m?.querySelector("b")?.textContent?.trim(),
    dashed: !!dash,
    top: m ? Math.round(m.getBoundingClientRect().top - m.parentElement.getBoundingClientRect().top) : -1,
  };
});
say(marker.hasMarker && marker.dashed, `пунктир и подпись: «${marker.label}» ${marker.value} (y=${marker.top})`);
const avgText = await page.evaluate(() => {
  const rows = [...document.querySelectorAll(".modal .detail-row")];
  const row = rows.find((r) => r.textContent.includes("Средняя цена покупки"));
  return row?.querySelector("b")?.textContent?.trim();
});
say(
  !!avgText &&
    (marker.value || "").split("·")[0].replace(/[\s\u00A0]/g, "") ===
      avgText.replace(/[\s\u00A0]/g, ""),
  `подпись совпадает со средней ценой покупки: ${avgText}`,
);
await page.keyboard.press("Escape");

/* 6. Новые графики */
console.log("\n=== 6. Дополнительные графики ===");
await page.goto(`${BASE}/#analytics`, { waitUntil: "networkidle" });
await page.waitForTimeout(1000);
const charts = await page.evaluate(() => ({
  ddPath: (document.querySelector(".dd-wrap path")?.getAttribute("d") || "").length,
  ddValue: document.querySelector(".dd-foot b")?.textContent?.trim(),
  bars: document.querySelectorAll(".mb-col").length,
  barUp: document.querySelectorAll(".mb-col i.up").length,
  barDown: document.querySelectorAll(".mb-col i.down").length,
}));
say(charts.ddPath > 100, `график просадки: путь ${charts.ddPath} символов, худшая ${charts.ddValue}`);
say(charts.bars >= 6, `столбцы по месяцам: ${charts.bars} (вверх ${charts.barUp}, вниз ${charts.barDown})`);

/* 5. Интервал автообновления */
console.log("\n=== 5. Настройка автообновления ===");
await page.goto(`${BASE}/#settings`, { waitUntil: "networkidle" });
await page.waitForTimeout(900);
const hasRefresh = await page.locator('h3:has-text("Автообновление данных")').count();
say(hasRefresh === 1, "раздел автообновления в настройках");
const inputs = await page.evaluate(() => {
  const sub = [...document.querySelectorAll("h3")].find((h) => h.textContent.includes("Автообновление"));
  const panel = sub?.closest("form");
  return panel ? [...panel.querySelectorAll('input[type="number"]')].map((i) => i.value) : [];
});
say(inputs.length >= 3, `поля интервала: ${inputs.join(", ")}`);
await page.fill('.settings-panel input[type="number"] >> nth=2', "1");
await page.fill('.settings-panel input[type="number"] >> nth=3', "15");
await page.click('button:has-text("Сохранить настройки")');
await page.waitForTimeout(1500);
const saved = await page.evaluate(async () => (await (await fetch("/api/portfolio")).json()).personal.refresh);
say(saved?.hours === 1 && saved?.minutes === 15, `сохранено: ${JSON.stringify(saved)}`);

console.log("\nошибки страницы:", errors.length ? errors.slice(0, 3) : "нет");
await browser.close();
