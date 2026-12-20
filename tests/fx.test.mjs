import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const csv = [
  "Event,Date,Symbol,Price,Quantity,Currency,FeeTax,Exchange,NKD,External,Note",
  "CASH_IN,2026-01-10,RUB,1,100000,RUB,0,,,,Пополнение",
  "CASH_IN,2026-01-10,USD,1,100,USD,0,,,,Пополнение",
  "DIVIDEND,2026-02-10,SBER,100,100,USD,13,MCX,0,,Дивиденд",
].join("\n");

test("T4: currency FX 90 gives 7830 RUB and external flow 9000", () => {
  const dir = mkdtempSync(join(tmpdir(), "finport-fx-"));
  const input = join(dir, "in.csv");
  const out = join(dir, "out.json");
  writeFileSync(input, csv, "utf8");
  const run = spawnSync(process.execPath, ["scripts/snowball-import.mjs", input, "--out", out, "--offline"], {
    encoding: "utf8",
    env: { ...process.env, FINPORT_FX_USD: "90" },
  });
  assert.equal(run.status, 0, (run.stdout || "") + (run.stderr || ""));
  const data = JSON.parse(readFileSync(out, "utf8"));
  const inc = data.income.find((i) => i.type === "Дивиденды");
  assert.equal(inc.amount, 100);
  assert.equal(inc.amountRub, 9000);
  assert.equal(inc.taxRub, 1170);
  const ev = data.events.find((e) => e.type === "Дивиденды");
  assert.equal(ev.amount, 7830);
  const usdIn = data.ops.find((o) => o.type === "Пополнение" && o.currency === "USD");
  assert.equal(usdIn.amount, 9000, "внешний поток в рублях для XIRR");
  assert.equal(usdIn.externalFlow, 9000);
  const cnyCash = data.holdings.find((h) => h.ticker === "CASH");
  assert.ok(cnyCash.value >= 100000);
  assert.equal(data.totals.incomplete, false);
  rmSync(dir, { recursive: true, force: true });
});
