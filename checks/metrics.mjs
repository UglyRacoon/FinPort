/** Проверка расчётов в интерфейсе: знаки, цвета, метрики по определениям. */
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

await page.goto(`${BASE}/#overview`, { waitUntil: "networkidle" });
await page.waitForTimeout(700);

/* --- 1. Знак и цвет по периодам совпадают --- */
const palette = await page.evaluate(() => {
  const probe = document.createElement("span");
  probe.innerHTML = '<i class="positive">+</i><i class="negative">−</i>';
  document.body.appendChild(probe);
  const [pos, neg] = probe.querySelectorAll("i");
  const out = {
    positive: getComputedStyle(pos).color,
    negative: getComputedStyle(neg).color,
  };
  probe.remove();
  return out;
});
console.log("=== Стоимость портфеля по периодам ===");
for (const p of ["1Д", "1Н", "1М", "1Г", "Все"]) {
  await page.click(`.periods button:has-text("${p}")`);
  await page.waitForTimeout(250);
  const info = await page.evaluate(() => {
    const amount = document.querySelector(".change-amount");
    const percent = document.querySelector(".change-percent");
    const color = (el) => getComputedStyle(el).color;
    const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
    return {
      amount: text(amount),
      percent: text(percent),
      amountColor: amount ? color(amount) : "",
      percentColor: percent ? color(percent) : "",
      label: text(document.querySelector(".balance-change .tiny")),
    };
  });
  const negativeAmount = info.amount.startsWith("−");
  const negativePercent = info.percent.startsWith("−");
  const amountOk =
    (negativeAmount && info.amountColor === palette.negative) ||
    (!negativeAmount && info.amountColor === palette.positive);
  const percentOk =
    (negativePercent && info.percentColor === palette.negative) ||
    (!negativePercent && info.percentColor === palette.positive);
  const signsAgree = negativeAmount === negativePercent;
  say(
    amountOk && percentOk && signsAgree,
    `${p}: сумма ${info.amount} (${info.amountColor}), % ${info.percent} (${info.percentColor}) — ${info.label}`,
  );
}

/* --- 2. Дневное изменение --- */
const dayLine = (await page.textContent(".balance-day"))?.replace(/\s+/g, " ").trim();
say(!!dayLine && /торговый день/.test(dayLine), `строка дневного изменения: ${dayLine}`);

/* --- 3. Метрики портфеля --- */
await page.goto(`${BASE}/#portfolio`, { waitUntil: "networkidle" });
await page.waitForTimeout(500);
const metrics = await page.evaluate(() =>
  [...document.querySelectorAll(".metric")].map((m) => ({
    label: m.querySelector("span")?.textContent?.trim(),
    value: m.querySelector("b")?.textContent?.trim(),
    sub: m.querySelector(".metric-sub")?.textContent?.trim(),
  })),
);
for (const m of metrics) console.log(`   ${m.label}: ${m.value}${m.sub ? " · " + m.sub : ""}`);
say(metrics[0]?.label === "Текущая стоимость", "первая метрика — текущая стоимость");
say(metrics[1]?.label === "Вложено", "вторая метрика — вложено");
say(metrics[2]?.label?.includes("Прибыль"), "третья метрика — прибыль");

/* --- 4. Цель: остаток --- */
await page.goto(`${BASE}/#overview`, { waitUntil: "networkidle" });
await page.waitForTimeout(400);
const goal = (await page.textContent(".goal-remaining"))?.replace(/\s+/g, " ").trim();
say(!!goal && /Осталось|достигнута/.test(goal), `блок цели: ${goal}`);

/* --- 5. Календарь: KPI, будущие выплаты, диаграмма --- */
await page.goto(`${BASE}/#events`, { waitUntil: "networkidle" });
await page.waitForTimeout(900);
const kpis = await page.evaluate(() =>
  [...document.querySelectorAll(".kpi")].map((k) => ({
    title: k.querySelector(".kpi-title")?.textContent?.trim(),
    value: k.querySelector(".kpi-value")?.textContent?.trim(),
    lines: [...k.querySelectorAll(".kpi-line")].map((l) => l.textContent.trim()),
  })),
);
console.log("=== KPI ===");
for (const k of kpis) console.log(`   ${k.title}: ${k.value} | ${k.lines.join(" · ")}`);
say(kpis.length === 3, "три KPI-карточки");
say(/Пассивный доход/.test(kpis[0]?.title || ""), "первая карточка — пассивный доход");
say(/доходность/i.test(kpis[2]?.title || ""), "третья карточка — среднегодовая доходность");

const bars = await page.locator(".bar").count();
say(bars > 5, `столбцов на диаграмме: ${bars}`);
const futureRows = await page.locator(".event-row").count();
say(futureRows > 10, `будущих выплат в списке: ${futureRows}`);
const tabPast = await page.locator('.segmented button:has-text("Прошлые")').count();
say(tabPast === 1, "переключатель «Прошлые» есть");

/* --- 6. Переключение метрики и группировки --- */
await page.selectOption(".chart-controls select:nth-of-type(1)", "Доходность");
await page.waitForTimeout(400);
const axis = await page.evaluate(() =>
  [...document.querySelectorAll(".bars-axis span")].map((s) => s.textContent),
);
say(
  axis.every((a) => a.includes("%")),
  `ось в процентах: ${axis.join(" / ")}`,
);
await page.selectOption(".chart-controls select:nth-of-type(2)", "По секторам");
await page.waitForTimeout(400);
const sectors = await page.locator(".bar-label").count();
say(sectors > 3, `группировка по секторам: ${sectors} столбцов`);
await page.selectOption(".chart-controls select:nth-of-type(2)", "По активам");
await page.waitForTimeout(300);

/* --- 7. Прошлые выплаты --- */
await page.click('.segmented button:has-text("Прошлые")');
await page.waitForTimeout(500);
const pastRows = await page.locator(".event-row").count();
say(pastRows > 10, `прошлых выплат в списке: ${pastRows}`);

/* --- 8. Подсказки --- */
await page.click(".tip-button >> nth=0");
await page.waitForTimeout(300);
const bubble = await page.locator(".tip-bubble").count();
say(bubble === 1, "подсказка открывается");

console.log("\nошибки страницы:", errors.length ? errors.slice(0, 3) : "нет");
await browser.close();
