/** Проверка разбора отчётов Т-Инвестиций на примерах из D:/Script/import. */
import XLSX from "xlsx";
import { existsSync, readdirSync } from "node:fs";
import * as t from "../scripts/brokers/tinvest.mjs";

const DIR = process.argv[2] || "D:/Script/import";
const say = (ok, m) => console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);

if (!existsSync(DIR)) {
  console.log(`  —  папка ${DIR} недоступна, проверка пропущена`);
  process.exit(0);
}
const files = readdirSync(DIR).filter((f) => f.endsWith(".xlsx"));
say(files.length > 0, `примеров отчётов: ${files.length}`);

const trades = new Map();
const cash = new Map();
const securities = new Map();
let opening = null;
let closing = null;
let minFrom = "9999";
let maxTo = "0000";

for (const f of files) {
  const wb = XLSX.readFile(`${DIR}/${f}`);
  const d = t.detect(wb);
  if (!d) {
    say(false, `формат не распознан: ${f}`);
    continue;
  }
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[d.sheet], {
    header: 1,
    defval: "",
    blankrows: false,
  });
  const p = t.parse(rows);
  const head = rows.slice(0, 8).map((r) => String(r?.[0] || "")).join(" ");
  const m = head.match(/за период\s+(\d{2}\.\d{2}\.\d{4})\s*-\s*(\d{2}\.\d{2}\.\d{4})/);
  const from = m ? t.isoDate(m[1]) : "";
  const to = m ? t.isoDate(m[2]) : "";
  if (from && from < minFrom) {
    minFrom = from;
    const rub = t.cashBalances(rows).find((b) => b.currency === "RUB");
    if (rub) opening = rub.incoming;
  }
  if (to && to > maxTo) {
    maxTo = to;
    const rub = t.cashBalances(rows).find((b) => b.currency === "RUB");
    if (rub) closing = rub.outgoing;
  }
  for (const x of p.trades) trades.set(x._deal || `${x.Date}${x.Symbol}`, x);
  for (const c of p.cash) cash.set(`${c.date}|${c.kind}|${c.amount.toFixed(2)}`, c);
  for (const [k, v] of p.securities) securities.set(k, v);
}

say(trades.size > 0, `сделок: ${trades.size}`);
say(cash.size > 0, `денежных операций: ${cash.size}`);
say(securities.size > 0, `бумаг в справочнике: ${securities.size}`);

const divs = t.dividendFromNote([...cash.values()], securities);
say(divs.length > 0, `выплат: ${divs.length}`);
say(
  divs.every((d) => d.Price > 0 && d.Quantity > 0 && /^[A-Z0-9]{4,12}$/.test(d.Symbol)),
  "у каждой выплаты есть тикер, цена на бумагу и сумма",
);
say(
  divs.every((d) => Math.abs(d.Price * d._qty - d.Quantity) < 0.02),
  "сумма выплаты = цена на бумагу × количество",
);

/* сверка денег: входящий остаток + все операции раздела 2 = исходящий */
let flow = opening || 0;
for (const c of cash.values()) flow += /Выплата доходов/i.test(c.kind) ? c.amount : c.amount;
const delta = flow - (closing || 0);
say(
  Math.abs(delta) < 0.02,
  `сверка остатка: расчёт ${flow.toFixed(2)} ₽, отчёт ${closing?.toFixed(2)} ₽, расхождение ${delta.toFixed(2)} ₽`,
);
say(
  divs.every((d) => cash.has(`${d.Date}|Выплата доходов по корпоративным действиям|${d.Quantity.toFixed(2)}`)),
  "выплаты не задваивают денежные операции",
);
console.log(`  период: ${minFrom} — ${maxTo}`);
