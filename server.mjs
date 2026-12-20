#!/usr/bin/env node
/**
 * FinPort — локальный сервер приложения.
 *
 * Один файл: отдаёт интерфейс, хранит портфель рядом с собой и проксирует
 * Т-Инвестиции (токен остаётся на сервере и в браузер не попадает).
 *
 *   node FinPort.mjs [--port 8787] [--no-open]
 *
 * Данные:
 *   FinPort.store.json — ваш портфель (создаётся при первом сохранении)
 *   FinPort.env        — токен Т-Инвестиции (T_INVEST_TOKEN=...)
 *   FinPort.data.json  — снимок импорта, подставленный при сборке
 */
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync } from "node:fs";
import { dirname, join, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import https from "node:https";
import { spawn } from "node:child_process";
import { networkInterfaces } from "node:os";
import { randomBytes, createHash } from "node:crypto";
import { createStorage, StoreError, SCHEMA_VERSION, emptyPortfolioData } from "./server/storage.mjs";
import {
  canonicalType as ledgerCanonicalType,
  dedupeIncoming,
  mergeImport as ledgerMergeImport,
  taxReport as ledgerTaxReport,
  rebalanceOf as ledgerRebalanceOf,
} from "./server/ledger.mjs";

/* Сборщик одноместного файла подставляет сюда интерфейс и снимок импорта. */
const EMBEDDED_UI = null; /*__UI__*/
const EMBEDDED_DATA = null; /*__DATA__*/
const EMBEDDED_DEMO = null; /*__DEMO__*/
const EMBEDDED_CA = null; /*__CA__*/

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf("--" + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const PORT = Number(arg("port", process.env.PORT || 8787));
const OPEN = !argv.includes("--no-open");
/* Доступ с телефона в той же сети: --lan слушает все интерфейсы. */
const LAN = argv.includes("--lan");

const STORE = process.env.FINPORT_STORE || join(HERE, "FinPort.store.json");
const ENVFILE = process.env.FINPORT_ENV || join(HERE, "FinPort.env");
const DEVICEFILE = process.env.FINPORT_DEVICE || join(HERE, "FinPort.device");
const DIST = resolve(HERE, "dist");
const ROOT = process.env.FINPORT_ROOT || HERE;

/* Ключ устройства: выдаётся сервером и проверяется на каждом запросе к API.
   Без него любой процесс на машине (а с --lan — любое устройство в сети)
   мог читать портфель, удалять токены и перенастраивать ИИ. */
function deviceKey() {
  try {
    if (existsSync(DEVICEFILE)) {
      const saved = readFileSync(DEVICEFILE, "utf8").trim();
      if (saved) return saved;
    }
  } catch {
    /* нет файла — создадим */
  }
  const fresh = randomBytes(24).toString("hex");
  try {
    writeFileSync(DEVICEFILE, fresh + "\n", { mode: 0o600 });
  } catch {
    /* каталог только для чтения — ключ будет жить до перезапуска */
  }
  return fresh;
}
const DEVICE_KEY = deviceKey();

/* ------------------------------------------------------------- токен ---- */
function readEnvFile(path) {
  try {
    const out = {};
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
    return out;
  } catch {
    return {};
  }
}
const fileEnv = { ...readEnvFile(join(ROOT, ".env")), ...readEnvFile(ENVFILE) };
const tokenInfo = () => {
  const t = process.env.T_INVEST_TOKEN || fileEnv.T_INVEST_TOKEN || "";
  return {
    token: /^\S{20,}$/.test(t) ? t : "",
    source: fileEnv.T_INVEST_TOKEN
      ? "FinPort.env"
      : process.env.T_INVEST_TOKEN
        ? "переменная окружения"
        : null,
  };
};

/* ---------------------------------------------------- Т-Инвестиции REST --- */
const API = "https://invest-public-api.tbank.ru/rest/tinkoff.public.invest.api.contract.v1.";
const ALLOWED = new Set([
  "UsersService/GetAccounts",
  "MarketDataService/GetLastPrices",
  "InstrumentsService/FindInstrument",
  "InstrumentsService/GetInstrumentBy",
  "InstrumentsService/BondBy",
  "InstrumentsService/GetDividends",
  "InstrumentsService/GetBondCoupons",
  "OperationsService/GetPortfolio",
  "OperationsService/GetOperationsByCursor",
]);
const CA = (() => {
  if (EMBEDDED_CA) return EMBEDDED_CA;
  for (const p of [join(ROOT, "certs", "russian-trusted-ca.pem")]) {
    try {
      return readFileSync(p, "utf8");
    } catch {
      /* нет файла — используем системные корни */
    }
  }
  return null;
})();

/** POST к T-Invest. Доверяем только официальному корневому сертификату РФ. */
function invest(method, body, token) {
  if (!ALLOWED.has(method)) return Promise.reject(Error("Метод недоступен"));
  const payload = JSON.stringify(body || {});
  return new Promise((ok, fail) => {
    const req = https.request(
      API + method,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
        },
        ca: CA || undefined,
        timeout: 15000,
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () => {
          let json = null;
          try {
            json = text ? JSON.parse(text) : {};
          } catch {
            /* не JSON */
          }
          if (res.statusCode >= 200 && res.statusCode < 300) return ok(json || {});
          const message =
            res.statusCode === 401
              ? "Т-Инвестиции не приняли токен: проверьте права и срок действия."
              : res.statusCode === 502
                ? "T-Invest вернул ошибку 502."
                : json?.message ||
                  "Т-Инвестиции вернули ошибку " + res.statusCode;
          fail(Object.assign(Error(message), { status: res.statusCode, body: json }));
        });
      },
    );
    req.on("timeout", () => req.destroy(Error("Т-Инвестиции не ответили вовремя.")));
    req.on("error", (e) =>
      fail(
        Object.assign(
          Error(
            e.code === "SELF_SIGNED_CERT_IN_CHAIN"
              ? "Сертификат T-Invest не доверен. Нужен корневой сертификат Минцифры (папка certs)."
              : "Нет связи с T-Invest: " + e.message,
          ),
          { status: 502 },
        ),
      ),
    );
    req.end(payload);
  });
}

const value = (p) => Number(p?.units || 0) + Number(p?.nano || 0) / 1e9;

async function accounts(token) {
  const d = await invest("UsersService/GetAccounts", {}, token);
  return (d.accounts || []).map((a) => ({
    id: a.id,
    name: a.name || a.id,
    type: a.type,
    status: a.status,
    openedDate: a.openedDate,
  }));
}

/* -------------------------------------------------------------- данные --- */
function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}
const seeded = () =>
  EMBEDDED_DATA || readJson(join(ROOT, "data", "portfolio.json")) || {};
const demoData = () =>
  EMBEDDED_DEMO || readJson(join(ROOT, "public", "demo-snapshot.json")) || null;
/* ------------------------------- портфели (несколько на приложение) --- */
const ICONS = ["💼", "🚀", "🏦", "📈", "🧭", "🪙", "🏠", "🎯", "🌱", "⚡"];

const storage = createStorage({
  storePath: STORE,
  seed: () => {
    if (process.env.FINPORT_NO_SEED) return null;
    const s = seeded();
    return s && typeof s === "object" && Object.keys(s).length ? s : null;
  },
});

const storeDoc = () => storage.doc();

const activePortfolio = (doc, id) => {
  const wanted = id || doc.activeId;
  if (!wanted) return doc.portfolios[0] || null;
  return doc.portfolios.find((p) => p.id === wanted) || null;
};

function hydrate(id) {
  const doc = storeDoc();
  const current = activePortfolio(doc, id);
  if (!current) {
    if (doc.portfolios.length && id) {
      throw new StoreError("PORTFOLIO_NOT_FOUND", "Портфель не найден", 404);
    }
    return {};
  }
  const out = { ...(current.data || {}) };
  out.portfolioId = current.id;
  out.portfolioRevision = current.revision || 0;
  return out;
}

function saveStore(p, id, options = {}) {
  const data = p || {};
  const explicitId = id || data.portfolioId || undefined;
  return storage.savePortfolio(explicitId, data, {
    expectedRevision: options.expectedRevision ?? data.portfolioRevision,
  });
}

function storeMeta(doc) {
  return doc.portfolios.map((p) => {
    const h = p.data?.holdings || [];
    return {
      id: p.id,
      name: p.name,
      icon: p.icon,
      description: p.description,
      revision: p.revision || 0,
      total: Math.round(h.reduce((acc, x) => acc + (Number(x.value) || 0), 0) * 100) / 100,
      positions: h.filter((x) => x.kind !== "Кэш").length,
      asof: p.data?.asof || "",
      mode: p.data?.mode || "",
    };
  });
}

function createPortfolio({ name, icon, description }) {
  return storage.createPortfolio({
    name,
    icon: ICONS.includes(icon) ? icon : "💼",
    description,
    data: emptyPortfolioData(),
  });
}

/* -------------------------------------------- котировки MOEX (без токена) --- */
const MOEX_API = process.env.FINPORT_MOEX_API || "https://iss.moex.com/iss";
const isBondTicker = (t) => /^RU000|^SU/.test(t);

let fxCache = { at: 0, USD: null, CNY: null };
async function cbrRates() {
  if (process.env.FINPORT_OFFLINE) return fxCache;
  if (fxCache.at && Date.now() - fxCache.at < 6 * 3600e3) return fxCache;
  try {
    const r = await fetch("https://www.cbr-xml-daily.ru/daily_json.js", {
      signal: AbortSignal.timeout(9000),
    });
    const d = await r.json();
    fxCache = {
      at: Date.now(),
      USD: d.Valute?.USD?.Value ?? null,
      CNY: d.Valute?.CNY?.Value ?? null,
    };
  } catch {
    /* без сети остаются прошлые курсы */
  }
  return fxCache;
}

/* Ключ кэша по составу портфеля, а не по количеству бумаг: продажа одной и
   покупка другой дают ту же длину списка, но данные должны обновиться. */
const holdingsKey = (holdings) =>
  (holdings || [])
    .map((h) => `${h.ticker}:${h.figi || h.figid || ""}:${Math.round((h.quantity || 0) * 1000)}`)
    .join("|");

const quoteCache = { at: 0, key: "", prices: [] };
async function moexQuotes(holdings) {
  const key = (holdings || [])
    .map((h) => h.ticker)
    .sort()
    .join(",");
  if (
    quoteCache.at &&
    Date.now() - quoteCache.at < 4 * 60e3 &&
    quoteCache.key === key
  )
    return quoteCache.prices;
  const boards = [
    ["stock", "shares", "TQBR"],
    ["stock", "shares", "TQTF"],
    ["stock", "bonds", "TQCB"],
    ["stock", "bonds", "TQOB"],
  ];
  const raw = new Map();
  for (const [engine, market, board] of boards) {
    try {
      const r = await fetch(
        `${MOEX_API}/engines/${engine}/markets/${market}/boards/${board}/securities.json?iss.meta=off`,
        { signal: AbortSignal.timeout(12000) },
      );
      if (!r.ok) continue;
      const d = await r.json();
      const columns = d.securities?.columns || [];
      const data = d.securities?.data || [];
      const ix = (n) => columns.indexOf(n);
      const iSec = ix("SECID");
      const iLast = ix("LAST");
      const iPrev = ix("PREVPRICE");
      const iFace = ix("FACEVALUE");
      const iUnit = ix("FACEUNIT");
      const iNkd = ix("ACCRUEDINT");
      for (const row of data) {
        if (iSec < 0) continue;
        const sec = row[iSec];
        const prev = raw.get(sec) || {};
        raw.set(sec, {
          ...prev,
          board,
          last: iLast >= 0 ? row[iLast] : null,
          prev: iPrev >= 0 ? row[iPrev] : prev.prev ?? null,
          face: iFace >= 0 ? row[iFace] : prev.face ?? null,
          unit: iUnit >= 0 ? row[iUnit] : prev.unit ?? null,
          nkd: iNkd >= 0 ? row[iNkd] : prev.nkd ?? null,
        });
      }
      /* Последняя сделка может быть только в блоке marketdata (в securities
         тогда лежит PREVPRICE). Сопоставляем по SECID и доске. */
      const mColumns = d.marketdata?.columns || [];
      const mData = d.marketdata?.data || [];
      const mIx = (n) => mColumns.indexOf(n);
      const mSec = mIx("SECID");
      const mLast = mIx("LAST");
      const mMarket = mIx("MARKETPRICE");
      const mTime = mIx("SYSTIME");
      const mDate = mIx("VALTRADEDATE");
      for (const row of mData) {
        if (mSec < 0) continue;
        const sec = row[mSec];
        if (raw.size && !raw.has(sec)) continue;
        const prev = raw.get(sec) || { board };
        const lastVal = (mLast >= 0 ? Number(row[mLast]) : 0) || (mMarket >= 0 ? Number(row[mMarket]) : 0);
        if (lastVal > 0) {
          prev.last = lastVal;
          prev.priceType = mLast >= 0 && Number(row[mLast]) > 0 ? "LAST" : "MARKETPRICE";
          prev.priceTime = [mDate >= 0 ? row[mDate] : "", mTime >= 0 ? row[mTime] : ""].filter(Boolean).join(" ") || null;
        }
        raw.set(sec, prev);
      }
    } catch {
      /* доска недоступна — берём остальные */
    }
  }
  const fx = await cbrRates();
  const rateOf = (unit) =>
    !unit || unit === "SUR" || unit === "RUB" ? 1 : fx[unit] || null;
  const prices = [];
  for (const h of holdings || []) {
    if (h.kind === "Кэш") continue;
    const q = raw.get(h.ticker);
    if (!q) continue;
    const bond = isBondTicker(h.ticker);
    const r = bond ? rateOf(q.unit) : 1;
    const conv = (v) =>
      v == null || !r ? null : bond ? (v / 100) * (q.face || 1000) * r : v;
    const usingLast = q.last != null && conv(q.last) > 0;
    const cleanRub = usingLast ? conv(q.last) : conv(q.prev);
    if (!(cleanRub > 0)) continue;
    /* НКД — часть грязной цены: без него облигация в портфеле стоит дешевле,
       чем её реально можно продать. В MOEX ACCRUEDINT приходит на 1 бумагу. */
    /* ACCRUEDINT MOEX отдаёт уже в рублях на одну бумагу, а не в % номинала. */
    const nkdPer = bond && q.nkd ? Number(q.nkd) * r : 0;
    const priceRub = cleanRub + nkdPer;
    const prev = conv(q.prev);
    prices.push({
      ticker: h.ticker,
      priceRub: Math.round(priceRub * 1e4) / 1e4,
      cleanRub: Math.round(cleanRub * 1e4) / 1e4,
      nkd: Math.round(nkdPer * 10000) / 10000,
      prevCloseRub: prev == null ? null : Math.round(prev * 1e4) / 1e4,
      priceType: usingLast ? (q.priceType || "LAST") : "PREVPRICE",
      priceTime: usingLast ? q.priceTime || null : null,
      currency: "RUB",
    });
  }
  quoteCache.at = Date.now();
  quoteCache.key = key;
  quoteCache.prices = prices;
  return prices;
}

/* ------------------------- дивиденды с smart-lab (без токена брокера) --- */
/* Когда токена Т-Инвестиций нет, объявленные дивиденды берём из публичного
   календаря smart-lab: там есть тикер, размер на акцию и дата выплаты. */
let slCache = { at: 0, rows: [] };

const cleanCell = (s) =>
  String(s)
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();

const isoFromRu = (s) => {
  const m = String(s).match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : "";
};

async function smartlabDividends() {
  if (slCache.at && Date.now() - slCache.at < 6 * 3600e3) return slCache.rows;
  try {
    const r = await fetch("https://smart-lab.ru/dividends/", {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return slCache.rows;
    const html = await r.text();
    const table = (html.match(/<table[\s\S]*?<\/table>/) || [])[0] || "";
    const head = (table.match(/<thead[\s\S]*?<\/thead>/) || [])[0] || "";
    const cols = [...head.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) =>
      cleanCell(m[1]).toLowerCase(),
    );
    const col = (needle) => cols.findIndex((c) => c.includes(needle));
    const iTicker = col("тикер");
    const iDiv = col("дивиденд");
    const iPay = col("выплата");
    const iRec = col("закрытия реестра");
    if (iTicker < 0 || iDiv < 0) return slCache.rows;
    const rows = [];
    for (const tr of table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
      const cells = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) =>
        cleanCell(m[1]),
      );
      if (cells.length < 4) continue;
      const ticker = String(cells[iTicker] || "").toUpperCase();
      const perShare = Number(String(cells[iDiv] || "").replace(/\s/g, "").replace(",", "."));
      const date = isoFromRu(cells[iPay]) || isoFromRu(cells[iRec]);
      if (!/^[A-Z0-9]{2,12}$/.test(ticker) || !(perShare > 0) || !date) continue;
      rows.push({ ticker, perShare, date });
    }
    slCache = { at: Date.now(), rows };
    return rows;
  } catch {
    return slCache.rows;
  }
}


/* ------------------------------------ будущие выплаты из T-Invest API --- */
/* Дивиденды и купоны по объявленным датам. Купоны T-Invest отдаёт с реальной
   ставкой выпуска, поэтому при наличии токена они точнее графика MOEX.
   dividendNet у брокера уже после налога — приводим к сумме до налога, чтобы
   интерфейс считал налог единообразно. */
const futureCache = { at: 0, key: "", data: [] };

const inWindow = (date, from, to) =>
  /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= from && date <= to;

async function resolveFigi(h, token) {
  if (h.figi) return h.figi;
  const f = await invest(
    "InstrumentsService/FindInstrument",
    { query: h.isin || h.ticker },
    token,
  );
  const list = f.instruments || [];
  return (
    list.find((i) => i.ticker === h.ticker)?.figi || list[0]?.figi || null
  );
}

async function futurePayments(token, holdings, state = { failed: [] }) {
  if (!token || !holdings?.length) return [];
  const today = new Date().toISOString().slice(0, 10);
  const limit = new Date(Date.now() + 365 * 86400e3).toISOString().slice(0, 10);
  const cacheKey = today + ":" + holdingsKey(holdings);
  if (futureCache.at && futureCache.key === cacheKey && Date.now() - futureCache.at < 30 * 60e3)
    return futureCache.data;

  const out = [];
  /* Запросов много (по бумаге на дивиденды и купоны), идут параллельно —
     последовательно это десятки секунд на старте. */
  const list = holdings.filter((h) => h.kind !== "Кэш" && h.quantity > 0);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, list.length) }, async () => {
      while (cursor < list.length) {
        const h = list[cursor++];
        try {
          const figi = await resolveFigi(h, token);
          if (!figi) continue;
          if (isBondTicker(h.ticker)) {
            const r = await invest("InstrumentsService/GetBondCoupons", { figi }, token);
            for (const e of r.events || []) {
              const date = String(e.couponDate || "").slice(0, 10);
              if (!inWindow(date, today, limit)) continue;
              const per = value(e.payOneBond);
              if (!(per > 0)) continue;
              const qty = Number(h.quantity) || 0;
              const amount = Math.round(per * qty * 100) / 100;
              out.push({
                id: "cpn-" + h.ticker + "-" + date,
                date,
                ticker: h.ticker,
                title: h.name || h.ticker,
                type: "Купон",
                basis: "gross",
                gross: amount,
                net: null,
                withheld: 0,
                amount,
                perUnit: per,
                source: "Т-Инвест",
                paymentDate: date || null,
                note: "Купон по облигации · " + Math.round(per * 100) / 100 + " ₽ на бумагу",
              });
            }
          } else {
            const r = await invest("InstrumentsService/GetDividends", { figi }, token);
            const divs = (r.dividends || []).filter((x) =>
              inWindow(String(x.paymentDate || "").slice(0, 10), today, limit),
            );
            /* Если брокер размечает регулярность хотя бы у части выплат, то
               выплаты без разметки — специальные дивиденды, их не берём. */
            const marked = divs.filter((x) => x.regularity);
            for (const x of marked.length ? marked : divs) {
              const date = String(x.paymentDate || "").slice(0, 10);
              const hasNet = x.dividendNet != null;
              const one = value(hasNet ? x.dividendNet : x.dividend);
              if (!(one > 0)) continue;
              const amount = Math.round(one * h.quantity * 100) / 100;
              out.push({
                id: "div-" + h.ticker + "-" + date,
                date,
                ticker: h.ticker,
                title: h.name || h.ticker,
                type: "Дивиденды",
                basis: hasNet ? "net" : "gross",
                gross: hasNet ? null : amount,
                net: hasNet ? amount : null,
                withheld: 0,
                amount,
                perUnit: one,
                source: "Т-Инвест",
                recordDate: String(x.lastBuyDate || "").slice(0, 10) || null,
                paymentDate: date || null,
                note:
                  "Объявленный дивиденд" +
                  (x.regularity ? " · " + String(x.regularity).toLowerCase() : ""),
              });
            }
          }
        } catch (e) {
          /* по одной бумаге нет данных — помечаем неполноту, но не роняем прогноз */
          state.failed.push({ ticker: h.ticker, error: e?.message || String(e) });
        }
      }
    }),
  );
  const data = out.sort((a, b) => a.date.localeCompare(b.date));
  futureCache.at = Date.now();
  futureCache.key = cacheKey;
  futureCache.data = data;
  return data;
}

/* ------------------------------------------------------------------ */
/* Аналитика: история MOEX, кривая портфеля, индекс, инфляция, налоги. */
/* ------------------------------------------------------------------ */

const histCache = new Map();
const todayIso = () => new Date().toISOString().slice(0, 10);

/** Дневные закрытия бумаги с MOEX (цена в рублях; для облигаций — % номинала). */
async function moexHistory(secid, from, till = todayIso(), coverage = null) {
  const key = secid + "|" + from + "|" + till;
  const hit = histCache.get(key);
  if (hit && Date.now() - hit.at < 6 * 3600e3) {
    if (coverage && hit.complete === false) {
      coverage.complete = false;
      coverage.reason = hit.reason || "неполная история из кэша";
    }
    return hit.rows;
  }
  let complete = true;
  let reason = "";
  const bond = isBondTicker(secid);
  const boards = bond
    ? [["stock", "bonds", "TQOB"], ["stock", "bonds", "TQCB"]]
    : [["stock", "shares", "TQBR"], ["stock", "shares", "TQTF"]];
  let rows = [];
  for (const [engine, market, board] of boards) {
    try {
      /* MOEX отдаёт максимум 100 строк на страницу: без пагинации кривая
         обрывалась на середине периода. */
      const acc = [];
      let cursor = from;
      for (let page = 0; page < 40; page++) {
        const url =
          `${MOEX_API}/history/engines/${engine}/markets/${market}/boards/${board}/securities/${secid}.json` +
          `?from=${cursor}&till=${till}&iss.meta=off&iss.only=history&history.columns=TRADEDATE,CLOSE,LEGALCLOSEPRICE`;
        let r;
        try {
          r = await fetch(url, { signal: AbortSignal.timeout(15000) });
        } catch (e) {
          complete = false;
          reason = "сеть недоступна: " + (e?.message || String(e));
          break;
        }
        if (!r.ok) {
          complete = false;
          reason = "HTTP " + r.status;
          break;
        }
        const d = await r.json();
        const cols = d.history?.columns || [];
        const iDate = cols.indexOf("TRADEDATE");
        const iClose = cols.indexOf("CLOSE");
        const iLegal = cols.indexOf("LEGALCLOSEPRICE");
        if (iDate < 0) break;
        const pageRows = d.history.data || [];
        for (const row of pageRows) {
          const close = Number(row[iClose] ?? row[iLegal] ?? 0);
          if (row[iDate] && close > 0) acc.push({ date: row[iDate], close });
        }
        const last = pageRows.length ? pageRows[pageRows.length - 1][iDate] : "";
        if (pageRows.length < 100 || !last || last >= till) break;
        const next = new Date(Date.parse(last + "T12:00:00Z") + 86400e3).toISOString().slice(0, 10);
        if (next <= cursor) {
          complete = false;
          reason = "повтор курсора";
          break;
        }
        cursor = next;
        if (page === 39) {
          complete = false;
          reason = "достигнут лимит 40 страниц";
        }
      }
      if (acc.length) {
        rows = acc;
        break;
      }
    } catch (e) {
      complete = false;
      reason = e?.message || String(e);
    }
  }
  histCache.set(key, { at: Date.now(), rows, complete, reason });
  if (coverage && !complete) {
    coverage.complete = false;
    coverage.reason = reason || "история неполная";
  }
  return rows;
}

/** История индекса МосБиржи (IMOEX), значения в пунктах. */
let imoexCache = { at: 0, rows: [] };
async function imoexHistory(from) {
  if (imoexCache.at && Date.now() - imoexCache.at < 3 * 3600e3 && imoexCache.from === from)
    return imoexCache.rows;
  try {
    const url =
      `${MOEX_API}/history/engines/stock/markets/index/securities/IMOEX.json` +
      `?from=${from}&till=${todayIso()}&iss.meta=off&iss.only=history&history.columns=TRADEDATE,CLOSE`;
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) return imoexCache.rows;
    const d = await r.json();
    const cols = d.history?.columns || [];
    const iDate = cols.indexOf("TRADEDATE");
    const iClose = cols.indexOf("CLOSE");
    const rows = (d.history?.data || [])
      .map((row) => ({ date: row[iDate], close: Number(row[iClose]) }))
      .filter((x) => x.date && x.close > 0);
    imoexCache = { at: Date.now(), from, rows };
    return rows;
  } catch {
    return imoexCache.rows;
  }
}

/** Пересборка кривой стоимости из операций и истории котировок. */
async function buildSeries(personal) {
  const ops = [...(personal.ops || [])].sort((a, b) => {
    const da = String(a.date || "");
    const db = String(b.date || "");
    return da.localeCompare(db) || String(a.time || "").localeCompare(String(b.time || ""));
  });
  const holdings = (personal.holdings || []).filter((h) => h.kind !== "Кэш" && h.ticker);
  if (!holdings.length && !ops.length) return null;
  const first = String(ops[0]?.date || personal.first || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(first)) return null;
  const till = todayIso();
  const tickers = new Set();
  for (const h of holdings) if (h.ticker) tickers.add(h.ticker);
  for (const o of ops) {
    if (!o.ticker) continue;
    const t = canonicalType(o.type);
    if (t === "BUY" || t === "SELL" || t === "SPLIT" || t === "AMORTISATION" || t === "REPAYMENT_FULL")
      tickers.add(o.ticker);
  }
  const hist = new Map();
  let historyPartial = false;
  const historyReasons = [];
  await Promise.all(
    [...tickers].map(async (ticker) => {
      try {
        const meta = { complete: true, reason: "" };
        const rows = await moexHistory(ticker, first, till, meta);
        if (rows.length) hist.set(ticker, new Map(rows.map((x) => [x.date, x.close])));
        if (!meta.complete) {
          historyPartial = true;
          historyReasons.push(ticker + ": " + meta.reason);
        }
      } catch (e) {
        historyPartial = true;
        historyReasons.push(ticker + ": " + (e?.message || String(e)));
      }
    }),
  );
  const allHistDates = [...new Set([...hist.values()].flatMap((m) => [...m.keys()]))]
    .filter((d) => d >= first && d <= till);
  const opDates = [...new Set(ops.map((o) => String(o.date || "").slice(0, 10)).filter((d) => d >= first && d <= till))];
  const dates = [...new Set([...allHistDates, ...opDates])].sort();
  if (!dates.length) return null;
  const faceOf = new Map(holdings.map((h) => [h.ticker, h.face ?? (isBondTicker(h.ticker) ? 1000 : 1)]));
  const qty = new Map();
  const lastPx = new Map();
  for (const h of holdings) {
    if (Number(h.price) > 0) lastPx.set(h.ticker, Number(h.price));
  }
  let cash = 0;
  let oi = 0;
  const points = [];
  let twr = 100;
  let prev = null;
  const flowMap = new Map();
  for (const d of dates) {
    let flow = 0;
    while (oi < ops.length && String(ops[oi].date || "").slice(0, 10) <= d) {
      const o = ops[oi++];
      const t = canonicalType(o.type);
      const q = Number(o.quantity || 0);
      if (o.ticker) {
        if (t === "BUY") qty.set(o.ticker, (qty.get(o.ticker) || 0) + q);
        else if (t === "SELL") qty.set(o.ticker, (qty.get(o.ticker) || 0) - q);
        else if (t === "SPLIT") qty.set(o.ticker, (qty.get(o.ticker) || 0) * (q || 1));
      }
      if (t === "CASH_IN" && o.external !== false) flow += Math.abs(Number(o.amount || o.cashDelta || 0));
      else if (t === "CASH_OUT" && o.external !== false) flow -= Math.abs(Number(o.amount || o.cashDelta || 0));
      const delta = o.cashDelta !== undefined && o.cashDelta !== null
        ? Number(o.cashDelta) || 0
        : Number(o.amount || 0);
      cash += delta;
      if (o.ticker && !lastPx.has(o.ticker) && Number(o.price) > 0) lastPx.set(o.ticker, Number(o.price));
    }
    let sum = cash;
    for (const ticker of tickers) {
      const px = hist.get(ticker)?.get(d);
      if (px != null) lastPx.set(ticker, px);
      const last = lastPx.get(ticker) || 0;
      const bond = isBondTicker(ticker);
      const price = bond ? (last / 100) * (faceOf.get(ticker) || 1000) : last;
      sum += (qty.get(ticker) || 0) * price;
    }
    sum = Math.round(sum * 100) / 100;
    if (prev !== null) {
      if (prev > 0) {
        const ret = (sum - flow) / prev - 1;
        if (Number.isFinite(ret)) twr *= Math.max(0, 1 + ret);
      } else if (twr <= 1e-9 && flow > 0 && sum > 0) {
        /* после полной потери капитала новый взнос открывает новый сегмент */
        twr = 100;
      }
    }
    const adj = Math.round(twr * 1e4) / 1e4;
    points.push({ date: d, value: sum, adj });
    flowMap.set(d, flow);
    prev = sum;
  }
  const windows = { "1Д": 2, "1Н": 6, "1М": 22, "1Г": 253, Все: Infinity };
  const series = {};
  const seriesAdj = { "1Г": [], Все: [] };
  const datedSeries = {};
  const periodMeta = {};
  for (const [name, days] of Object.entries(windows)) {
    const cut = points.length > days ? points.slice(-days) : points.slice();
    series[name] = cut.map((c) => c.value);
    datedSeries[name] = cut.map((c) => ({ date: c.date, value: c.value, adj: c.adj }));
    if (name === "1Г" || name === "Все") seriesAdj[name] = cut.map((c) => c.adj);
    periodMeta[name] = {
      from: cut[0]?.date || "",
      to: cut[cut.length - 1]?.date || "",
      points: cut.length,
      flow: Math.round(cut.slice(1).reduce((s, c) => s + (flowMap.get(c.date) || 0), 0) * 100) / 100,
    };
  }
  const monthly = new Map();
  points.forEach((p, i) => {
    if (i === 0) return;
    const prevAdj = points[i - 1].adj;
    const dayRet = prevAdj > 0 ? p.adj / prevAdj - 1 : 0;
    const m = p.date.slice(0, 7);
    if (!monthly.has(m)) monthly.set(m, 1);
    monthly.set(m, monthly.get(m) * (1 + dayRet));
  });
  const withHistory = tickers.size ? [...tickers].filter((t) => hist.has(t)).length : 0;
  return {
    series,
    seriesAdj,
    datedSeries,
    monthly: [...monthly.entries()]
      .map(([month, acc]) => ({ month, pct: Math.round((acc - 1) * 1e4) / 100 }))
      .filter((m) => Number.isFinite(m.pct)),
    periodMeta,
    asof: dates[dates.length - 1],
    first: dates[0],
    cashStart: Number(personal.totals?.cash ?? 0),
    coverage: {
      instruments: tickers.size,
      withHistory,
      historyComplete: !historyPartial,
      reasons: historyReasons,
      status: historyPartial
        ? "partial"
        : !tickers.size || withHistory === tickers.size
          ? "complete"
          : withHistory
            ? "partial"
            : "cash-only",
    },
  };
}

/** Бета, корреляция и альфа к IMOEX по дневным доходностям. */
async function benchmarkOf(personal, points = 253) {
  const dated = personal.datedSeries?.["1Г"] || personal.datedSeries?.Все || [];
  if (dated.length < 20) return null;
  const port = dated.slice(-Math.min(dated.length, points + 1));
  const from = port[0].date || personal.first || "2020-01-01";
  const idx = await imoexHistory(from < "2015-01-01" ? "2015-01-01" : from);
  if (idx.length < 20) return null;
  const idxMap = new Map(idx.map((r) => [r.date, Number(r.close)]));
  const common = port.filter((p) => idxMap.has(p.date));
  if (common.length < 12) {
    return { beta: null, corr: null, alpha: null, points: 0, coverage: common.length, status: "insufficient", reason: "Мало общих торговых дней с IMOEX" };
  }
  const pr = [];
  const ir = [];
  for (let i = 1; i < common.length; i++) {
    const p0 = common[i - 1].adj || common[i - 1].value;
    const p1 = common[i].adj || common[i].value;
    const m0 = idxMap.get(common[i - 1].date);
    const m1 = idxMap.get(common[i].date);
    if (!(p0 > 0) || !(m0 > 0)) continue;
    const p = p1 / p0 - 1;
    const m = m1 / m0 - 1;
    if (Number.isFinite(p) && Number.isFinite(m)) {
      pr.push(p);
      ir.push(m);
    }
  }
  if (pr.length < 10) {
    return { beta: null, corr: null, alpha: null, points: pr.length, coverage: common.length, status: "insufficient", reason: "Недостаточно общих доходностей" };
  }
  const avg = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const mp = avg(pr);
  const mi = avg(ir);
  let cov = 0, vp = 0, vi = 0;
  for (let i = 0; i < pr.length; i++) {
    cov += (pr[i] - mp) * (ir[i] - mi);
    vp += (ir[i] - mi) ** 2;
    vi += (pr[i] - mp) ** 2;
  }
  cov /= pr.length; vp /= pr.length; vi /= pr.length;
  const beta = vp > 1e-18 ? cov / vp : null;
  const corr = vp > 1e-18 && vi > 1e-18 ? cov / Math.sqrt(vp * vi) : null;
  const annP = Math.pow(1 + mp, 252) - 1;
  const annI = Math.pow(1 + mi, 252) - 1;
  const rf = (personal.rf ?? 10) / 100;
  const alpha = beta == null ? null : annP - (rf + beta * (annI - rf));
  return {
    beta,
    corr,
    alpha: alpha == null ? null : alpha * 100,
    points: pr.length,
    coverage: common.length,
    status: beta == null ? "no-variance" : "ok",
    reason: beta == null ? "Доходность индекса постоянна — бета не определена" : undefined,
    index: common.map((p) => ({ date: p.date, value: idxMap.get(p.date) })),
    indexBase: idxMap.get(common[0].date),
    portfolioBase: common[0].adj || common[0].value,
    period: { from: common[0].date, to: common[common.length - 1].date },
  };
}

/* ------------------------------- инфляция РФ (Росстат, xlsx) --- */
let inflCache = { at: 0, data: null };
const ROSSTAT_PAGE = "https://rosstat.gov.ru/statistics/price";

async function rosstatInflation() {
  if (inflCache.at && Date.now() - inflCache.at < 24 * 3600e3) return inflCache.data;
  /* Росстат отдаёт цепочку, которой нет в системном хранилище (а на этом хосте
     TLS ещё и терминируется прокси), поэтому проверку сертификата для
     rosstat.gov.ru отключаем — данные публичные и не секретные. */
  const fetchText = (url, bin = false) =>
    new Promise((ok, fail) => {
      const req = https.get(
        url,
        {
          rejectUnauthorized: false,
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
            Accept: "*/*",
          },
          timeout: 25000,
        },
        (r) => {
          if (r.statusCode !== 200) {
            r.resume();
            return fail(Error("HTTP " + r.statusCode));
          }
          const chunks = [];
          r.on("data", (c) => chunks.push(c));
          r.on("end", () => {
            const buf = Buffer.concat(chunks);
            ok(bin ? buf : buf.toString("utf8"));
          });
        },
      );
      req.on("timeout", () => req.destroy(Error("Росстат не ответил вовремя")));
      req.on("error", fail);
    });
  const page = await fetchText(ROSSTAT_PAGE);
  const files = [...page.matchAll(/href="([^"]*ipc_mes[^"]*?(\d{2})-(\d{4})\.xlsx)"/gi)].map((m) => ({
    url: new URL(m[1], ROSSTAT_PAGE).href,
    month: Number(m[2]),
    year: Number(m[3]),
  }));
  if (!files.length) throw Error("Не нашёл файл ИПЦ на странице Росстата");
  files.sort((a, b) => b.year * 100 + b.month - (a.year * 100 + a.month));
  const XLSX = await import("xlsx");
  const wb = XLSX.read(await fetchText(files[0].url, true), { type: "buffer" });
  const sheet = wb.Sheets["01"] || wb.Sheets[wb.SheetNames[1] || wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true });
  const MONTHS = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
  /* Заголовок таблицы — строка, где подряд идут годы 1991..2100. */
  let head = null;
  for (const row of rows) {
    const nums = (row || []).filter((v) => Number(v) >= 1991 && Number(v) <= 2100);
    if (nums.length >= 20) {
      head = row;
      break;
    }
  }
  if (!head) throw Error("Не нашёл строку с годами в таблице ИПЦ");
  const yearCols = [];
  head.forEach((v, i) => {
    const y = Number(v);
    if (y >= 1991 && y <= 2100) yearCols.push({ year: y, col: i });
  });
  const byYear = new Map();
  for (const { year } of yearCols) byYear.set(year, new Array(12).fill(0));
  let monthsSeen = 0;
  for (const row of rows) {
    const label = String(row?.[0] || "").toLowerCase();
    /* В таблице два блока: «к концу предыдущего месяца» (то, что нужно) и
       «к декабрю предыдущего года» (накопленный итог). Второй не берём. */
    if (label.startsWith("к ") && monthsSeen > 0) break;
    const mi = MONTHS.findIndex((m) => label.startsWith(m));
    if (mi < 0) continue;
    for (const { year, col } of yearCols) {
      const v = Number(String(row[col] ?? "").replace(",", "."));
      if (v > 0) byYear.get(year)[mi] = v;
    }
    if (mi === 0) monthsSeen++;
  }
  const years = [...byYear.entries()].filter(([, arr]) => arr.filter((v) => v > 0).length >= 3);
  if (!years.length) throw Error("Не разобрал месячные индексы ИПЦ");
  const [lastYear, lastVals] = years[years.length - 1];
  let lastMonth = lastVals.findLastIndex((v) => v > 0) + 1;
  if (!lastMonth) lastMonth = 12;
  const prevVals = (byYear.get(lastYear - 1) || []).slice();
  const chain = [];
  for (let m = lastMonth; m < 12; m++) if (prevVals[m] > 0) chain.push(prevVals[m] / 100);
  for (let m = 0; m < lastMonth; m++) if (lastVals[m] > 0) chain.push(lastVals[m] / 100);
  const yoy = (chain.reduce((acc, v) => acc * v, 1) - 1) * 100;
  const data = {
    value: Math.round(yoy * 100) / 100,
    asof: `${lastYear}-${String(lastMonth).padStart(2, "0")}-01`,
    source:
      lastMonth === 12
        ? `Росстат ИПЦ, ${lastYear} декабрь к декабрю`
        : `Росстат ИПЦ, ${String(lastMonth).padStart(2, "0")}.${lastYear} г/г`,
  };
  inflCache = { at: Date.now(), data };
  return data;
}

async function inflation() {
  try {
    return await rosstatInflation();
  } catch {
    try {
      const r = await fetch(
        "https://api.worldbank.org/v2/country/RUS/indicator/FP.CPI.TOTL.ZG?format=json&per_page=5",
        { signal: AbortSignal.timeout(12000) },
      );
      const d = await r.json();
      const rows = (d?.[1] || []).filter((x) => x.value != null);
      if (!rows.length) return null;
      return {
        value: Math.round(rows[0].value * 100) / 100,
        asof: rows[0].date,
        source: `World Bank, среднегодовая ${rows[0].date} (не г/г)`,
      };
    } catch {
      return null;
    }
  }
}

/* --------------------------------------------------------- налоги --- */
/* Налоговая оценка вынесена в server/ledger.mjs. */
const taxReport = ledgerTaxReport;

/* --------------------------- дивиденды по бумагам (история и будущее) --- */
const divHistCache = new Map();
async function dividendsFor(holding, token) {
  const ticker = holding.ticker;
  if (divHistCache.has(ticker) && Date.now() - divHistCache.get(ticker).at < 6 * 3600e3)
    return divHistCache.get(ticker).rows;
  let rows = [];
  if (token) {
    try {
      const figi = await resolveFigi(holding, token);
      if (figi) {
        const r = await invest("InstrumentsService/GetDividends", { figi }, token);
        rows = (r.dividends || []).map((x) => {
          const hasNet = x.dividendNet != null;
          const one = value(hasNet ? x.dividendNet : x.dividend);
          return {
            ticker,
            /* не восстанавливаем неизвестный gross делением на 0.87 */
            amount: Math.round(one * 10000) / 10000,
            gross: hasNet ? null : Math.round(one * 10000) / 10000,
            net: hasNet ? Math.round(one * 10000) / 10000 : null,
            basis: hasNet ? "net" : "gross",
            amountNet: hasNet ? Math.round(one * 10000) / 10000 : null,
            declared: String(x.declaredDate || "").slice(0, 10),
            lastBuyDate: String(x.lastBuyDate || "").slice(0, 10),
            record: String(x.lastBuyDate || "").slice(0, 10),
            payment: String(x.paymentDate || "").slice(0, 10),
            regularity: x.regularity || "",
            source: "T-Invest",
          };
        });
      }
    } catch {
      /* без брокера — пусто */
    }
  }
  if (!rows.length) {
    rows = (await smartlabTickerDividends(ticker)).map((x) => ({
      ...x,
      ticker,
      /* smart-lab отдаёт сумму после налога: сохраняем её как net, не дорисовывая gross */
      amount: Math.round(x.amount * 10000) / 10000,
      gross: null,
      net: Math.round(x.amount * 10000) / 10000,
      basis: "net",
      amountNet: Math.round(x.amount * 10000) / 10000,
      lastBuyDate: String(x.record || x.payment || "").slice(0, 10),
      record: String(x.record || x.payment || "").slice(0, 10),
      payment: String(x.payment || "").slice(0, 10),
      source: "smart-lab",
    }));
  }
  rows.sort((a, b) => String(b.payment || b.record).localeCompare(String(a.payment || a.record)));
  divHistCache.set(ticker, { at: Date.now(), rows });
  return rows;
}

/* Купоны облигации по графику MOEX: нужны для будущих выплат. */
const couponCache = new Map();
async function moexFutureCoupons(ticker) {
  const hit = couponCache.get(ticker);
  if (hit && Date.now() - hit.at < 12 * 3600e3) return hit.rows;
  try {
    const u = `https://iss.moex.com/iss/securities/${encodeURIComponent(ticker)}/bondization.json?iss.meta=off&iss.only=coupons`;
    const r = await fetch(u, { signal: AbortSignal.timeout(12000) });
    if (!r.ok) return hit?.rows || [];
    const j = await r.json();
    const cols = j?.coupons?.columns || [];
    const rows = (j?.coupons?.data || [])
      .map((row) => ({
        date: String(row[cols.indexOf("coupondate")] || "").slice(0, 10),
        value: Number(row[cols.indexOf("value_rub")] ?? row[cols.indexOf("value")] ?? 0),
      }))
      .filter((x) => x.date && x.value > 0);
    couponCache.set(ticker, { at: Date.now(), rows });
    return rows;
  } catch {
    return hit?.rows || [];
  }
}

/* --------------- дивиденды по тикеру со smart-lab (история + план) --- */
const slTickerCache = new Map();
async function smartlabTickerDividends(ticker) {
  const hit = slTickerCache.get(ticker);
  if (hit && Date.now() - hit.at < 12 * 3600e3) return hit.rows;
  try {
    const r = await fetch(`https://smart-lab.ru/q/${encodeURIComponent(ticker)}/dividend/`, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return hit?.rows || [];
    const html = await r.text();
    const tables = [...html.matchAll(/<table[\s\S]*?<\/table>/g)].map((m) => m[0]);
    const rows = [];
    for (const table of tables) {
      const trs = [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => m[1]);
      let map = null;
      for (const tr of trs) {
        const cells = [...tr.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((m) => cleanCell(m[1]));
        const low = cells.map((c) => c.toLowerCase());
        if (!map && low.some((c) => c.includes("дата отсечки")) && low.some((c) => c.includes("дивиденд"))) {
          map = {
            ticker: low.findIndex((c) => c === "тикер"),
            record: low.findIndex((c) => c.includes("дата отсечки")),
            t1: low.findIndex((c) => c.includes("дата t-1")),
            period: low.findIndex((c) => c.includes("период")),
            amount: low.findIndex((c) => c.includes("дивиденд") && c !== "дивиденды"),
            price: low.findIndex((c) => c.includes("цена акции")),
            yield: low.findIndex((c) => c.includes("доходность")),
          };
          continue;
        }
        if (!map || cells.length < 4) continue;
        if (map.ticker >= 0 && String(cells[map.ticker] || "").toUpperCase() !== ticker) continue;
        const amount = Number(String(cells[map.amount] || "").replace(/[^\d,.-]/g, "").replace(",", "."));
        const record = isoFromRu(cells[map.record]);
        if (!(amount > 0) || !record) continue;
        rows.push({
          ticker,
          amount,
          amountNet: amount,
          declared: "",
          record,
          t1: isoFromRu(cells[map.t1]) || "",
          payment: record,
          period: cells[map.period] || "",
          price: Number(String(cells[map.price] || "").replace(/[^\d,.-]/g, "").replace(",", ".")) || null,
          source: "smart-lab",
        });
      }
    }
    const uniq = new Map(rows.map((x) => [x.record + "|" + x.amount, x]));
    const out = [...uniq.values()].sort((a, b) => b.record.localeCompare(a.record));
    slTickerCache.set(ticker, { at: Date.now(), rows: out });
    return out;
  } catch {
    return hit?.rows || [];
  }
}

/* ------------------- синхронизация операций из T-Invest API --- */
const TINVEST_OPS = {
  OPERATION_TYPE_BUY: ["BUY", "Покупка"],
  OPERATION_TYPE_BUY_CARD: ["BUY", "Покупка"],
  OPERATION_TYPE_SELL: ["SELL", "Продажа"],
  OPERATION_TYPE_SELL_CARD: ["SELL", "Продажа"],
  OPERATION_TYPE_DIVIDEND: ["DIVIDEND", "Дивиденды"],
  OPERATION_TYPE_DIVIDEND_TRANSFER: ["DIVIDEND", "Дивиденды"],
  OPERATION_TYPE_COUPON: ["DIVIDEND", "Купон"],
  OPERATION_TYPE_BOND_REPAYMENT: ["AMORTISATION", "Амортизация"],
  OPERATION_TYPE_BOND_REPAYMENT_FULL: ["REPAYMENT_FULL", "Погашение"],
  OPERATION_TYPE_INPUT: ["CASH_IN", "Пополнение"],
  OPERATION_TYPE_INPUT_SWIFT: ["CASH_IN", "Пополнение"],
  OPERATION_TYPE_OUTPUT: ["CASH_OUT", "Вывод"],
  OPERATION_TYPE_OUTPUT_SWIFT: ["CASH_OUT", "Вывод"],
  OPERATION_TYPE_TAX: ["TAX", "Налог"],
  OPERATION_TYPE_TAX_CORRECTION: ["TAX", "Налог"],
  OPERATION_TYPE_BROKER_FEE: ["FEE", "Комиссия брокера"],
  OPERATION_TYPE_SERVICE_FEE: ["FEE", "Комиссия"],
  OPERATION_TYPE_MARGIN_FEE: ["FEE", "Комиссия"],
};
const bondTickers = new Set();

async function instrumentTicker(figi, token) {
  if (!figi) return "";
  if (bondTickers.has(figi)) return figi;
  try {
    const r = await invest(
      "InstrumentsService/GetInstrumentBy",
      { idType: "INSTRUMENT_ID_TYPE_FIGI", id: figi },
      token,
    );
    return r.instrument?.ticker || "";
  } catch {
    return "";
  }
}

async function tinvestOperations(token, days, coverage = { complete: true, reason: "" }) {
  const list = await accounts(token);
  const from = new Date(Date.now() - days * 86400e3).toISOString();
  const out = [];
  for (const acc of list) {
    if (acc.status && !/OPEN/i.test(String(acc.status))) continue;
    let cursor = "";
    const seenCursors = new Set();
    for (let page = 0; page < 40; page++) {
      let r;
      try {
        r = await invest(
          "OperationsService/GetOperationsByCursor",
          {
            accountId: acc.id,
            from,
            limit: 200,
            ...(cursor ? { cursor } : {}),
            withoutTrades: false,
          },
          token,
        );
      } catch (e) {
        coverage.complete = false;
        coverage.reason = "Ошибка загрузки операций: " + (e?.message || String(e));
        break;
      }
      for (const it of r.items || []) {
        if (it.state && !/EXECUTED/i.test(String(it.state))) continue;
        const map = TINVEST_OPS[it.type];
        if (!map) continue;
        const [type, ru] = map;
        const payment = value(it.payment);
        const quantity = Number(it.quantity || 0);
        const price = value(it.price);
        const fee = Math.abs(value(it.commission));
        const ticker = it.ticker || (await instrumentTicker(it.figi, token));
        out.push({
          date: String(it.date || "").slice(0, 10),
          time: String(it.date || "").slice(11, 19),
          type,
          ru,
          ticker,
          quantity: Math.abs(quantity),
          price,
          amount: payment,
          fee,
          currency: it.payment?.currency || it.currency || "RUB",
          external: type === "CASH_IN" || type === "CASH_OUT",
          note: it.name || ru,
          opId: it.id,
          externalId: it.id,
          executionId: it.parentOperationId || it.id,
          accountId: acc.id,
        });
      }
      if (!r.hasNext) break;
      if (!r.nextCursor || r.nextCursor === cursor || seenCursors.has(r.nextCursor)) {
        coverage.complete = false;
        coverage.reason = "Повтор или отсутствие курсора пагинации";
        break;
      }
      seenCursors.add(r.nextCursor);
      cursor = r.nextCursor;
      if (page === 39) {
        coverage.complete = false;
        coverage.reason = "Достигнут лимит 40 страниц";
      }
    }
  }
  return out;
}

/** Пересобрать кривую стоимости и сохранить портфель. */
async function rebuildAndSave(personal) {
  /* Сначала фиксируем сам журнал: аналитика и котировки не должны решать,
     сохранилась ли операция. */
  let saved = saveStore(personal);
  let built = null;
  let analyticsError = "";
  try {
    built = await buildSeries(saved);
  } catch (e) {
    analyticsError = e?.message || String(e);
  }
  if (!built) {
    return { ...saved, analyticsStatus: "incomplete", analyticsError };
  }
  const next = {
    ...saved,
    series: built.series,
    seriesAdj: built.seriesAdj,
    datedSeries: built.datedSeries,
    monthly: built.monthly,
    periodMeta: built.periodMeta,
    asof: built.asof,
    first: built.first,
    analyticsStatus: built.coverage?.status === "partial" ? "partial" : "ready",
    analyticsCoverage: built.coverage,
    analyticsError: "",
  };
  return saveStore(next);
}

/** Привести состав к смыслу: облигации по тикеру, закрытые позиции — убрать. */
function normalizeHoldings(personal) {
  const holdings = (personal.holdings || [])
    .map((h) => {
      if (h.kind === "Кэш") return h;
      const bond = isBondTicker(String(h.ticker || ""));
      return bond && h.kind !== "Облигации"
        ? { ...h, kind: "Облигации", sector: h.sector || "Облигации" }
        : h;
    })
    .filter((h) => h.kind === "Кэш" || Math.abs(Number(h.quantity) || 0) > 1e-6)
    .map((h) => (h.kind !== "Кэш" && Number(h.cost) < 0 ? { ...h, cost: 0 } : h));
  return { ...personal, holdings };
}

/** Позиции и деньги прямо из брокерского портфеля — источник истины. */
async function tinvestPortfolio(token) {
  const list = await accounts(token);
  const positions = new Map();
  const balances = {};
  let complete = true;
  for (const acc of list) {
    if (acc.status && !/OPEN/i.test(String(acc.status))) continue;
    let p;
    try {
      p = await invest("OperationsService/GetPortfolio", { accountId: acc.id }, token);
    } catch {
      complete = false;
      continue;
    }
    if (!Array.isArray(p.positions)) {
      complete = false;
      continue;
    }
    for (const pos of p.positions) {
      const qty = value(pos.quantity);
      if (!qty) continue;
      const type = String(pos.instrumentType || "").toLowerCase();
      if (type === "currency") {
        const tickerCur = String(pos.ticker || "").trim().toUpperCase();
        const cur = /^(USD|EUR|CNY|RUB|HKD|CHF|GBP)$/.test(tickerCur)
          ? tickerCur
          : String(pos.currentPrice?.currency || "rub").toUpperCase();
        const code = /RUB|SUR/.test(cur) ? "RUB" : cur;
        balances[code] = (balances[code] || 0) + qty;
        continue;
      }
      let ticker = pos.ticker || "";
      if (!ticker && pos.figi) ticker = await instrumentTicker(pos.figi, token);
      if (!ticker) {
        complete = false;
        continue;
      }
      const kind = type === "bond" ? "Облигации" : type === "etf" ? "Фонды" : "Акции";
      const prev = positions.get(ticker);
      positions.set(ticker, {
        ticker,
        kind,
        name: pos.ticker || ticker,
        quantity: (prev?.quantity || 0) + qty,
        price: value(pos.currentPrice) || prev?.price || 0,
        figi: pos.figi,
        accountId: acc.id,
      });
    }
  }
  const fx = await cbrRates();
  let cash = 0;
  for (const [cur, qty] of Object.entries(balances)) {
    if (cur === "RUB") cash += qty;
    else if (fx[cur] > 0) cash += qty * fx[cur];
    else complete = false;
  }
  return { positions, cash, balances, complete };
}

/** Обновить дивидендные ряды по бумагам портфеля (для режима чужого отчёта). */
async function refreshDividendsForPortfolio(personal, token) {
  let n = 0;
  for (const h of (personal.holdings || []).filter((x) => x.kind !== "Кэш")) {
    try {
      const rows = await dividendsFor(h, token);
      n += rows.length;
    } catch {
      /* по одной бумаге нет данных — не роняем обновление */
    }
  }
  return n;
}

/** Загрузить операции из API и слить их в портфель без дублей. */
async function syncTinvest(personal, days) {
  const { token } = tokenInfo();
  if (!token) throw Error("Токен Т-Инвест не задан.");
  /* Портфель из отчёта другого брокера не подменяем снимком Т-Инвестиций. */
  const nonCash = (personal.holdings || []).filter((h) => h.kind !== "Кэш");
  const brokerMismatch =
    !!personal.broker && !/Т-Инвест|T-Invest|Tinkoff/i.test(String(personal.broker));
  const unknownBroker =
    !personal.broker &&
    nonCash.some((h) => !h.source || h.source !== "Т-Инвест");
  const foreign =
    brokerMismatch ||
    nonCash.some((h) => h.source && h.source !== "Т-Инвест") ||
    unknownBroker;
  if (foreign) {
    const div = await refreshDividendsForPortfolio(personal, token);
    return {
      added: 0,
      skipped: 0,
      dividends: div,
      mode: "foreign",
      reason: brokerMismatch || unknownBroker ? "unconfirmed_broker" : "other_broker",
      message:
        brokerMismatch || unknownBroker
          ? "Синхронизация не меняет состав: портфель не привязан к Т-Инвест. Подтвердите брокера или импортируйте отчёт в отдельный портфель."
          : "Портфель собран из отчёта другого брокера — обновлены только дивиденды.",
      personal,
    };
  }
  const opCoverage = { complete: true, reason: "" };
  const fetched = await tinvestOperations(token, days, opCoverage);
  const { fresh, duplicates } = dedupeIncoming(personal.ops || [], fetched);
  let merged = fresh.length
    ? mergeImport(personal, fresh, { name: "Т-Инвестиции API", broker: "Т-Инвест" })
    : personal;
  const income = [...(merged.income || [])];
  const incomeKeys = new Set(
    income.map((i) =>
      [
        i.externalId || "",
        i.accountId || "",
        i.date,
        i.type,
        i.ticker,
        Number(i.amount || 0).toFixed(4),
      ].join("|"),
    ),
  );
  for (const o of fetched) {
    if (o.type !== "DIVIDEND" || !o.ticker) continue;
    const type = o.ru === "Купон" || /купон/i.test(String(o.note || "")) ? "Купон" : "Дивиденды";
    const key = [o.externalId || "", o.accountId || "", o.date, type, o.ticker, Math.abs(Number(o.amount || 0)).toFixed(4)].join("|");
    if (incomeKeys.has(key)) continue;
    incomeKeys.add(key);
    income.push({
      id: "tv-" + (o.externalId || key),
      date: o.date,
      ticker: o.ticker,
      type,
      amount: Math.abs(Number(o.amount) || 0),
      tax: 0,
      currency: o.currency || "RUB",
      note: "Т-Инвест API (после налога)",
      source: "Т-Инвест",
      accountId: o.accountId || undefined,
      externalId: o.externalId || undefined,
    });
  }
  merged = normalizeHoldings({ ...merged, income });
  /* Состав и деньги берём из полного снимка брокера. Частичный ответ
     обновляет только пришедшие позиции и не закрывает отсутствующие. */
  let snapshotComplete = false;
  let snapshotError = "";
  try {
    const broker = await tinvestPortfolio(token);
    snapshotComplete = !!broker.complete;
    const existing = merged.holdings || [];
    const byTicker = new Map(existing.map((h) => [h.ticker, h]));
    const out = [];
    for (const h of existing) {
      if (h.kind === "Кэш") continue;
      const pos = broker.positions.get(h.ticker);
      if (pos) {
        out.push({
          ...h,
          kind: pos.kind,
          quantity: pos.quantity,
          figi: pos.figi || h.figi,
          source: "Т-Инвест",
          accountId: pos.accountId || h.accountId,
        });
      } else if (!snapshotComplete) {
        out.push(h);
      }
      /* при полном снимке отсутствующая позиция закрыта — в текущий состав не попадает */
    }
    for (const [ticker, pos] of broker.positions) {
      if (byTicker.has(ticker)) continue;
      out.push({
        ticker,
        name: ticker,
        kind: pos.kind,
        sector: pos.kind === "Облигации" ? "Облигации" : "Прочее",
        quantity: pos.quantity,
        value: Math.round(pos.quantity * (Number(pos.price) || 0) * 100) / 100,
        price: Number(pos.price) || 0,
        cost: 0,
        costKnown: false,
        trend: [],
        figi: pos.figi,
        source: "Т-Инвест",
        accountId: pos.accountId,
      });
    }
    if (snapshotComplete) {
      const cashHolding = existing.find((h) => h.kind === "Кэш");
      const cash = {
        ticker: "CASH",
        name: cashHolding?.name || "Денежные средства",
        kind: "Кэш",
        sector: "Кэш",
        quantity: 1,
        value: Math.round(broker.cash * 100) / 100,
        cost: Math.round(broker.cash * 100) / 100,
        trend: [],
        source: "Т-Инвест",
      };
      merged = { ...merged, holdings: [...out, cash], cashBalances: broker.balances };
    } else {
      merged = { ...merged, holdings: out, cashBalances: broker.balances };
    }
  } catch (e) {
    snapshotError = e?.message || String(e);
    snapshotComplete = false;
  }
  let priced = merged;
  let priceUpdated = false;
  let quoteError = "";
  try {
    const prices = await moexQuotes(merged.holdings || []);
    if (prices.length) {
      const map = new Map(prices.map((p) => [p.ticker, p]));
      priced = {
        ...merged,
        holdings: (merged.holdings || []).map((h) => {
          const p = map.get(h.ticker);
          if (!p || h.kind === "Кэш") return h;
          return { ...h, price: p.priceRub, nkd: p.nkd || 0, value: Math.round(h.quantity * p.priceRub * 100) / 100 };
        }),
        priceDate: new Date().toISOString(),
        priceSource: "MOEX ISS",
      };
      priceUpdated = true;
    }
  } catch (e) {
    quoteError = e?.message || String(e);
  }
  if (!priceUpdated) {
    priced = {
      ...merged,
      priceSource: snapshotComplete ? "Т-Инвест (снимок)" : merged.priceSource || "",
    };
  }
  priced = {
    ...priced,
    mode: "imported",
    broker: "Т-Инвест",
    tinvestSync: new Date().toISOString(),
    snapshotComplete,
    operationsComplete: opCoverage.complete,
    operationsReason: opCoverage.reason || undefined,
    snapshotError: snapshotError || undefined,
    quoteError: quoteError || undefined,
  };
  const next = await rebuildAndSave(priced);
  const types = {};
  for (const o of fetched) types[o.ru || o.type] = (types[o.ru || o.type] || 0) + 1;
  return {
    added: fresh.length,
    skipped: duplicates,
    types,
    snapshotComplete,
    operationsComplete: opCoverage.complete,
    operationsReason: opCoverage.reason || undefined,
    priceUpdated,
    personal: next,
  };
}

/** Ребалансировка: целевые доли и что докупить на сумму пополнения. */
function rebalanceOf(personal, deposit = 0, options = {}) {
  return ledgerRebalanceOf(personal, deposit, options);
}

/** Простая книга Excel со всеми разделами. */
async function workbook(personal, tax) {
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  const money = (v) => Math.round((Number(v) || 0) * 100) / 100;
  const holdings = (personal.holdings || []).map((h) => ({
    Тикер: h.ticker, Название: h.name, Тип: h.kind, Количество: h.quantity,
    Стоимость: money(h.value), Себестоимость: money(h.cost),
    Прибыль: money(h.value - h.cost),
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(holdings), "Позиции");
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      (personal.ops || []).map((o) => ({
        Дата: o.date, Тип: o.type, Тикер: o.ticker, Количество: o.quantity,
        Цена: o.price, Сумма: money(o.amount), Комиссия: money(o.fee),
        Внешнее: o.external === false ? "нет" : "да",
      })),
    ),
    "Операции",
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      (personal.income || []).map((i) => ({
        Дата: i.date, Тип: i.type, Тикер: i.ticker,
        Сумма: money(i.amountRub ?? i.amount), Налог: money(i.taxRub ?? i.tax),
      })),
    ),
    "Выплаты",
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      tax.positions.map((p) => ({
        Тикер: p.ticker, Количество: p.quantity, Стоимость: p.value,
        Себестоимость: p.cost, Прибыль: p.gain, "НДФЛ при продаже": p.tax,
      })),
    ),
    "Налоги",
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { Показатель: "Стоимость портфеля", Значение: money((personal.holdings || []).reduce((s, h) => s + h.value, 0)) },
      { Показатель: "Вложено", Значение: money(personal.totals?.netInvested) },
      { Показатель: "Дивиденды за год", Значение: tax.dividends },
      { Показатель: "Купоны за год", Значение: tax.coupons },
      { Показатель: "Удержано налога", Значение: tax.withheld },
      { Показатель: "НДФЛ с продаж (оценка)", Значение: tax.tax },
      { Показатель: "Дата", Значение: new Date().toISOString().slice(0, 10) },
    ]),
    "Сводка",
  );
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
}

/* ------------------------------------------------- ИИ-помощник --- */
/* Ключ ИИ хранится в FinPort.env рядом с приложением и никогда не уходит
   в браузер: интерфейс видит только «подключено / модель». */

function writeEnv(patch) {
  const current = existsSync(ENVFILE) ? readFileSync(ENVFILE, "utf8") : "";
  const map = {};
  for (const line of current.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (m) map[m[1]] = m[2];
  }
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined) delete map[k];
    else map[k] = String(v);
  }
  const body = Object.entries(map)
    .map(([k, v]) => k + "=" + v)
    .join("\n");
  writeFileSync(ENVFILE, body + (body ? "\n" : ""), { mode: 0o600 });
  for (const k of ["AI_BASE_URL", "AI_API_KEY", "AI_MODEL", "T_INVEST_TOKEN"])
    delete fileEnv[k];
  Object.assign(fileEnv, readEnvFile(ENVFILE));
}

const aiConfig = () => ({
  baseUrl: (fileEnv.AI_BASE_URL || "").replace(/\/+$/, ""),
  key: fileEnv.AI_API_KEY || "",
  model: fileEnv.AI_MODEL || "",
});
const aiReady = () => {
  const c = aiConfig();
  return !!(c.baseUrl && c.key && c.model);
};

async function aiCall(messages, { temperature = 0.35, maxTokens = 1400 } = {}) {
  const c = aiConfig();
  if (!aiReady())
    throw Object.assign(Error("ИИ не подключён: укажите адрес, модель и ключ."), {
      status: 400,
    });
  const r = await fetch(c.baseUrl + "/chat/completions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + c.key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: c.model,
      messages,
      temperature,
      max_tokens: maxTokens,
      stream: false,
    }),
    signal: AbortSignal.timeout(120000),
  });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* не JSON */
  }
  if (!r.ok)
    throw Object.assign(
      Error(
        "Провайдер ИИ вернул " +
          r.status +
          ": " +
          (json?.error?.message || text.slice(0, 200)),
      ),
      { status: 502 },
    );
  const reply = json?.choices?.[0]?.message?.content;
  if (!reply) throw Object.assign(Error("Пустой ответ модели."), { status: 502 });
  return { reply: String(reply).trim(), usage: json?.usage || null };
}

/* ---------------------------- новости для контекста (публичные RSS) --- */
const FEEDS = [
  ["РБК", "https://rssexport.rbc.ru/rbcnews/news/30/full.rss"],
  ["Интерфакс", "https://www.interfax.ru/rss.asp"],
  ["Финам", "https://www.finam.ru/analysis/conews/rsspoint/"],
  ["smart-lab", "https://smart-lab.ru/news/rss/"],
  ["smart-lab блоги", "https://smart-lab.ru/rss/"],
];
let newsCache = { at: 0, items: [] };

function stripTags(s) {
  return String(s)
    .replace(/<!\[CDATA\[|\]\]>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

async function newsItems() {
  if (newsCache.at && Date.now() - newsCache.at < 20 * 60e3) return newsCache.items;
  const out = [];
  await Promise.all(
    FEEDS.map(async ([source, url]) => {
      try {
        const r = await fetch(url, {
          signal: AbortSignal.timeout(10000),
          headers: { "User-Agent": "FinPort/1.0" },
        });
        if (!r.ok) return;
        const text = await r.text();
        const items = [...text.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 25);
        for (const m of items) {
          const title = stripTags(
            (m[1].match(/<title>([\s\S]*?)<\/title>/) || [])[1] || "",
          );
          if (title.length < 12) continue;
          out.push({ source, title });
        }
      } catch {
        /* лента недоступна */
      }
    }),
  );
  newsCache = { at: Date.now(), items: out };
  return out;
}

const rub = (v) =>
  new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(Math.round(v)) +
  " ₽";
const pct = (v) => (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(2) + "%";

/* ------------------------------ контекст портфеля для модели --- */
async function portfolioContext(personal, { news = true } = {}) {
  const holdings = (personal.holdings || []).filter((h) => h.kind !== "Кэш");
  const cash = (personal.holdings || [])
    .filter((h) => h.kind === "Кэш")
    .reduce((s, h) => s + h.value, 0);
  const value = holdings.reduce((s, h) => s + h.value, 0) + cash;
  const cost = holdings.reduce((s, h) => s + h.cost, 0);
  const ctxOps = personal.ops || [];
  const externalOps = ctxOps.filter((o) => {
    const t = canonicalType(o.type);
    return (t === "CASH_IN" || t === "CASH_OUT") && o.external !== false;
  });
  const invested = externalOps.length
    ? externalOps.reduce((s, o) => s + (canonicalType(o.type) === "CASH_IN" ? Math.abs(Number(o.amount) || 0) : -Math.abs(Number(o.amount) || 0)), 0)
    : (personal.totals?.netInvested ?? ((Number(personal.totals?.invested || 0) - Number(personal.totals?.withdrawn || 0)) || cost));
  const goal = personal.goal;
  const lines = [];
  lines.push("ПОРТФЕЛЬ (все суммы в рублях)");
  lines.push(
    "- Стоимость: " +
      rub(value) +
      "; кэш: " +
      rub(cash) +
      "; вложено: " +
      rub(invested),
  );
  lines.push(
    "- Прибыль за всё время: " +
      rub(value - invested) +
      " (" +
      pct(invested ? ((value - invested) / invested) * 100 : 0) +
      ")",
  );
  if (goal)
    lines.push(
      "- Цель: " +
        goal.kind +
        " " +
        rub(goal.amount) +
        "; сценарий: " +
        goal.scenario +
        "; ожидаемый рост " +
        goal.rate +
        "% в год, дивиденды " +
        goal.yield +
        "%",
    );
  lines.push("");
  lines.push("ПОЗИЦИИ (доля, стоимость, прибыль)");
  const sorted = [...holdings].sort((a, b) => b.value - a.value);
  for (const h of sorted) {
    const gain = h.cost > 0 ? (h.value / h.cost - 1) * 100 : 0;
    lines.push(
      "- " +
        h.ticker +
        " (" +
        h.name +
        ", " +
        h.kind +
        ", " +
        h.sector +
        "): " +
        ((h.value / (value || 1)) * 100).toFixed(1) +
        "% портфеля, " +
        rub(h.value) +
        ", прибыль " +
        pct(gain) +
        ", количество " +
        h.quantity,
    );
  }
  const quality = [];
  if (personal.analysisStatus === "partial" || personal.analyticsStatus === "partial") quality.push("частичное покрытие истории/котировок");
  if (personal.analyticsStatus === "incomplete") quality.push("аналитика ещё не пересчитана");
  if (personal.snapshotComplete === false) quality.push("снимок брокера неполный");
  if (ctxOps.length && personal.portfolioRevision === undefined) quality.push("журнал операций не подтверждён ревизией");
  if (quality.length) {
    lines.push("");
    lines.push("КАЧЕСТВО ДАННЫХ: " + quality.join("; ") + ". Не делай уверенных числовых выводов по неполным данным.");
  }
  const future = (personal.future || []).slice(0, 8);
  if (future.length) {
    lines.push("");
    lines.push("БЛИЖАЙШИЕ ВЫПЛАТЫ");
    for (const f of future)
      lines.push(
        "- " + f.date + " " + f.ticker + " " + f.type + " " + rub(f.amount),
      );
  }
  if (news) {
    try {
      const items = await newsItems();
      const names = sorted
        .map((h) => String(h.name).replace(/\s*\(.*/, ""))
        .filter((n) => n.length > 3);
      const relevant = items.filter((n) =>
        names.some((nm) =>
          n.title.toLowerCase().includes(nm.toLowerCase().slice(0, 9)),
        ),
      );
      const picked = [...relevant.slice(0, 8), ...items.slice(0, 10)].slice(0, 14);
      if (picked.length) {
        lines.push("");
        lines.push("НОВОСТИ ПОСЛЕДНИХ ЧАСОВ (заголовки публичных RSS)");
        for (const n of picked) lines.push("- [" + n.source + "] " + n.title);
      }
    } catch {
      /* новости не критичны */
    }
  }
  return lines.join("\n");
}

const AI_RULES =
  "Ты — финансовый помощник внутри личного приложения для учёта инвестиций на российском рынке.\n" +
  "Правила:\n" +
  "1. Отвечай по-русски, кратко и по делу, структурированно (списки, выделения).\n" +
  "2. Опирайся только на переданный контекст портфеля и новостные заголовки. Ничего не выдумывай: если данных нет — так и скажи.\n" +
  "3. Ты не имеешь доступа к торгам и не выставляешь поручения. Не обещай доходность, всегда упоминай риски.\n" +
  "4. Новости — это заголовки, а не проверенные факты: оценивай их как сигналы и отмечай неопределённость.\n" +
  "5. Если вопрос не про инвестиции — ответь коротко и вернись к портфелю.\n" +
  "6. Все суммы в рублях, выплаты — после налога 13%.";


/* --------------------------------------------------------------- сервер --- */
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};
const send = (res, code, body, type = "application/json; charset=utf-8") => {
  res.writeHead(code, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
};
const json = (res, code, obj) => send(res, code, JSON.stringify(obj));

function readBody(req) {
  return new Promise((ok, fail) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 4e6) {
        fail(Error("Слишком большой запрос"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        ok(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch {
        fail(Error("Некорректный JSON"));
      }
    });
    req.on("error", fail);
  });
}

function staticFile(res, pathname) {
  const clean = pathname.replace(/^\/+/, "").replace(/\.\./g, "");
  const candidates = [join(DIST, clean), join(ROOT, "public", clean)];
  for (const file of candidates) {
    try {
      if (statSync(file).isFile()) {
        return send(res, 200, readFileSync(file), MIME[extname(file)] || "application/octet-stream");
      }
    } catch {
      /* нет файла */
    }
  }
  return false;
}

const uiHtml = () => {
  if (EMBEDDED_UI) return EMBEDDED_UI;
  try {
    return readFileSync(join(DIST, "index.html"), "utf8");
  } catch {
    return `<meta charset="utf-8"><title>FinPort</title><p style="font-family:system-ui;padding:24px">
      Интерфейс не собран. Выполните <code>npm run build</code> или запустите собранный <code>FinPort.mjs</code>.
    </p>`;
  }
};

/* Слияние импорта — на уровне модуля: его используют и API, и планировщик. */
/* Импорт и журнал вынесены в server/ledger.mjs. */
const canonicalType = ledgerCanonicalType;
const mergeImport = ledgerMergeImport;

const payoutType = (t) => (/купон/i.test(String(t || "")) ? "Купон" : "Дивиденды");
const payoutKey = (p) =>
  [String(p.ticker || "").toUpperCase(), payoutType(p.type), String(p.paymentDate || p.date || "").slice(0, 10)].join("|");
function normalizePayment(p) {
  const rawAmount = Math.abs(Number(p.amount) || 0);
  const basis = p.basis || (p.net != null && p.gross == null ? "net" : "gross");
  const gross = p.gross != null ? Math.abs(Number(p.gross)) : basis === "gross" ? rawAmount : null;
  const net = p.net != null ? Math.abs(Number(p.net)) : basis === "net" ? rawAmount : null;
  const date = String(p.paymentDate || p.date || "").slice(0, 10);
  return {
    ...p,
    type: payoutType(p.type),
    date,
    paymentDate: p.paymentDate ? String(p.paymentDate).slice(0, 10) : date || null,
    recordDate: p.recordDate || p.record || null,
    lastBuyDate: p.lastBuyDate || p.record || null,
    basis,
    gross,
    net,
    amount: gross ?? net ?? rawAmount,
    source: p.source || "",
  };
}
function quantityAtDate(personal, ticker, date) {
  const ops = (personal.ops || [])
    .filter((o) => o.ticker === ticker)
    .slice()
    .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")) || String(a.time || "").localeCompare(String(b.time || "")));
  if (!ops.length) return null;
  const upto = String(date || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(upto)) return null;
  let qty = 0;
  for (const o of ops) {
    if (String(o.date || "").slice(0, 10) > upto) break;
    const t = canonicalType(o.type);
    const q = Number(o.quantity || 0);
    if (t === "BUY") qty += q;
    else if (t === "SELL") qty -= q;
    else if (t === "SPLIT") qty *= q || 1;
  }
  return Math.max(0, qty);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const path = url.pathname;
  const remote = String(req.socket.remoteAddress || "");
  const isLocal =
    remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";

  /* Ключ выдаётся только с самого компьютера: издалека он приходит в ссылке. */
  if (path === "/api/device") {
    if (!isLocal)
      return json(res, 403, { error: "Ключ выдаётся только локально." });
    return json(res, 200, { key: DEVICE_KEY });
  }

  /* Каждый запрос к API должен нести ключ устройства. */
  /* Иконки компаний — публичные, их грузит <img> без заголовков. */
  if (path.startsWith("/api/") && path !== "/api/logo") {
    const given = String(req.headers.authorization || "")
      .replace(/^Bearer\s+/i, "")
      .trim();
    if (given !== DEVICE_KEY)
      return json(res, 401, {
        error: "Нужен ключ устройства. Откройте адрес из консоли приложения.",
      });
  }

  try {
    if (path === "/api/portfolio") {
      if (req.method === "GET") {
        const doc = storeDoc();
        const wanted = url.searchParams.get("portfolioId") || url.searchParams.get("id") || "";
        if (wanted && !doc.portfolios.some((p) => p.id === wanted))
          return json(res, 404, { error: "Портфель не найден", code: "PORTFOLIO_NOT_FOUND" });
        const personal = hydrate(wanted || undefined);
        const current = activePortfolio(doc, wanted || undefined);
        return json(res, 200, {
          demo: demoData(),
          personal,
          portfolios: storeMeta(doc),
          activeId: current?.id || doc.activeId || "",
          revision: current?.revision || 0,
          schemaVersion: SCHEMA_VERSION,
        });
      }
      if (req.method === "PUT") {
        const body = await readBody(req);
        if (!body || typeof body !== "object" || Array.isArray(body))
          return json(res, 400, { error: "Некорректные данные" });
        const expected = body.expectedRevision ?? body.portfolioRevision;
        const targetId = body.portfolioId || url.searchParams.get("id") || undefined;
        const saved = storage.savePortfolio(targetId, body, { expectedRevision: expected });
        return json(res, 200, saved);
      }
      return json(res, 405, { error: "Метод не поддерживается" });
    }

    if (path === "/api/logo") {
      const ticker = String(url.searchParams.get("ticker") || "").toUpperCase();
      const LOGO_DOMAINS = {
        SBER: "sberbank.ru", SBERP: "sberbank.ru", GAZP: "gazprom.ru", LKOH: "lukoil.ru",
        MTSS: "mts.ru", TATN: "tatneft.ru", TATNP: "tatneft.ru", TRNFP: "transneft.ru",
        SNGSP: "surgutneftegas.ru", SNGS: "surgutneftegas.ru", X5: "x5.ru", HEAD: "hh.ru",
        DOMRF: "domrf.ru", MRKV: "mvideo.ru", AFLT: "aeroflot.ru", ROSN: "rosneft.ru",
        NVTK: "novatek.ru", PLZL: "polyus.com", GMKN: "nornickel.ru", ALRS: "alrosa.ru",
        MOEX: "moex.com", VTBR: "vtb.ru", BSPB: "bspb.ru", CBOM: "mkb.ru", MGNT: "magnit.ru",
        LSR: "lsrgroup.ru", PIK: "pik.ru", SMLT: "samolet.ru", T: "t-technologies.ru",
        YDEX: "yandex.ru", OZON: "ozon.ru", VKCO: "vk.com", RUAL: "rusal.ru",
        CHMF: "severstal.com", NLMK: "nlmk.com", MAGN: "mmk.ru", PHOR: "phosagro.ru",
        FEES: "rosseti.ru", HYDR: "rushydro.ru", IRAO: "interrao.ru", FLOT: "sovcomflot.ru",
      };
      /* Облигации: эмитент определяется по названию бумаги. */
      const NAME_DOMAINS = [
        [/^сбер|^sber/i, "sberbank.ru"], [/газп|^gazp/i, "gazprom.ru"], [/полюс|polyus/i, "polyus.com"],
        [/яндекс|yandex/i, "yandex.ru"], [/норник|nornickel/i, "nornickel.ru"], [/дом|domrf/i, "domrf.ru"],
        [/атом|rosatom/i, "rosatom.ru"], [/самолет|samolet/i, "samolet.ru"], [/алф|alfa/i, "alfabank.ru"],
        [/мтс|mts/i, "mts.ru"], [/россети|rosseti/i, "rosseti.ru"], [/русгид|rushydro/i, "rushydro.ru"],
        [/мегаф|megafon/i, "megafon.ru"], [/алроса|alrosa/i, "alrosa.ru"], [/втб|vtb/i, "vtb.ru"],
        [/лср|lsr/i, "lsrgroup.ru"], [/медскан|medscan/i, "medscan.ru"], [/вуш|whoosh/i, "whoosh.ru"],
        [/транснефть|transneft/i, "transneft.ru"], [/лукойл|lukoil/i, "lukoil.ru"],
        [/сургут|surgut/i, "surgutneftegas.ru"], [/татнефть|tatneft/i, "tatneft.ru"],
        [/икс 5|^x5/i, "x5.ru"], [/офз|minfin/i, "minfin.gov.ru"], [/headhunter|hh/i, "hh.ru"],
        [/т-технолог|t-technolog/i, "t-technologies.ru"], [/тинькоф|tinkoff|тбанк/i, "tbank.ru"],
        [/пгк|pgk/i, "pgk.ru"], [/экодом|экоНив|ekoniv/i, "ekoniva.ru"], [/балтлиз|balt/i, "baltlease.ru"],
      ];
      const byName = String(url.searchParams.get("name") || "")
        .toLowerCase()
        .trim();
      const domain =
        LOGO_DOMAINS[ticker] || (byName ? NAME_DOMAINS.find(([re]) => re.test(byName))?.[1] : "");
      const cacheKey = (ticker || "name") + "-" + (ticker ? "" : Buffer.from(byName).toString("hex").slice(0, 16));
      if (!domain) return json(res, 404, { error: "нет иконки" });
      const dir = join(ROOT, "data", "logos");
      const cached = join(dir, cacheKey + ".img");
      if (existsSync(cached)) {
        const meta = readFileSync(cached + ".type", "utf8").trim();
        res.writeHead(200, { "Content-Type": meta, "Cache-Control": "public, max-age=604800" });
        return res.end(readFileSync(cached));
      }
      const candidates = [
        `https://icons.duckduckgo.com/ip3/${domain}.ico`,
        `https://www.google.com/s2/favicons?domain=${domain}&sz=128`,
        `https://${domain}/apple-touch-icon.png`,
        `https://${domain}/favicon.ico`,
      ];
      for (const src of candidates) {
        try {
          const r = await fetch(src, { signal: AbortSignal.timeout(6000), headers: { "User-Agent": "Mozilla/5.0 FinPort" } });
          if (!r.ok) continue;
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length < 600 || buf.length > 400000) continue;
          const type = r.headers.get("content-type") || "image/png";
          if (!/^image\//.test(type)) continue;
          mkdirSync(dir, { recursive: true });
          writeFileSync(cached, buf);
          writeFileSync(cached + ".type", type);
          res.writeHead(200, { "Content-Type": type, "Cache-Control": "public, max-age=604800" });
          return res.end(buf);
        } catch {
          /* следующий кандидат */
        }
      }
      return json(res, 404, { error: "иконка не найдена" });
    }

    if (path === "/api/portfolios") {
      const doc = storeDoc();
      if (req.method === "GET")
        return json(res, 200, { ok: true, activeId: doc.activeId, items: storeMeta(doc) });
      if (req.method === "POST") {
        const body = (await readBody(req)) || {};
        const created = createPortfolio(body);
        return json(res, 200, {
          ok: true,
          portfolio: { id: created.id, name: created.name, icon: created.icon, revision: created.revision },
          items: storeMeta(storeDoc()),
        });
      }
      if (req.method === "DELETE") {
        const id = url.searchParams.get("id") || "";
        const next = storage.deletePortfolio(id);
        return json(res, 200, { ok: true, activeId: next.activeId, items: storeMeta(next) });
      }
      return json(res, 405, { error: "Метод не поддерживается" });
    }

    if (path === "/api/portfolios/select" && req.method === "POST") {
      const body = (await readBody(req)) || {};
      const next = storage.selectPortfolio(body.id);
      return json(res, 200, { ok: true, activeId: next.activeId, items: storeMeta(next) });
    }

    if (path === "/api/tinvest/status") {
      const { token, source } = tokenInfo();
      const out = { configured: !!token, source, accounts: [], ca: !!CA };
      if (!token) {
        out.message =
          "Токен не задан. Вставьте его в поле ниже — он сохранится в FinPort.env рядом с приложением.";
        return json(res, 200, out);
      }
      try {
        out.accounts = await accounts(token);
        out.ok = true;
      } catch (e) {
        out.ok = false;
        out.error = e.message;
      }
      return json(res, 200, out);
    }

    if (path === "/api/tinvest/token" && req.method === "POST") {
      const { token } = await readBody(req);
      if (!/^\S{20,}$/.test(String(token || "")))
        return json(res, 400, { error: "Токен слишком короткий." });
      let list;
      try {
        list = await accounts(String(token).trim());
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
      /* Меняем только строку токена: ключ ИИ в том же файле не трогаем. */
      writeEnv({ T_INVEST_TOKEN: String(token).trim() });
      process.env.T_INVEST_TOKEN = String(token).trim();
      futureCache.key = "";
      return json(res, 200, {
        configured: true,
        ok: true,
        source: "FinPort.env",
        accounts: list,
      });
    }

    if (path === "/api/tinvest/token" && req.method === "DELETE") {
      try {
        writeEnv({ T_INVEST_TOKEN: null });
      } catch {
        /* нет файла */
      }
      delete process.env.T_INVEST_TOKEN;
      futureCache.key = "";
      return json(res, 200, { configured: false });
    }

/* ------------------------------------------- импорт отчётов брокера ---- */
/* Клиент разбирает файл у себя (там есть DOMParser и xlsx), а сервер
   проверяет дубликаты по сохранённому портфелю и сливает новые операции. */
    if (path === "/api/import/preview" && req.method === "POST") {
      const body = await readBody(req);
      const incoming = Array.isArray(body?.ops) ? body.ops : [];
      if (!incoming.length) return json(res, 400, { error: "В отчёте нет операций." });
      const personal = hydrate();
      const { fresh, duplicates } = dedupeIncoming(personal.ops || [], incoming);
      const byType = {};
      for (const o of fresh) {
        const t = canonicalType(o.type);
        byType[t] = (byType[t] || 0) + 1;
      }
      const dates = fresh.map((o) => String(o.date || "").slice(0, 10)).sort();
      const portfolioId = personal.portfolioId || "";
      const revision = personal.portfolioRevision ?? 0;
      const previewToken = createHash("sha256")
        .update(JSON.stringify({ portfolioId, revision, ops: incoming }))
        .digest("hex");
      return json(res, 200, {
        total: incoming.length,
        fresh: fresh.length,
        duplicates,
        from: dates[0] || "",
        to: dates[dates.length - 1] || "",
        byType,
        sample: fresh.slice(0, 10),
        portfolioId,
        revision,
        previewToken,
        warnings: Array.isArray(body?.warnings) ? body.warnings.slice(0, 500) : [],
      });
    }

    if (path === "/api/import/apply" && req.method === "POST") {
      const body = await readBody(req);
      const incoming = Array.isArray(body?.ops) ? body.ops : [];
      if (!incoming.length) return json(res, 400, { error: "Нечего импортировать." });
      const personal = hydrate(body?.portfolioId || undefined);
      if (body?.previewRevision !== undefined && body?.previewRevision !== null) {
        if (Number(body.previewRevision) !== Number(personal.portfolioRevision ?? 0)) {
          return json(res, 409, {
            error: "Портфель изменился после предпросмотра. Повторите проверку отчёта.",
            code: "REVISION_CONFLICT",
          });
        }
      }
      if (body?.previewToken) {
        const token = createHash("sha256")
          .update(JSON.stringify({
            portfolioId: personal.portfolioId || "",
            revision: personal.portfolioRevision ?? 0,
            ops: incoming,
          }))
          .digest("hex");
        if (token !== body.previewToken) {
          return json(res, 409, {
            error: "Данные отчёта или портфель изменились после предпросмотра. Повторите проверку.",
            code: "PREVIEW_STALE",
          });
        }
      }
      const replaceMode = body?.mode === "replace";
      const deduped = dedupeIncoming(replaceMode ? [] : personal.ops || [], incoming);
      const fresh = deduped.fresh;
      const duplicates = deduped.duplicates;
      if (!fresh.length)
        return json(res, 200, {
          added: 0,
          skipped: duplicates,
          portfolioId: personal.portfolioId || "",
          revision: personal.portfolioRevision ?? 0,
          personal,
          analyticsStatus: personal.analyticsStatus || "incomplete",
        });
      const meta = {
        ...(body?.meta || {}),
        broker: body?.meta?.broker || body?.broker || "",
        source: body?.meta?.source || body?.broker || "",
      };
      const basePersonal = replaceMode
        ? {
            ...emptyPortfolioData(),
            mode: "imported",
            source: meta.broker || meta.source || "Новый отчёт",
            portfolioId: personal.portfolioId,
            portfolioRevision: personal.portfolioRevision,
            reports: personal.reports || [],
          }
        : personal;
      const merged = mergeImport(basePersonal, fresh, meta);
      const next = await rebuildAndSave(merged);
      quoteCache.key = "";
      return json(res, 200, {
        added: fresh.length,
        skipped: duplicates,
        portfolioId: next.portfolioId || "",
        revision: next.portfolioRevision ?? 0,
        analyticsStatus: next.analyticsStatus || "ready",
        personal: next,
      });
    }

    if (path === "/api/quotes") {
      /* Живые цены: T-Invest, если подключён токен, иначе публичные данные MOEX.
         Токен нужен только для брокерских цен, без него приложение тоже живёт. */
      const personal = hydrate();
      const holdings = personal.holdings || [];
      if (!holdings.length)
        return json(res, 200, { source: "нет данных", prices: [], asof: null });
      const { token } = tokenInfo();
      try {
        const prices = await moexQuotes(holdings);
        return json(res, 200, {
          source: token ? "T-Invest + MOEX" : "MOEX ISS",
          connected: !!token,
          prices,
          asof: new Date().toISOString(),
        });
      } catch (e) {
        return json(res, 502, {
          error: "Котировки недоступны, сохранены цены из отчёта.",
          detail: e.message,
        });
      }
    }

    if (path === "/api/income/future") {
      const personal = hydrate(url.searchParams.get("portfolioId") || url.searchParams.get("id") || undefined);
      const { token } = tokenInfo();
      const holdings = personal.holdings || [];
      const today = new Date().toISOString().slice(0, 10);
      const limit = new Date(Date.now() + 365 * 86400e3).toISOString().slice(0, 10);
      const state = { failed: [] };
      let payments = [];
      let error = null;
      let source = "";
      let usedFallback = false;
      if (token) {
        try {
          const raw = await futurePayments(token, holdings, state);
          payments = raw.map(normalizePayment);
          source = "Т-Инвест";
        } catch (e) {
          error = e?.message || String(e);
        }
      }
      if (!token || error) {
        usedFallback = true;
        const baked = (personal.future || [])
          .filter((p) => inWindow(String(p.date || p.paymentDate || "").slice(0, 10), today, limit))
          .map((p) => normalizePayment(p));
        const held = new Map(holdings.filter((h) => Number(h.quantity) > 0).map((h) => [h.ticker, h]));
        let sl = [];
        try {
          sl = await smartlabDividends();
        } catch {
          sl = [];
        }
        const slPayments = [];
        for (const d of sl) {
          const h = held.get(d.ticker);
          if (!h || !inWindow(d.date, today, limit)) continue;
          const amount = Math.round(d.perShare * Number(h.quantity) * 100) / 100;
          slPayments.push(normalizePayment({
            id: "sl-" + d.ticker + "-" + d.date,
            date: d.date,
            paymentDate: d.date,
            ticker: d.ticker,
            title: h.name || d.ticker,
            type: "Дивиденды",
            basis: "net",
            gross: null,
            net: amount,
            amount,
            source: "smart-lab",
            note: "Дивиденд по календарю smart-lab (после налога)",
          }));
        }
        const mergedMap = new Map();
        for (const p of [...baked, ...slPayments]) {
          const k = payoutKey(p);
          if (!mergedMap.has(k)) mergedMap.set(k, p);
        }
        payments = [...mergedMap.values()].sort((a, b) => a.date.localeCompare(b.date));
        source = slPayments.length ? "MOEX и smart-lab" : baked.length ? "MOEX / снимок" : "MOEX";
      }
      let reason;
      if (error) reason = payments.length ? "partial" : "error";
      else if (state.failed.length) reason = payments.length ? "partial" : "unavailable";
      else reason = payments.length ? "ok" : "no-data";
      const message = error
        ? payments.length
          ? "Т-Инвест не отдал часть выплат (" + error + "); показаны данные из резервных источников."
          : "Т-Инвест не отдал выплаты: " + error
        : state.failed.length
          ? "Часть бумаг без прогноза: " + state.failed.map((f) => f.ticker).join(", ")
          : token && !usedFallback
            ? payments.length
              ? "Будущие выплаты получены из Т-Инвестиций."
              : "Т-Инвест не объявил выплат на ближайший год."
            : "Без токена выплаты собраны из MOEX и календаря smart-lab. Подключите токен Т-Инвестиций, чтобы видеть данные вашего брокера.";
      return json(res, 200, {
        configured: !!token,
        source,
        payments,
        dividends: payments.filter((p) => p.type === "Дивиденды"),
        coupons: payments.filter((p) => p.type === "Купон"),
        error,
        reason,
        status: reason === "ok" ? "complete" : reason === "partial" ? "partial" : reason === "no-data" ? "empty" : "unavailable",
        coverage: {
          requested: holdings.filter((h) => h.kind !== "Кэш" && h.quantity > 0).length,
          failed: state.failed,
          fallback: usedFallback,
        },
        message,
      });
    }

    /* ------------------------------------------------ ИИ: настройки --- */
    if (path === "/api/ai/status") {
      const c = aiConfig();
      const personal = hydrate();
      return json(res, 200, {
        configured: aiReady(),
        baseUrl: c.baseUrl,
        model: c.model,
        host: (() => {
          try {
            return c.baseUrl ? new URL(c.baseUrl).host : null;
          } catch {
            return c.baseUrl || null;
          }
        })(),
        review: personal.aiReview
          ? {
              ...personal.aiReview,
              stale: personal.aiReview.revision !== undefined && personal.aiReview.revision !== personal.portfolioRevision,
            }
          : null,
      });
    }

    if (path === "/api/ai/config" && req.method === "POST") {
      const body = await readBody(req);
      const baseUrl = String(body.baseUrl || "").trim().replace(/\/+$/, "");
      const apiKey = String(body.apiKey || "").trim();
      const model = String(body.model || "").trim();
      if (!/^https?:\/\/\S+$/.test(baseUrl))
        return json(res, 400, { error: "Адрес API должен начинаться с http:// или https://" });
      if (!model) return json(res, 400, { error: "Укажите модель, например gpt-4o-mini." });
      if (!apiKey && !aiConfig().key)
        return json(res, 400, { error: "Укажите ключ API." });

      const key = apiKey || aiConfig().key;
      /* Проверяем связку до сохранения: сначала список моделей, если
         провайдер его отдаёт, иначе коротким запросом. */
      let checkError = null;
      try {
        const r = await fetch(baseUrl + "/models", {
          headers: { Authorization: "Bearer " + key },
          signal: AbortSignal.timeout(20000),
        });
        if (!r.ok) throw Error("HTTP " + r.status);
      } catch {
        try {
          const probe = await fetch(baseUrl + "/chat/completions", {
            method: "POST",
            headers: {
              Authorization: "Bearer " + key,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model,
              messages: [{ role: "user", content: "ping" }],
              max_tokens: 1,
            }),
            signal: AbortSignal.timeout(30000),
          });
          if (!probe.ok) {
            const t = await probe.text();
            throw Error("HTTP " + probe.status + " " + t.slice(0, 160));
          }
        } catch (e2) {
          checkError = e2.message;
        }
      }
      if (checkError)
        return json(res, 400, {
          error: "Провайдер не ответил: " + checkError,
        });

      writeEnv({ AI_BASE_URL: baseUrl, AI_API_KEY: key, AI_MODEL: model });
      return json(res, 200, {
        configured: true,
        baseUrl,
        model,
        host: new URL(baseUrl).host,
      });
    }

    if (path === "/api/ai/config" && req.method === "DELETE") {
      writeEnv({ AI_BASE_URL: null, AI_API_KEY: null, AI_MODEL: null });
      return json(res, 200, { configured: false });
    }

    /* ------------------------------------------------- ИИ: вопросы --- */
    if (path === "/api/ai/chat" && req.method === "POST") {
      const body = await readBody(req);
      if (body?.consent !== true)
        return json(res, 403, { error: "Нужно подтверждение отправки данных портфеля провайдеру ИИ.", code: "AI_CONSENT_REQUIRED" });
      const personal = hydrate(url.searchParams.get("portfolioId") || undefined);
      const history = (body.messages || [])
        .filter((m) => m && ["user", "assistant"].includes(m.role))
        .slice(-12)
        .map((m) => ({ role: m.role, content: String(m.content).slice(0, 4000) }));
      if (!history.length) return json(res, 400, { error: "Пустой вопрос." });
      try {
        const ctx = await portfolioContext(personal);
        const out = await aiCall(
          [{ role: "system", content: AI_RULES + "\n\nКОНТЕКСТ:\n" + ctx }, ...history],
          { maxTokens: 1200 },
        );
        return json(res, 200, { reply: out.reply, usage: out.usage });
      } catch (e) {
        return json(res, e.status || 502, { error: e.message });
      }
    }

    /* --------------------------------------------- ИИ: разбор портфеля --- */
    if (path === "/api/ai/review" && req.method === "POST") {
      const body = await readBody(req);
      if (body?.consent !== true)
        return json(res, 403, { error: "Нужно подтверждение отправки данных портфеля провайдеру ИИ.", code: "AI_CONSENT_REQUIRED" });
      const personal = hydrate(url.searchParams.get("portfolioId") || undefined);
      try {
        const ctx = await portfolioContext(personal);
        const task =
          "Проведи разбор портфеля. Структура ответа:\n" +
          "1. Короткий вывод (2–3 предложения).\n" +
          "2. Риски: концентрация, валюта, ликвидность, что бросается в глаза.\n" +
          "3. Что делать по бумагам: для 3–5 позиций «покупать / держать / сокращать» и почему.\n" +
          "4. Пассивный доход и цель: укладывается ли текущий путь в цель по срокам.\n" +
          "5. Чего не хватает в данных и что проверить самому.\n" +
          "Пиши конкретно, с числами из контекста. Не выдумывай факты.";
        const out = await aiCall(
          [
            { role: "system", content: AI_RULES },
            { role: "user", content: task + "\n\n" + ctx },
          ],
          { temperature: 0.3, maxTokens: 1600 },
        );
        const review = { at: new Date().toISOString(), text: out.reply, revision: personal.portfolioRevision ?? 0, portfolioId: personal.portfolioId || "" };
        saveStore({ ...personal, aiReview: review });
        return json(res, 200, { review, usage: out.usage });
      } catch (e) {
        return json(res, e.status || 502, { error: e.message });
      }
    }

    /* ------------------------------------------------ новая аналитика --- */
    if (path === "/api/benchmark") {
      const personal = hydrate(url.searchParams.get("portfolioId") || url.searchParams.get("id") || undefined);
      try {
        const b = await benchmarkOf(personal);
        if (!b) return json(res, 200, { ok: false, reason: "Нет истории для сравнения с IMOEX" });
        return json(res, 200, { ok: true, ...b });
      } catch (e) {
        return json(res, 502, { ok: false, error: e.message });
      }
    }

    if (path === "/api/inflation") {
      try {
        const data = await inflation();
        return json(res, 200, data ? { ok: true, ...data } : { ok: false });
      } catch (e) {
        return json(res, 502, { ok: false, error: e.message });
      }
    }

    if (path === "/api/tax") {
      const personal = hydrate(url.searchParams.get("portfolioId") || url.searchParams.get("id") || undefined);
      const year = Number(url.searchParams.get("year")) || new Date().getFullYear();
      return json(res, 200, { ok: true, report: taxReport(personal, year) });
    }

    if (path === "/api/dividends") {
      const personal = hydrate(url.searchParams.get("portfolioId") || url.searchParams.get("id") || undefined);
      const { token } = tokenInfo();
      const only = String(url.searchParams.get("ticker") || "").toUpperCase();
      const list = (personal.holdings || []).filter(
        (h) => h.kind !== "Кэш" && (!only || h.ticker === only),
      );
      const items = [];
      for (const h of list) {
        items.push({ ticker: h.ticker, name: h.name, rows: await dividendsFor(h, token) });
      }
      return json(res, 200, { ok: true, configured: !!token, items });
    }

    if (path === "/api/upcoming") {
      const personal = hydrate(url.searchParams.get("portfolioId") || url.searchParams.get("id") || undefined);
      const { token } = tokenInfo();
      const today = new Date().toISOString().slice(0, 10);
      const days = Math.min(Number(url.searchParams.get("days")) || 365, 730);
      const until = new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
      const items = [];
      let partial = false;
      await Promise.all((personal.holdings || []).map(async (h) => {
        const qty = Number(h.quantity) || 0;
        if (!qty || h.kind === "Кэш") return;
        if (h.kind === "Облигации") {
          try {
            for (const c of await moexFutureCoupons(h.ticker)) {
              if (c.date < today || c.date > until) continue;
              items.push(normalizePayment({
                id: "c-" + h.ticker + "-" + c.date,
                ticker: h.ticker,
                title: h.name,
                type: "Купон",
                date: c.date,
                paymentDate: c.date,
                basis: "gross",
                gross: Math.round(c.value * qty * 100) / 100,
                net: null,
                amount: Math.round(c.value * qty * 100) / 100,
                perUnit: c.value,
                source: "MOEX",
              }));
            }
          } catch {
            partial = true;
          }
        } else {
          try {
            for (const d of await dividendsFor(h, token)) {
              const recordDate = d.record || d.lastBuyDate || null;
              const paymentDate = d.payment || null;
              const date = paymentDate || recordDate;
              if (!date || date < today || date > until) continue;
              let entitled = qty;
              if (recordDate && recordDate <= today) {
                const at = quantityAtDate(personal, h.ticker, recordDate);
                if (at !== null) entitled = at;
              }
              if (!(entitled > 0)) continue;
              const one = Number(d.amount || d.amountNet || d.gross || d.net || 0);
              if (!(one > 0)) continue;
              const basis = d.basis || (d.gross != null && d.net == null ? "gross" : d.net != null && d.gross == null ? "net" : "gross");
              items.push(normalizePayment({
                id: "d-" + h.ticker + "-" + date,
                ticker: h.ticker,
                title: h.name,
                type: "Дивиденды",
                date,
                paymentDate,
                recordDate,
                lastBuyDate: d.lastBuyDate || recordDate,
                paymentUnknown: !paymentDate,
                basis,
                gross: basis === "gross" ? Math.round(one * entitled * 100) / 100 : null,
                net: basis === "net" ? Math.round(one * entitled * 100) / 100 : null,
                amount: Math.round(one * entitled * 100) / 100,
                perUnit: one,
                source: d.source || (token ? "T-Invest" : "smart-lab"),
              }));
            }
          } catch {
            partial = true;
          }
        }
      }));
      items.sort((a, b) => a.date.localeCompare(b.date));
      return json(res, 200, {
        ok: true,
        asof: today,
        until,
        status: partial ? "partial" : items.length ? "ok" : "empty",
        total: Math.round(items.reduce((s, x) => s + (x.gross ?? x.net ?? x.amount), 0) * 100) / 100,
        totalNet: Math.round(items.reduce((s, x) => s + (x.net ?? x.gross ?? x.amount), 0) * 100) / 100,
        items,
      });
    }

    if (path === "/api/watchlist") {
      const body = req.method === "POST" ? (await readBody(req)) || {} : {};
      const personal = hydrate(
        body.portfolioId || url.searchParams.get("portfolioId") || url.searchParams.get("id") || undefined,
      );
      let list = personal.watchlist || [];
      if (req.method === "POST") {
        const ticker = String(body.ticker || "").toUpperCase();
        if (!ticker) return json(res, 400, { error: "Нужен тикер." });
        list = [...list.filter((w) => w.ticker !== ticker), {
          ticker,
          note: String(body.note || ""),
          target: Number(body.target) || null,
          added: new Date().toISOString().slice(0, 10),
        }];
        saveStore({ ...personal, watchlist: list });
      } else if (req.method === "DELETE") {
        const ticker = String(url.searchParams.get("ticker") || "").toUpperCase();
        list = list.filter((w) => w.ticker !== ticker);
        saveStore({ ...personal, watchlist: list });
      }
      const prices = list.length
        ? await moexQuotes(list.map((w) => ({ ticker: w.ticker, kind: "Акции", quantity: 1 })))
        : [];
      const sl = await smartlabDividends();
      const items = list.map((w) => {
        const p = prices.find((x) => x.ticker === w.ticker);
        const div = sl.find((d) => d.ticker === w.ticker);
        const price = p?.priceRub || 0;
        return {
          ...w,
          price,
          nkd: p?.nkd || 0,
          dividend: div?.perShare || null,
          yieldPct: price && div ? Math.round((div.perShare / price) * 10000) / 100 : null,
          toTarget: price && w.target ? Math.round(((w.target - price) / price) * 10000) / 100 : null,
        };
      });
      return json(res, 200, { ok: true, items });
    }

    if (path === "/api/rebalance") {
      const personal = hydrate(url.searchParams.get("portfolioId") || url.searchParams.get("id") || undefined);
      if (req.method === "POST") {
        const body = (await readBody(req)) || {};
        const targetPersonal = body.portfolioId ? hydrate(body.portfolioId) : personal;
        const deposit = Number(body.deposit) || 0;
        if (Array.isArray(body.targets)) {
          const seen = new Set();
          const targets = [];
          let weightSum = 0;
          for (const t of body.targets) {
            const ticker = String(t?.ticker || "").trim().toUpperCase();
            const weight = Number(t?.weight);
            if (!ticker) return json(res, 400, { error: "У цели не указан тикер." });
            if (seen.has(ticker)) return json(res, 400, { error: "Тикер " + ticker + " указан в целях дважды." });
            if (!Number.isFinite(weight) || weight < 0) return json(res, 400, { error: "Некорректный вес цели " + ticker });
            seen.add(ticker);
            weightSum += weight;
            targets.push({ ticker, weight });
          }
          if (weightSum > 100.5) return json(res, 400, { error: "Сумма целевых долей больше 100%." });
          const next = { ...targetPersonal, targets };
          saveStore(next);
          return json(res, 200, { ok: true, rebalance: rebalanceOf(next, deposit, { allowSells: body.allowSells }), targets });
        }
        return json(res, 200, { ok: true, rebalance: rebalanceOf(targetPersonal, deposit, { allowSells: body.allowSells }), targets: targetPersonal.targets || [] });
      }
      const deposit = Number(url.searchParams.get("deposit")) || 0;
      const allowRaw = url.searchParams.get("allowSells");
      const allowSells = allowRaw === null ? undefined : !["0", "false"].includes(String(allowRaw).toLowerCase());
      return json(res, 200, { ok: true, rebalance: rebalanceOf(personal, deposit, { allowSells }), targets: personal.targets || [] });
    }

    if (path === "/api/tinvest/sync" && req.method === "POST") {
      const { token } = tokenInfo();
      if (!token) return json(res, 400, { error: "Токен Т-Инвест не задан." });
      const body = (await readBody(req)) || {};
      const personal = hydrate(body.portfolioId || url.searchParams.get("portfolioId") || undefined);
      const days = Math.max(1, Math.min(3650, Number(body.days) || Number(personal.syncDays) || 365));
      try {
        const out = await syncTinvest(personal, days);
        return json(res, 200, { ok: true, ...out });
      } catch (e) {
        return json(res, 502, { error: e.message });
      }
    }

    if (path === "/api/series/rebuild" && req.method === "POST") {
      const body = (await readBody(req)) || {};
      const personal = hydrate(body.portfolioId || url.searchParams.get("portfolioId") || undefined);
      const next = await rebuildAndSave(personal);
      return json(res, 200, { ok: true, personal: next });
    }

    if (path === "/api/export/xlsx") {
      const personal = hydrate();
      const buf = await workbook(personal, taxReport(personal));
      res.writeHead(200, {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="finport-${todayIso()}.xlsx"`,
        "Cache-Control": "no-store",
      });
      return res.end(buf);
    }

    if (path === "/api/export/csv") {
      const personal = hydrate();
      const rows = [["Тикер", "Название", "Тип", "Количество", "Стоимость", "Себестоимость", "Прибыль"]];
      for (const h of personal.holdings || [])
        rows.push([h.ticker, h.name, h.kind, h.quantity, h.value, h.cost, Math.round((h.value - h.cost) * 100) / 100]);
      const body = rows.map((r) => r.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(";")).join("\r\n");
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="finport-positions-${todayIso()}.csv"`,
      });
      return res.end("\uFEFF" + body);
    }

    if (path === "/api/export/backup") {
      /* Явно помечаем: это копия одного активного портфеля, не всего хранилища. */
      const personal = hydrate();
      const payload = JSON.stringify({
        format: "finport-portfolio",
        scope: "single",
        exported: new Date().toISOString(),
        personal,
      }, null, 1);
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="finport-portfolio-${todayIso()}.json"`,
      });
      return res.end(payload);
    }

    if (path === "/api/export/backup/all") {
      const payload = JSON.stringify(storage.fullBackup(), null, 1);
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="finport-backup-all-${todayIso()}.json"`,
        "Cache-Control": "no-store",
      });
      return res.end(payload);
    }

    if (path === "/api/restore/backup" && req.method === "POST") {
      const body = await readBody(req);
      const doc = storage.restoreBackup(body);
      return json(res, 200, {
        ok: true,
        activeId: doc.activeId,
        items: storeMeta(doc),
        revision: doc.revision,
      });
    }

    if (path === "/api/store/backups" && req.method === "GET") {
      return json(res, 200, { ok: true, backups: storage.listBackups(), schemaVersion: SCHEMA_VERSION });
    }

    if (path === "/api/alerts") {
      const personal = hydrate();
      const daysN = Math.max(1, Math.min(30, Number(url.searchParams.get("days")) || 3));
      const { token } = tokenInfo();
      const today = todayIso();
      const limit = new Date(Date.now() + daysN * 86400e3).toISOString().slice(0, 10);
      let payments = [];
      if (token) {
        try {
          payments = await futurePayments(token, personal.holdings || []);
        } catch {
          payments = [];
        }
      }
      if (!payments.length) {
        const sl = await smartlabDividends();
        const held = new Map((personal.holdings || []).filter((h) => h.quantity > 0).map((h) => [h.ticker, h]));
        for (const d of sl) {
          const h = held.get(d.ticker);
          if (!h || !inWindow(d.date, today, limit)) continue;
          payments.push({
            date: d.date,
            ticker: d.ticker,
            title: h.name || d.ticker,
            type: "Дивиденды",
            amount: Math.round((d.perShare / 0.87) * h.quantity * 100) / 100,
          });
        }
      }
      const soon = payments.filter((p) => inWindow(p.date, today, limit));
      const messages = soon.map((p) => {
        const amount = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(p.amount || 0);
        return `${p.type} ${p.title || p.ticker} (${p.ticker}) ${p.date}: ${amount} ₽`;
      });
      const day = personal.series?.["1Д"] || [];
      let move = null;
      if (day.length > 1 && day[0] > 0) move = Math.round(((day[day.length - 1] / day[0] - 1) * 100) * 100) / 100;
      const threshold = Number(personal.notifyMovePct ?? 3);
      if (move != null && Math.abs(move) >= threshold)
        messages.push(`Портфель за день: ${move > 0 ? "+" : ""}${move}%`);
      await rebuildAndSave(personal).catch(() => {});
      return json(res, 200, {
        ok: true,
        messages,
        movePct: move,
        total: (personal.holdings || []).reduce((s, h) => s + h.value, 0),
      });
    }

    if (path.startsWith("/api/")) return json(res, 404, { error: "Не найдено" });

    if (path === "/" || path === "/index.html")
      return send(res, 200, uiHtml(), MIME[".html"]);

    if (staticFile(res, path)) return;
    /* SPA: любой неизвестный путь отдаёт интерфейс. Из сети — только по
       ссылке с ключом, иначе портфель открыт любому в этой сети. */
    if (!isLocal) {
      const qk = url.searchParams.get("key") || "";
      if (qk !== DEVICE_KEY)
        return send(
          res,
          401,
          `<!doctype html><meta charset="utf-8"><title>Портфель</title>
<style>body{font-family:system-ui;background:#0f1420;color:#dfe6f1;padding:32px;line-height:1.6}
code{background:#1a2231;padding:2px 6px;border-radius:4px}</style>
<h1>Нужна ссылка с ключом</h1>
<p>Приложение открыто по сети без ключа устройства. Возьмите адрес из окна
запуска — в нём есть <code>?key=…</code>, — или откройте приложение на самом
компьютере.</p>`,
          MIME[".html"],
        );
    }
    return send(
      res,
      200,
      uiHtml().replace(
        "<head>",
        `<head><script>window.__PF_DEVICE_KEY__=${JSON.stringify(DEVICE_KEY)}</script>`,
      ),
      MIME[".html"],
    );
  } catch (e) {
    /* Ответ мог уже уйти (бинарный экспорт, обрыв клиента) — второй раз
       заголовки не пишем, иначе процесс падает целиком. */
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        /* соединение уже закрыто */
      }
      return;
    }
    const status = Number(e?.status) || (e?.code === "REVISION_CONFLICT" ? 409 : 500);
    return json(res, status, {
      error: e?.message || "Ошибка сервера",
      code: e?.code || undefined,
      recovery: e?.code === "STORE_CORRUPT" ? "Используйте резервную копию; запись остановлена." : undefined,
    });
  }
});

const localAddresses = () => {
  const out = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === "IPv4" && !net.internal) out.push(net.address);
    }
  }
  return out;
};

/* Автосинхронизация: если в настройках включено, раз в N минут тянем сделки. */
let lastAutoSync = 0;
setInterval(async () => {
  try {
    const personal = hydrate();
    const { token } = tokenInfo();
    if (!token || personal.syncEnabled === false) return;
    const every = Math.max(15, Number(personal.syncEvery) || 60) * 60e3;
    if (Date.now() - lastAutoSync < every) return;
    lastAutoSync = Date.now();
    await syncTinvest(personal, Number(personal.syncDays) || 365);
  } catch {
    /* тихо: следующая попытка по расписанию */
  }
}, 60e3);

server.listen(PORT, LAN ? "0.0.0.0" : "127.0.0.1", () => {
  const local = `http://127.0.0.1:${PORT}`;
  console.log(`\n  Портфель запущен: ${local}`);
  if (LAN) {
    for (const ip of localAddresses())
      console.log(
        `  С телефона в той же сети: http://${ip}:${PORT}/?key=${DEVICE_KEY}`,
      );
    console.log(
      "  Доступ по сети открыт только по ссылке с ключом выше.\n" +
        "  Windows может спросить разрешение для Node.js — разрешите частные сети.",
    );
  }
  console.log(`  Ключ устройства: FinPort.device (защищает API от чужих запросов)`);
  console.log(`  Данные: ${existsSync(STORE) ? "FinPort.store.json" : "снимок импорта"}`);
  console.log(`  Токен Т-Инвестиций: ${tokenInfo().token ? tokenInfo().source : "не задан"}`);
  console.log(`  Остановить: Ctrl+C\n`);
  if (OPEN) {
    const cmd =
      process.platform === "win32"
        ? ["cmd", ["/c", "start", "", local]]
        : process.platform === "darwin"
          ? ["open", [local]]
          : ["xdg-open", [local]];
    try {
      spawn(cmd[0], cmd[1], { detached: true, stdio: "ignore" }).unref();
    } catch {
      /* браузер не открылся — адрес напечатан выше */
    }
  }
});
