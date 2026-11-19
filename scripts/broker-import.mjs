#!/usr/bin/env node
/**
 * Импорт брокерских отчётов (xlsx) в общий формат операций.
 *
 *   node scripts/broker-import.mjs <файл.xlsx | папка> [--dry-run]
 *                                  [--out data/portfolio.json] [--csv data/import-broker.csv]
 *
 * Поддерживается Т-Инвестиции; для нового брокера нужен адаптер
 * в scripts/brokers/<broker>.mjs с функциями detect(wb) и parse(rows).
 *
 * Как считается денежный поток. В отчёте брокера деньги по сделке приходят
 * отдельной строкой «Покупка/продажа», комиссия — своей строкой. Поэтому
 * сделки импортируются без движения кэша (DoNotAdjustCash), а все строки
 * раздела «Операции с денежными средствами» переносятся как есть. Тогда
 * остаток совпадает с отчётом копейка в копейку — скрипт это проверяет.
 * Входящий остаток первого отчёта становится стартовым пополнением.
 */
import XLSX from "xlsx";
import { readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve, dirname, basename } from "node:path";
import { spawnSync } from "node:child_process";
import * as tinvest from "./brokers/tinvest.mjs";

const ADAPTERS = [tinvest];
const COLUMNS = [
  "Event",
  "Date",
  "Symbol",
  "Price",
  "Quantity",
  "Currency",
  "FeeTax",
  "Exchange",
  "NKD",
  "FeeCurrency",
  "DoNotAdjustCash",
  "External",
  "Note",
];

const args = process.argv.slice(2);
const target = args.find((a) => !a.startsWith("--"));
const flag = (n) => args.includes("--" + n);
const opt = (n, d) => {
  const i = args.indexOf("--" + n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const DRY = flag("dry-run");
const OUT = resolve(opt("out", "data/portfolio.json"));
const CSV = resolve(opt("csv", "data/import-broker.csv"));

if (!target) {
  console.error("Укажите файл .xlsx или папку с отчётами.");
  process.exit(1);
}

/* ------------------------------------------------------------ файлы ---- */
const files = [];
const collect = (p) => {
  const st = statSync(p);
  if (st.isDirectory()) {
    for (const name of readdirSync(p).sort()) if (/\.xlsx?$/i.test(name)) files.push(join(p, name));
  } else files.push(p);
};
collect(resolve(target));
console.log(`файлов: ${files.length}`);

/* ----------------------------------------------------------- разбор ---- */
const trades = new Map();
const cashOps = new Map();
const securities = new Map();
const reports = [];

for (const file of files) {
  const wb = XLSX.readFile(file);
  const found = ADAPTERS.map((a) => ({ a, d: a.detect(wb) })).find((x) => x.d);
  if (!found) {
    console.warn("  пропущен (неизвестный формат):", basename(file));
    continue;
  }
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[found.d.sheet], {
    header: 1,
    defval: "",
    blankrows: false,
  });
  const parsed = found.a.parse(rows);

  const head = rows.slice(0, 8).map((r) => String(r?.[0] || "")).join(" ");
  const period = head.match(/за период\s+(\d{2}\.\d{2}\.\d{4})\s*-\s*(\d{2}\.\d{2}\.\d{4})/);
  const balances = found.a.cashBalances ? found.a.cashBalances(rows) : [];
  const rub = balances.find((b) => b.currency === "RUB");
  reports.push({
    file: basename(file),
    from: period ? tinvest.isoDate(period[1]) : "",
    to: period ? tinvest.isoDate(period[2]) : "",
    incoming: rub ? rub.incoming : null,
    outgoing: rub ? rub.outgoing : null,
    trades: parsed.trades.length,
    cash: parsed.cash.length,
  });

  for (const t of parsed.trades) {
    const key = t._deal || `${t.Date}|${t.Symbol}|${t.Quantity}|${t.Price}`;
    if (!trades.has(key)) trades.set(key, t);
  }
  for (const c of parsed.cash) {
    const key = `${c.date}|${c.kind}|${c.amount.toFixed(2)}`;
    if (!cashOps.has(key)) cashOps.set(key, c);
  }
  for (const [k, v] of parsed.securities) if (!securities.has(k)) securities.set(k, v);
}

reports.sort((a, b) => (a.from || "").localeCompare(b.from || "") || (a.to || "").localeCompare(b.to || ""));
const first = reports[0];
const last = [...reports].sort((a, b) => (a.to || "").localeCompare(b.to || "")).pop();
const opening = first?.incoming ?? null;
const closing = last?.outgoing ?? null;

console.log(`сделок: ${trades.size} | денежных операций: ${cashOps.size} | бумаг: ${securities.size}`);
console.log(`период: ${first?.from} — ${last?.to}`);

/* -------------------------------------------- классификация операций --- */
const rows = [];
/* Внешние движения — это деньги инвестора. Расчёты по сделкам, комиссии и
   налоги двигают кэш, но вложенный капитал не меняют, иначе «Вложено»,
   прибыль и XIRR считаются по фиктивным пополнениям и выводам. */
const EXTERNAL_KIND =
  /^(Пополнение|Ввод средств|Зачисление денежных средств|Вывод|Вывод средств|Списание денежных средств)/i;
const INTERNAL_KIND = /^(Покупка\/продажа|Комиссия|Налог|Удержание)/i;

for (const t of trades.values()) {
  rows.push({
    Event: t.Event,
    Date: t.Date,
    Symbol: t.Symbol,
    Price: t.Price,
    Quantity: t.Quantity,
    Currency: t.Currency,
    FeeTax: t.FeeTax,
    Exchange: "MCX",
    NKD: t.NKD,
    FeeCurrency: t.Currency,
    DoNotAdjustCash: "True",
    External: "False",
    Note: t.Note,
  });
}

for (const d of tinvest.dividendFromNote([...cashOps.values()], securities)) {
  rows.push({
    Event: "DIVIDEND",
    Date: d.Date,
    Symbol: d.Symbol,
    Price: d.Price,
    Quantity: d.Quantity,
    Currency: "RUB",
    FeeTax: 0,
    Exchange: "MCX",
    NKD: 0,
    FeeCurrency: "RUB",
    DoNotAdjustCash: "False",
    External: "False",
    Note: `${d.Note} · ${d._qty} шт. × ${d.Price} ₽`,
  });
}

for (const c of cashOps.values()) {
  if (/Выплата доходов/i.test(c.kind)) continue;
  const isCharge = c.amount < 0;
  let external = false;
  if (EXTERNAL_KIND.test(c.kind)) external = true;
  else if (!INTERNAL_KIND.test(c.kind)) {
    console.warn(`  неизвестный вид операции «${c.kind}» — считаю внутренним движением`);
  }
  rows.push({
    Event: isCharge ? "CASH_OUT" : "CASH_IN",
    Date: c.date,
    Symbol: "RUB",
    Price: 1,
    Quantity: Math.abs(c.amount),
    Currency: "RUB",
    FeeTax: 0,
    Exchange: "",
    NKD: 0,
    FeeCurrency: "RUB",
    DoNotAdjustCash: "False",
    External: external ? "True" : "False",
    Note: c.kind,
  });
}

/* Входящий остаток становится стартовым пополнением, иначе кэш не сойдётся. */
if (opening !== null && opening > 0) {
  rows.push({
    Event: "CASH_IN",
    Date: first.from || first.to,
    Symbol: "RUB",
    Price: 1,
    Quantity: opening,
    Currency: "RUB",
    FeeTax: 0,
    Exchange: "",
    NKD: 0,
    FeeCurrency: "RUB",
    DoNotAdjustCash: "False",
    External: "True",
    Note: "Входящий остаток на начало первого отчёта",
  });
}

rows.sort((a, b) => a.Date.localeCompare(b.Date) || a.Event.localeCompare(b.Event));

/* --------------------------------------------------------- итоги ------ */
const sumBy = (ev) => rows.filter((r) => r.Event === ev).reduce((s, r) => s + r.Quantity, 0);
const buySum = rows.filter((r) => r.Event === "BUY").reduce((s, r) => s + r.Price * r.Quantity + r.NKD + r.FeeTax, 0);
const sellSum = rows.filter((r) => r.Event === "SELL").reduce((s, r) => s + r.Price * r.Quantity - r.NKD - r.FeeTax, 0);
const cashEffect = rows.reduce((s, r) => {
  if (r.Event === "DIVIDEND" || r.Event === "CASH_IN") return s + r.Quantity;
  if (r.Event === "CASH_OUT") return s - r.Quantity;
  return s;
}, 0);

const money = (v) => Math.round(v).toLocaleString("ru-RU");
console.log("\nоперации:");
console.log(`  покупки: ${rows.filter((r) => r.Event === "BUY").length} на ${money(buySum)} ₽`);
console.log(`  продажи: ${rows.filter((r) => r.Event === "SELL").length} на ${money(sellSum)} ₽`);
console.log(`  выплаты: ${rows.filter((r) => r.Event === "DIVIDEND").length} на ${money(sumBy("DIVIDEND"))} ₽`);
console.log(`  пополнения и прочие поступления: ${rows.filter((r) => r.Event === "CASH_IN").length} на ${money(sumBy("CASH_IN"))} ₽`);
console.log(`  списания (расчёты, комиссии): ${rows.filter((r) => r.Event === "CASH_OUT").length} на ${money(sumBy("CASH_OUT"))} ₽`);
console.log(`  бумаг с операциями: ${new Set(rows.filter((r) => r.Event === "BUY" || r.Event === "SELL").map((r) => r.Symbol)).size}`);

console.log("\nсверка денежного остатка:");
console.log(`  входящий остаток отчёта: ${money(opening ?? 0)} ₽ (учтён стартовым пополнением)`);
console.log(`  движение по нашим строкам: ${cashEffect >= 0 ? "+" : ""}${cashEffect.toFixed(2)} ₽`);
const expected = cashEffect;
console.log(`  расчётный исходящий: ${expected.toFixed(2)} ₽`);
console.log(`  остаток в отчёте: ${closing === null ? "—" : closing.toFixed(2) + " ₽"}`);
if (closing !== null) {
  const delta = expected - closing;
  console.log(`  расхождение: ${delta.toFixed(2)} ₽ ${Math.abs(delta) < 0.02 ? "— сходится" : "— ПРОВЕРИТЬ"}`);
}

/* --------------------------------------------------------- запись ----- */
if (DRY) {
  console.log("\nпервые 6 строк:");
  for (const r of rows.slice(0, 6))
    console.log(`  ${r.Date} ${r.Event.padEnd(8)} ${r.Symbol} ${r.Quantity} × ${r.Price} (${r.Note})`.slice(0, 130));
  console.log("\n--dry-run: файлы не записаны.");
  process.exit(0);
}

mkdirSync(dirname(CSV), { recursive: true });
const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
writeFileSync(CSV, [COLUMNS.join(","), ...rows.map((r) => COLUMNS.map((c) => esc(r[c])).join(","))].join("\n"), "utf8");
console.log(`\nсоздан ${CSV} — ${rows.length} строк`);

const importer = join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "snowball-import.mjs");
/* --offline пробрасываем дальше: нужен для проверок без сети. */
const extra = flag("offline") ? ["--offline"] : [];
const run = spawnSync(process.execPath, [importer, CSV, "--out", OUT, ...extra], { stdio: "inherit" });
process.exit(run.status || 0);
