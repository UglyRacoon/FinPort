/**
 * Ставит импортированный портфель (data/portfolio.json) в хранилище приложения,
 * не теряя пользовательские настройки: цели, watchlist, целевые доли.
 *   node scripts/promote-portfolio.mjs [--in data/portfolio.json] [--to FinPort.store.json]
 */
import { readFileSync, writeFileSync, existsSync, copyFileSync } from "node:fs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const IN = arg("in", "data/portfolio.json");
const OUT = arg("to", "FinPort.store.json");
const KEEP = ["watchlist", "targets", "goals", "goal", "refresh", "syncDays", "syncEvery", "syncEnabled", "notifyMovePct", "rf", "tax", "useTax", "theme"];

const imported = JSON.parse(readFileSync(IN, "utf8"));
let current = {};
try {
  current = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : {};
} catch {
  current = {};
}

const out = {
  ...imported,
  mode: "imported",
  source: imported.source || "Snowball",
  holdings: (imported.holdings || []).map((h) => ({ ...h, source: h.kind === "Кэш" ? "Кэш" : "Snowball" })),
};
for (const key of KEEP) {
  if (current[key] !== undefined) out[key] = current[key];
}

if (existsSync(OUT)) {
  copyFileSync(OUT, OUT + ".pre-promote-" + new Date().toISOString().replace(/[:.]/g, "-"));
}
writeFileSync(OUT, JSON.stringify(out), "utf8");
console.log(
  `портфель записан: ${out.holdings.length} позиций, ${(out.ops || []).length} операций, ` +
    `${(out.income || []).length} выплат, режим ${out.mode}, источник ${out.source}`,
);
