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
};
export type EventItem = {
  id: string;
  ticker: string;
  title: string;
  type: string;
  date: string;
  amount: number;
  note: string;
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
};
/** Фактическая выплата из отчёта брокера. */
export type IncomeItem = {
  id: string;
  date: string;
  ticker: string;
  type: string;
  amount: number;
  tax: number;
  currency: string;
};
export type Personal = {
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
  tax?: number;
  useTax?: boolean;
  rf?: number;
  mode?: string;
  priceDate?: string;
  /** Настройка автообновления данных. */
  refresh?: { enabled: boolean; hours: number; minutes: number };
  priceSource?: string;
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
  };
  asof?: string;
  first?: string;
  importedAt?: string;
  source?: string;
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
export function key() {
  let x = localStorage.getItem("pf_device_key");
  if (!x) {
    x = Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("");
    localStorage.setItem("pf_device_key", x);
  }
  return x;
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
export function risk(series: number[], rf: number) {
  const r = series.slice(1).map((v, i) => v / series[i] - 1);
  const avg = r.reduce((a, b) => a + b, 0) / r.length;
  const vol =
    Math.sqrt(
      r.reduce((s, n) => s + (n - avg) ** 2, 0) / Math.max(r.length - 1, 1),
    ) * Math.sqrt(r.length);
  const down =
    Math.sqrt(r.reduce((s, n) => s + Math.min(n, 0) ** 2, 0) / r.length) *
    Math.sqrt(r.length);
  let peak = series[0],
    dd = 0;
  for (const v of series) {
    peak = Math.max(peak, v);
    dd = Math.min(dd, v / peak - 1);
  }
  return {
    vol: vol * 100,
    dd: dd * 100,
    sharpe: vol ? (avg * r.length - rf / 100) / vol : 0,
    sortino: down ? (avg * r.length - rf / 100) / down : 0,
  };
}
