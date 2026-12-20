/**
 * Отчёт Т-Инвестиций (xlsx, лист broker_rep): сделки, операции с деньгами,
 * справочник бумаг. Разбор идёт блоками секций, потому что отчёт постраничный
 * и между строками встречаются колонтитулы «2 из 18» и повторные заголовки.
 */
import * as XLSX from "xlsx";
import { clean, isoDate, num, type ImportOp, type ImportReport } from "./rows";

type Row = (string | number)[];

const isSection = (row: Row) => /^\d+(\.\d+)*\.?\s+[А-ЯЁA-Z]/.test(clean(row?.[0]));

function headerMap(row: Row, needles: string[]) {
  const map: Record<string, number> = {};
  row.forEach((v, i) => {
    const t = clean(v).toLowerCase();
    if (!t) return;
    for (const n of needles) if (map[n] === undefined && t.startsWith(n.toLowerCase())) map[n] = i;
  });
  return map;
}

const hasAll = (m: Record<string, number>, keys: string[]) => keys.every((k) => m[k] !== undefined);

export function parseTinvest(buffer: ArrayBuffer): ImportReport {
  const wb = XLSX.read(buffer, { type: "array" });
  const sheet = wb.Sheets["broker_rep"] || wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<Row>(sheet, { header: 1, defval: "", blankrows: false });

  const ops: ImportOp[] = [];
  const warnings: string[] = [];
  const securities = new Map<string, string>(); // ticker -> name
  const byIsin = new Map<string, string>();

  const blocks: { title: string; rows: Row[] }[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (!isSection(rows[i] || [])) continue;
    const title = clean(rows[i][0]);
    const block: Row[] = [];
    let j = i + 1;
    while (j < rows.length && !isSection(rows[j] || [])) block.push(rows[j++] || []);
    blocks.push({ title, rows: block });
    i = j - 1;
  }

  for (const { title, rows: block } of blocks) {
    if (/^4\.1/.test(title)) {
      let head: Record<string, number> | null = null;
      for (const row of block) {
        const m = headerMap(row, ["Наименование актива", "Код актива", "ISIN", "Тип", "Наименование эмитента"]);
        if (hasAll(m, ["Код актива", "Тип"])) {
          head = m;
          continue;
        }
        if (!head) continue;
        const ticker = clean(row[head["Код актива"]]);
        if (!ticker || /^\d/.test(ticker) || /код актива/i.test(ticker)) continue;
        securities.set(ticker, clean(row[head["Наименование актива"]]));
        const isin = clean(row[head["ISIN"]]);
        if (isin) byIsin.set(isin, ticker);
      }
      continue;
    }

    if (/^1\.1/.test(title)) {
      let head: Record<string, number> | null = null;
      for (const row of block) {
        const m = headerMap(row, [
          "Номер сделки",
          "Дата заключения",
          "Время",
          "Вид сделки",
          "Наименование актива",
          "Код актива",
          "Цена за единицу",
          "Количество",
          "Сумма (без НКД)",
          "Сумма сделки",
          "НКД",
          "Валюта расчетов",
          "Комиссия брокера",
          "Комиссия биржи",
          "Комиссия клир. центра",
        ]);
        if (hasAll(m, ["Номер сделки", "Дата заключения", "Код актива", "Вид сделки"])) {
          head = m;
          continue;
        }
        if (!head) continue;
        const deal = clean(row[head["Номер сделки"]]);
        if (!/^\d+$/.test(deal)) continue;
        const kind = clean(row[head["Вид сделки"]]);
        const type = /продаж/i.test(kind) ? "SELL" : /покупк/i.test(kind) ? "BUY" : "";
        const date = isoDate(row[head["Дата заключения"]]);
        const ticker = clean(row[head["Код актива"]]);
        if (!type || !date || !ticker) continue;
        const qty = num(row[head["Количество"]]);
        const price = num(row[head["Цена за единицу"]]);
        const gross = head["Сумма (без НКД)"] !== undefined
          ? num(row[head["Сумма (без НКД)"]])
          : head["Сумма сделки"] !== undefined
            ? num(row[head["Сумма сделки"]])
            : qty * price;
        if (!Number.isFinite(qty) || !Number.isFinite(price) || qty <= 0 || price < 0) {
          warnings.push(`Сделка ${deal} от ${date}: некорректное количество или цена`);
          continue;
        }
        ops.push({
          date,
          time: head["Время"] !== undefined ? clean(row[head["Время"]]) : undefined,
          type,
          ticker,
          quantity: qty,
          price,
          gross: Number.isFinite(gross) ? gross : qty * price,
          accruedInterest: head["НКД"] !== undefined ? num(row[head["НКД"]]) : 0,
          amount: 0,
          fee:
            num(row[head["Комиссия брокера"]]) +
            num(row[head["Комиссия биржи"]]) +
            num(row[head["Комиссия клир. центра"]]),
          currency: clean(row[head["Валюта расчетов"]]) || "RUB",
          external: false,
          externalId: "tin-trade-" + deal,
          source: "Т-Инвест",
          note: `${qty} шт. по ${price}`,
        });
      }
      continue;
    }

    if (/^2\./.test(title)) {
      let head: Record<string, number> | null = null;
      for (const row of block) {
        const m = headerMap(row, ["Дата", "Время", "Дата исполнения", "Операция", "Валюта", "Сумма зачисления", "Сумма списания", "Примечание"]);
        if (hasAll(m, ["Операция", "Сумма зачисления", "Сумма списания"])) {
          head = m;
          continue;
        }
        if (!head) continue;
        const date = isoDate(row[head["Дата"]]) || isoDate(row[head["Дата исполнения"]]);
        const kind = clean(row[head["Операция"]]);
        if (!date || !kind) continue;
        const inSum = num(row[head["Сумма зачисления"]]);
        const outSum = num(row[head["Сумма списания"]]);
        const amount = inSum > 0 ? inSum : -outSum;
        if (!amount) continue;
        const note = clean(row[head["Примечание"]]);

        if (/выплата доходов/i.test(kind)) {
          const isin = (note.match(/ISIN:\s*([A-Z0-9]+)/i) || [])[1] || "";
          const ticker = byIsin.get(isin) || isin;
          const coupon = /облигаци|купон/i.test(note);
          ops.push({
            date,
            time: head["Время"] !== undefined ? clean(row[head["Время"]]) : undefined,
            type: "DIVIDEND",
            incomeType: coupon ? "COUPON" : "DIVIDEND",
            ticker,
            quantity: 0,
            price: 0,
            amount,
            fee: 0,
            tax: 0,
            currency: clean(row[head["Валюта"]]) || "RUB",
            external: false,
            source: "Т-Инвест",
            externalId: clean(note.match(/Референс КД:\s*([A-Za-z0-9-]+)/)?.[1] || ""),
            note: coupon ? "Купон" : "Дивиденд",
          });
        } else {
          const cashTime = head["Время"] !== undefined ? clean(row[head["Время"]]) : undefined;
          const cashCurrency = clean(row[head["Валюта"]]) || "RUB";
          const common = { date, time: cashTime, ticker: "", quantity: 0, price: 0, amount, fee: 0, currency: cashCurrency, source: "Т-Инвест", note: kind, externalId: clean(kind) + "-" + date + "-" + cashTime + "-" + amount };
          if (/^покупка\/продажа|^комисси|^налог/i.test(kind)) {
            ops.push({ ...common, type: "CASH_OUT", external: false });
          } else if (/пополнение|ввод|зачисление денежных/i.test(kind)) {
            ops.push({ ...common, type: "CASH_IN", external: true });
          } else if (/вывод|списание денежных/i.test(kind)) {
            ops.push({ ...common, type: "CASH_OUT", external: true });
          } else {
            warnings.push(`Операция «${kind}» от ${date} не распознана — считаю внутренней`);
            ops.push({ ...common, type: amount > 0 ? "CASH_IN" : "CASH_OUT", external: false });
          }
        }
      }
    }
  }

  const dates = ops.map((o) => o.date).sort();
  return {
    broker: "Т-Инвестиции",
    period: { from: dates[0] || "", to: dates[dates.length - 1] || "" },
    ops,
    warnings: [...new Set(warnings)],
  };
}
