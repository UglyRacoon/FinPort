/**
 * Отчёт Сбербанка (HTML): «Отчет брокера» с таблицами
 *   движение денежных средств · сделки купли/продажи · выплаты дохода ·
 *   справочник ценных бумаг.
 * Разбираем таблицы по заголовкам, а не по порядку: у отчётов бывает
 * разное число блоков (ИИС добавляет лимиты взносов).
 */
import { clean, isoDate, num, type ImportOp, type ImportReport } from "./rows";

const cells = (tr: Element) =>
  [...tr.querySelectorAll("td,th")].map((c) => clean(c.textContent));

const tablesOf = (root: Document) => [...root.querySelectorAll("table")].map((t) => [...t.querySelectorAll("tr")].map(cells));

const has = (header: string[], ...needles: string[]) =>
  needles.every((n) => header.some((h) => h.startsWith(n)));

const colOf = (header: string[], name: string) =>
  header.findIndex((h) => h.startsWith(name));

/** Тикер по названию бумаги из справочника. */
function matchTicker(name: string, securities: Map<string, string>, byName: Map<string, string>) {
  const n = clean(name).toLowerCase().replace(/[«»",]/g, "");
  if (byName.has(n)) return byName.get(n)!;
  for (const [key, ticker] of byName) {
    if (n.startsWith(key) || key.startsWith(n)) return ticker;
  }
  const first = n.split(/\s+/)[0];
  for (const [key, ticker] of byName) if (key.split(/\s+/)[0] === first) return ticker;
  return "";
}

export function parseSber(html: string): ImportReport {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const text = clean(doc.body.textContent || "");
  const contract = (text.match(/Договор[^.]*?([A-Z0-9]{6,})/) || [])[1] || "";

  const ops: ImportOp[] = [];
  const warnings: string[] = [];
  const byName = new Map<string, string>();
  const securities = new Map<string, string>();
  const isinToTicker = new Map<string, string>();
  /* Позиции на начало и конец периода: по ним ловим корпоративные действия. */
  const qtyMoves = new Map<string, { name: string; start: number; end: number }>();

  for (const rows of tablesOf(doc)) {
    const headIdx = rows.findIndex((r) => r.filter(Boolean).length >= 4);
    if (headIdx < 0) continue;
    const header = rows[headIdx];

    /* портфель: Наименование | ISIN | ... | Количество, шт | ... | Количество, шт */
    if (
      has(header, "Наименование", "Количество") &&
      !has(header, "Наименование", "ISIN", "Выпуск") &&
      !header.some((h) => h.startsWith("Дата"))
    ) {
      const iName = colOf(header, "Наименование");
      const iIsin = colOf(header, "ISIN");
      const qtyCols = header
        .map((h, i) => (h.startsWith("Количество") ? i : -1))
        .filter((i) => i >= 0);
      if (iIsin >= 0 && qtyCols.length >= 2) {
        for (const r of rows.slice(headIdx + 1)) {
          const isin = clean(r[iIsin]);
          if (!/^[A-Z]{2}[A-Z0-9]{10}$/.test(isin)) continue;
          qtyMoves.set(isin, {
            name: clean(r[iName]),
            start: num(r[qtyCols[0]]),
            end: num(r[qtyCols[1]]),
          });
        }
      }
      continue;
    }

    /* справочник бумаг: Наименование | Код | ISIN | ... */
    if (has(header, "Наименование", "ISIN")) {
      const iName = colOf(header, "Наименование");
      const iCode = colOf(header, "Код");
      for (const r of rows.slice(headIdx + 1)) {
        if (!/^[A-Z0-9]{4,}$/.test(clean(r[iCode]))) continue;
        const ticker = clean(r[iCode]).toUpperCase();
        securities.set(ticker, clean(r[iName]));
        byName.set(clean(r[iName]).toLowerCase().replace(/[«»",]/g, ""), ticker);
        const isin = clean(r[colOf(header, "ISIN")]).toUpperCase();
        if (isin) isinToTicker.set(isin, ticker);
      }
      continue;
    }

    /* сделки: Дата заключения | ... | Вид | Количество, шт. | Цена | Сумма | НКД */
    if (has(header, "Дата заключения", "Вид", "Количество")) {
      const iDate = colOf(header, "Дата заключения");
      const iCode = colOf(header, "Код ЦБ");
      const iKind = colOf(header, "Вид");
      const iQty = colOf(header, "Количество");
      const iPrice = colOf(header, "Цена");
      const iNkd = colOf(header, "НКД");
      const iFeeB = colOf(header, "Комиссия Брокера");
      const iFeeE = colOf(header, "Комиссия Биржи");
      const iSum = colOf(header, "Сумма");
      const iTime = colOf(header, "Время");
      for (const r of rows.slice(headIdx + 1)) {
        const date = isoDate(r[iDate]);
        if (!date) continue;
        const kind = clean(r[iKind]);
        const type = /продаж/i.test(kind) ? "SELL" : /покупк/i.test(kind) ? "BUY" : "";
        if (!type) {
          warnings.push(`Пропущена сделка «${kind}» от ${date}: неизвестный вид`);
          continue;
        }
        const qty = num(r[iQty]);
        const price = num(r[iPrice]);
        const gross = iSum >= 0 ? num(r[iSum]) : NaN;
        ops.push({
          date,
          time: iTime >= 0 ? clean(r[iTime]) : undefined,
          type,
          ticker: clean(r[iCode]).toUpperCase(),
          quantity: qty,
          price,
          gross: Number.isFinite(gross) && gross > 0 ? gross : undefined,
          accruedInterest: iNkd >= 0 ? num(r[iNkd]) : 0,
          amount: 0,
          fee: num(r[iFeeB]) + num(r[iFeeE]),
          currency: "RUB",
          external: false,
          source: "Сбербанк",
          note: `Сделка${qty ? " · " + qty + " шт. по " + price : ""}${num(r[iNkd]) ? " · НКД " + num(r[iNkd]) : ""}`,
        });
      }
      continue;
    }

    /* движение денег: Дата | Площадка | Описание | Валюта | Зачисление | Списание */
    if (has(header, "Дата", "Описание операции", "Сумма зачисления")) {
      const iDate = colOf(header, "Дата");
      const iKind = colOf(header, "Описание операции");
      const iIn = colOf(header, "Сумма зачисления");
      const iOut = colOf(header, "Сумма списания");
      const iCur = colOf(header, "Валюта");
      const iSite = colOf(header, "Торговая площадка");
      for (const r of rows.slice(headIdx + 1)) {
        const date = isoDate(r[iDate]);
        if (!date) continue;
        const kind = clean(r[iKind]);
        const inSum = num(r[iIn]);
        const outSum = num(r[iOut]);
        const amount = inSum > 0 ? inSum : -outSum;
        if (!amount) continue;
        const site = clean(r[iSite]);
        const currency = clean(r[iCur]) || "RUB";

        if (/амортизац/i.test(kind)) {
          const ticker = matchTicker(kind.match(/\(амортизация\s+(.+?)\)/i)?.[1] || "", securities, byName);
          ops.push({ date, type: "AMORTISATION", ticker, quantity: 0, price: 0, amount, fee: 0, currency, external: false, note: kind });
        } else if (/дивиденд/i.test(kind)) {
          const name = kind.replace(/Зачисление дивидендов\s*/i, "").replace(/\.\s*Налог удержан\.?/i, "");
          const ticker = matchTicker(name, securities, byName);
          if (!ticker) warnings.push(`Дивиденд от ${date}: тикер «${name}» не найден в справочнике`);
          ops.push({ date, type: "DIVIDEND", ticker, quantity: 0, price: 0, amount, fee: 0, currency, external: false, note: clean(kind) });
        } else if (/^сделка от|^комисси|^налог|^удержан/i.test(kind)) {
          ops.push({ date, type: "CASH_OUT", ticker: "", quantity: 0, price: 0, amount, fee: 0, currency, external: false, note: kind });
        } else if (/перевод/i.test(kind)) {
          ops.push({ date, type: amount > 0 ? "CASH_IN" : "CASH_OUT", ticker: "", quantity: 0, price: 0, amount, fee: 0, currency, external: true, note: kind });
        } else if (/зачисление|пополнение|ввод/i.test(kind)) {
          ops.push({ date, type: "CASH_IN", ticker: "", quantity: 0, price: 0, amount, fee: 0, currency, external: true, note: kind });
        } else if (/списание|вывод/i.test(kind)) {
          ops.push({ date, type: "CASH_OUT", ticker: "", quantity: 0, price: 0, amount, fee: 0, currency, external: true, note: kind });
        } else {
          if (!site) warnings.push(`Операция «${kind}» от ${date} не распознана`);
          ops.push({ date, type: amount > 0 ? "CASH_IN" : "CASH_OUT", ticker: "", quantity: 0, price: 0, amount, fee: 0, currency, external: false, note: kind });
        }
      }
      continue;
    }

    /* выплаты дохода от эмитента: Дата | Площадка | Описание | Валюта | Сумма */
    if (has(header, "Дата", "Описание операции", "Сумма") && colOf(header, "Сумма зачисления") < 0) {
      const iDate = colOf(header, "Дата");
      const iKind = colOf(header, "Описание операции");
      const iSum = colOf(header, "Сумма");
      for (const r of rows.slice(headIdx + 1)) {
        const date = isoDate(r[iDate]);
        const amount = num(r[iSum]);
        if (!date || !amount) continue;
        const kind = clean(r[iKind]);
        const name = kind.replace(/Зачисление дивидендов\s*/i, "").replace(/\.\s*Налог удержан\.?/i, "");
        const ticker = matchTicker(name, securities, byName);
        if (ops.some((o) => o.type === "DIVIDEND" && o.date === date && Math.abs(o.amount - amount) < 0.01 && (!ticker || !o.ticker || o.ticker === ticker))) continue;
        ops.push({
          date,
          type: "DIVIDEND",
          ticker,
          quantity: 0,
          price: 0,
          amount,
          fee: 0,
          currency: "RUB",
          external: false,
          source: "Сбербанк",
          incomeType: "DIVIDEND",
          note: "Дивиденд по отчёту брокера (налог удержан)",
        });
      }
    }
  }

  /* Корпоративные действия: количество на конец периода не объясняется
     сделками — значит было дробление или консолидация. Соотношение считаем
     арифметически, поэтому формулировка в отчёте не важна. */
  const traded = new Map<string, number>();
  for (const o of ops)
    if (o.type === "BUY" || o.type === "SELL")
      traded.set(
        o.ticker,
        (traded.get(o.ticker) || 0) + (o.type === "BUY" ? o.quantity : -o.quantity),
      );
  const lastDate = ops.map((o) => o.date).sort().pop() || "";
  for (const [isin, m] of qtyMoves) {
    const ticker = isinToTicker.get(isin) || isin;
    const expected = m.start + (traded.get(ticker) || 0);
    if (expected <= 0 || Math.abs(m.end - expected) < 1e-4) continue;
    const ratio = m.end / expected;
    if (!(ratio > 0) || Math.abs(ratio - 1) < 1e-6) continue;
    ops.push({
      date: lastDate,
      type: "SPLIT",
      ticker,
      quantity: Math.round(ratio * 1e6) / 1e6,
      price: 0,
      amount: 0,
      fee: 0,
      currency: "RUB",
      external: false,
      note: `Корпоративное действие: ${m.start} → ${m.end} (коэффициент ${Math.round(ratio * 1000) / 1000})`,
    });
    warnings.push(`Корпоративное действие по ${ticker}: ${m.start} → ${m.end}`);
  }

  const dates = ops.map((o) => o.date).sort();
  return {
    broker: "Сбербанк" + (contract ? ` · ${contract}` : ""),
    period: { from: dates[0] || "", to: dates[dates.length - 1] || "" },
    ops,
    warnings: [...new Set(warnings)].slice(0, 20),
  };
}

export const isSber = (html: string) =>
  /Отчет брокера/i.test(html) && /Движение денежных средств за период/i.test(html);
