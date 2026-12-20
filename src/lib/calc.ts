import type { Asset, FuturePayment, IncomeItem, OpItem } from "./model";

/** Внешнее движение денег: пополнение (+) или вывод (−). */
export type Flow = { date: string; amount: number };

const sum = (a: number[]) => a.reduce((s, v) => s + v, 0);
const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const D = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export const holdingsValue = (holdings: Asset[] = []) =>
  round(sum(holdings.map((h) => D(h.value))));

/** Внешнее ли движение: пополнение или вывод денег инвестора. */
const isExternal = (o: OpItem) => o.external !== false;

/** Рублёвая сумма операции: валютная без курса не превращается в рубли 1:1. */
const baseAmount = (o: OpItem): number | null => {
  const cur = String(o.currency || "RUB").toUpperCase();
  if (cur === "RUB" || cur === "SUR") return Number.isFinite(Number(o.amount)) ? Number(o.amount) : 0;
  if (o.amountRub !== undefined && o.amountRub !== null && Number.isFinite(Number(o.amountRub))) {
    return Number(o.amountRub);
  }
  return null;
};

/** Вложено = все пополнения минус все выводы с брокерского счёта. */
export const netInvested = (ops: OpItem[] = []) =>
  round(
    sum(
      ops
        .filter(
          (o) =>
            (o.type === "Пополнение" || o.type === "Вывод") && isExternal(o),
        )
        .map((o) => baseAmount(o) ?? 0),
    ),
  );

/** Потоки денег для XIRR: только вводы (−) и выводы (+) средств. */
export function flowsFrom(ops: OpItem[] = []): Flow[] {
  const out: Flow[] = [];
  for (const o of ops) {
    if (o.type !== "Пополнение" && o.type !== "Вывод") continue;
    if (!isExternal(o)) continue;
    const base = baseAmount(o);
    if (base === null) continue;
    const v = Math.abs(base || 0);
    if (v <= 0.004) continue;
    out.push({ date: normalizeDate(o.date), amount: o.type === "Пополнение" ? -v : v });
  }
  return out.filter((f) => f.date).sort((a, b) => a.date.localeCompare(b.date));
}

/** ISO-дата без времени; невалидные даты возвращают "". */
export const normalizeDate = (value: unknown): string => {
  const s = String(value ?? "").trim();
  if (!s) return "";
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return "";
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(iso + "T12:00:00Z");
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10) === iso ? iso : "";
};

const dayNumber = (iso: string) => Date.parse(iso + "T12:00:00Z") / 86400000;

/**
 * XIRR (ЧИСТВНДОХ): ставка, при которой NPV потоков равна нулю.
 * Возвращает годовую ставку в процентах либо null, если ставка не определена
 * (невалидные даты, один день, нет знаков, нет сходимости/остаток NPV велик).
 */
export function xirr(
  flows: Flow[],
  finalValue: number,
  finalDate: string,
): number | null {
  const date = normalizeDate(finalDate);
  if (!date) return null;
  const cleaned: Flow[] = [];
  for (const f of flows) {
    const d = normalizeDate(f.date);
    if (!d || !Number.isFinite(Number(f.amount))) return null;
    if (Number(f.amount) !== 0) cleaned.push({ date: d, amount: Number(f.amount) });
  }
  if (Number.isFinite(finalValue) && finalValue > 0) {
    cleaned.push({ date, amount: finalValue });
  }
  if (cleaned.length < 2) return null;
  /* Группируем потоки одного дня. */
  const byDay = new Map<string, number>();
  for (const f of cleaned) byDay.set(f.date, (byDay.get(f.date) || 0) + f.amount);
  const cs = [...byDay.entries()]
    .map(([d, amount]) => ({ date: d, amount }))
    .filter((c) => Math.abs(c.amount) > 1e-9)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (cs.length < 2) return null;
  if (cs.some((c) => c.date > date)) return null;
  const hasNeg = cs.some((c) => c.amount < 0);
  const hasPos = cs.some((c) => c.amount > 0);
  if (!hasNeg || !hasPos) return null;
  const t0 = cs[0].date;
  const horizon = dayNumber(date) - dayNumber(t0);
  if (!(horizon > 0)) return null;
  const npv = (rate: number) =>
    cs.reduce(
      (s, c) => s + c.amount / Math.pow(1 + rate, (dayNumber(c.date) - dayNumber(t0)) / 365),
      0,
    );
  const residual = (rate: number) => Math.abs(npv(rate));
  // Ньютон с запасной бисекцией.
  let rate = 0.1;
  for (let i = 0; i < 100; i++) {
    const f = npv(rate);
    if (!Number.isFinite(f)) break;
    const h = 1e-6;
    const d = (npv(rate + h) - f) / h;
    if (!Number.isFinite(d) || d === 0) break;
    const next = rate - f / d;
    if (!Number.isFinite(next) || next <= -0.9999) break;
    if (Math.abs(next - rate) < 1e-10) {
      return residual(next) <= Math.max(1e-6, Math.abs(cs.reduce((s, c) => s + Math.abs(c.amount), 0)) * 1e-7) ? next * 100 : null;
    }
    rate = next;
  }
  let lo = -0.9999;
  let hi = 10;
  let flo = npv(lo);
  let fhi = npv(hi);
  if (!Number.isFinite(flo) || !Number.isFinite(fhi) || flo * fhi > 0) {
    // расширяем верхнюю границу для очень больших ставок, но только конечную
    for (const h of [100, 1000, 10000]) {
      const f = npv(h);
      if (Number.isFinite(f) && flo * f <= 0) {
        hi = h;
        fhi = f;
        break;
      }
    }
    if (flo * fhi > 0) return null;
  }
  for (let i = 0; i < 250; i++) {
    const mid = (lo + hi) / 2;
    const fm = npv(mid);
    if (!Number.isFinite(fm)) return null;
    if (Math.abs(fm) < 1e-9) return residual(mid) <= 1e-6 ? mid * 100 : null;
    if (flo * fm <= 0) {
      hi = mid;
      fhi = fm;
    } else {
      lo = mid;
      flo = fm;
    }
  }
  const root = (lo + hi) / 2;
  const tolerance = Math.max(1e-6, Math.abs(cs.reduce((s, c) => s + Math.abs(c.amount), 0)) * 1e-6);
  return Number.isFinite(root) && residual(root) <= tolerance ? root * 100 : null;
}

/**
 * Правило Snowball: при сроке меньше года XIRR пересчитывается линейно
 * (умножается на число дней и делится на 365). Это не эффективная ставка;
 * в интерфейсе режим подписан явно.
 */
export function annualizedOrPeriod(
  rate: number | null,
  from: string,
  to: string,
): { value: number | null; basis: "annual" | "period" } {
  if (rate == null || !Number.isFinite(rate)) return { value: null, basis: "annual" };
  const f = normalizeDate(from);
  const t = normalizeDate(to);
  if (!f || !t) return { value: rate, basis: "annual" };
  const days = dayNumber(t) - dayNumber(f);
  if (days < 365 && days > 0)
    return { value: (rate * days) / 365, basis: "period" };
  return { value: rate, basis: "annual" };
}

/** Эффективная ставка за период из годовой: (1+r)^(дни/365)-1. */
export function effectiveOrPeriod(rate: number | null, from: string, to: string) {
  if (rate == null || !Number.isFinite(rate)) return null;
  const f = normalizeDate(from);
  const t = normalizeDate(to);
  if (!f || !t) return null;
  const days = dayNumber(t) - dayNumber(f);
  if (!(days > 0)) return null;
  if (days < 365) return (Math.pow(1 + rate / 100, days / 365) - 1) * 100;
  return rate;
}

/** Налоговое нетто выплаты с учётом basis (net уже после налога). */
export function paymentNet(
  p: Pick<FuturePayment, "amount" | "basis" | "gross" | "net" | "withheld">,
  taxRate: number,
): number {
  const amount = D(p.amount);
  const basis = p.basis ?? (p.net != null && p.gross == null ? "net" : "gross");
  if (basis === "net") return p.net != null ? D(p.net) : amount;
  if (p.net != null) return D(p.net);
  const gross = p.gross != null ? D(p.gross) : amount;
  return gross * (1 - D(taxRate) / 100);
}

/** Сумма до налога (для basis=net источник уже отдал нетто — не дорисовываем). */
export function paymentGross(
  p: Pick<FuturePayment, "amount" | "basis" | "gross" | "net">,
): number {
  const amount = D(p.amount);
  const basis = p.basis ?? (p.net != null && p.gross == null ? "net" : "gross");
  if (basis === "net") return p.gross != null ? D(p.gross) : p.net != null ? D(p.net) : amount;
  return p.gross != null ? D(p.gross) : amount;
}

/** Календарная дата со сдвигом на месяцы (с ограничением конца месяца). */
export function addMonthsCalendar(iso: string, months: number): string {
  const d = normalizeDate(iso);
  if (!d) return "";
  const [y, m, day] = d.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1, 12));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0, 12)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.toISOString().slice(0, 10);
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
  const gross = round(sum(regular.map((f) => paymentGross(f))));
  const net = round(sum(regular.map((f) => paymentNet(f, taxRate))));
  return {
    gross,
    net,
    monthly: round(net / 12),
    yieldPct: positionValue > 0 ? (net / positionValue) * 100 : 0,
    count: regular.length,
  };
}

/** Получено фактически за последние 12 месяцев, после налога. Окно (дата−12 мес, дата]. */
export function receivedLastYear(
  income: IncomeItem[] = [],
  asOf: string,
  months = 12,
) {
  const to = normalizeDate(asOf);
  if (!to) return { gross: 0, net: 0, count: 0 };
  const from = addMonthsCalendar(to, -months);
  let gross = 0;
  let net = 0;
  let count = 0;
  for (const i of income) {
    if (!["Дивиденды", "Купон"].includes(i.type)) continue;
    const d = normalizeDate(i.date);
    if (!d) continue;
    if (!(d > from && d <= to)) continue;
    gross += i.amountRub ?? i.amount;
    net += (i.amountRub ?? i.amount) - (i.taxRub ?? i.tax);
    count++;
  }
  return { gross: round(gross), net: round(net), count };
}
