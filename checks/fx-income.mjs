/**
 * Проверка денежного ядра после аудита:
 *  - валютная выплата: налог, курс, отсутствие отрицательных событий;
 *  - внешние и внутренние движения денег не путаются.
 */
import { writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const say = (ok, m) => {
  console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);
  if (!ok) process.exitCode = 1;
};
const tmp = "checks/.tmp-fx.csv";
const out = "checks/.tmp-fx.json";

const csv = [
  "Event,Date,Symbol,Price,Quantity,Currency,FeeTax,Exchange,NKD,External,Note",
  "CASH_IN,2026-01-10,RUB,1,100000,RUB,0,,,,Пополнение",
  "BUY,2026-01-11,SBER,300,10,RUB,8,MCX,0,,Покупка",
  "DIVIDEND,2026-02-10,SBER,100,100,USD,13,MCX,0,,Дивиденд",
].join("\n");
writeFileSync(tmp, csv, "utf8");
if (existsSync(out)) rmSync(out);

const run = spawnSync(
  process.execPath,
  [join("scripts", "snowball-import.mjs"), tmp, "--out", out, "--offline"],
  { encoding: "utf8" },
);
const err = (run.stdout || "") + (run.stderr || "");
say(run.status === 0, `импорт отработал${run.status === 0 ? "" : ": " + err.slice(-300)}`);
say(/нет курса USD/.test(err), "об отсутствии курса предупреждает, а не молчит");

const data = JSON.parse(readFileSync(out, "utf8"));
const inc = (data.income || []).find((i) => i.type === "Дивиденды");
say(!!inc, "валютная выплата попала в доходы");
if (inc) {
  say(inc.amount === 100 && inc.tax === 13, `сумма в валюте: ${inc.amount}, налог ${inc.tax} USD`);
  say(inc.amountRub == null && inc.incomplete === true, `без курса рублёвая сумма не выдумывается: ${inc.amountRub}`);
}
say(
  data.totals?.incomplete === true && data.totals?.fxMissing?.includes("USD"),
  `неполнота из-за отсутствия курса отмечена: ${data.totals?.fxMissing}`,
);

/* внешние движения: пополнение вошло в «Вложено», комиссия — нет */
say(data.totals?.invested === 100000, `вложено: ${data.totals?.invested} (ожидалось 100 000)`);
say(data.totals?.netInvested === 100000, `netInvested: ${data.totals?.netInvested}`);
say(
  data.totals?.withdrawn === 0,
  `выводы не выросли от внутренних движений: ${data.totals?.withdrawn}`,
);
const cash = (data.holdings || []).find((h) => h.ticker === "CASH");
say(!!cash, `денежный остаток в портфеле: ${cash?.value}`);
const bought = (data.holdings || []).find((h) => h.ticker === "SBER");
say(!!bought && Math.abs(bought.cost - 3008) < 0.01, `цена покупки с комиссией: ${bought?.cost}`);

rmSync(tmp, { force: true });
rmSync(out, { force: true });
