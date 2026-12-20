#!/usr/bin/env node
/**
 * Импорт экспорта Snowball в данные приложения FinPort.
 *
 *   node scripts/snowball-import.mjs <csv> [--out data/portfolio.json] [--offline]
 *
 * Что делает:
 *  1. Разбирает строки экспорта: BUY, SELL, DIVIDEND, CASH_IN, CASH_OUT,
 *     SPLIT, AMORTISATION, REPAYMENT.
 *  2. Считает позиции по средней цене покупки, денежный остаток и полный
 *     журнал операций с комиссиями и НКД.
 *  3. Обогащает бумаги публичными данными MOEX ISS: имена, ISIN, лот,
 *     номинал и валюту номинала, цену и дневную историю закрытий.
 *  4. Берёт курсы ЦБ РФ для валютных облигаций и валютного кэша.
 *  5. Строит дневную кривую стоимости портфеля и нарезки по периодам.
 *
 * Денежные величины — рубли. Валютные облигации оцениваются как
 * «цена в % от номинала x номинал x курс ЦБ» с курсом на дату импорта.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const args = process.argv.slice(2);
const csvPath = args.find((a) => !a.startsWith("--"));
const flag = (n) => args.includes("--" + n);
const opt = (n, d) => {
  const i = args.indexOf("--" + n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
if (!csvPath) {
  console.error("Укажите путь к CSV экспорта.");
  process.exit(1);
}
const OUT = resolve(opt("out", "data/portfolio.json"));
const OFFLINE = flag("offline");
const CACHE = resolve(".cache/moex");

const num = (s) => {
  const v = Number(String(s ?? "").replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(v) ? v : 0;
};
const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const addDays = (iso, days) => {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/* ------------------------------------------------------------- CSV ---- */
function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const split = (line) => {
    const out = [];
    let cur = "";
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') {
        if (q && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = !q;
      } else if (c === "," && !q) {
        out.push(cur);
        cur = "";
      } else cur += c;
    }
    out.push(cur);
    return out;
  };
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const header = split(lines[0]).map((h) => h.trim());
  return lines.slice(1).map((l) => {
    const cells = split(l);
    return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""]));
  });
}

/* ------------------------------------------------------------ сеть ---- */
async function httpJson(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw Error("HTTP " + r.status);
      return await r.json();
    } catch (e) {
      if (i === tries - 1) throw e;
      await new Promise((ok) => setTimeout(ok, 400 * (i + 1)));
    }
  }
}
function cacheGet(key) {
  const f = join(CACHE, key.replace(/[^\w.-]+/g, "_") + ".json");
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return null;
  }
}
function cachePut(key, value) {
  mkdirSync(CACHE, { recursive: true });
  const f = join(CACHE, key.replace(/[^\w.-]+/g, "_") + ".json");
  writeFileSync(f, JSON.stringify(value));
}

const MOEX = "https://iss.moex.com/iss";
const isBondId = (s) => /^RU000|^SU/.test(s);
const boardsFor = (bond) =>
  bond
    ? [
        ["stock", "bonds", "TQCB"],
        ["stock", "bonds", "TQOB"],
        ["stock", "bonds", "TQIR"],
      ]
    : [
        ["stock", "shares", "TQBR"],
        ["stock", "shares", "TQTF"],
        ["stock", "shares", "TQIF"],
      ];

async function moexSecurity(secid) {
  const key = "v2_sec_" + secid;
  const hit = cacheGet(key);
  if (hit && !OFFLINE) return hit;
  for (const [engine, market, board] of boardsFor(isBondId(secid))) {
    try {
      const d = await httpJson(
        `${MOEX}/engines/${engine}/markets/${market}/boards/${board}/securities/${encodeURIComponent(secid)}.json?iss.meta=off`,
      );
      const sec = d.securities;
      if (!sec?.data?.length) continue;
      const row = Object.fromEntries(
        sec.columns.map((c, i) => [c, sec.data[0][i]]),
      );
      const out = {
        secid: row.SECID,
        isin: row.ISIN,
        shortName: row.SHORTNAME,
        fullName: row.SECNAME,
        lot: row.LOTSIZE || 1,
        prevPrice: row.PREVPRICE ?? row.PREVLEGALCLOSEPRICE ?? null,
        faceValue: row.FACEVALUE ?? null,
        faceUnit: row.FACEUNIT ?? null,
        market,
        board,
      };
      cachePut(key, out);
      return out;
    } catch {
      /* пробуем следующую доску */
    }
  }
  cachePut(key, null);
  return null;
}

async function moexHistory(secid, info, from, till) {
  if (!info) return [];
  const key = `hist_${secid}_${from}_${till}`;
  const hit = cacheGet(key);
  if (hit) return hit;
  const out = [];
  for (let start = 0; start < 5000; start += 100) {
    const d = await httpJson(
      `${MOEX}/history/engines/stock/markets/${info.market}/boards/${info.board}/securities/${encodeURIComponent(secid)}.json?from=${from}&till=${till}&start=${start}&iss.meta=off`,
    );
    const h = d.history;
    if (!h?.data?.length) break;
    const ix = (n) => h.columns.indexOf(n);
    const iD = ix("TRADEDATE");
    const iC = ix("CLOSE");
    const iL = ix("LEGALCLOSEPRICE");
    const iW = ix("WAPRICE");
    for (const r of h.data) {
      const close = r[iC] ?? r[iL] ?? r[iW];
      if (close == null) continue;
      out.push([r[iD], Number(close)]);
    }
    if (h.data.length < 100) break;
  }
  cachePut(key, out);
  return out;
}

/** Официальные курсы ЦБ РФ (без ключа). */
async function fxRates() {
  const key = "fx_cbr";
  const hit = cacheGet(key);
  if (hit && !OFFLINE) return hit;
  const out = { date: null, USD: null, CNY: null, EUR: null, source: null };
  try {
    const d = await httpJson("https://www.cbr-xml-daily.ru/daily_json.js");
    out.date = String(d.Date).slice(0, 10);
    for (const k of ["USD", "CNY", "EUR"]) out[k] = d.Valute?.[k]?.Value ?? null;
    out.source = "ЦБ РФ";
    cachePut(key, out);
    return out;
  } catch {
    /* резервный источник ниже */
  }
  try {
    const r = await fetch("https://www.cbr.ru/scripts/XML_daily.asp", {
      signal: AbortSignal.timeout(15000),
    });
    const text = new TextDecoder("windows-1251").decode(
      Buffer.from(await r.arrayBuffer()),
    );
    const pick = (code) => {
      const m = text.match(
        new RegExp(`<CharCode>${code}</CharCode>[\\s\\S]*?<Value>([\\d,]+)</Value>`),
      );
      return m ? Number(m[1].replace(",", ".")) : null;
    };
    out.USD = pick("USD");
    out.CNY = pick("CNY");
    out.EUR = pick("EUR");
    out.date = (text.match(/Date="([^"]+)"/) || [])[1] || null;
    out.source = "ЦБ РФ";
    cachePut(key, out);
    return out;
  } catch (e) {
    console.warn("Курсы ЦБ недоступны:", e.message);
    return out;
  }
}

/* -------------------------------------------------------- метаданные --- */
const NAMES = {
  SBER: "Сбербанк",
  T: "Т-Технологии",
  LKOH: "ЛУКОЙЛ",
  MTSS: "МТС",
  SNGSP: "Сургутнефтегаз-п",
  TATNP: "Татнефть-п",
  TRNFP: "Транснефть-п",
  X5: "ИКС 5",
  HEAD: "HeadHunter",
  DOMRF: "ДОМ.РФ",
  MRKV: "Россети Волга",
  GAZP: "Газпром",
  YDEX: "Яндекс",
};
const SECTORS = {
  SBER: "Финансы",
  LKOH: "Нефть и газ",
  TATNP: "Нефть и газ",
  TRNFP: "Нефть и газ",
  SNGSP: "Нефть и газ",
  GAZP: "Нефть и газ",
  MTSS: "Телеком",
  T: "Технологии",
  HEAD: "Технологии",
  YDEX: "Технологии",
  X5: "Потребительский сектор",
  DOMRF: "Финансы",
  MRKV: "Электроэнергетика",
};

/** Купоны облигации из MOEX: прошлые и будущие, в рублях на одну бумагу. */
async function bondCoupons(secid) {
  const key = "coupons_" + secid;
  const hit = cacheGet(key);
  if (hit) return hit;
  try {
    const d = await httpJson(
      `${MOEX}/securities/${encodeURIComponent(secid)}/bondization.json?iss.meta=off`,
    );
    const c = d.coupons;
    if (!c?.data?.length) {
      cachePut(key, []);
      return [];
    }
    const ix = (n) => c.columns.indexOf(n);
    const rows = c.data
      .map((r) => ({
        date: r[ix("coupondate")],
        valueRub: Number(r[ix("value_rub")] ?? r[ix("value")] ?? 0),
      }))
      .filter((r) => r.date && r.valueRub > 0);
    cachePut(key, rows);
    return rows;
  } catch {
    cachePut(key, []);
    return [];
  }
}

/* ---------------------------------------------------------- операции --- */
const OP_LABEL = {
  BUY: "Покупка",
  SELL: "Продажа",
  DIVIDEND: "Дивиденд",
  CASH_IN: "Пополнение",
  CASH_OUT: "Вывод",
  SPLIT: "Сплит",
  AMORTISATION: "Амортизация",
  REPAYMENT: "Погашение",
};

const fx = OFFLINE
  ? {
      USD: Number(process.env.FINPORT_FX_USD) > 0 ? Number(process.env.FINPORT_FX_USD) : null,
      CNY: Number(process.env.FINPORT_FX_CNY) > 0 ? Number(process.env.FINPORT_FX_CNY) : null,
      EUR: null,
      date: null,
      source: "тестовый курс",
    }
  : await fxRates();
const rateFor = (unit) => {
  if (!unit || unit === "SUR" || unit === "RUB") return 1;
  return fx[unit] || null;
};

const rows = parseCsv(readFileSync(resolve(csvPath), "utf8"));
const ops = [];
const income = [];
const positions = new Map();
let cashRub = 0;
const cashFx = {};
let feesTotal = 0;
let dividendsTotal = 0;
let couponsTotal = 0;
let investedTotal = 0;
let withdrawnTotal = 0;
let taxTotal = 0;
const fxMissing = new Set();
const toRub = (amount, currency) => {
  if (currency === "RUB") return amount;
  const r = Number(fx[currency]);
  if (r > 0) return amount * r;
  fxMissing.add(currency);
  return null;
};

const pos = (secid) => {
  if (!positions.has(secid)) positions.set(secid, { qty: 0, cost: 0, lastPrice: 0 });
  return positions.get(secid);
};

for (const r of rows) {
  const type = String(r.Event || "").trim();
  const date = String(r.Date || "").slice(0, 10);
  const secid = String(r.Symbol || "").trim();
  const price = num(r.Price);
  const qty = num(r.Quantity);
  const currency = String(r.Currency || "RUB").trim();
  const fee = num(r.FeeTax);
  const nkd = num(r.NKD);
  if (!type || !date) continue;
  const base = {
    id: `${date}-${ops.length}`,
    date,
    type,
    ticker: secid,
    quantity: qty,
    price,
    currency,
    fee,
    nkd,
  };
  feesTotal += fee;
  /* Внешнее движение — это деньги инвестора (пополнение или вывод).
     Расчёты по сделкам, комиссии и налоги тоже двигают кэш, но вложенный
     капитал не меняют: их помечаем External=false. */
  const external = String(r.External ?? "true").toLowerCase() !== "false";
  const rate = currency === "RUB" ? 1 : Number(fx[currency]) > 0 ? Number(fx[currency]) : null;
  if (rate === null) {
    fxMissing.add(currency);
    console.warn(`  нет курса ${currency}: рублёвая оценка помечена как неполная`);
  }
  const rubOf = (v) => (rate === null ? null : v * rate);

  if (type === "CASH_IN") {
    if (currency === "RUB") {
      cashRub += qty;
    } else cashFx[currency] = (cashFx[currency] || 0) + qty;
    const rub = toRub(qty, currency);
    if (external && rub !== null) investedTotal += rub;
    ops.push({
      ...base,
      amount: rub !== null ? round(rub) : 0,
      amountOriginal: round(qty),
      amountRub: rub !== null ? round(rub) : null,
      external,
      externalFlow: external && rub !== null ? round(rub) : 0,
    });
  } else if (type === "CASH_OUT") {
    if (currency === "RUB") {
      cashRub -= qty;
    } else cashFx[currency] = (cashFx[currency] || 0) - qty;
    const rub = toRub(qty, currency);
    if (external && rub !== null) withdrawnTotal += rub;
    ops.push({
      ...base,
      amount: rub !== null ? -round(rub) : 0,
      amountOriginal: round(-qty),
      amountRub: rub !== null ? -round(rub) : null,
      external,
      externalFlow: external && rub !== null ? -round(rub) : 0,
    });
  } else if (type === "BUY" || type === "SELL") {
    const p = pos(secid);
    const gross = price * qty;
    const buy = type === "BUY";
    const noCash = String(r.DoNotAdjustCash || "").toLowerCase() === "true";
    const cashDelta = noCash ? 0 : (buy ? -1 : 1) * (gross + nkd) - fee;
    if (currency === "RUB") cashRub += cashDelta;
    else cashFx[currency] = (cashFx[currency] || 0) + cashDelta;
    if (buy) {
      p.qty += qty;
      p.cost += gross + nkd + fee;
    } else {
      const share = p.qty > 0 ? Math.min(1, qty / p.qty) : 0;
      p.cost -= p.cost * share;
      p.qty -= qty;
    }
    p.lastPrice = price;
    const rubDelta = rubOf(cashDelta);
    ops.push({
      ...base,
      amount: rubDelta !== null ? round(rubDelta) : 0,
      cashDelta: rubDelta !== null ? round(rubDelta) : round(cashDelta),
      gross: round(gross),
      accruedInterest: round(nkd),
      external: false,
      externalFlow: 0,
    });
  } else if (type === "SPLIT") {
    const p = pos(secid);
    const ratio = price > 0 ? price : 1;
    if (p.qty && ratio !== 1) {
      p.qty *= ratio;
      p.lastPrice /= ratio;
    }
    ops.push({ ...base, quantity: ratio, amount: 0, cashDelta: 0, externalFlow: 0, external: false, ratio });
  } else if (type === "DIVIDEND") {
    const amount = qty || price;
    const rubAmount = rubOf(amount);
    const taxRub = rubOf(fee);
    if (currency === "RUB") cashRub += amount - fee;
    else cashFx[currency] = (cashFx[currency] || 0) + amount - fee;
    const coupon = isBondId(secid);
    if (rubAmount !== null && taxRub !== null) {
      if (coupon) couponsTotal += rubAmount - taxRub;
      else dividendsTotal += rubAmount - taxRub;
      taxTotal += taxRub;
    }
    income.push({
      id: `inc-${income.length}`,
      date,
      ticker: secid,
      type: coupon ? "Купон" : "Дивиденды",
      amount: round(amount),
      amountRub: rubAmount === null ? null : round(rubAmount),
      tax: round(fee),
      taxRub: taxRub === null ? null : round(taxRub),
      currency,
      incomplete: rubAmount === null,
      source: "Snowball",
    });
    const rubOps = rubOf(amount - fee);
    ops.push({
      ...base,
      amount: rubOps !== null ? round(rubOps) : 0,
      cashDelta: rubOps !== null ? round(rubOps) : 0,
      amountOriginal: round(amount - fee),
      amountRub: rubOps !== null ? round(rubOps) : null,
      tax: round(fee),
      external: false,
      externalFlow: 0,
      incomeType: coupon ? "COUPON" : "DIVIDEND",
    });
  } else if (type === "AMORTISATION") {
    const amount = qty || price;
    const p = pos(secid);
    if (currency === "RUB") cashRub += amount - fee;
    else cashFx[currency] = (cashFx[currency] || 0) + amount - fee;
    const rubAmount = rubOf(amount);
    if (rubAmount !== null) {
      p.cost = Math.max(0, p.cost - rubAmount);
      couponsTotal += rubAmount;
    }
    income.push({
      id: `inc-${income.length}`,
      date,
      ticker: secid,
      type: "Амортизация",
      amount: round(amount),
      amountRub: rubAmount === null ? null : round(rubAmount),
      tax: round(fee),
      taxRub: rubOf(fee) === null ? null : round(rubOf(fee)),
      currency,
      incomplete: rubAmount === null,
      source: "Snowball",
    });
    const rubOps = rubOf(amount - fee);
    ops.push({ ...base, amount: rubOps !== null ? round(rubOps) : 0, cashDelta: rubOps !== null ? round(rubOps) : 0, external: false, externalFlow: 0 });
  } else if (type === "REPAYMENT") {
    const gross = price * qty;
    const p = pos(secid);
    if (currency === "RUB") cashRub += gross - fee;
    else cashFx[currency] = (cashFx[currency] || 0) + gross - fee;
    const share = p.qty > 0 ? Math.min(1, qty / p.qty) : 0;
    p.cost -= p.cost * share;
    p.qty -= qty;
    const rubGross = rubOf(gross);
    if (rubGross !== null) couponsTotal += rubGross;
    income.push({
      id: `inc-${income.length}`,
      date,
      ticker: secid,
      type: "Погашение",
      amount: round(gross),
      amountRub: rubGross === null ? null : round(rubGross),
      tax: round(fee),
      currency,
      incomplete: rubGross === null,
      source: "Snowball",
    });
    const rubOps = rubOf(gross - fee);
    ops.push({ ...base, amount: rubOps !== null ? round(rubOps) : 0, cashDelta: rubOps !== null ? round(rubOps) : 0, gross: round(gross), external: false, externalFlow: 0 });
  } else {
    ops.push({ ...base, amount: 0, cashDelta: 0, external: false, externalFlow: 0 });
  }
}

const asof = ops.reduce((m, o) => (o.date > m ? o.date : m), "1970-01-01");
const firstDate = ops.reduce((m, o) => (o.date < m ? o.date : m), "9999-12-31");

/* ------------------------------------------------- обогащение MOEX ---- */
const live = new Map();
if (!OFFLINE) {
  const ids = [...positions.keys()];
  let n = 0;
  for (const s of ids) {
    try {
      const info = await moexSecurity(s);
      if (info) live.set(s, info);
    } catch (e) {
      console.warn("MOEX:", s, e.message);
    }
    if (++n % 10 === 0) console.log(`  MOEX: ${n}/${ids.length}`);
  }
}

/* --------------------------------------------------------- позиции ---- */
const holdings = [];
for (const [secid, p] of positions) {
  if (p.qty <= 1e-9) continue;
  const info = live.get(secid) || null;
  const bond = isBondId(secid);
  const face = info?.faceValue ?? (bond ? 1000 : null);
  const rate = rateFor(info?.faceUnit);
  const quote = info?.prevPrice != null ? Number(info.prevPrice) : null;
  let priceRub;
  if (bond && quote != null && face && rate) priceRub = (quote / 100) * face * rate;
  else if (!bond && quote != null) priceRub = quote;
  else priceRub = p.lastPrice;
  holdings.push({
    ticker: secid,
    name:
      NAMES[secid] || info?.shortName || (bond ? "Облигация " + secid : secid),
    kind: bond ? "Облигации" : "Акции",
    sector:
      SECTORS[secid] ||
      (bond ? (/^SU/.test(secid) ? "Облигации (ОФЗ)" : "Облигации") : "Прочее"),
    quantity: round(p.qty, 4),
    value: round(Math.max(0, p.qty) * priceRub),
    cost: round(p.cost),
    trend: [],
    isin: info?.isin || (bond ? secid : undefined),
    lot: info?.lot || 1,
  });
}
holdings.sort((a, b) => b.value - a.value);

/* ------------------------------------------------ денежные остатки ---- */
const cnyValue = fx.CNY > 0 ? (cashFx.CNY || 0) * fx.CNY : 0;
/* Отрицательный остаток — это маржинальный долг: он тоже часть портфеля,
   иначе оценка и структура завышены. */
if (Math.abs(cashRub) > 0.5) {
  holdings.push({
    ticker: "CASH",
    name: cashRub < 0 ? "Денежные средства (долг)" : "Денежные средства",
    kind: "Кэш",
    sector: "Кэш",
    quantity: 1,
    value: round(cashRub),
    cost: round(cashRub),
    trend: [],
  });
}
if (Math.abs(cnyValue) > 0.5) {
  holdings.push({
    ticker: "CASHCNY",
    name:
      cashFx.CNY < 0
        ? `Кэш в юанях (долг, ${round(cashFx.CNY)} ¥)`
        : `Кэш в юанях (${round(cashFx.CNY)} ¥)`,
    kind: "Кэш",
    sector: "Кэш",
    quantity: 1,
    value: round(cnyValue),
    cost: round(cnyValue),
    trend: [],
  });
}

/* --------------------------------------------- выплаты для календаря --- */
const nameOf = new Map(holdings.map((h) => [h.ticker, h.name]));
const events = income
  .map((i, n) => ({
    id: "ev" + n,
    ticker: i.ticker,
    title: nameOf.get(i.ticker) || (isBondId(i.ticker) ? "Облигация" : i.ticker),
    type: i.type,
    date: i.date,
    amount: i.amountRub == null ? 0 : round(i.amountRub - (i.taxRub ?? 0)),
    note:
      i.tax > 0
        ? `Удержан налог ${round(i.tax)} ${i.currency}`
        : "Выплата по отчёту брокера",
  }))
  .sort((a, b) => b.date.localeCompare(a.date));

/* ------------------------------------------ история и кривая стоимости --- */
const series = { "1Д": [], "1Н": [], "1М": [], "1Г": [], Все: [] };
const seriesAdj = { "1Г": [], Все: [] };
let monthly = [];
const periodMeta = {};
const historyDates = [];
if (!OFFLINE) {
  for (const h of holdings) {
    const info = live.get(h.ticker);
    if (!info) continue;
    try {
      const hist = await moexHistory(
        h.ticker,
        info,
        firstDate,
        new Date().toISOString().slice(0, 10),
      );
      const bond = isBondId(h.ticker);
      const face = info.faceValue ?? 1000;
      const rate = rateFor(info.faceUnit) || 1;
      info.hist = new Map(
        hist.map(([d, c]) => [d, bond ? (c / 100) * face * rate : c]),
      );
      for (const d of info.hist.keys()) historyDates.push(d);
    } catch (e) {
      console.warn("MOEX history:", h.ticker, e.message);
    }
  }
}
const dates = [...new Set(historyDates)].sort();
const adjusted = [];
if (dates.length) {
  const byDate = new Map();
  for (const o of ops) {
    if (!byDate.has(o.date)) byDate.set(o.date, []);
    byDate.get(o.date).push(o);
  }
  const qty = new Map();
  let cash = 0;
  const opsDates = [...byDate.keys()].sort();
  let oi = 0;
  const lastPx = new Map();
  const curve = [];
  const flowMap = new Map();
  /* Индекс, очищенный от пополнений и выводов: база для риск-метрик. */
  let twr = 100;
  let prevValue = null;
  for (const d of dates) {
    let flow = 0;
    while (oi < opsDates.length && opsDates[oi] <= d) {
      for (const o of byDate.get(opsDates[oi])) {
        if (o.type === "BUY") {
          qty.set(o.ticker, (qty.get(o.ticker) || 0) + o.quantity);
          /* Цена покупки — первая известная цена бумаги, иначе позиция
             на дату сделки оценилась бы в ноль. */
          if (!lastPx.has(o.ticker) && o.price > 0) lastPx.set(o.ticker, o.price);
        } else if (o.type === "SELL" || o.type === "REPAYMENT")
          qty.set(o.ticker, (qty.get(o.ticker) || 0) - o.quantity);
        else if (o.type === "SPLIT")
          qty.set(o.ticker, (qty.get(o.ticker) || 0) * (o.ratio || 1));
        if (o.type === "CASH_IN") flow += o.quantity || 0;
        else if (o.type === "CASH_OUT") flow -= o.quantity || 0;
        cash += o.amount || 0;
      }
      oi++;
    }
    let sum = cash;
    for (const h of holdings) {
      const px = live.get(h.ticker)?.hist?.get(d);
      if (px != null) lastPx.set(h.ticker, px);
      sum += (qty.get(h.ticker) || 0) * (lastPx.get(h.ticker) || 0);
    }
    curve.push([d, round(sum)]);
    flowMap.set(d, flow);
    if (prevValue != null && prevValue > 0) {
      const r = (sum - flow) / prevValue - 1;
      /* Доходность ниже -100% означает разрыв в данных, а не убыток. */
      twr *= 1 + (Number.isFinite(r) && r > -1 ? r : 0);
    }
    prevValue = sum;
    adjusted.push(round(twr, 4));
  }
  /* Нарезки по периодам + суммы внешних движений внутри каждого периода:
     без них изменение стоимости путается с пополнениями. */
  const windows = [
    ["1Д", 2],
    ["1Н", 6],
    ["1М", 22],
    ["1Г", 253],
    ["Все", Infinity],
  ];
  for (const [name, days] of windows) {
    const cut = curve.length > days ? curve.slice(-days) : curve.slice();
    series[name] = cut.map((c) => c[1]);
    periodMeta[name] = {
      from: cut[0][0],
      to: cut[cut.length - 1][0],
      points: cut.length,
      flow: round(cut.slice(1).reduce((s, c) => s + (flowMap.get(c[0]) || 0), 0)),
    };
  }
  const pickAdj = (days) =>
    (adjusted.length > days ? adjusted.slice(-days) : adjusted.slice());
  seriesAdj["1Г"] = pickAdj(253);
  seriesAdj["Все"] = adjusted.slice();

  /* Доходность по месяцам: компаундим дневные изменения индекса, иначе
     первый торговый день месяца (против прошлого закрытия) теряется. */
  const byMonth = new Map();
  dates.forEach((d, i) => {
    const m = d.slice(0, 7);
    const prev = i > 0 ? adjusted[i - 1] : adjusted[i];
    const dayRet = prev > 0 ? adjusted[i] / prev - 1 : 0;
    const cur = byMonth.get(m) || { acc: 1 };
    cur.acc *= 1 + dayRet;
    byMonth.set(m, cur);
  });
  monthly = [...byMonth.entries()]
    .map(([month, o]) => ({ month, pct: Math.round((o.acc - 1) * 10000) / 100 }))
    .filter((m) => Number.isFinite(m.pct));
}

/* --------------------------------------- динамика по каждому активу ---- */
for (const h of holdings) {
  const info = live.get(h.ticker);
  if (!info?.hist) continue;
  const arr = [...info.hist.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  h.trend = arr.slice(-30).map(([, v]) => round(v));
}

/* ------------------------------------------- будущие выплаты из MOEX ---- */
/* Дивиденды MOEX ISS не отдаёт: они приходят из T-Invest API на сервере.
   Купоны облигаций MOEX отдаёт полностью, включая будущие даты. */
const future = [];
if (!OFFLINE) {
  const todayStr = new Date().toISOString().slice(0, 10);
  const limitDate = addDays(todayStr, 365);
  for (const h of holdings) {
    if (h.kind !== "Облигации" || !h.quantity) continue;
    const rows = await bondCoupons(h.ticker);
    for (const r of rows) {
      if (r.date <= todayStr || r.date > limitDate) continue;
      future.push({
        id: `fut-${future.length}`,
        date: r.date,
        ticker: h.ticker,
        title: h.name,
        type: "Купон",
        amount: round(r.valueRub * h.quantity),
        note: `Купон · ${round(r.valueRub)} ₽ на бумагу`,
      });
    }
  }
  future.sort((a, b) => a.date.localeCompare(b.date));
}

/* -------------------------------------------------------- результат --- */
const totals = {
  complete: fxMissing.size === 0,
  incomplete: fxMissing.size > 0,
  fxMissing: [...fxMissing],
  value: round(holdings.reduce((s, h) => s + h.value, 0)),
  cost: round(holdings.reduce((s, h) => s + h.cost, 0)),
  cash: round(cashRub),
  cashCny: round(cashFx.CNY || 0),
  dividends: round(dividendsTotal),
  coupons: round(couponsTotal),
  tax: round(taxTotal),
  fees: round(feesTotal),
  invested: round(investedTotal),
  netInvested: round(investedTotal - withdrawnTotal),
  withdrawn: round(withdrawnTotal),
};
const payload = {
  version: 2,
  mode: "imported",
  broker: "Snowball",
  source: "Экспорт операций Snowball",
  asof,
  first: firstDate,
  importedAt: new Date().toISOString(),
  priceSource: "MOEX ISS и ЦБ РФ",
  priceDate: asof,
  cash: totals.cash,
  cashFx,
  fx: { ...fx },
  holdings,
  trades: ops
    .filter((o) => o.type === "BUY" || o.type === "SELL")
    .map((o) => ({
      ticker: o.ticker,
      date: o.date,
      type: o.type === "BUY" ? "Покупка" : "Продажа",
      quantity: o.quantity,
      price: o.price,
    })),
  ops: ops.map((o) => ({
    id: o.id,
    date: o.date,
    type: OP_LABEL[o.type] || o.type,
    ticker: o.ticker,
    quantity: round(o.quantity, 4),
    price: round(o.price, 4),
    amount: round(o.amount || 0),
    fee: round(o.fee || 0),
    currency: o.currency,
    external: o.external,
    cashDelta: o.cashDelta !== undefined ? round(o.cashDelta) : round(o.amount || 0),
    externalFlow: o.externalFlow !== undefined ? round(o.externalFlow) : 0,
    amountRub: o.amountRub !== undefined ? o.amountRub : undefined,
    amountOriginal: o.amountOriginal !== undefined ? o.amountOriginal : undefined,
    externalId: o.externalId || undefined,
    source: "Snowball",
  })),
  income,
  events,
  series,
  seriesAdj,
  monthly,
  periodMeta,
  future,
  totals,
  reports: [
    {
      id: "import-snowball",
      name: resolve(csvPath).split(/[\\/]/).pop(),
      date: new Date().toISOString(),
      count: ops.length,
    },
  ],
  quoteSource: live.size ? "MOEX ISS" : "цены сделок из отчёта",
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(payload, null, 1));

const line = (k, v) => console.log("  " + k + ": " + v);
console.log("=== Импорт завершён ===");
line("операций", ops.length);
line("выплат", income.length);
line("бумаг", holdings.length);
line("период", `${firstDate} - ${asof}`);
line("стоимость портфеля", totals.value);
line("себестоимость", totals.cost);
line("кэш", totals.cash + (cashFx.CNY ? ` + ${round(cashFx.CNY)} CNY` : ""));
line("дивиденды", totals.dividends);
line("купоны и погашения", totals.coupons);
line("налог удержан", totals.tax);
line("комиссии", totals.fees);
line("итого", round(totals.value + totals.cash + cnyValue));
line("точек истории", series["Все"].length);
line("файл", OUT);
const missing = holdings.filter(
  (h) => h.kind !== "Кэш" && !live.get(h.ticker),
);
if (missing.length)
  console.log("  без данных MOEX:", missing.map((h) => h.ticker).join(", "));
