export type Asset = {
  ticker: string;
  name: string;
  kind: string;
  sector: string;
  quantity: number;
  value: number;
  cost: number;
  trend: number[];
  figi?: string;
  isin?: string;
  lot?: number;
  priceType?: string;
  priceTime?: string;
};
export type EventItem = {
  id: string;
  ticker: string;
  title: string;
  type: string;
  date: string;
  amount: number;
  note: string;
  basis?: "gross" | "net";
  gross?: number | null;
  net?: number | null;
  withheld?: number;
  paymentDate?: string | null;
  recordDate?: string | null;
  paymentUnknown?: boolean;
  source?: string;
};
export type Trade = {
  ticker: string;
  date: string;
  type: string;
  quantity: number;
  price: number;
};
export type Demo = {
  holdings: Asset[];
  events: EventItem[];
  series: Record<string, number[]>;
  trades: Trade[];
  asof: string;
};
export type Goal = {
  amount: number;
  monthly: number;
  rate: number;
  yield: number;
  growth: number;
  kind: string;
  scenario: string;
};
export type Report = { name: string; date: string; count: number; id: string };
/** Строка журнала операций: сделки, выплаты, движения денег. */
export type OpItem = {
  id: string;
  date: string;
  type: string;
  ticker: string;
  quantity: number;
  price: number;
  amount: number;
  fee: number;
  currency: string;
  /** false — движение денег внутри счёта (расчёт по сделке, комиссия, налог). */
  external?: boolean;
  /** Денежный эффект операции; у сделки с отдельным расчётом может быть 0. */
  cashDelta?: number;
  externalFlow?: number;
  gross?: number;
  accruedInterest?: number;
  tax?: number;
  source?: string;
  accountId?: string;
  externalId?: string;
  time?: string;
  amountOriginal?: number;
  amountRub?: number | null;
};
/** Границы периода графика и сумма пополнений внутри него. */
export type PeriodMeta = {
  from: string;
  to: string;
  points: number;
  flow: number;
};
/** Объявленная будущая выплата. */
export type FuturePayment = {
  id: string;
  date: string;
  ticker: string;
  title: string;
  type: string;
  amount: number;
  note?: string;
  basis?: "gross" | "net";
  gross?: number | null;
  net?: number | null;
  withheld?: number;
  perUnit?: number;
  source?: string;
  paymentDate?: string | null;
  recordDate?: string | null;
  paymentUnknown?: boolean;
};
/** Фактическая выплата из отчёта брокера. */
export type IncomeItem = {
  id: string;
  date: string;
  ticker: string;
  type: string;
  amount: number;
  /** Сумма в рублях по курсу ЦБ на дату выплаты. */
  amountRub?: number;
  tax: number;
  /** Налог в рублях: для валютных выплат отличается от суммы в валюте. */
  taxRub?: number;
  currency: string;
};
/** Цель из списка «План»: срок и сколько откладывать в месяц. */
export type GoalItem = {
  id: string;
  name: string;
  amount: number;
  date: string;
  current: number;
  rate: number;
};
export type TargetItem = { ticker: string; weight: number };
export type WatchItem = { ticker: string; note: string; target: number | null; added: string };
export type Personal = {
  portfolioId?: string;
  portfolioRevision?: number;
  datedSeries?: Record<string, { date: string; value: number; adj: number }[]>;
  analyticsStatus?: string;
  analyticsCoverage?: { instruments: number; withHistory: number; status: string };
  snapshotComplete?: boolean;
  cashBalances?: Record<string, number>;
  holdings?: Asset[];
  trades?: Trade[];
  ops?: OpItem[];
  income?: IncomeItem[];
  events?: EventItem[];
  future?: FuturePayment[];
  periodMeta?: Record<string, PeriodMeta>;
  series?: Record<string, number[]>;
  /** Индекс доходности, очищенный от пополнений и выводов. */
  seriesAdj?: Record<string, number[]>;
  /** Доходность по месяцам, % (из индекса без пополнений). */
  monthly?: { month: string; pct: number }[];
  reports?: Report[];
  favorites?: string[];
  goal?: Goal;
  goals?: GoalItem[];
  targets?: TargetItem[];
  watchlist?: WatchItem[];
  syncDays?: number;
  syncEvery?: number;
  syncEnabled?: boolean;
  notifyMovePct?: number;
  tax?: number;
  useTax?: boolean;
  rf?: number;
  mode?: string;
  priceDate?: string;
  /** Настройка автообновления данных. */
  refresh?: { enabled: boolean; hours: number; minutes: number };
  priceSource?: string;
  priceType?: string;
  priceTime?: string;
  cash?: number;
  cashFx?: Record<string, number>;
  fx?: { date: string | null; USD: number | null; CNY: number | null; EUR: number | null; source: string | null };
  totals?: {
    value: number;
    cost: number;
    cash: number;
    dividends: number;
    coupons: number;
    fees: number;
    invested: number;
    withdrawn: number;
    /** Вложено минус выводы: то, что показывает карточка «Вложено». */
    netInvested: number;
  };
  asof?: string;
  first?: string;
  importedAt?: string;
  source?: string;
  broker?: string;
  operationsComplete?: boolean;
  operationsReason?: string;
};
/* Неразрывный пробел перед ₽: символ не должен переноситься на новую строку. */
export const rub = (v: number, d = 0) =>
  new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: d,
    minimumFractionDigits: d,
  }).format(v) + "\u00A0₽";
export const num = (v: number, d = 0) =>
  new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: d,
    minimumFractionDigits: d,
  }).format(v);
export const pct = (v: number) => `${v >= 0 ? "+" : ""}${num(v, 2)}%`;
export const sum = (a: Asset[]) => a.reduce((v, i) => v + i.value, 0);
export const kinds = ["Акции", "Облигации", "Фонды", "Кэш"];
export const colors = ["#628eff", "#a28ae6", "#ef9a85", "#55bead"];
export const defaultGoal: Goal = {
  amount: 5000000,
  monthly: 25000,
  rate: 9,
  yield: 5,
  growth: 2,
  kind: "Стоимость портфеля",
  scenario: "С пополнениями",
};
/* Ключ устройства выдаёт сервер: он приходит в разметке страницы, из ссылки
   (?key=…) или через /api/device с локального адреса. Свой ключ не
   генерируем — сервер принимает только выданный. */
export function key() {
  let x = localStorage.getItem("pf_device_key") || "";
  if (x) return x;
  const injected = (globalThis as { __PF_DEVICE_KEY__?: string })
    .__PF_DEVICE_KEY__;
  if (injected) x = injected;
  if (!x && typeof location !== "undefined") {
    x = new URL(location.href).searchParams.get("key") || "";
  }
  if (x) localStorage.setItem("pf_device_key", x);
  return x;
}

/** Догружает ключ с сервера, если страница открыта без него (локально). */
export async function ensureKey() {
  if (key()) return;
  try {
    const r = await fetch("/api/device");
    if (r.ok) {
      const d = await r.json();
      if (d.key) localStorage.setItem("pf_device_key", d.key);
    }
  } catch {
    /* сервер недоступен — ошибка покажется при загрузке данных */
  }
}
export const headers = () => ({
  "Content-Type": "application/json",
  Authorization: "Bearer " + key(),
});
export function csv(name: string, rows: (string | number)[][]) {
  const sanitize = (v: string | number) =>
    '"' +
    String(v)
      .replace(/^[=+@-]/, "'$&")
      .replaceAll('"', '""') +
    '"';
  const u = URL.createObjectURL(
    new Blob(
      ["\uFEFF" + rows.map((r) => r.map(sanitize).join(";")).join("\r\n")],
      { type: "text/csv;charset=utf-8" },
    ),
  );
  const a = document.createElement("a");
  a.href = u;
  a.download = name + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 3000);
}
export function dateText(
  s: string,
  opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "long" },
) {
  return new Date(s.length === 10 ? s + "T12:00:00" : s).toLocaleDateString(
    "ru-RU",
    opts,
  );
}
export function forecast(total: number, g: Goal) {
  let value = total,
    yieldRate = g.yield / 100;
  const years: { year: number; value: number; income: number }[] = [];
  const check = () =>
    g.kind === "Стоимость портфеля"
      ? value >= g.amount
      : value * yieldRate >= g.amount;
  let attained = check() ? 0 : -1;
  for (let m = 1; m <= 600; m++) {
    value *= Math.pow(1 + g.rate / 100, 1 / 12);
    if (g.scenario !== "Без реинвестирования")
      value += (value * yieldRate) / 12;
    if (g.scenario === "С пополнениями") value += g.monthly;
    yieldRate *= Math.pow(1 + g.growth / 100, 1 / 12);
    if (m % 12 === 0)
      years.push({
        year: new Date().getFullYear() + m / 12,
        value,
        income: value * yieldRate,
      });
    if (attained < 0 && check()) attained = m;
  }
  return { attained, years };
}
/** Торговых дней в году: на них нормируются риск-метрики. */
const TRADING_DAYS = 252;

export function risk(series: number[], rf: number) {
  if (!Array.isArray(series) || series.length < 3) {
    return { vol: null, dd: null, sharpe: null, sortino: null, minPoints: 3 };
  }
  const r = series.slice(1).map((v, i) => v / series[i] - 1).filter(Number.isFinite);
  if (r.length < 2) return { vol: null, dd: null, sharpe: null, sortino: null, minPoints: 3 };
  const avg = r.reduce((a, b) => a + b, 0) / r.length;
  const vol = Math.sqrt(r.reduce((s, n) => s + (n - avg) ** 2, 0) / Math.max(r.length - 1, 1)) * Math.sqrt(TRADING_DAYS);
  const down = Math.sqrt(r.reduce((s, n) => s + Math.min(n, 0) ** 2, 0) / r.length) * Math.sqrt(TRADING_DAYS);
  let peak = series[0], dd = 0;
  for (const v of series) {
    if (!Number.isFinite(v)) continue;
    peak = Math.max(peak, v);
    if (peak > 0) dd = Math.min(dd, v / peak - 1);
  }
  const excess = avg * TRADING_DAYS - rf / 100;
  return {
    vol: vol * 100,
    dd: dd * 100,
    sharpe: vol > 1e-9 ? excess / vol : null,
    sortino: down > 1e-9 ? excess / down : null,
    minPoints: 3,
  };
}
