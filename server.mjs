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
import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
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
function hydrate() {
  const stored = store();
  const baked = seeded() || {};
  if (!stored) return baked;
  const out = { ...stored };
  for (const key of BAKED_KEYS)
    if (out[key] === undefined && baked[key] !== undefined) out[key] = baked[key];
  return out;
}

function saveStore(p) {
  writeFileSync(STORE, JSON.stringify(p), "utf8");
  return p;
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
      for (const row of data) {
        raw.set(row[iSec], {
          last: iLast >= 0 ? row[iLast] : null,
          prev: iPrev >= 0 ? row[iPrev] : null,
          face: iFace >= 0 ? row[iFace] : null,
          unit: iUnit >= 0 ? row[iUnit] : null,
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
    const priceRub = conv(q.last) ?? conv(q.prev);
    if (!(priceRub > 0)) continue;
    const prev = conv(q.prev);
    prices.push({
      ticker: h.ticker,
      priceRub: Math.round(priceRub * 1e4) / 1e4,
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
  if (path.startsWith("/api/")) {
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
        return json(res, 200, { demo: demoData(), personal });
      }
      if (req.method === "PUT") {
        const body = await readBody(req);
        if (!body || typeof body !== "object" || Array.isArray(body))
          return json(res, 400, { error: "Некорректные данные" });
        return json(res, 200, saveStore(body));
      }
      return json(res, 405, { error: "Метод не поддерживается" });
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
const IMPORT_TYPES = {
  CASH_IN: "Пополнение",
  CASH_OUT: "Вывод",
  BUY: "Покупка",
  SELL: "Продажа",
  DIVIDEND: "Дивиденды",
  AMORTISATION: "Амортизация",
  SPLIT: "Дробление",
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

    if (type === "BUY" || type === "SELL") {
      let h = byTicker.get(o.ticker);
      if (!h) {
        h = {
          ticker: o.ticker,
          name: String(o.note || o.ticker).slice(0, 60),
          kind: "Акции",
          sector: "Прочее",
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
      const next = mergeImport(personal, fresh, body?.meta || {});
      saveStore(next);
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
