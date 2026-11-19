/**
 * Проверка денежного ядра после аудита:
 *  - валютная выплата: налог, курс, отсутствие отрицательных событий;
 *  - внешние и внутренние движения денег не путаются.
 */
import { writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const say = (ok, m) => console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);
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
  say(
    inc.amountRub === 100 && inc.taxRub === 13,
    `в рублях по резервному курсу 1:1: ${inc.amountRub} / налог ${inc.taxRub}`,
  );
}
const ev = (data.events || []).find((e) => e.type === "Дивиденды");
say(!!ev && ev.amount > 0, `событие календаря: ${ev?.amount} ₽ (не ноль и не минус)`);
say(
  !!ev && Math.abs(ev.amount - (100 - 13)) < 0.01,
  `событие = сумма минус налог в одной валюте: ${ev?.amount} ₽`,
);
say(
  (data.totals?.dividends || 0) > 0,
  `дивиденды в итогах: ${data.totals?.dividends}`,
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
