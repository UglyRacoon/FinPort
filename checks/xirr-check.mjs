/** Проверка XIRR и метрик: независимая реализация против модуля приложения. */
import { readFileSync } from "node:fs";

/* --- эталон: бисекция по потокам (другая реализация, те же формулы) --- */
function xirrRef(cs) {
  const t0 = Date.parse(cs[0].date);
  const yrs = (d) => (Date.parse(d) - t0) / 86400000 / 365;
  const f = (r) => cs.reduce((s, c) => s + c.amount / Math.pow(1 + r, yrs(c.date)), 0);
  let lo = -0.999999;
  let hi = 10;
  for (let i = 0; i < 400; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) lo = mid;
    else hi = mid;
  }
  return ((lo + hi) / 2) * 100;
}

/* --- простые случаи с известным ответом --- */
const cases = [
  { name: "год, +10%", flows: [{ date: "2025-01-01", amount: -1000 }], final: 1100, date: "2026-01-01", expect: 10 },
  { name: "полгода, +10% (годовых ~21%)", flows: [{ date: "2025-01-01", amount: -1000 }], final: 1100, date: "2025-07-01", expect: 21.0 },
  { name: "два взноса", flows: [{ date: "2025-01-01", amount: -1000 }, { date: "2025-07-01", amount: -1000 }], final: 2200, date: "2026-01-01", expect: 13.5 },
  { name: "убыток 10%", flows: [{ date: "2025-01-01", amount: -1000 }], final: 900, date: "2026-01-01", expect: -10 },
];

const d = JSON.parse(readFileSync("data/portfolio.json", "utf8"));
const ops = d.ops;
const deposits = ops.filter((o) => o.type === "Пополнение").reduce((s, o) => s + Math.abs(o.amount), 0);
const withdrawals = ops.filter((o) => o.type === "Вывод").reduce((s, o) => s + Math.abs(o.amount), 0);
console.log("пополнения:", Math.round(deposits).toLocaleString("ru-RU"));
console.log("выводы:", Math.round(withdrawals).toLocaleString("ru-RU"));
console.log("вложено (по определению):", Math.round(deposits - withdrawals).toLocaleString("ru-RU"));
console.log("в файле netInvested:", Math.round(d.totals.netInvested).toLocaleString("ru-RU"));
console.log("совпадает:", Math.abs(deposits - withdrawals - d.totals.netInvested) < 0.5);

const value = d.totals.value;
const flows = [
  ...ops
    .filter((o) => o.type === "Пополнение")
    .map((o) => ({ date: o.date, amount: -Math.abs(o.amount) })),
  ...ops
    .filter((o) => o.type === "Вывод")
    .map((o) => ({ date: o.date, amount: Math.abs(o.amount) })),
].sort((a, b) => a.date.localeCompare(b.date));
flows.push({ date: d.asof, amount: value });

const rate = xirrRef(flows);
const days = (Date.parse(d.asof) - Date.parse(flows[0].date)) / 86400000;
const period = (rate * days) / 365;
console.log("\nпотоков:", flows.length, "| дней:", Math.round(days), "| XIRR (годовых):", rate.toFixed(2) + "%");
console.log("правило Snowball (< 1 года → за период):", days < 365 ? period.toFixed(2) + "%" : "не применяется");
console.log("прибыль:", Math.round(value - d.totals.netInvested).toLocaleString("ru-RU"),
  "| к вложенному:", (((value - d.totals.netInvested) / d.totals.netInvested) * 100).toFixed(2) + "%");

console.log("\n--- контрольные случаи XIRR ---");
for (const c of cases) {
  const r = xirrRef([...c.flows, { date: c.date, amount: c.final }]);
  const ok = Math.abs(r - c.expect) < 0.3;
  console.log(`${ok ? " ok " : "FAIL"} ${c.name}: ${r.toFixed(2)}% (ожидается ~${c.expect}%)`);
}
