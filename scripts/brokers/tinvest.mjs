/**
 * Адаптер отчётов Т-Инвестиций (брокерский отчёт, лист broker_rep).
 *
 * Отчёт — один лист с секциями:
 *   1.1 совершённые сделки   2. операции с деньгами и остатки
 *   3.1 движение бумаг       4.1 справочник бумаг
 * Секции разбиты на страницы: между строками данных встречаются колонтитулы
 * вида «2 из 18» и повторные заголовки таблиц, поэтому разбор идёт блоками
 * «от заголовка секции до следующего заголовка», а не по смещению.
 *
 * Возвращает строки в общем формате операций (как в экспорте Snowball):
 *   { Event, Date, Symbol, Price, Quantity, Currency, FeeTax, Exchange, NKD }
 * Такие строки понимает scripts/snowball-import.mjs, поэтому расчёт портфеля
 * остаётся одним и тем же для любого брокера.
 */

const clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim();

export function num(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  let s = clean(v).replace(/\s/g, "");
  if (!s) return 0;
  /* «1 234,56» → 1234.56; «1,234.56» → 1234.56; «29.42,» → 29.42 */
  if (s.includes(",") && s.includes(".")) s = s.replace(/,/g, "");
  else if (s.includes(",")) s = s.replace(",", ".");
  s = s.replace(/[^\d.\-]/g, "").replace(/\.+$/, "");
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

export const isoDate = (v) => {
  const s = clean(v);
  const m = s.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return iso ? iso[0] : "";
};

/* «2. Операции», «1.1 Сделки», «5. Расшифровка»; «1 из» — не раздел. */
const isSectionStart = (row) => /^\d+(\.\d+)*\.?\s+[А-ЯЁA-Z]/.test(clean(row?.[0]));

const sheetText = (ws) => {
  const out = [];
  for (const key of Object.keys(ws)) {
    if (key.startsWith("!")) continue;
    const v = ws[key]?.v;
    if (typeof v === "string") out.push(v);
  }
  return out.join(" ");
};

export const detect = (wb) => {
  if (!(wb.SheetNames || []).includes("broker_rep")) return null;
  const ws = wb.Sheets.broker_rep;
  if (!/Отчет о сделках и операциях/.test(sheetText(ws))) return null;
  return { broker: "tinvest", sheet: "broker_rep" };
};

/** Карта «название колонки → индекс» по строке заголовка. */
function headerMap(row, needles) {
  const map = {};
  row.forEach((v, i) => {
    const t = clean(v).toLowerCase();
    if (!t) return;
    for (const n of needles) {
      if (map[n] === undefined && t.startsWith(n.toLowerCase())) map[n] = i;
    }
  });
  return map;
}

const hasAll = (map, keys) => keys.every((k) => map[k] !== undefined);

/** Строки блока секции: от следующей строки до начала новой секции. */
function sectionBlock(rows, from) {
  const block = [];
  let j = from + 1;
  while (j < rows.length && !isSectionStart(rows[j] || [])) {
    block.push(rows[j] || []);
    j++;
  }
  return { block, next: j };
}

const TRADE_KEYS = [
  "Номер сделки",
  "Дата заключения",
  "Вид сделки",
  "Код актива",
  "Цена за единицу",
  "Количество",
  "Сумма (без НКД)",
  "НКД",
  "Валюта расчетов",
  "Комиссия брокера",
  "Комиссия биржи",
  "Комиссия клир. центра",
  "Наименование актива",
];

function parseTrades(block, out) {
  let head = null;
  for (const row of block) {
    const map = headerMap(row, TRADE_KEYS);
    if (hasAll(map, ["Номер сделки", "Дата заключения", "Код актива", "Вид сделки"])) {
      head = map;
      continue;
    }
    if (!head) continue;
    const deal = clean(row[head["Номер сделки"]]);
    if (!/^\d+$/.test(deal)) continue; // колонтитул, пустая строка, повтор шапки
    const kind = clean(row[head["Вид сделки"]]);
    const event = /продаж/i.test(kind) ? "SELL" : /покупк/i.test(kind) ? "BUY" : "";
    const date = isoDate(row[head["Дата заключения"]]);
    const ticker = clean(row[head["Код актива"]]);
    if (!event || !date || !ticker) continue;
    const fee =
      num(row[head["Комиссия брокера"]]) +
      num(row[head["Комиссия биржи"]]) +
      num(row[head["Комиссия клир. центра"]]);
    out.push({
      Event: event,
      Date: date,
      Symbol: ticker,
      Price: num(row[head["Цена за единицу"]]),
      Quantity: num(row[head["Количество"]]),
      Currency: clean(row[head["Валюта расчетов"]]) || "RUB",
      FeeTax: Math.round(fee * 100) / 100,
      Exchange: "MCX",
      NKD: Math.round(num(row[head["НКД"]]) * 100) / 100,
      Note: clean(row[head["Наименование актива"]]),
      _deal: deal,
    });
  }
}

const CASH_KEYS = [
  "Дата",
  "Дата исполнения",
  "Операция",
  "Сумма зачисления",
  "Сумма списания",
  "Примечание",
];

function parseCash(block, out) {
  let head = null;
  for (const row of block) {
    const map = headerMap(row, CASH_KEYS);
    if (hasAll(map, ["Операция", "Сумма зачисления", "Сумма списания"])) {
      head = map;
      continue;
    }
    if (!head) continue;
    const date =
      isoDate(row[head["Дата"]]) || isoDate(row[head["Дата исполнения"]]);
    const kind = clean(row[head["Операция"]]);
    if (!date || !kind) continue;
    const inSum = num(row[head["Сумма зачисления"]]);
    const outSum = num(row[head["Сумма списания"]]);
    if (!inSum && !outSum) continue;
    out.push({
      date,
      kind,
      amount: inSum > 0 ? inSum : -outSum,
      note: clean(row[head["Примечание"]]),
    });
  }
}

function parseSecurities(block, map) {
  let head = null;
  for (const row of block) {
    const h = headerMap(row, [
      "Наименование актива",
      "Код актива",
      "ISIN",
      "Тип",
      "Наименование эмитента",
    ]);
    if (hasAll(h, ["Код актива", "Тип"])) {
      head = h;
      continue;
    }
    if (!head) continue;
    const ticker = clean(row[head["Код актива"]]);
    if (!ticker || /^\d/.test(ticker) || /Код актива/i.test(ticker)) continue;
    map.set(ticker, {
      title: clean(row[head["Наименование актива"]]),
      ticker,
      isin: clean(row[head["ISIN"]]),
      type: clean(row[head["Тип"]]),
      issuer: clean(row[head["Наименование эмитента"]]),
    });
  }
}

export function parse(rows) {
  const trades = [];
  const cash = [];
  const securities = new Map();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] || [];
    if (!isSectionStart(row)) continue;
    const title = clean(row[0]);
    const { block, next } = sectionBlock(rows, i);
    if (/^1\.1/.test(title)) parseTrades(block, trades);
    else if (/^2\./.test(title)) parseCash(block, cash);
    else if (/^4\.1/.test(title)) parseSecurities(block, securities);
    i = next - 1;
  }

  return { trades, cash, securities };
}

/** Остатки по валютам из первой таблицы раздела 2 — для сверки.
 *  Колонки ищем по заголовку: нулевой остаток сдвигал эвристику «первые два
 *  ненулевых числа», и входящий остаток превращался в сумму прихода. */
export function cashBalances(rows) {
  const res = [];
  let head = null;
  let inSection = false;
  for (const row of rows) {
    const first = clean(row?.[0]);
    if (/^2\./.test(first)) {
      inSection = true;
      continue;
    }
    if (isSectionStart(row)) inSection = false;
    if (!inSection) continue;
    const map = headerMap(row, ["Валюта", "Входящий остаток", "Исходящий остаток"]);
    if (map["Входящий остаток"] !== undefined && map["Исходящий остаток"] !== undefined) {
      head = map;
      continue;
    }
    if (!head || !/^[A-Z]{3}$/.test(first)) continue;
    res.push({
      currency: first,
      incoming: num(row[head["Входящий остаток"]]),
      outgoing: num(row[head["Исходящий остаток"]]),
    });
  }
  return res;
}

/** Дивиденды и купоны из операций раздела 2. */
export function dividendFromNote(cash, securities) {
  const out = [];
  const byIsin = new Map();
  for (const [ticker, s] of securities) if (s.isin) byIsin.set(s.isin, ticker);
  for (const c of cash) {
    if (!/Выплата доходов/i.test(c.kind)) continue;
    const note = c.note || "";
    const isin = (note.match(/ISIN:\s*([A-Z0-9]+)/i) || [])[1] || "";
    const perUnit = num((note.match(/Выплата на 1 бумагу:\s*([\d.,]+)/i) || [])[1]);
    const qty = num((note.match(/Количество:\s*([\d.,]+)/i) || [])[1]);
    const isCoupon = /облигаци/i.test(note);
    const symbol = byIsin.get(isin) || isin;
    if (!symbol || !(c.amount > 0)) continue;
    out.push({
      Event: "DIVIDEND",
      Date: c.date,
      Symbol: symbol,
      Price: perUnit,
      Quantity: c.amount,
      Currency: "RUB",
      FeeTax: 0,
      Exchange: "MCX",
      NKD: 0,
      Note: isCoupon ? "Купон" : "Дивиденд",
      _qty: qty,
      _coupon: isCoupon,
      _isin: isin,
    });
  }
  return out;
}
