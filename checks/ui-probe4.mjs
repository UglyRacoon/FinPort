/** Геометрия четырёх мест: «Осталось», график инструмента, месяцы, календарь. */
import { chromium } from "playwright-core";
const BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const b = await chromium.launch({ executablePath: EXE, headless: true });
const p = await b.newPage({ viewport: { width: 1440, height: 950 } });
await p.goto(`${BASE}/#overview`, { waitUntil: "networkidle" });
await p.waitForTimeout(900);

console.log("=== 2. «Осталось» в блоке цели ===");
const goal = await p.evaluate(() => {
  const card = document.querySelector(".goal-card")?.getBoundingClientRect();
  const rem = document.querySelector(".goal-remaining")?.getBoundingClientRect();
  const label = document.querySelector(".goal-remaining span")?.getBoundingClientRect();
  const cs = document.querySelector(".goal-remaining") ? getComputedStyle(document.querySelector(".goal-remaining")) : null;
  return {
    cardLeft: card ? Math.round(card.left) : null,
    remLeft: rem ? Math.round(rem.left) : null,
    labelLeft: label ? Math.round(label.left) : null,
    padLeft: cs?.paddingLeft,
    insetLeft: rem && card ? Math.round(rem.left - card.left) : null,
  };
});
console.log(goal);

console.log("\n=== 3. График инструмента ===");
await p.goto(`${BASE}/#portfolio`, { waitUntil: "networkidle" });
await p.waitForTimeout(700);
await p.click(".asset-table .security >> nth=0");
await p.waitForTimeout(600);
const chart = await p.evaluate(() => {
  const modal = document.querySelector(".modal");
  const axis = [...(modal?.querySelectorAll(".y-axis span") || [])].map((s) => s.textContent?.trim());
  const marker = modal?.querySelector(".chart-marker");
  const mb = marker?.getBoundingClientRect();
  const plot = modal?.querySelector(".chart-plot")?.getBoundingClientRect();
  const tip = modal?.querySelector(".chart-tip");
  const mcs = marker ? getComputedStyle(marker) : null;
  return {
    axisLabels: axis,
    markerText: marker?.textContent,
    markerSize: mb ? `${Math.round(mb.width)}×${Math.round(mb.height)}` : null,
    markerFontSize: mcs?.fontSize,
    tipVisible: !!tip,
    plotH: plot ? Math.round(plot.height) : null,
    markerOverPlot: mb && plot ? Math.round(((mb.height * mb.width) / (plot.width * plot.height)) * 100) + "% площади" : null,
  };
});
console.log(chart);
await p.keyboard.press("Escape");

console.log("\n=== 4. Доходность по месяцам ===");
await p.goto(`${BASE}/#analytics`, { waitUntil: "networkidle" });
await p.waitForTimeout(900);
const bars = await p.evaluate(() => {
  const cols = [...document.querySelectorAll(".mb-col")];
  const base = document.querySelector(".mb-bars")?.getBoundingClientRect();
  return {
    count: cols.length,
    baseTop: base ? Math.round(base.top) : null,
    baseH: base ? Math.round(base.height) : null,
    bars: cols.map((c, i) => {
      const rect = c.getBoundingClientRect();
      const bar = c.querySelector("i");
      const r = bar?.getBoundingClientRect();
      return {
        i,
        cls: bar?.className,
        h: r ? Math.round(r.height) : 0,
        top: r ? Math.round(r.top - rect.top) : 0,
        bottom: r ? Math.round(rect.bottom - r.bottom) : 0,
      };
    }),
  };
});
console.log("столбцов:", bars.count, "| контейнер:", bars.baseH);
console.log(bars.bars.map((x) => `${x.i}:${x.cls} h=${x.h} top=${x.top} bottom=${x.bottom}`).join(" | "));

console.log("\n=== 5. Календарь выплат ===");
await p.goto(`${BASE}/#events`, { waitUntil: "networkidle" });
await p.waitForTimeout(900);
const cal = await p.evaluate(() => {
  const rows = [...document.querySelectorAll(".event-row")];
  const monthTag = document.querySelector(".month-nav b, .month-label, .calendar-tools b")?.textContent?.trim();
  return {
    rows: rows.length,
    dates: rows.map((r) => r.querySelector(".date-tile b")?.textContent + " " + r.querySelector(".date-tile span")?.textContent).slice(0, 10),
    month: monthTag,
  };
});
const data = await p.evaluate(async () => {
  const key = localStorage.getItem("pf_device_key") || "";
  const r = await fetch("/api/portfolio", { headers: { Authorization: "Bearer " + key } });
  const d = (await r.json()).personal;
  return { events: (d.events || []).length, future: (d.future || []).length, income: (d.income || []).length };
});
console.log("строк в календаре:", cal.rows, "| подпись месяца:", cal.month);
console.log("даты:", cal.dates.join(", "));
console.log("данные:", data);
await b.close();
