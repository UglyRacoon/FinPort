/** Есть ли в отчётах Сбербанка изменения количества без сделок (сплит/дробление). */
import { readFileSync, readdirSync } from "node:fs";

const clean = (s) => String(s ?? "").replace(/&nbsp;/g, " ").replace(/<[^>]+>/g, " ").replace(/&sup1;|&sup2;|&sup3;|&#185;|&#178;|&#179;/g, "").replace(/\s+/g, " ").trim();
const num = (s) => {
  let v = clean(s).replace(/\s/g, "");
  if (v.includes(",") && v.includes(".")) v = v.replace(/,/g, "");
  else if (v.includes(",")) v = v.replace(",", ".");
  v = v.replace(/[^\d.-]/g, "");
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

for (const f of readdirSync(".").filter((n) => n.endsWith(".html")).sort()) {
  const html = readFileSync(f, "utf8");
  const tables = [...html.matchAll(/<table[\s\S]*?<\/table>/g)].map((m) => m[0]);
  const rowsOf = (t) => [...t.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((r) => [...r[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => clean(c[1])));

  const moves = new Map(); // isin -> {start, end}
  for (const t of tables) {
    const rows = rowsOf(t);
    const head = rows.find((r) => r.filter(Boolean).length >= 5) || [];
    if (!head.some((h) => h.startsWith("Наименование")) || !head.some((h) => h.startsWith("Количество"))) continue;
    const iIsin = head.findIndex((h) => h.startsWith("ISIN"));
    const iName = head.findIndex((h) => h.startsWith("Наименование"));
    const qtyCols = head.map((h, i) => (h.startsWith("Количество") ? i : -1)).filter((i) => i >= 0);
    if (qtyCols.length < 2) continue;
    for (const r of rows) {
      const isin = clean(r[iIsin]);
      if (!/^[A-Z]{2}[A-Z0-9]{10}$/.test(isin)) continue;
      moves.set(isin, { name: clean(r[iName]), start: num(r[qtyCols[0]]), end: num(r[qtyCols[1]]) });
    }
  }

  const trades = [];
  for (const t of tables) {
    const rows = rowsOf(t);
    const head = rows.find((r) => r.filter(Boolean).length >= 5) || [];
    if (!head.some((h) => h.startsWith("Дата заключения"))) continue;
    const iIsin = head.findIndex((h) => h.startsWith("Код ЦБ"));
    const iKind = head.findIndex((h) => h.startsWith("Вид"));
    const iQty = head.findIndex((h) => h.startsWith("Количество"));
    for (const r of rows) if (/^\d{2}\.\d{2}\.\d{4}$/.test(r[0] || "")) trades.push({ ticker: clean(r[iIsin]).toUpperCase(), qty: num(r[iQty]), buy: /покуп/i.test(r[iKind]) ? 1 : /продаж/i.test(r[iKind]) ? -1 : 0 });
  }

  const traded = new Map();
  for (const t of trades) traded.set(t.ticker, (traded.get(t.ticker) || 0) + t.buy * t.qty);

  const anomalies = [];
  for (const [isin, m] of moves) {
    const delta = m.end - m.start;
    const fromTrades = traded.get(isin) || traded.get(m.name) || 0;
    if (Math.abs(delta - fromTrades) > 0.001) anomalies.push({ isin, name: m.name, start: m.start, end: m.end, delta, fromTrades });
  }
  if (anomalies.length) {
    console.log(`\n${f}:`);
    for (const a of anomalies) console.log(`  ${a.name} (${a.isin}): было ${a.start}, стало ${a.end}, сделки ${a.fromTrades} → расхождение ${a.delta - a.fromTrades}`);
  }
}
console.log("\nготово");
