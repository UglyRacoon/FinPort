/**
 * Независимая сверка чисел приложения: считаем заново из data/portfolio.json
 * и печатаем то, что должно быть на экране.
 *
 *   node checks/numbers.mjs
 */
import { readFileSync } from "node:fs";

const d = JSON.parse(readFileSync("data/portfolio.json", "utf8"));
const f = (n, d2 = 2) =>
  Math.round(n * 10 ** d2) / 10 ** d2 === 0
    ? "0"
    : (Math.round(n * 10 ** d2) / 10 ** d2).toLocaleString("ru-RU", {
        minimumFractionDigits: d2,
        maximumFractionDigits: d2,
      });
const assert = (name, got, expect, tol = 1) => {
  const ok = Math.abs(got - expect) <= tol;
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}: ${f(got)} (ожидалось ${f(expect)})`);
  return ok;
};

const ops = d.ops;
const sum = (a) => a.reduce((s, v) => s + v, 0);

/* 5. Вложено = все пополнения минус все выводы */
const deposits = sum(ops.filter((o) => o.type === "Пополнение").map((o) => Math.abs(o.amount)));
const withdrawals = sum(ops.filter((o) => o.type === "Вывод").map((o) => Math.abs(o.amount)));
const invested = deposits - withdrawals;
console.log("1) Вложено");
assert("пополнения − выводы", invested, d.totals.netInvested);

/* Текущая стоимость = активы + кэш */
const value = sum(d.holdings.map((h) => h.value));
console.log("\n2) Текущая стоимость");
assert("сумма позиций и кэша", value, d.totals.value);
const cash = sum(d.holdings.filter((h) => h.kind === "Кэш").map((h) => h.value));
const positions = value - cash;
console.log(`   в том числе кэш ${f(cash)} ₽, бумаги ${f(positions)} ₽`);

/* 6. Прибыль */
console.log("\n3) Прибыль за всё время");
assert("стоимость − вложено", value - invested, 41739.08);

/* 7. XIRR */
const flows = [
  ...ops.filter((o) => o.type === "Пополнение").map((o) => ({ date: o.date, amount: -Math.abs(o.amount) })),
  ...ops.filter((o) => o.type === "Вывод").map((o) => ({ date: o.date, amount: Math.abs(o.amount) })),
].sort((a, b) => a.date.localeCompare(b.date));
const t0 = Date.parse(flows[0].date);
const npv = (r) =>
  [...flows, { date: d.asof, amount: value }].reduce(
    (s, c) => s + c.amount / Math.pow(1 + r, (Date.parse(c.date) - t0) / 86400000 / 365),
    0,
  );
let lo = -0.9999,
  hi = 5;
for (let i = 0; i < 200; i++) {
  const mid = (lo + hi) / 2;
  if (npv(mid) > 0) lo = mid;
  else hi = mid;
}
const rate = ((lo + hi) / 2) * 100;
const days = (Date.parse(d.asof) - t0) / 86400000;
console.log("\n4) Среднегодовая доходность (XIRR)");
assert("годовых, %", rate, 3.75, 0.02);
console.log(`   срок ${Math.round(days)} дней, правило «меньше года» не применяется`);

/* 8. Пассивный доход: только купоны и дивиденды, после налога */
const future = d.future;
const gross = sum(future.filter((x) => ["Дивиденды", "Купон"].includes(x.type)).map((x) => x.amount));
console.log("\n5) Пассивный доход за 12 месяцев");
assert("сумма до налога", gross, 53573.9, 30);
assert("после 13%", gross * 0.87, 46610, 30);
assert("% к стоимости бумаг", (gross * 0.87) / positions * 100, 3.1, 0.05);

/* Получено за 12 месяцев */
const to = Date.parse(d.asof);
const from = new Date(to);
from.setUTCMonth(from.getUTCMonth() - 12);
const inc = d.income.filter(
  (i) =>
    ["Дивиденды", "Купон"].includes(i.type) &&
    Date.parse(i.date) >= from.getTime() &&
    Date.parse(i.date) <= to,
);
const incNet = sum(inc.map((i) => i.amount - i.tax));
console.log("\n6) Получено за 12 месяцев");
assert("после налога", incNet, 111424, 5);
console.log(`   выплат: ${inc.length}`);

/* Дневное изменение: последние две точки графика */
const s = d.series["1Д"];
console.log("\n7) Изменение за последний торговый день");
const flowDay = d.periodMeta["1Д"].flow;
assert("последняя точка − предыдущая − пополнения", s[1] - s[0] - flowDay, 1762, 2);
console.log(`   ${d.periodMeta["1Д"].from} → ${d.periodMeta["1Д"].to}`);

/* Целостность */
console.log("\n8) Целостность данных");
assert("сумма весов позиций", sum(d.holdings.filter((h) => h.kind !== "Кэш").map((h) => h.value / positions)), 1, 0.0001);
assert("последняя точка «Все» = стоимость", d.series["Все"].at(-1), value, 1);
assert("операций", ops.length, 465, 0);
assert("будущих выплат", future.length, 174, 0);
const negQty = d.holdings.filter((h) => h.quantity < 0).length;
console.log(`   позиций с отрицательным количеством: ${negQty}`);
