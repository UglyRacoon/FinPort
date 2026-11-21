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
import { readFileSync, writeFileSync, existsSync, statSync, copyFileSync, readdirSync, unlinkSync, mkdirSync } from "node:fs";
import { dirname, join, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import https from "node:https";
import { spawn } from "node:child_process";
import { networkInterfaces } from "node:os";
import { randomBytes } from "node:crypto";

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

const STORE = join(HERE, "FinPort.store.json");
const ENVFILE = join(HERE, "FinPort.env");
const DEVICEFILE = join(HERE, "FinPort.device");
const DIST = resolve(HERE, "dist");
const ROOT = HERE;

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
const store = () => readJson(STORE) || null;

/* Данные, которых нет в сохранённом портфеле (например, новые поля после
   обновления приложения), подтягиваем из снимка импорта, не затирая правоk. */
const BAKED_KEYS = [
  "holdings",
  "ops",
  "income",
  "events",
  "future",
  "series",
  "seriesAdj",
  "periodMeta",
  "monthly",
  "totals",
  "fx",
  "asof",
  "first",
  "priceSource",
  "mode",
];
/* ------------------------------- портфели (несколько на приложение) --- */
const ICONS = ["💼", "🚀", "🏦", "📈", "🧭", "🪙", "🏠", "🎯", "🌱", "⚡"];

function storeDoc() {
  const raw = store();
  if (!raw) return { version: 2, activeId: "", portfolios: [] };
  if (Array.isArray(raw.portfolios)) {
    const portfolios = raw.portfolios.map((x, i) => ({
      id: x.id || "p" + (i + 1),
      name: x.name || "Портфель " + (i + 1),
      icon: x.icon || "💼",
      description: x.description || "",
      data: x.data || {},
    }));
    const active = portfolios.find((p) => p.id === raw.activeId) || portfolios[0];
    return { version: 2, activeId: active?.id || "", portfolios };
  }
  /* Старый формат: один плоский портфель — заворачиваем, ничего не теряя. */
  return {
    version: 2,
    activeId: "p1",
    portfolios: [
      {
        id: "p1",
        name: raw.name || "Мой портфель",
        icon: raw.icon || "💼",
        description: raw.description || "",
        data: raw,
      },
    ],
  };
}

const activePortfolio = (doc, id) =>
  doc.portfolios.find((p) => p.id === (id || doc.activeId)) || doc.portfolios[0] || null;

function hydrate(id) {
  const doc = storeDoc();
  const current = activePortfolio(doc, id);
  const baked = seeded() || {};
  const stored = current?.data || {};
  const out = { ...stored };
  for (const key of BAKED_KEYS)
    if (out[key] === undefined && baked[key] !== undefined) out[key] = baked[key];
  out.portfolioId = current?.id || "";
  return out;
}

function saveStore(p, id) {
  const doc = storeDoc();
  let current = activePortfolio(doc, id);
  if (!current) {
    current = { id: "p1", name: "Мой портфель", icon: "💼", description: "", data: {} };
    doc.portfolios.push(current);
    doc.activeId = "p1";
  }
  const { portfolioId, ...clean } = p || {};
  current.data = clean;
  try {
    if (existsSync(STORE)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      copyFileSync(STORE, `${STORE}.bak-${stamp}`);
      const backups = readdirSync(HERE)
        .filter((f) => f.startsWith("FinPort.store.json.bak-"))
        .sort()
        .reverse();
      for (const old of backups.slice(20)) {
        try {
          unlinkSync(join(HERE, old));
        } catch {
          /* уже удалён */
        }
      }
    }
  } catch {
    /* бэкап не критичен для записи */
  }
  writeFileSync(STORE, JSON.stringify(doc), "utf8");
  return clean;
}

function storeMeta(doc) {
  return doc.portfolios.map((p) => {
    const h = p.data.holdings || [];
    return {
      id: p.id,
      name: p.name,
      icon: p.icon,
      description: p.description,
      total: Math.round(h.reduce((acc, x) => acc + (Number(x.value) || 0), 0) * 100) / 100,
      positions: h.filter((x) => x.kind !== "Кэш").length,
      asof: p.data.asof || "",
      mode: p.data.mode || "",
    };
  });
}

function createPortfolio({ name, icon, description }) {
  const doc = storeDoc();
  const next = {
    id: "p" + (doc.portfolios.length + 1) + "-" + Date.now().toString(36).slice(-4),
    name: String(name || "Новый портфель").slice(0, 60),
    icon: ICONS.includes(icon) ? icon : "💼",
    description: String(description || "").slice(0, 160),
    data: { mode: "imported", holdings: [], ops: [], income: [], source: "Новый портфель" },
  };
  doc.portfolios.push(next);
  doc.activeId = next.id;
  writeFileSync(STORE, JSON.stringify(doc), "utf8");
  return next;
}

/* -------------------------------------------- котировки MOEX (без токена) --- */
const MOEX_API = "https://iss.moex.com/iss";
const isBondTicker = (t) => /^RU000|^SU/.test(t);

let fxCache = { at: 0, USD: null, CNY: null };
async function cbrRates() {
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
      const columns = d.securities?.columns;
      const data = d.securities?.data;
      if (!data) continue;
      const ix = (n) => columns.indexOf(n);
      const iSec = ix("SECID");
      const iLast = ix("LAST");
      const iPrev = ix("PREVPRICE");
      const iFace = ix("FACEVALUE");
      const iUnit = ix("FACEUNIT");
      const iNkd = ix("ACCRUEDINT");
      for (const row of data) {
        raw.set(row[iSec], {
          last: iLast >= 0 ? row[iLast] : null,
          prev: iPrev >= 0 ? row[iPrev] : null,
          face: iFace >= 0 ? row[iFace] : null,
          unit: iUnit >= 0 ? row[iUnit] : null,
          nkd: iNkd >= 0 ? row[iNkd] : null,
        });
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
    const cleanRub = conv(q.last) ?? conv(q.prev);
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

async function futurePayments(token, holdings) {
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
              out.push({
                id: "cpn-" + h.ticker + "-" + date,
                date,
                ticker: h.ticker,
                title: h.name || h.ticker,
                type: "Купон",
                amount: Math.round(per * h.quantity * 100) / 100,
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
              const net = value(x.dividendNet ?? x.dividend);
              if (!(net > 0)) continue;
              out.push({
                id: "div-" + h.ticker + "-" + date,
                date,
                ticker: h.ticker,
                title: h.name || h.ticker,
                type: "Дивиденды",
                amount: Math.round((net / 0.87) * h.quantity * 100) / 100,
                note:
                  "Объявленный дивиденд" +
                  (x.regularity ? " · " + String(x.regularity).toLowerCase() : ""),
              });
            }
          }
        } catch {
          /* по одной бумаге нет данных — не роняем весь прогноз */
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

const MOEX_BOARDS = [
  ["stock", "shares", "TQBR"],
  ["stock", "shares", "TQTF"],
  ["stock", "bonds", "TQOB"],
  ["stock", "bonds", "TQCB"],
];

const histCache = new Map();
const todayIso = () => new Date().toISOString().slice(0, 10);

/** Дневные закрытия бумаги с MOEX (цена в рублях; для облигаций — % номинала). */
async function moexHistory(secid, from, till = todayIso()) {
  const key = secid + "|" + from + "|" + till;
  const hit = histCache.get(key);
  if (hit && Date.now() - hit.at < 6 * 3600e3) return hit.rows;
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
        const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
        if (!r.ok) break;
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
        if (next <= cursor) break;
        cursor = next;
      }
      if (acc.length) {
        rows = acc;
        break;
      }
    } catch {
      /* следующая доска */
    }
  }
  histCache.set(key, { at: Date.now(), rows });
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
  const totalNow = (personal.holdings || []).reduce((acc, h) => acc + (Number(h.value) || 0), 0);
  const ops = [...(personal.ops || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const holdings = (personal.holdings || []).filter((h) => h.kind !== "Кэш" && h.ticker);
  if (!ops.length || !holdings.length) return null;
  const first = String(ops[0].date).slice(0, 10);
  const till = todayIso();
  const hist = new Map();
  await Promise.all(
    holdings.map(async (h) => {
      const rows = await moexHistory(h.ticker, first, till);
      if (rows.length) hist.set(h.ticker, new Map(rows.map((x) => [x.date, x.close])));
    }),
  );
  if (!hist.size) return null;
  const dates = [...new Set([...hist.values()].flatMap((m) => [...m.keys()]))].sort();
  const cashStart = Number(personal.totals?.cash ?? 0);
  const qty = new Map();
  const lastPx = new Map();
  const faceOf = new Map(holdings.map((h) => [h.ticker, h.face ?? (isBondTicker(h.ticker) ? 1000 : 1)]));
  let cash = 0;
  let oi = 0;
  const curve = [];
  const adjusted = [];
  let twr = 100;
  let prev = null;
  const flowMap = new Map();
  const typeRu = (t) => String(t || "").toLowerCase();
  for (const d of dates) {
    let flow = 0;
    while (oi < ops.length && String(ops[oi].date).slice(0, 10) <= d) {
      const o = ops[oi++];
      const t = typeRu(o.type);
      if (t.startsWith("покуп")) qty.set(o.ticker, (qty.get(o.ticker) || 0) + Number(o.quantity || 0));
      else if (t.startsWith("продаж")) qty.set(o.ticker, (qty.get(o.ticker) || 0) - Number(o.quantity || 0));
      else if (t.startsWith("дроблен")) qty.set(o.ticker, (qty.get(o.ticker) || 0) * (Number(o.quantity) || 1));
      if (t.startsWith("пополн") && o.external !== false) flow += Math.abs(Number(o.amount || 0));
      else if (t.startsWith("вывод") && o.external !== false) flow -= Math.abs(Number(o.amount || 0));
      cash += Number(o.amount || 0);
      if (!lastPx.has(o.ticker) && Number(o.price) > 0) lastPx.set(o.ticker, Number(o.price));
    }
    let sum = cash;
    for (const h of holdings) {
      const px = hist.get(h.ticker)?.get(d);
      if (px != null) lastPx.set(h.ticker, px);
      const last = lastPx.get(h.ticker) || 0;
      const bond = isBondTicker(h.ticker);
      sum += (qty.get(h.ticker) || 0) * (bond ? (last / 100) * (faceOf.get(h.ticker) || 1000) : last);
    }
    curve.push([d, Math.round(sum * 100) / 100]);
    flowMap.set(d, flow);
    if (prev != null && prev > 0) {
      const ret = (sum - flow) / prev - 1;
      twr *= 1 + (Number.isFinite(ret) && ret > -1 ? ret : 0);
    }
    prev = sum;
    adjusted.push(Math.round(twr * 1e4) / 1e4);
  }
  /* Правая точка обязана совпадать с суммой позиций: история могла начаться
     позже счёта, и без сверки график и шапка расходятся. */
  if (totalNow > 0 && curve.length) {
    const computed = curve[curve.length - 1][1];
    if (computed > 0) {
      /* Масштабируем весь ряд, а не только последнюю точку: иначе на графике
         появляется ложный обрыв в один день из-за неполных денежных потоков. */
      const k = totalNow / computed;
      for (let i = 0; i < curve.length; i++)
        curve[i] = [curve[i][0], Math.round(curve[i][1] * k * 100) / 100];
    }
  }
  const windows = { "1Д": 2, "1Н": 6, "1М": 22, "1Г": 253, Все: Infinity };
  const series = {};
  const periodMeta = {};
  for (const [name, days] of Object.entries(windows)) {
    const cut = curve.length > days ? curve.slice(-days) : curve.slice();
    series[name] = cut.map((c) => c[1]);
    periodMeta[name] = {
      from: cut[0][0],
      to: cut[cut.length - 1][0],
      points: cut.length,
      flow: Math.round(cut.slice(1).reduce((s, c) => s + (flowMap.get(c[0]) || 0), 0) * 100) / 100,
    };
  }
  const monthly = new Map();
  dates.forEach((d, i) => {
    const prevIdx = i > 0 ? adjusted[i - 1] : adjusted[i];
    const dayRet = prevIdx > 0 ? adjusted[i] / prevIdx - 1 : 0;
    const m = d.slice(0, 7);
    monthly.set(m, (monthly.get(m) || 1) * (1 + dayRet));
  });
  return {
    series,
    seriesAdj: {
      "1Г": (adjusted.length > 253 ? adjusted.slice(-253) : adjusted).slice(),
      Все: adjusted.slice(),
    },
    monthly: [...monthly.entries()]
      .map(([month, acc]) => ({ month, pct: Math.round((acc - 1) * 1e4) / 100 }))
      .filter((m) => Number.isFinite(m.pct)),
    periodMeta,
    asof: dates[dates.length - 1],
    first: dates[0],
    cashStart,
  };
}

/** Бета, корреляция и альфа к IMOEX по дневным доходностям. */
async function benchmarkOf(personal, points = 253) {
  const adj = personal.seriesAdj?.["1Г"] || [];
  const series = personal.series?.["1Г"] || [];
  if (adj.length < 20 && series.length < 20) return null;
  const dates = (personal.periodMeta?.["1Г"] && []) || [];
  const from = personal.first || "2020-01-01";
  const idx = await imoexHistory(from < "2015-01-01" ? "2015-01-01" : from);
  if (idx.length < 20) return null;
  /* Ряд портфеля хранится без дат; сопоставляем по последним N торговым датам
     индекса — этого достаточно для беты на горизонте периода. */
  const tail = idx.slice(-Math.min(idx.length, Math.max(adj.length, series.length)));
  const port = (adj.length >= 20 ? adj : series).slice(-tail.length);
  const n = Math.min(port.length, tail.length);
  const pr = [];
  const ir = [];
  for (let i = 1; i < n; i++) {
    const p = port[port.length - n + i] / port[port.length - n + i - 1] - 1;
    const m = tail[i].close / tail[i - 1].close - 1;
    if (Number.isFinite(p) && Number.isFinite(m)) {
      pr.push(p);
      ir.push(m);
    }
  }
  if (pr.length < 10) return null;
  const avg = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const mp = avg(pr);
  const mi = avg(ir);
  let cov = 0, vp = 0, vi = 0;
  for (let i = 0; i < pr.length; i++) {
    cov += (pr[i] - mp) * (ir[i] - mi);
    vp += (ir[i] - mi) ** 2;
    vi += (pr[i] - mp) ** 2;
  }
  cov /= pr.length;
  vp /= pr.length;
  vi /= pr.length;
  const beta = vp ? cov / vp : null;
  const corr = vp && vi ? cov / Math.sqrt(vp * vi) : null;
  const annP = Math.pow(1 + mp, 252) - 1;
  const annI = Math.pow(1 + mi, 252) - 1;
  const rf = (personal.rf ?? 10) / 100;
  const alpha = beta == null ? null : annP - (rf + beta * (annI - rf));
  const base = tail[tail.length - n]?.close || tail[0].close;
  return {
    beta,
    corr,
    alpha: alpha == null ? null : alpha * 100,
    points: pr.length,
    index: tail.slice(-n).map((x) => ({ date: x.date, value: x.close })),
    indexBase: base,
    portfolioBase: port[port.length - n],
    period: { from: tail[tail.length - n]?.date, to: tail[tail.length - 1]?.date },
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
  for (const { year, col } of yearCols) byYear.set(year, new Array(12).fill(0));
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
const TAX_RATE = 0.13;
const TAX_HIGH = 0.15;
const TAX_THRESHOLD = 2_400_000;

function taxReport(personal, year = new Date().getFullYear()) {
  const ops = [...(personal.ops || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const lots = new Map();
  const realized = new Map();
  for (const o of ops) {
    const t = String(o.type || "").toLowerCase();
    const q = Number(o.quantity || 0);
    if (!o.ticker || !q) continue;
    if (t.startsWith("покуп")) {
      const arr = lots.get(o.ticker) || [];
      const unit = Number(o.amount ? Math.abs(o.amount) / q : o.price || 0);
      arr.push([q, Math.max(unit, 0)]);
      lots.set(o.ticker, arr);
    } else if (t.startsWith("продаж")) {
      let left = q;
      let cost = 0;
      const arr = lots.get(o.ticker) || [];
      while (left > 1e-9 && arr.length) {
        const [lq, lu] = arr[0];
        const take = Math.min(lq, left);
        cost += take * lu;
        left -= take;
        if (lq - take <= 1e-9) arr.shift();
        else arr[0] = [lq - take, lu];
      }
      const proceeds = Number(o.amount ? Math.abs(o.amount) : q * (o.price || 0));
      if (String(o.date).slice(0, 4) === String(year))
        realized.set(o.ticker, (realized.get(o.ticker) || 0) + (proceeds - cost));
    }
  }
  const income = (personal.income || []).filter((i) => String(i.date).slice(0, 4) === String(year));
  const dividends = income.filter((i) => i.type === "Дивиденды").reduce((s, i) => s + (i.amountRub ?? i.amount), 0);
  const coupons = income.filter((i) => i.type === "Купон").reduce((s, i) => s + (i.amountRub ?? i.amount), 0);
  const withheld = income.reduce((s, i) => s + (i.taxRub ?? i.tax ?? 0), 0);
  const gain = [...realized.values()].filter((v) => v > 0).reduce((s, v) => s + v, 0);
  const loss = -[...realized.values()].filter((v) => v < 0).reduce((s, v) => s + v, 0);
  const base = Math.max(gain - loss, 0);
  const rate = base + dividends + coupons > TAX_THRESHOLD ? TAX_HIGH : TAX_RATE;
  const positions = (personal.holdings || [])
    .filter((h) => h.kind !== "Кэш" && h.quantity > 0)
    .map((h) => {
      const gainPos = Math.max(0, h.value - h.cost);
      return {
        ticker: h.ticker,
        name: h.name,
        quantity: h.quantity,
        value: Math.round(h.value * 100) / 100,
        cost: Math.round(h.cost * 100) / 100,
        gain: Math.round((h.value - h.cost) * 100) / 100,
        tax: Math.round(gainPos * rate * 100) / 100,
      };
    });
  return {
    year,
    dividends: Math.round(dividends * 100) / 100,
    coupons: Math.round(coupons * 100) / 100,
    withheld: Math.round(withheld * 100) / 100,
    gain: Math.round(gain * 100) / 100,
    loss: Math.round(loss * 100) / 100,
    base: Math.round(base * 100) / 100,
    tax: Math.round(base * rate * 100) / 100,
    rate: rate * 100,
    realized: [...realized.entries()].map(([ticker, v]) => ({ ticker, pnl: Math.round(v * 100) / 100 })),
    positions,
  };
}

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
          const net = value(x.dividendNet ?? x.dividend);
          const gross = net / 0.87;
          return {
            ticker,
            amount: Math.round(gross * 10000) / 10000,
            amountNet: Math.round(net * 10000) / 10000,
            declared: String(x.declaredDate || "").slice(0, 10),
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
      /* На странице тикера суммы до налога; календарь smart-lab, наоборот,
         отдаёт уже после налога — там делим на 0.87. */
      amountNet: Math.round(x.amount * 0.87 * 10000) / 10000,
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

async function tinvestOperations(token, days) {
  const list = await accounts(token);
  const from = new Date(Date.now() - days * 86400e3).toISOString();
  const out = [];
  for (const acc of list) {
    if (acc.status && !/OPEN/i.test(String(acc.status))) continue;
    let cursor = "";
    for (let page = 0; page < 40; page++) {
      const r = await invest(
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
        });
      }
      if (!r.hasNext || !r.nextCursor || r.nextCursor === cursor) break;
      cursor = r.nextCursor;
    }
  }
  return out;
}

/** Пересобрать кривую стоимости и сохранить портфель. */
async function rebuildAndSave(personal) {
  const built = await buildSeries(personal);
  if (!built) return personal;
  const next = {
    ...personal,
    series: built.series,
    seriesAdj: built.seriesAdj,
    monthly: built.monthly,
    periodMeta: built.periodMeta,
    asof: built.asof,
    first: built.first,
  };
  saveStore(next);
  return next;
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
  let cash = 0;
  for (const acc of list) {
    if (acc.status && !/OPEN/i.test(String(acc.status))) continue;
    const p = await invest("OperationsService/GetPortfolio", { accountId: acc.id }, token);
    for (const pos of p.positions || []) {
      const qty = value(pos.quantity);
      const type = String(pos.instrumentType || "").toLowerCase();
      if (type === "currency") {
        const cur = pos.currentPrice?.currency || "rub";
        if (/rub/i.test(cur)) cash += qty;
        continue;
      }
      let ticker = pos.ticker || "";
      if (!ticker && pos.figi) ticker = await instrumentTicker(pos.figi, token);
      if (!ticker || !qty) continue;
      const kind = type === "bond" ? "Облигации" : type === "etf" ? "Фонды" : "Акции";
      const prev = positions.get(ticker);
      positions.set(ticker, {
        ticker,
        kind,
        name: pos.instrumentType === "bond" ? pos.ticker : pos.ticker,
        quantity: (prev?.quantity || 0) + qty,
        price: value(pos.currentPrice) || prev?.price || 0,
        figi: pos.figi,
      });
    }
  }
  return { positions, cash };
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
  /* Портфель собран из отчёта другого источника (Snowball, Сбер): счета
     разные, и подмешивать брокерский снимок нельзя — иначе позиции и кэш
     перезапишутся. В этом режиме синхронизация только обновляет дивиденды. */
  const foreign = (personal.holdings || []).some(
    (h) => h.kind !== "Кэш" && h.source && h.source !== "Т-Инвест",
  );
  if (foreign) {
    const div = await refreshDividendsForPortfolio(personal, token);
    return { added: 0, skipped: 0, dividends: div, mode: "foreign", personal };
  }
  const fetched = await tinvestOperations(token, days);
  if (!fetched.length) return { added: 0, skipped: 0, personal };
  const existing = new Set((personal.ops || []).map(importKey));
  const fresh = fetched.filter((o) => !existing.has(importKey(o)));
  let merged = fresh.length
    ? mergeImport(personal, fresh, { name: "Т-Инвестиции API", broker: "Т-Инвестиции" })
    : personal;
  const income = [...(personal.income || [])];
  const incomeKeys = new Set(income.map((i) => `${i.date}|${i.type}|${i.ticker}|${Math.round(i.amount)}`));
  for (const o of fetched) {
    if (o.type !== "DIVIDEND" || !o.ticker) continue;
    const type = o.ru === "Купон" ? "Купон" : "Дивиденды";
    const key = `${o.date}|${type}|${o.ticker}|${Math.round(Math.abs(o.amount))}`;
    if (incomeKeys.has(key)) continue;
    incomeKeys.add(key);
    income.push({
      id: "tv-" + key,
      date: o.date,
      ticker: o.ticker,
      type,
      amount: Math.abs(o.amount),
      tax: 0,
      currency: o.currency,
      note: "Т-Инвест API (после налога)",
    });
  }
  /* Пересчитываем позиции по живым котировкам: mergeImport считает стоимость
     от цены покупки, а не от рынка. */
  merged = normalizeHoldings(merged);
  /* Состав и деньги берём из брокерского портфеля: так количество совпадает
     с брокером даже после сплитов и погашений, а кэш — реальный остаток. */
  try {
    const broker = await tinvestPortfolio(token);
    const existing = merged.holdings || [];
    const byTicker = new Map(existing.map((h) => [h.ticker, h]));
    const out = existing.map((h) => {
      const pos = broker.positions.get(h.ticker);
      if (!pos || h.kind === "Кэш") return h;
      return {
        ...h,
        kind: pos.kind,
        quantity: pos.quantity,
        figi: pos.figi || h.figi,
        source: "Т-Инвест",
      };
    });
    for (const [ticker, pos] of broker.positions) {
      if (byTicker.has(ticker)) continue;
      out.push({
        ticker,
        name: ticker,
        kind: pos.kind,
        sector: pos.kind === "Облигации" ? "Облигации" : "Прочее",
        quantity: pos.quantity,
        value: 0,
        cost: 0,
        trend: [],
        figi: pos.figi,
        source: "Т-Инвест",
      });
    }
    /* Кэш берём у брокера только если в портфеле нет бумаг из отчётов других
       брокеров: иначе остаток Т-Инвеста не отражает общий кэш. */
    const foreign = out.some((h) => h.kind !== "Кэш" && h.source && h.source !== "Т-Инвест");
    const cashHolding = out.find((h) => h.ticker === "CASH");
    if (!foreign) {
      const next = {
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
      merged = { ...merged, holdings: [...out.filter((h) => h.kind !== "Кэш"), next] };
    } else {
      merged = { ...merged, holdings: out };
    }
  } catch {
    /* портфель недоступен — остаётся состав из операций */
  }
  let priced = merged;
  try {
    const prices = await moexQuotes(merged.holdings || []);
    const map = new Map(prices.map((p) => [p.ticker, p]));
    priced = {
      ...merged,
      holdings: (merged.holdings || []).map((h) => {
        const p = map.get(h.ticker);
        if (!p || h.kind === "Кэш") return h;
        return { ...h, price: p.priceRub, nkd: p.nkd || 0, value: Math.round(h.quantity * p.priceRub * 100) / 100 };
      }),
    };
  } catch {
    priced = merged;
  }
  priced = { ...priced, mode: "imported", priceDate: new Date().toISOString(), priceSource: "MOEX ISS" };
  const next = await rebuildAndSave({ ...priced, income, tinvestSync: new Date().toISOString() });
  const types = {};
  for (const o of fetched) types[o.ru || o.type] = (types[o.ru || o.type] || 0) + 1;
  return { added: fresh.length, skipped: fetched.length - fresh.length, types, personal: next };
}

/** Ребалансировка: целевые доли и что докупить на сумму пополнения. */
function rebalanceOf(personal, deposit = 0) {
  const holdings = personal.holdings || [];
  const total = holdings.reduce((s, h) => s + (Number(h.value) || 0), 0) + Number(deposit || 0);
  const targets = personal.targets || [];
  const byTicker = new Map(holdings.map((h) => [h.ticker, h]));
  const rows = [];
  for (const t of targets) {
    const h = byTicker.get(t.ticker);
    const now = h ? Number(h.value) || 0 : 0;
    const price = h && h.quantity ? now / h.quantity : 0;
    const lot = h?.lot || 1;
    const targetValue = (total * Number(t.weight || 0)) / 100;
    const delta = targetValue - now;
    const lots = price > 0 ? Math.round(delta / (price * lot)) : 0;
    rows.push({
      ticker: t.ticker,
      name: h?.name || t.ticker,
      weight: total ? Math.round((now / total) * 10000) / 100 : 0,
      target: Number(t.weight || 0),
      value: Math.round(now * 100) / 100,
      targetValue: Math.round(targetValue * 100) / 100,
      delta: Math.round(delta * 100) / 100,
      lots,
      lotPrice: Math.round(price * lot * 100) / 100,
      action: price <= 0 ? "нужна цена" : lots > 0 ? "купить" : lots < 0 ? "сократить" : "держать",
    });
  }
  rows.sort((a, b) => b.target - a.target);
  return {
    total: Math.round(total * 100) / 100,
    deposit: Number(deposit || 0),
    rows,
    plan: rows.filter((r) => r.lots).map((r) => ({
      ticker: r.ticker,
      action: r.action,
      lots: Math.abs(r.lots),
      sum: Math.round(Math.abs(r.lots) * r.lotPrice * 100) / 100,
    })),
  };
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
  const invested = personal.totals?.netInvested ?? cost;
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
const IMPORT_TYPES = {
  CASH_IN: "Пополнение",
  CASH_OUT: "Вывод",
  BUY: "Покупка",
  SELL: "Продажа",
  DIVIDEND: "Дивиденды",
  AMORTISATION: "Амортизация",
  SPLIT: "Дробление",
  FEE: "Комиссия",
  TAX: "Налог",
  REPAYMENT_FULL: "Погашение",
};

const canonicalType = (type) =>
  ({
    Пополнение: "CASH_IN",
    Вывод: "CASH_OUT",
    Покупка: "BUY",
    Продажа: "SELL",
    Дивиденды: "DIVIDEND",
    Купон: "DIVIDEND",
    Амортизация: "AMORTISATION",
    Дробление: "SPLIT",
    Комиссия: "FEE",
    Налог: "TAX",
    Погашение: "REPAYMENT_FULL",
  })[type] || type;

const importKey = (o) => {
  const type = canonicalType(o.type);
  const cash = type === "CASH_IN" || type === "CASH_OUT";
  /* У сделок сумма в ключ не берём: она зависит от комиссии и способа
     расчёта, а сама операция определяется датой, бумагой, количеством и ценой.
     У внешних движений (пополнение, вывод) не берём примечание: один и тот же
     взнос приходит из отчётов разных брокеров с разными подписями. */
  const trade = type === "BUY" || type === "SELL";
  const byNote = cash && o.external === false;
  return [
    String(o.date || "").slice(0, 10),
    type,
    cash ? "" : String(o.ticker || "").toUpperCase(),
    cash ? "" : Number(o.quantity || 0).toFixed(4),
    cash ? "" : Number(o.price || 0).toFixed(4),
    trade ? "" : Number(o.amount || 0).toFixed(2),
    byNote ? String(o.note || "").slice(0, 40) : "",
  ].join("|");
};

const round2 = (v) => Math.round(v * 100) / 100;

/** Слияние новых операций: позиции, кэш, итоги. Возвращает новый портфель. */
function mergeImport(personal, fresh, meta) {
  const holdings = (personal.holdings || []).map((h) => ({ ...h }));
  const byTicker = new Map(holdings.map((h) => [h.ticker, h]));
  const ops = [...(personal.ops || [])];
  let cashDelta = 0;

  for (const o of fresh) {
    const type = canonicalType(o.type);
    const quantity = Number(o.quantity || 0);
    const price = Number(o.price || 0);
    const fee = Number(o.fee || 0);
    const amount = Number(o.amount || 0);

    /* Дробление и консолидация: количество умножается на коэффициент,
       себестоимость и стоимость позиции не меняются. */
    if (type === "SPLIT") {
      const h = byTicker.get(o.ticker);
      const ratio = Number(o.quantity) || 0;
      if (h && ratio > 0 && h.quantity) {
        h.quantity = Math.round(h.quantity * ratio * 1e6) / 1e6;
      }
      ops.push({
        id: "imp-" + ops.length,
        date: o.date,
        type: IMPORT_TYPES[type],
        ticker: o.ticker,
        quantity: ratio,
        price: 0,
        amount: 0,
        fee: 0,
        currency: o.currency || "RUB",
        external: false,
        note: String(o.note || ""),
      });
      continue;
    }

    /* Полное погашение облигации: бумаги больше нет, деньги пришли. */
    if (type === "REPAYMENT_FULL") {
      const h = byTicker.get(o.ticker);
      if (h) {
        h.quantity = 0;
        h.cost = 0;
        h.value = 0;
      }
      ops.push({
        id: "imp-" + ops.length,
        date: o.date,
        type: "Погашение",
        ticker: o.ticker,
        quantity: 0,
        price: 0,
        amount,
        fee: 0,
        currency: o.currency || "RUB",
        external: false,
        note: String(o.note || ""),
      });
      cashDelta += amount;
      continue;
    }

    if (type === "BUY" || type === "SELL") {
      let h = byTicker.get(o.ticker);
      if (!h) {
        const bond = isBondTicker(String(o.ticker || ""));
        h = {
          ticker: o.ticker,
          name: String(o.note || o.ticker).slice(0, 60),
          kind: bond ? "Облигации" : "Акции",
          sector: bond ? "Облигации" : "Прочее",
          quantity: 0,
          value: 0,
          cost: 0,
          trend: [],
        };
        holdings.push(h);
        byTicker.set(o.ticker, h);
      }
      const unit = h.quantity ? h.value / h.quantity : price;
      if (type === "BUY") {
        h.quantity += quantity;
        h.cost += quantity * price + fee;
      } else {
        const share = h.quantity > 0 ? Math.min(1, quantity / h.quantity) : 0;
        h.cost -= h.cost * share;
        h.quantity -= quantity;
      }
      h.value = h.quantity * unit;
      ops.push({
        id: "imp-" + ops.length,
        date: o.date,
        type: IMPORT_TYPES[type],
        ticker: o.ticker,
        quantity,
        price,
        amount: type === "BUY" ? -(quantity * price + fee) : quantity * price - fee,
        fee,
        currency: o.currency || "RUB",
        external: false,
        note: String(o.note || ""),
      });
      continue;
    }

    cashDelta += amount;
    const isIncomeType = type === "DIVIDEND" || type === "AMORTISATION";
    ops.push({
      id: "imp-" + ops.length,
      date: o.date,
      type:
        type === "DIVIDEND"
          ? /купон/i.test(String(o.note || ""))
            ? "Купон"
            : "Дивиденды"
          : IMPORT_TYPES[type] || type,
      ticker: o.ticker || "",
      quantity: 0,
      price: 0,
      amount: isIncomeType ? amount : amount,
      fee: 0,
      currency: o.currency || "RUB",
      external: o.external !== false,
      note: String(o.note || ""),
    });
  }

  if (cashDelta) {
    let cash = byTicker.get("CASH");
    if (!cash) {
      cash = {
        ticker: "CASH",
        name: "Денежные средства",
        kind: "Кэш",
        sector: "Кэш",
        quantity: 1,
        value: 0,
        cost: 0,
        trend: [],
      };
      holdings.push(cash);
      byTicker.set("CASH", cash);
    }
    cash.value = round2(cash.value + cashDelta);
    cash.cost = cash.value;
  }

  /* Позиция закрыта (продана/погашена) — убираем её из состава: остаточная
     себестоимость иначе висит в структуре как фантомный актив. */
  for (let i = holdings.length - 1; i >= 0; i--) {
    const h = holdings[i];
    if (h.kind !== "Кэш" && Math.abs(Number(h.quantity) || 0) < 1e-6) {
      holdings.splice(i, 1);
      byTicker.delete(h.ticker);
    } else if (h.kind !== "Кэш" && h.quantity > 0 && Number(h.cost) < 0) {
      h.cost = 0;
    }
  }

  const externalIn = ops
    .filter((o) => o.type === "Пополнение" && o.external !== false)
    .reduce((s, o) => s + (Number(o.amount) || 0), 0);
  const externalOut = ops
    .filter((o) => o.type === "Вывод" && o.external !== false)
    .reduce((s, o) => s + Math.abs(Number(o.amount) || 0), 0);
  const value = round2(holdings.reduce((s, h) => s + (Number(h.value) || 0), 0));

  const totals = {
    ...(personal.totals || {}),
    value,
    invested: round2(externalIn),
    withdrawn: round2(externalOut),
    netInvested: round2(externalIn - externalOut),
  };

  const reports = [
    {
      id: "rep-" + Date.now(),
      name: meta?.name || "Отчёт брокера",
      broker: meta?.broker || "",
      date: new Date().toISOString(),
      count: fresh.length,
      added: fresh.length,
    },
    ...(personal.reports || []),
  ].slice(0, 40);

  return { ...personal, holdings, ops, totals, reports, priceSource: meta?.broker || personal.priceSource };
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
        const personal = hydrate();
        const doc = storeDoc();
        return json(res, 200, { demo: demoData(), personal, portfolios: storeMeta(doc), activeId: doc.activeId });
      }
      if (req.method === "PUT") {
        const body = await readBody(req);
        if (!body || typeof body !== "object" || Array.isArray(body))
          return json(res, 400, { error: "Некорректные данные" });
        return json(res, 200, saveStore(body));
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
        return json(res, 200, { ok: true, portfolio: { id: created.id, name: created.name, icon: created.icon }, items: storeMeta(storeDoc()) });
      }
      if (req.method === "DELETE") {
        const id = url.searchParams.get("id") || "";
        const doc = storeDoc();
        if (doc.portfolios.length <= 1)
          return json(res, 400, { error: "Нельзя удалить единственный портфель" });
        doc.portfolios = doc.portfolios.filter((p) => p.id !== id);
        if (!doc.portfolios.find((p) => p.id === doc.activeId)) doc.activeId = doc.portfolios[0].id;
        writeFileSync(STORE, JSON.stringify(doc), "utf8");
        return json(res, 200, { ok: true, activeId: doc.activeId, items: storeMeta(doc) });
      }
      return json(res, 405, { error: "Метод не поддерживается" });
    }

    if (path === "/api/portfolios/select" && req.method === "POST") {
      const body = (await readBody(req)) || {};
      const doc = storeDoc();
      const target = doc.portfolios.find((p) => p.id === body.id);
      if (!target) return json(res, 404, { error: "Портфель не найден" });
      doc.activeId = target.id;
      writeFileSync(STORE, JSON.stringify(doc), "utf8");
      return json(res, 200, { ok: true, activeId: target.id, items: storeMeta(doc) });
    }

    if (path === "/api/portfolios" && req.method === "DELETE") {
      const id = url.searchParams.get("id") || "";
      const doc = storeDoc();
      if (doc.portfolios.length <= 1)
        return json(res, 400, { error: "Нельзя удалить единственный портфель" });
      doc.portfolios = doc.portfolios.filter((p) => p.id !== id);
      if (!doc.portfolios.find((p) => p.id === doc.activeId)) doc.activeId = doc.portfolios[0].id;
      writeFileSync(STORE, JSON.stringify(doc), "utf8");
      return json(res, 200, { ok: true, activeId: doc.activeId, items: storeMeta(doc) });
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
      const existing = new Set((personal.ops || []).map(importKey));
      const seen = new Set();
      const fresh = incoming.filter((o) => {
        const k = importKey(o);
        if (existing.has(k) || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      const byType = {};
      for (const o of fresh) {
        const t = canonicalType(o.type);
        byType[t] = (byType[t] || 0) + 1;
      }
      const dates = fresh.map((o) => String(o.date || "").slice(0, 10)).sort();
      return json(res, 200, {
        total: incoming.length,
        fresh: fresh.length,
        duplicates: incoming.length - fresh.length,
        from: dates[0] || "",
        to: dates[dates.length - 1] || "",
        byType,
        sample: fresh.slice(0, 10),
      });
    }

    if (path === "/api/import/apply" && req.method === "POST") {
      const body = await readBody(req);
      const incoming = Array.isArray(body?.ops) ? body.ops : [];
      if (!incoming.length) return json(res, 400, { error: "Нечего импортировать." });
      const personal = hydrate();
      const existing = new Set((personal.ops || []).map(importKey));
      const seen = new Set();
      const fresh = incoming.filter((o) => {
        const k = importKey(o);
        if (existing.has(k) || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      if (!fresh.length)
        return json(res, 200, { added: 0, skipped: incoming.length, personal });
      const merged = mergeImport(personal, fresh, body?.meta || {});
      const next = await rebuildAndSave(merged);
      quoteCache.key = "";
      return json(res, 200, {
        added: fresh.length,
        skipped: incoming.length - fresh.length,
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
      const personal = hydrate();
      const { token } = tokenInfo();
      const holdings = personal.holdings || [];
      let payments = [];
      let error = null;
      let source = "";
      if (token) {
        try {
          payments = await futurePayments(token, holdings);
          source = "Т-Инвестиции";
        } catch (e) {
          error = e.message;
        }
      }
      if (!token || error) {
        /* Без токена: купоны из снимка импорта + дивиденды из календаря
           smart-lab. Это и есть те данные, которых не хватало. */
        const today = new Date().toISOString().slice(0, 10);
        const limit = new Date(Date.now() + 365 * 86400e3)
          .toISOString()
          .slice(0, 10);
        const baked = (personal.future || []).filter((p) =>
          inWindow(String(p.date).slice(0, 10), today, limit),
        );
        const held = new Map(
          holdings.filter((h) => h.quantity > 0).map((h) => [h.ticker, h]),
        );
        const sl = await smartlabDividends();
        const slPayments = [];
        for (const d of sl) {
          const h = held.get(d.ticker);
          if (!h) continue;
          if (!inWindow(d.date, today, limit)) continue;
          slPayments.push({
            id: "sl-" + d.ticker + "-" + d.date,
            date: d.date,
            ticker: d.ticker,
            title: h.name || d.ticker,
            type: "Дивиденды",
            /* smart-lab, как и брокер, показывает дивиденд уже после налога:
               приводим к сумме до налога, чтобы 13% не списывались дважды. */
            amount:
              Math.round((d.perShare / 0.87) * h.quantity * 100) / 100,
            note: "Дивиденд по календарю smart-lab",
          });
        }
        payments = [...baked, ...slPayments].sort((a, b) =>
          a.date.localeCompare(b.date),
        );
        source = slPayments.length
          ? "MOEX и smart-lab"
          : "MOEX";
      }
      return json(res, 200, {
        configured: !!token,
        source,
        payments,
        dividends: payments.filter((p) => p.type === "Дивиденды"),
        coupons: payments.filter((p) => p.type === "Купон"),
        error,
        reason: error ? "error" : payments.length ? "ok" : "no-data",
        message: token
          ? error
            ? "Т-Инвестиции не отдали выплаты: " + error
            : payments.length
              ? "Будущие выплаты получены из Т-Инвестиций."
              : "Т-Инвестиции не объявили выплат на ближайший год. Купоны считаются по графику MOEX."
          : "Без токена выплаты собраны из MOEX и календаря smart-lab. Подключите токен Т-Инвестиций, чтобы видеть данные вашего брокера.",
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
        review: personal.aiReview || null,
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
      } catch (e) {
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
      const personal = hydrate();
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
      const personal = hydrate();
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
        const review = { at: new Date().toISOString(), text: out.reply };
        saveStore({ ...personal, aiReview: review });
        return json(res, 200, { review, usage: out.usage });
      } catch (e) {
        return json(res, e.status || 502, { error: e.message });
      }
    }

    /* ------------------------------------------------ новая аналитика --- */
    if (path === "/api/benchmark") {
      const personal = hydrate();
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
      const personal = hydrate();
      const year = Number(url.searchParams.get("year")) || new Date().getFullYear();
      return json(res, 200, { ok: true, report: taxReport(personal, year) });
    }

    if (path === "/api/dividends") {
      const personal = hydrate();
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
      const personal = hydrate();
      const { token } = tokenInfo();
      const today = new Date().toISOString().slice(0, 10);
      const days = Math.min(Number(url.searchParams.get("days")) || 365, 730);
      const until = new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
      const items = [];
      for (const h of personal.holdings || []) {
        const qty = Number(h.quantity) || 0;
        if (!qty || h.kind === "Кэш") continue;
        if (h.kind === "Облигации") {
          for (const c of await moexFutureCoupons(h.ticker)) {
            if (c.date < today || c.date > until) continue;
            items.push({
              id: "c-" + h.ticker + "-" + c.date,
              ticker: h.ticker,
              title: h.name,
              type: "Купон",
              date: c.date,
              amount: Math.round(c.value * qty * 100) / 100,
              perUnit: c.value,
              source: "MOEX",
            });
          }
        } else {
          for (const d of await dividendsFor(h, token)) {
            const rec = d.record || d.payment;
            if (!rec || rec < today || rec > until) continue;
            const per = Number(d.amountNet || d.amount || 0);
            items.push({
              id: "d-" + h.ticker + "-" + rec,
              ticker: h.ticker,
              title: h.name,
              type: "Дивиденд",
              date: rec,
              payment: d.payment || null,
              amount: Math.round(per * qty * 100) / 100,
              perUnit: per,
              source: d.source || "",
            });
          }
        }
      }
      items.sort((a, b) => a.date.localeCompare(b.date));
      return json(res, 200, {
        ok: true,
        asof: today,
        until,
        total: Math.round(items.reduce((s, x) => s + x.amount, 0) * 100) / 100,
        items,
      });
    }

    if (path === "/api/watchlist") {
      const personal = hydrate();
      let list = personal.watchlist || [];
      if (req.method === "POST") {
        const body = (await readBody(req)) || {};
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
      const personal = hydrate();
      if (req.method === "POST") {
        const body = (await readBody(req)) || {};
        const deposit = Number(body.deposit) || 0;
        if (Array.isArray(body.targets)) {
          const targets = body.targets
            .filter((t) => t && t.ticker)
            .map((t) => ({ ticker: String(t.ticker).toUpperCase(), weight: Number(t.weight) || 0 }));
          const next = { ...personal, targets };
          saveStore(next);
          return json(res, 200, { ok: true, rebalance: rebalanceOf(next, deposit), targets });
        }
        return json(res, 200, { ok: true, rebalance: rebalanceOf(personal, deposit), targets: personal.targets || [] });
      }
      const deposit = Number(url.searchParams.get("deposit")) || 0;
      return json(res, 200, { ok: true, rebalance: rebalanceOf(personal, deposit), targets: personal.targets || [] });
    }

    if (path === "/api/tinvest/sync" && req.method === "POST") {
      const { token } = tokenInfo();
      if (!token) return json(res, 400, { error: "Токен Т-Инвест не задан." });
      const body = (await readBody(req)) || {};
      const personal = hydrate();
      const days = Math.max(1, Math.min(3650, Number(body.days) || Number(personal.syncDays) || 365));
      try {
        const out = await syncTinvest(personal, days);
        return json(res, 200, { ok: true, ...out });
      } catch (e) {
        return json(res, 502, { error: e.message });
      }
    }

    if (path === "/api/series/rebuild" && req.method === "POST") {
      const personal = hydrate();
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
      const personal = hydrate();
      const payload = JSON.stringify({ exported: new Date().toISOString(), personal }, null, 1);
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="finport-backup-${todayIso()}.json"`,
      });
      return res.end(payload);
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
    return json(res, 500, { error: e.message });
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
