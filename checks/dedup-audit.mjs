/** Какие операции январского отчёта Сбербанка совпали с уже сохранёнными. */
import { readFileSync, existsSync } from "node:fs";

const clean = (s) => String(s ?? "").replace(/&nbsp;/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const num = (s) => {
  let v = clean(s).replace(/\s/g, "");
  if (v.includes(",") && v.includes(".")) v = v.replace(/,/g, "");
  else if (v.includes(",")) v = v.replace(",", ".");
  v = v.replace(/[^\d.-]/g, "");
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const iso = (s) => {
  const m = clean(s).match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : "";
};

const html = readFileSync("D:/Script/import/S226ZW5_01012026_31012026.html", "utf8");
const tables = [...html.matchAll(/<table[\s\S]*?<\/table>/g)].map((m) => m[0]);
const rowsOf = (t) =>
  [...t.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((r) =>
    [...r[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => clean(c[1])),
  );

const reports = [];
for (const t of tables) {
  const rows = rowsOf(t);
  const head = rows.find((r) => r.filter(Boolean).length >= 4) || [];
  const col = (n) => head.findIndex((h) => h.startsWith(n));
  if (head.some((h) => h.startsWith("Дата заключения")) && head.some((h) => h.startsWith("Вид"))) {
    const d = col("Дата заключения"), k = col("Вид"), tk = col("Код ЦБ"), q = col("Количество"), p = col("Цена");
    for (const r of rows) {
      const date = iso(r[d]);
      if (!date) continue;
      const type = /продаж/i.test(r[k]) ? "SELL" : /покупк/i.test(r[k]) ? "BUY" : "";
      if (!type) continue;
      reports.push({ kind: "trade", date, type, ticker: (r[tk] || "").toUpperCase(), quantity: num(r[q]), price: num(r[p]) });
    }
  }
  if (head.some((h) => h.startsWith("Дата")) && head.some((h) => h.startsWith("Описание операции")) && head.some((h) => h.startsWith("Сумма зачисления"))) {
    const d = col("Дата"), k = col("Описание операции"), i = col("Сумма зачисления"), o = col("Сумма списания");
    for (const r of rows) {
      const date = iso(r[d]);
      if (!date) continue;
      const amount = num(r[i]) > 0 ? num(r[i]) : -num(r[o]);
      if (!amount) continue;
      const kind = clean(r[k]);
      if (/дивиденд/i.test(kind)) continue;
      const external = /зачисление д\/с|пополнение|ввод|перевод|вывод|списание д\/с/i.test(kind);
      reports.push({ kind: "cash", date, type: amount > 0 ? "CASH_IN" : "CASH_OUT", amount, note: kind, external });
    }
  }
}

const store = JSON.parse(readFileSync("FinPort.store.json", "utf8"));
const canon = (t) =>
  ({ Пополнение: "CASH_IN", Вывод: "CASH_OUT", Покупка: "BUY", Продажа: "SELL", Дивиденды: "DIVIDEND", Купон: "DIVIDEND", Амортизация: "AMORTISATION" })[t] || t;

const key = (o) => {
  const type = o.type;
  const cash = type === "CASH_IN" || type === "CASH_OUT";
  const trade = type === "BUY" || type === "SELL";
  return [
    String(o.date || "").slice(0, 10),
    type,
    cash ? "" : String(o.ticker || "").toUpperCase(),
    cash ? "" : Number(o.quantity || 0).toFixed(4),
    cash ? "" : Number(o.price || 0).toFixed(4),
    trade ? "" : Number(o.amount || 0).toFixed(2),
    cash && o.external === false ? String(o.note || "").slice(0, 40) : "",
  ].join("|");
};

const stored = new Set((store.ops || []).map((o) => key({ ...o, type: canon(o.type) })));
console.log("операций в портфеле:", (store.ops || []).length, "| в отчёте:", reports.length);
for (const r of reports) {
  const k = key(r);
  if (stored.has(k)) console.log("  СОВПАЛО:", r.kind, k);
}

/* есть ли в портфеле бумаги этого счёта и сделки за январь */
const jan = (store.ops || []).filter((o) => String(o.date).startsWith("2026-01") && (o.type === "Покупка" || o.type === "Продажа"));
console.log("\nсделки портфеля за январь 2026:");
for (const o of jan.slice(0, 12)) console.log(`  ${o.date} ${o.type} ${o.ticker} ${o.quantity}×${o.price}`);
