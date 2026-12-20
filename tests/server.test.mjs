import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  return await new Promise((ok) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
  });
}

async function startMockMoex() {
  const port = await freePort();
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (/securities\/AAA\.json/.test(req.url || "")) {
      res.end(JSON.stringify({
        history: {
          columns: ["TRADEDATE", "CLOSE", "LEGALCLOSEPRICE"],
          data: [
            ["2025-01-01", 100, 100],
            ["2025-01-02", 100, 100],
            ["2025-01-03", 110, 110],
          ],
        },
      }));
      return;
    }
    if (/securities\.json/.test(req.url || "")) {
      res.end(JSON.stringify({
        securities: { columns: ["SECID", "LAST", "PREVPRICE", "FACEVALUE", "FACEUNIT", "ACCRUEDINT"], data: [["AAA", null, 100, null, null, null]] },
        marketdata: { columns: ["SECID", "LAST", "SYSTIME", "VALTRADEDATE"], data: [["AAA", 110, "18:40:00", "2025-01-03"]] },
      }));
      return;
    }
    res.end(JSON.stringify({
      securities: { columns: ["SECID", "LAST", "PREVPRICE"], data: [] },
      marketdata: { columns: ["SECID", "LAST"], data: [] },
      history: { columns: ["TRADEDATE", "CLOSE"], data: [] },
      coupons: { columns: [], data: [] },
    }));
  });
  await new Promise((ok) => server.listen(port, "127.0.0.1", ok));
  return { server, url: `http://127.0.0.1:${port}/iss` };
}

async function startFinPort(env) {
  const port = await freePort();
  const child = spawn(process.execPath, ["server.mjs", "--no-open", "--port", String(port)], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const base = "http://127.0.0.1:" + port;
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(base + "/api/device");
      if (r.ok) return { child, base, log: () => log };
    } catch { /* not yet */ }
    await wait(75);
  }
  child.kill();
  throw new Error("FinPort did not start: " + log.slice(-1000));
}

test("HTTP: first import, T1 series, dedupe, persistence, replace, portfolio isolation and conflict", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "finport-http-"));
  const device = "test-device-key-0123456789";
  writeFileSync(join(dir, "device"), device);
  const moex = await startMockMoex();
  const srv = await startFinPort({
    FINPORT_STORE: join(dir, "store.json"),
    FINPORT_ENV: join(dir, "env"),
    FINPORT_DEVICE: join(dir, "device"),
    FINPORT_NO_SEED: "1",
    FINPORT_OFFLINE: "1",
    FINPORT_MOEX_API: moex.url,
  });
  t.after(() => {
    srv.child.kill();
    moex.server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const auth = { Authorization: "Bearer " + device, "Content-Type": "application/json" };
  const api = async (path, opts = {}) => {
    const r = await fetch(srv.base + path, { ...opts, headers: { ...auth, ...(opts.headers || {}) } });
    const d = await r.json().catch(() => null);
    return { status: r.status, d };
  };

  let r = await api("/api/portfolio");
  assert.equal(r.status, 200);
  assert.equal(r.d.activeId, "");
  assert.deepEqual(r.d.portfolios, []);

  const t1ops = [
    { date: "2025-01-01", type: "CASH_IN", ticker: "", quantity: 0, price: 0, amount: 1000, external: true, externalId: "c1" },
    { date: "2025-01-02", type: "BUY", ticker: "AAA", quantity: 4, price: 100, amount: 0, externalId: "b1" },
    { date: "2025-01-02", type: "CASH_OUT", ticker: "", quantity: 0, price: 0, amount: -400, external: false, note: "settle", externalId: "s1" },
  ];
  let pv = await api("/api/import/preview", { method: "POST", body: JSON.stringify({ ops: t1ops }) });
  assert.equal(pv.status, 200);
  assert.equal(pv.d.fresh, 3);
  assert.equal(pv.d.duplicates, 0);
  assert.ok(pv.d.previewToken);
  let ap = await api("/api/import/apply", {
    method: "POST",
    body: JSON.stringify({ ops: t1ops, previewRevision: pv.d.revision, previewToken: pv.d.previewToken }),
  });
  assert.equal(ap.status, 200);
  assert.equal(ap.d.added, 3);
  assert.ok(ap.d.portfolioId);
  assert.equal(ap.d.personal.mode, "imported", "первый импорт не остаётся демо");
  assert.equal(ap.d.personal.ops.length, 3);

  r = await api("/api/portfolio");
  assert.equal(r.d.personal.mode, "imported");
  assert.equal(r.d.personal.ops.length, 3, "журнал сохраняется после пересчёта аналитики");
  assert.deepEqual(r.d.personal.series["Все"], [1000, 1000, 1040], "T1: без двойного списания и масштабирования");
  assert.equal(r.d.personal.monthly[0].pct, 4);
  assert.equal(r.d.personal.analyticsStatus, "ready");

  const quotes = await api("/api/quotes");
  assert.equal(quotes.status, 200);
  const qAAA = quotes.d.prices.find((p) => p.ticker === "AAA");
  assert.equal(qAAA.priceRub, 110, "FP-24: LAST из marketdata важнее PREVPRICE");
  assert.equal(qAAA.priceType, "LAST");

  pv = await api("/api/import/preview", { method: "POST", body: JSON.stringify({ ops: t1ops }) });
  assert.equal(pv.d.fresh, 0);
  assert.equal(pv.d.duplicates, 3);
  ap = await api("/api/import/apply", {
    method: "POST",
    body: JSON.stringify({ ops: t1ops, previewRevision: pv.d.revision, previewToken: pv.d.previewToken }),
  });
  assert.equal(ap.d.added, 0);
  assert.equal((await api("/api/portfolio")).d.personal.ops.length, 3);

  const twoBuys = [
    { date: "2025-01-02", type: "BUY", ticker: "AAA", quantity: 4, price: 100, amount: 0, externalId: "buy-a" },
    { date: "2025-01-02", type: "BUY", ticker: "AAA", quantity: 4, price: 100, amount: 0, externalId: "buy-b" },
  ];
  pv = await api("/api/import/preview", { method: "POST", body: JSON.stringify({ ops: twoBuys }) });
  assert.equal(pv.d.fresh, 2, "две сделки с разными ID не склеиваются");
  ap = await api("/api/import/apply", {
    method: "POST",
    body: JSON.stringify({ ops: twoBuys, previewRevision: pv.d.revision, previewToken: pv.d.previewToken }),
  });
  assert.equal(ap.d.added, 2);
  const st = await api("/api/portfolio");
  assert.equal(st.d.personal.ops.length, 5);
  assert.equal(st.d.personal.holdings.find((h) => h.ticker === "AAA").quantity, 12);

  const staleRev = (await api("/api/portfolio")).d.personal.portfolioRevision;
  const conflict = await api("/api/portfolio", {
    method: "PUT",
    body: JSON.stringify({ ...st.d.personal, portfolioRevision: staleRev - 1, holdings: [] }),
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.d.code, "REVISION_CONFLICT");

  const created = await api("/api/portfolios", { method: "POST", body: JSON.stringify({ name: "B" }) });
  const bId = created.d.portfolio.id;
  assert.ok(bId);
  assert.equal(created.d.portfolio.revision, 0);
  const doc = await api("/api/portfolio?portfolioId=" + encodeURIComponent(st.d.activeId));
  assert.equal(doc.status, 200);
  assert.equal(doc.d.personal.portfolioId, st.d.activeId);
  assert.equal(doc.d.personal.ops.length, 5);
  const bView = await api("/api/portfolio?portfolioId=" + encodeURIComponent(bId));
  assert.equal(bView.d.personal.ops.length, 0);
  assert.equal(Object.keys(bView.d.personal.series || {}).length, 0);
  assert.equal(bView.d.personal.holdings.length, 0);

  const replaced = await api("/api/import/apply", {
    method: "POST",
    body: JSON.stringify({ portfolioId: bId, mode: "replace", ops: [
      { date: "2025-02-01", type: "CASH_IN", ticker: "", quantity: 0, price: 0, amount: 200, external: true, externalId: "b-cash" },
    ] }),
  });
  assert.equal(replaced.status, 200);
  assert.equal(replaced.d.personal.ops.length, 1);
  assert.equal(replaced.d.personal.income.length, 0);
  const aAfter = await api("/api/portfolio?portfolioId=" + encodeURIComponent(st.d.activeId));
  assert.equal(aAfter.d.personal.ops.length, 5, "импорт в B не меняет A");

  const backups = await api("/api/store/backups");
  assert.equal(backups.status, 200);
  assert.ok(backups.d.backups.length > 0);
  const full = await api("/api/export/backup/all");
  assert.equal(full.status, 200);
  assert.equal(full.d.doc.portfolios.length, 2);
  const restored = await api("/api/restore/backup", { method: "POST", body: JSON.stringify(full.d) });
  assert.equal(restored.status, 200);
  assert.equal(restored.d.items.length, 2);
  const badRestore = await api("/api/restore/backup", { method: "POST", body: JSON.stringify({ doc: { portfolios: [{ id: "x", data: { ops: "bad" } }] } }) });
  assert.equal(badRestore.status, 400);
  assert.equal(badRestore.d.code, "BAD_BACKUP");
});
