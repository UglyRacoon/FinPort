import type { Asset, FuturePayment, IncomeItem, OpItem } from "./model";

/** Внешнее движение денег: пополнение (+) или вывод (−). */
export type Flow = { date: string; amount: number };

const sum = (a: number[]) => a.reduce((s, v) => s + v, 0);
const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

export const holdingsValue = (holdings: Asset[] = []) =>
  round(sum(holdings.map((h) => h.value)));

/** Внешнее ли движение: пополнение или вывод денег инвестора.
 *  Расчёты по сделкам, комиссии и налоги тоже двигают кэш, но вложенный
 *  капитал не меняют — иначе прибыль и XIRR считаются по фиктивным потокам. */
const isExternal = (o: OpItem) => o.external !== false;

/** Вложено = все пополнения минус все выводы с брокерского счёта.
 *  В журнале у пополнения сумма положительная, у вывода — отрицательная. */
export const netInvested = (ops: OpItem[] = []) =>
  round(
    sum(
      ops
        .filter(
          (o) =>
            (o.type === "Пополнение" || o.type === "Вывод") && isExternal(o),
        )
        .map((o) => (Number.isFinite(o.amount) ? o.amount : 0)),
    ),
  );

/** Потоки денег для XIRR: только вводы (−) и выводы (+) средств. */
export function flowsFrom(ops: OpItem[] = []): Flow[] {
  const out: Flow[] = [];
  for (const o of ops) {
    if (o.type !== "Пополнение" && o.type !== "Вывод") continue;
    if (!isExternal(o)) continue;
    const v = Math.abs(o.amount || 0);
    if (v <= 0.004) continue;
    out.push({ date: o.date, amount: o.type === "Пополнение" ? -v : v });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

const days365 = (a: string, b: string) =>
  (Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000 / 365;

/**
 * XIRR (ЧИСТВНДОХ): ставка, при которой чистая приведённая стоимость потоков
 * равна нулю. Возвращает годовую ставку в процентах либо null.
 */
export function xirr(
  flows: Flow[],
  finalValue: number,
  finalDate: string,
): number | null {
  const cs = [
    ...flows,
    ...(Number.isFinite(finalValue) && finalValue > 0
      ? [{ date: finalDate, amount: finalValue }]
      : []),
  ];
  if (cs.length < 2) return null;
  const hasNeg = cs.some((c) => c.amount < 0);
  const hasPos = cs.some((c) => c.amount > 0);
  if (!hasNeg || !hasPos) return null;
  const t0 = cs[0].date;
  const npv = (rate: number) =>
    cs.reduce(
      (s, c) => s + c.amount / Math.pow(1 + rate, days365(t0, c.date)),
      0,
    );
  // Ньютон с запасным делением пополам: у потока бывают разрывы дат.
  let rate = 0.1;
  for (let i = 0; i < 100; i++) {
    const f = npv(rate);
    const h = 1e-6;
    const d = (npv(rate + h) - f) / h;
    if (!Number.isFinite(d) || d === 0) break;
    const next = rate - f / d;
    if (!Number.isFinite(next) || next <= -0.9999) break;
    if (Math.abs(next - rate) < 1e-9) return next * 100;
    rate = next;
  }
  let lo = -0.9999;
  let hi = 10;
  let flo = npv(lo);
  let fhi = npv(hi);
  if (flo * fhi > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fm = npv(mid);
    if (Math.abs(fm) < 1e-9) return mid * 100;
    if (flo * fm <= 0) {
      hi = mid;
      fhi = fm;
    } else {
      lo = mid;
      flo = fm;
    }
  }
  return ((lo + hi) / 2) * 100;
}

/**
 * Правило Snowball: при сроке меньше года XIRR пересчитывается в доходность
 * за период (умножается на число дней и делится на 365).
 */
export function annualizedOrPeriod(
  rate: number | null,
  from: string,
  to: string,
): { value: number | null; basis: "annual" | "period" } {
  if (rate == null) return { value: null, basis: "annual" };
  const days =
    (Date.parse(to + "T12:00:00Z") - Date.parse(from + "T12:00:00Z")) / 86400000;
  if (days < 365 && days > 0)
    return { value: (rate * days) / 365, basis: "period" };
  return { value: rate, basis: "annual" };
}

/** Пассивный доход: только регулярные выплаты за будущие 12 месяцев. */
export function passiveIncome(
  future: FuturePayment[] = [],
  taxRate = 13,
  positionValue = 0,
) {
  const regular = future.filter((f) =>
    ["Дивиденды", "Купон"].includes(f.type),
  );
  const gross = round(sum(regular.map((f) => f.amount)));
  const net = round(gross * (1 - taxRate / 100));
  return {
    gross,
    net,
    monthly: round(net / 12),
    yieldPct: positionValue > 0 ? (net / positionValue) * 100 : 0,
    count: regular.length,
  };
}

/** Получено фактически за последние 12 месяцев, после налога.
 *  Только дивиденды и купоны: амортизации и погашения — возврат номинала,
 *  а не доход. */
export function receivedLastYear(
  income: IncomeItem[] = [],
  asOf: string,
  months = 12,
) {
  const to = Date.parse(asOf + "T12:00:00Z");
  const from = new Date(to);
  from.setUTCMonth(from.getUTCMonth() - months);
  let gross = 0;
  let net = 0;
  let count = 0;
  for (const i of income) {
    if (!["Дивиденды", "Купон"].includes(i.type)) continue;
    const t = Date.parse(i.date + "T12:00:00Z");
    if (!(t >= from.getTime() && t <= to)) continue;
    /* amountRub/taxRub считает импортёр по курсу ЦБ: складывать доллары
       и юани как рубли нельзя. */
    gross += i.amountRub ?? i.amount;
    net += (i.amountRub ?? i.amount) - (i.taxRub ?? i.tax);
    count++;
  }
  return { gross: round(gross), net: round(net), count };
}
