/**
 * Канонические строки импорта: сюда приводят отчёты все адаптеры,
 * отсюда их понимает сервер (слияние с дедупликацией).
 */
export type ImportOp = {
  date: string;
  /** BUY | SELL | DIVIDEND | AMORTISATION | CASH_IN | CASH_OUT | SPLIT */
  type: string;
  ticker: string;
  quantity: number;
  price: number;
  /** Денежный эффект для кассы; у сделок 0 — деньги идут отдельной строкой. */
  amount: number;
  fee: number;
  currency: string;
  /** false — движение внутри счёта (расчёт по сделке, комиссия, налог). */
  external: boolean;
  note: string;
};

export type ImportReport = {
  broker: string;
  period: { from: string; to: string };
  ops: ImportOp[];
  warnings: string[];
};

export const clean = (v: unknown) =>
  String(v ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function num(v: string | number | null | undefined): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  let s = clean(v).replace(/\s/g, "");
  if (!s) return 0;
  if (s.includes(",") && s.includes(".")) s = s.replace(/,/g, "");
  else if (s.includes(",")) s = s.replace(",", ".");
  s = s.replace(/[^\d.-]/g, "");
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

export const isoDate = (v: unknown): string => {
  const s = clean(v);
  const m = s.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return iso ? iso[0] : "";
};

/** Ключ дедупликации: операция с тем же ключом второй раз не импортируется. */
export const opKey = (o: {
  date: string;
  type: string;
  ticker: string;
  quantity: number;
  price: number;
  amount: number;
  note?: string;
}) => {
  const cash = o.type === "CASH_IN" || o.type === "CASH_OUT";
  const trade = o.type === "BUY" || o.type === "SELL";
  return [
    o.date,
    o.type,
    cash ? "" : clean(o.ticker).toUpperCase(),
    cash ? "" : o.quantity.toFixed(4),
    cash ? "" : o.price.toFixed(4),
    trade ? "" : o.amount.toFixed(2),
    cash ? "" : clean(o.note || "").slice(0, 40),
  ].join("|");
};

/** Короткая сводка для экрана подтверждения. */
export function summarize(ops: ImportOp[]) {
  const byType = new Map<string, { count: number; amount: number }>();
  for (const o of ops) {
    const cur = byType.get(o.type) || { count: 0, amount: 0 };
    cur.count++;
    cur.amount += o.amount;
    byType.set(o.type, cur);
  }
  const dates = ops.map((o) => o.date).sort();
  return {
    count: ops.length,
    from: dates[0] || "",
    to: dates[dates.length - 1] || "",
    byType: [...byType.entries()]
      .map(([type, v]) => ({ type, count: v.count, amount: Math.round(v.amount * 100) / 100 }))
      .sort((a, b) => b.count - a.count),
  };
}
