import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStorage, validateBackup } from "../server/storage.mjs";
import { dedupeIncoming, importKey, mergeImport, taxReport, rebalanceOf, taxForBase } from "../server/ledger.mjs";
import { num, isoDate, opKey } from "../src/lib/importers/rows.ts";
import { xirr, paymentNet, passiveIncome, receivedLastYear, addMonthsCalendar } from "../src/lib/calc.ts";

test("storage: schema, unique revision, atomic backup and corruption guard", () => {
  const dir = mkdtempSync(join(tmpdir(), "finport-storage-"));
  const path = join(dir, "store.json");
  const st = createStorage({ storePath: path });
  const a = st.createPortfolio({ name: "A", data: { mode: "imported", holdings: [], ops: [] } });
  const b = st.createPortfolio({ name: "B", data: { mode: "imported", holdings: [], series: {}, ops: [] } });
  assert.notEqual(a.id, b.id);
  assert.equal(st.doc().portfolios.length, 2);
  const saved = st.savePortfolio(a.id, { holdings: [{ ticker: "AAA", value: 1 }], portfolioRevision: 0 });
  assert.equal(saved.portfolioRevision, 1);
  assert.throws(() => st.savePortfolio(a.id, { holdings: [] }, { expectedRevision: 0 }), /уже изменён/);
  const selected = st.selectPortfolio(b.id);
  assert.equal(selected.activeId, b.id);
  assert.equal(st.portfolio(b.id).data.series !== undefined, true);
  assert.equal(st.portfolio(a.id).data.holdings.length, 1);
  const backup = st.fullBackup();
  rmSync(path);
  st.restoreBackup(backup);
  assert.equal(st.doc().portfolios.length, 2);
  assert.throws(() => validateBackup({ doc: { portfolios: [{ id: "x", data: { ops: "bad" } }] } }), /Повреждён/);
  writeFileSync(path, "{broken");
  const st2 = createStorage({ storePath: path });
  assert.equal(st2.readInfo().status, "corrupt");
  assert.throws(() => st2.doc(), /повреждён/);
  assert.equal(existsSync(path + ".bak"), false);
  rmSync(dir, { recursive: true, force: true });
});

test("import: identity, multiplicity, split and separate settlement", () => {
  const buy1 = { date: "2025-01-02", type: "BUY", ticker: "AAA", quantity: 4, price: 100, amount: 0, externalId: "1", accountId: "acc", currency: "RUB" };
  const buy2 = { ...buy1, externalId: "2" };
  assert.notEqual(importKey(buy1), importKey(buy2));
  assert.notEqual(importKey(buy1), importKey({ ...buy1, accountId: "acc2" }));
  assert.notEqual(importKey(buy1), importKey({ ...buy1, currency: "USD" }));
  const ded1 = dedupeIncoming([], [buy1, buy2]);
  assert.equal(ded1.fresh.length, 2);
  assert.equal(dedupeIncoming(ded1.fresh, ded1.fresh).fresh.length, 0);
  const noId = { ...buy1, externalId: undefined };
  assert.equal(dedupeIncoming([], [noId, noId]).fresh.length, 2);
  const first = dedupeIncoming([], [noId, noId]).fresh;
  assert.equal(dedupeIncoming(first, first).fresh.length, 0);

  const t1 = mergeImport({ holdings: [], ops: [], income: [] }, [
    { date: "2025-01-01", type: "CASH_IN", ticker: "", quantity: 0, price: 0, amount: 1000, external: true, externalId: "c1" },
    { date: "2025-01-02", type: "BUY", ticker: "AAA", quantity: 4, price: 100, amount: 0, externalId: "b1" },
    { date: "2025-01-02", type: "CASH_OUT", ticker: "", quantity: 0, price: 0, amount: -400, external: false, note: "settle", externalId: "s1" },
  ], { broker: "T" });
  const buyOp = t1.ops.find((o) => o.type === "Покупка");
  assert.equal(buyOp.cashDelta, 0);
  assert.equal(buyOp.amount, -400);
  assert.equal(t1.holdings.find((h) => h.ticker === "CASH").value, 600);
  assert.equal(t1.holdings.find((h) => h.ticker === "AAA").quantity, 4);
  assert.equal(t1.mode, "imported");

  const div = mergeImport({ holdings: [], ops: [], income: [], events: [] }, [
    { date: "2025-02-01", type: "DIVIDEND", ticker: "AAA", amount: 87, fee: 13, currency: "RUB", externalId: "d1", note: "Дивиденд" },
  ], { broker: "T" });
  assert.equal(div.income.length, 1);
  assert.equal(div.events.length, 1);
});

test("T6 FIFO split + missing cost + marginal tax", () => {
  const tax = taxReport({ ops: [
    { date: "2025-02-01", type: "Покупка", ticker: "AAA", quantity: 4, price: 100, amount: -400 },
    { date: "2025-03-01", type: "Дробление", ticker: "AAA", quantity: 2 },
    { date: "2025-04-01", type: "Продажа", ticker: "AAA", quantity: 4, price: 50, amount: 200 },
  ], income: [], holdings: [] }, 2025);
  assert.equal(tax.realized[0].pnl, 0);
  assert.equal(tax.complete, true);
  const incomplete = taxReport({ ops: [
    { date: "2025-04-01", type: "Продажа", ticker: "AAA", quantity: 10, price: 100, amount: 1000 },
  ], income: [], holdings: [] }, 2025);
  assert.equal(incomplete.gain, 0);
  assert.equal(incomplete.complete, false);
  assert.ok(incomplete.missingCost >= 10);
  assert.equal(taxForBase(2_400_000), 312000);
  assert.equal(taxForBase(2_400_001), 312000.15);
  assert.equal(taxForBase(2_500_000), 327000);
  const t14 = taxReport({ ops: [
    { date: "2025-02-01", type: "Покупка", ticker: "AAA", quantity: 10000, price: 100, amount: -1000000 },
    { date: "2025-04-01", type: "Продажа", ticker: "AAA", quantity: 10000, price: 350, amount: 3500000 },
  ], income: [], holdings: [] }, 2025);
  assert.equal(t14.tax, 327000);
  assert.equal(t14.rate, 15);
});

test("T8 rebalance integer lots and budget", () => {
  const t8 = rebalanceOf({ holdings: [{ ticker: "A", quantity: 1, value: 100, cost: 100, lot: 1 }], targets: [{ ticker: "A", weight: 100 }] }, 60);
  assert.equal(t8.rows[0].lots, 0);
  assert.equal(t8.cashLeft, 60);
  const two = rebalanceOf({
    holdings: [
      { ticker: "A", quantity: 10, value: 1000, cost: 1000, lot: 1 },
      { ticker: "B", quantity: 0, value: 0, cost: 0, lot: 1 },
    ],
    targets: [{ ticker: "A", weight: 50 }, { ticker: "B", weight: 50 }],
  }, 100, { allowSells: false, feeRate: 1 });
  assert.ok(two.plan.every((p) => p.action === "купить"));
  assert.ok(two.rows.every((r) => r.lots >= 0));
  const withFee0 = rebalanceOf({ holdings: [{ ticker: "A", quantity: 1, value: 100, cost: 100, lot: 1 }], targets: [{ ticker: "A", weight: 100 }] }, 100, { feeRate: 1 });
  assert.equal(withFee0.rows[0].lots, 0, "комиссия не даёт купить лот на все деньги");
  const withFee = rebalanceOf({ holdings: [{ ticker: "A", quantity: 1, value: 100, cost: 100, lot: 1 }], targets: [{ ticker: "A", weight: 100 }] }, 101, { feeRate: 1 });
  assert.equal(withFee.rows[0].lots, 1);
  assert.ok(withFee.rows[0].lots * withFee.rows[0].lotPrice * 1.01 <= 101 + 1e-6);
});

test("parsers: locale, unicode minus, real dates and Excel serial", () => {
  assert.equal(num("1 234,56"), 1234.56);
  assert.equal(num("1,234.56"), 1234.56);
  assert.equal(num("1.234,56"), 1234.56);
  assert.equal(num("−100"), -100);
  assert.equal(isoDate("31.02.2025"), "");
  assert.equal(isoDate("29.02.2024"), "2024-02-29");
  assert.equal(isoDate(45658), "2025-01-01");
  assert.equal(isoDate("45658"), "2025-01-01");
  assert.equal(isoDate("2025-01-02T10:00:00Z"), "2025-01-02");
  assert.equal(opKey({ date: "2025-01-02", type: "BUY", ticker: "AAA", quantity: 4, price: 100, amount: 0, fee: 0, currency: "RUB", external: false, note: "", externalId: "1" }) !== opKey({ date: "2025-01-02", type: "BUY", ticker: "AAA", quantity: 4, price: 100, amount: 0, fee: 0, currency: "RUB", external: false, note: "", externalId: "2" }), true);
});

test("T5 XIRR validation and control", () => {
  assert.equal(xirr([{ date: "2025-01-01", amount: -100 }], 100, "2025-01-01"), null);
  assert.equal(xirr([{ date: "bad", amount: -100 }], 110, "2025-01-01"), null);
  assert.equal(xirr([{ date: "2025-01-01", amount: -100 }], 110, "2025-01-02"), null);
  assert.ok(Math.abs((xirr([{ date: "2025-01-01", amount: -100 }], 110, "2026-01-01") ?? 0) - 10) < 0.0001);
});

test("payout contract: net not taxed twice, calendar window", () => {
  assert.equal(paymentNet({ amount: 87, basis: "net", net: 87, gross: null }, 13), 87);
  assert.equal(paymentNet({ amount: 100, basis: "gross", gross: 100, net: null }, 13), 87);
  const p = passiveIncome([
    { id: "1", date: "2026-01-01", ticker: "A", title: "A", type: "Дивиденды", amount: 87, basis: "net", net: 87, gross: null },
    { id: "2", date: "2026-02-01", ticker: "B", title: "B", type: "Купон", amount: 100, basis: "gross", gross: 100, net: null },
  ], 13, 10000);
  assert.equal(p.net, 174);
  assert.equal(addMonthsCalendar("2024-02-29", -12), "2023-02-28");
  const got = receivedLastYear([
    { id: "1", date: "2025-01-01", ticker: "A", type: "Дивиденды", amount: 100, tax: 13, currency: "RUB" },
    { id: "2", date: "2026-01-01", ticker: "A", type: "Дивиденды", amount: 50, tax: 6, currency: "RUB" },
  ], "2026-01-01");
  assert.equal(got.count, 1);
  assert.equal(got.net, 44);
});

test("import order does not change holdings/FIFO after split", () => {
  const early = [
    { date: "2025-01-01", type: "BUY", ticker: "AAA", quantity: 4, price: 100, amount: -400, externalId: "b1" },
    { date: "2025-02-01", type: "SPLIT", ticker: "AAA", quantity: 2, externalId: "s1" },
  ];
  const late = [
    { date: "2025-03-01", type: "BUY", ticker: "AAA", quantity: 2, price: 55, amount: -110, externalId: "b2" },
  ];
  const a = mergeImport(mergeImport({ holdings: [], ops: [], income: [] }, early), late);
  const b = mergeImport(mergeImport({ holdings: [], ops: [], income: [] }, late), early);
  const ha = a.holdings.find((h) => h.ticker === "AAA");
  const hb = b.holdings.find((h) => h.ticker === "AAA");
  assert.equal(ha.quantity, 10);
  assert.equal(hb.quantity, 10);
  assert.equal(ha.cost, 510);
  assert.equal(hb.cost, 510);
});
