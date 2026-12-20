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
  externalId?: string;
  executionId?: string;
  accountId?: string;
  time?: string;
  gross?: number;
  accruedInterest?: number;
  priceUnit?: string;
  tax?: number;
  cashDelta?: number;
  incomeType?: string;
  source?: string;
  rawRef?: string;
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
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  let s = clean(v);
  if (!s) return 0;
  if (/^[—–-]$/.test(s)) return 0;
  const negParen = /^\(.*\)$/.test(s);
  s = s
    .replace(/[\u2212\u2012\u2013\u2014]/g, "-")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/[^0-9.,+-]/g, "");
  if (!s) return NaN;
  const hasDot = s.includes(".");
  const hasComma = s.includes(",");
  if (hasDot && hasComma) {
    const dec = s.lastIndexOf(".") > s.lastIndexOf(",") ? "." : ",";
    const thousands = dec === "." ? "," : ".";
    s = s.split(thousands).join("").replace(dec, ".");
  } else if (hasComma) {
    const parts = s.split(",");
    /* 1,234 / 1,234,567 — тысячи; 12,5 — десятичная запятая */
    if (parts.length > 1 && parts.slice(1).every((p) => /^\d{3}$/.test(p)) && /^\d{1,3}$/.test(parts[0])) {
      s = parts.join("");
    } else {
      s = parts.join(".");
    }
  } else if (hasDot) {
    const parts = s.split(".");
    if (parts.length > 2 && parts.slice(1).every((p) => /^\d{3}$/.test(p))) s = parts.join("");
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return NaN;
  return negParen ? -Math.abs(n) : n;
}

export const isoDate = (v: unknown): string => {
  if (typeof v === "number" && Number.isFinite(v)) return excelDate(v);
  const s = clean(v);
  if (!s) return "";
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (n > 20000 && n < 90000) return excelDate(n);
  }
  let y = 0, m = 0, d = 0;
  let match = s.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (match) [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else {
    match = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/);
    if (match) [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
    else return "";
  }
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) return "";
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};

/** Серийная дата Excel (система 1900, с учётом её високосной ошибки). */
function excelDate(serial: number): string {
  if (!Number.isFinite(serial) || serial < 1) return "";
  const ms = Math.round(serial) * 86400000;
  const dt = new Date(Date.UTC(1899, 11, 30) + ms);
  if (Number.isNaN(dt.getTime())) return "";
  return dt.toISOString().slice(0, 10);
}

/** Ключ дедупликации: операция с тем же ключом второй раз не импортируется. */
export const opKey = (o: ImportOp) => {
  const type = o.type;
  const cash = type === "CASH_IN" || type === "CASH_OUT";
  const trade = type === "BUY" || type === "SELL";
  const id = String(o.externalId || o.executionId || "").trim();
  return [
    o.date,
    type,
    o.accountId || "",
    String(o.currency || "RUB").toUpperCase(),
    cash ? "" : clean(o.ticker).toUpperCase(),
    cash ? "" : Number(o.quantity || 0).toFixed(4),
    cash ? "" : Number(o.price || 0).toFixed(4),
    trade ? "" : Number(o.amount || 0).toFixed(2),
    cash ? "" : clean(o.note || "").slice(0, 40),
    id ? "id:" + id : "",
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
