import { useCallback, useMemo, useState } from "react";
import { ArrowRight, CalendarDays, HelpCircle, Info, Layers3 } from "lucide-react";
import {
  type Asset,
  type EventItem,
  type FuturePayment,
  rub,
  num,
  dateText,
} from "../lib/model";
import { addMonthsCalendar, paymentGross, paymentNet } from "../lib/calc";

type Passive = {
  gross: number;
  net: number;
  monthly: number;
  yieldPct: number;
  count: number;
};
type Received = { gross: number; net: number; count: number };

const TIP = {
  passive:
    "Ожидаемые дивиденды и купоны за 12 месяцев вперёд. Учитываются только регулярные выплаты: специальные дивиденды, амортизации и погашения облигаций не входят. Суммы после налога 13%. Валютные бумаги пересчитаны в рубли по курсу ЦБ.",
  received:
    "Фактически полученные дивиденды и купоны за последние 12 месяцев по отчёту брокера. Амортизации и погашения не входят: это возврат номинала, а не доход. Суммы после налога на выплаты.",
  yield:
    "Среднегодовая доходность по методике XIRR: ставка, при которой приведённая стоимость всех пополнений и выводов равна текущей стоимости портфеля с кэшем. Срок больше года — значение годовое, меньше года — пересчитывается за период.",
  chart:
    "Сравнение выплат по активам: получено за последние 12 месяцев и ожидается в следующие 12. Высота столбца — сумма или доходность к текущей стоимости бумаги.",
};

function Tip({ text, label }: { text: string; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="tip-wrap">
      <button
        type="button"
        className="tip-button"
        aria-label={label || "Пояснение к показателю"}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onBlur={() => setOpen(false)}
      >
        <HelpCircle size={13} />
      </button>
      {open && <span className="tip-bubble">{text}</span>}
    </span>
  );
}

function Kpi({
  title,
  value,
  lines,
  tip,
  accent,
}: {
  title: string;
  value: string;
  lines: { text: string; tone?: "positive" | "negative" | "muted" }[];
  tip: string;
  accent?: string;
}) {
  return (
    <section className="kpi">
      <span className="kpi-title">
        {title} <Tip text={tip} label={"Как считается: " + title} />
      </span>
      <b className="kpi-value" style={accent ? { color: accent } : undefined}>
        {value}
      </b>
      {lines.map((l) => (
        <small key={l.text} className={"kpi-line " + (l.tone || "muted")}>
          {l.text}
        </small>
      ))}
    </section>
  );
}

/** Столбчатая диаграмма выплат: получено против ожидаемого. */
function IncomeChart({
  buckets,
  metric,
  onMetric,
  group,
  onGroup,
  positionsValue,
}: {
  buckets: { key: string; label: string; past: number; future: number; value: number }[];
  metric: string;
  onMetric: (v: string) => void;
  group: string;
  onGroup: (v: string) => void;
  positionsValue: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const pct = metric === "Доходность";
  const rows = useMemo(() => {
    const mapped = buckets.map((b) => {
      const p = pct ? (b.value > 0 ? (b.past / b.value) * 100 : 0) : b.past;
      const f = pct ? (b.value > 0 ? (b.future / b.value) * 100 : 0) : b.future;
      return { ...b, p, f, total: p + f };
    });
    return mapped.sort((a, b) => b.total - a.total);
  }, [buckets, pct]);
  const max = Math.max(1, ...rows.map((r) => r.total));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((k) => max * k);
  const fmt = (v: number) => (pct ? num(v, 1) + "%" : num(v, 0));
  if (!rows.length)
    return (
      <div className="empty">
        <Layers3 size={26} />
        <h3>Нет данных для диаграммы</h3>
        <p>Загрузите портфель: столбцы строятся по бумагам с выплатами.</p>
      </div>
    );
  return (
    <>
      <div className="chart-controls">
        <select
          aria-label="Что показывают столбцы"
          value={metric}
          onChange={(e) => onMetric(e.target.value)}
        >
          <option>Размер выплат</option>
          <option>Доходность</option>
        </select>
        <select
          aria-label="Группировка выплат"
          value={group}
          onChange={(e) => onGroup(e.target.value)}
        >
          <option>По активам</option>
          <option>По типам</option>
          <option>По секторам</option>
        </select>
        <span className="chart-legend">
          <i className="past" /> получено
          <i className="future" /> ожидается
        </span>
      </div>
      <div className={"bars-scroll" + (rows.length > 12 ? " wide" : "")}>
        <div className="bars" style={{ minWidth: Math.max(320, rows.length * 34) }}>
          <div className="bars-axis">
            {ticks
              .slice()
              .reverse()
              .map((t) => (
                <span key={t}>{fmt(t)}</span>
              ))}
          </div>
          <div className="bars-plot">
            {ticks.slice(1).map((t) => (
              <i
                key={t}
                className="grid-line"
                style={{ bottom: (t / max) * 100 + "%" }}
              />
            ))}
            {rows.map((r, i) => (
              <div
                className={"bar" + (hover === i ? " hover" : "")}
                key={r.key}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                onClick={() => setHover(hover === i ? null : i)}
                role="button"
                tabIndex={0}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                aria-label={`${r.label}: получено ${fmt(r.p)}, ожидается ${fmt(r.f)}`}
              >
                <div className="bar-stack" style={{ height: (r.total / max) * 100 + "%" }}>
                  <i
                    className="past"
                    style={{ height: r.total ? (r.p / r.total) * 100 + "%" : "0%" }}
                  />
                  <i
                    className="future"
                    style={{ height: r.total ? (r.f / r.total) * 100 + "%" : "0%" }}
                  />
                </div>
                <span className="bar-label" title={r.label}>
                  {r.label.length > 12 ? r.label.slice(0, 11) + "…" : r.label}
                </span>
                {hover === i && (
                  <div className="bar-tip" role="status">
                    <b>{r.label}</b>
                    <span>
                      получено <b>{fmt(r.p)}</b>
                    </span>
                    <span>
                      ожидается <b>{fmt(r.f)}</b>
                    </span>
                    {pct && r.value > 0 && (
                      <span className="muted">
                        стоимость {rub(r.value)}
                      </span>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
      <p className="muted small-text chart-note">
        {pct
          ? "Доходность считается к текущей стоимости бумаги в портфеле."
          : "Суммы после налога на выплаты."}{" "}
        <Tip text={TIP.chart} label="Пояснение к диаграмме" />
      </p>
      <span hidden>{positionsValue}</span>
      <span hidden>{group}</span>
    </>
  );
}

export default function IncomeSection({
  events,
  future,
  passive,
  received,
  taxRate,
  holdings,
  asof,
  onEvent,
  futureNote,
  tokenConfigured,
  xirr,
  profitPct,
}: {
  events: EventItem[];
  future: FuturePayment[];
  passive: Passive;
  received: Received;
  taxRate: number;
  holdings: Asset[];
  asof: string;
  onEvent: (e: EventItem) => void;
  futureNote: string;
  tokenConfigured: boolean;
  xirr: { value: number | null; basis: "annual" | "period" };
  profitPct: number;
}) {
  const [tab, setTab] = useState("Будущие");
  const [type, setType] = useState("Все");
  const [metric, setMetric] = useState("Размер выплат");
  const [group, setGroup] = useState("По активам");
  const [limit, setLimit] = useState(3);

  const nameOf = useMemo(() => {
    const m = new Map<string, Asset>();
    for (const h of holdings) m.set(h.ticker, h);
    return m;
  }, [holdings]);

  const pastNet = (e: EventItem) => e.amount;
  const futNet = useCallback((f: FuturePayment) => paymentNet(f, taxRate), [taxRate]);
  const futGross = useCallback((f: FuturePayment) => paymentGross(f), []);

  const matchType = (t: string) =>
    type === "Все" ||
    (type === "Дивиденды" ? t === "Дивиденды" : t !== "Дивиденды");

  /* --- данные диаграммы --- */
  const buckets = useMemo(() => {
    const map = new Map<
      string,
      { key: string; label: string; past: number; future: number; value: number }
    >();
    const add = (
      ticker: string,
      amount: number,
      kind: "past" | "future",
    ) => {
      const h = nameOf.get(ticker);
      let key = ticker;
      let label = (h?.name || ticker).trim();
      if (group === "По типам") {
        key = h?.kind || "Прочее";
        label = h?.kind || "Прочее";
      } else if (group === "По секторам") {
        key = h?.sector || "Прочее";
        label = h?.sector || "Прочее";
      }
      const cur = map.get(key) || {
        key,
        label,
        past: 0,
        future: 0,
        value: 0,
      };
      if (kind === "past") cur.past += amount;
      else cur.future += amount;
      map.set(key, cur);
    };
    const cutoff = Date.parse((asof || "2100-01-01") + "T12:00:00Z");
    const fromDate = addMonthsCalendar(asof || "2100-01-01", -12);
    const fromMs = Date.parse(fromDate + "T12:00:00Z");
    for (const e of events) {
      /* Амортизации и погашения — возврат номинала, а не доход. */
      if (!["Дивиденды", "Купон"].includes(e.type)) continue;
      const t = Date.parse(e.date + "T12:00:00Z");
      if (!(t > fromMs && t <= cutoff)) continue;
      add(e.ticker, pastNet(e), "past");
    }
    for (const f of future) add(f.ticker, futNet(f), "future");
    for (const b of map.values()) {
      const h = nameOf.get(b.key);
      b.value =
        group === "По активам"
          ? h?.value || 0
          : holdings
              .filter((x) =>
                group === "По типам" ? x.kind === b.key : x.sector === b.key,
              )
              .reduce((s, x) => s + x.value, 0);
    }
    return [...map.values()];
  }, [events, future, group, nameOf, holdings, asof, futNet]);

  /* --- списки --- */
  const futureRows = future
    .filter((f) => matchType(f.type))
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));
  const pastRows = events
    .filter((e) => matchType(e.type))
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date));

  const groups = (items: { date: string; amount: number }[]) => {
    const out: { month: string; sum: number; from: number; to: number }[] = [];
    items.forEach((it, i) => {
      const month = it.date.slice(0, 7) + "-01";
      const last = out[out.length - 1];
      if (last?.month === month) {
        last.sum += it.amount;
        last.to = i;
      } else out.push({ month, sum: it.amount, from: i, to: i });
    });
    return out;
  };
  const shown =
    tab === "Будущие" ? futureRows : pastRows;
  const monthGroups = groups(
    tab === "Будущие"
      ? futureRows.map((f) => ({ date: f.date, amount: futNet(f) }))
      : pastRows.map((e) => ({ date: e.date, amount: e.amount })),
  );
  /* База для счётчиков на вкладках: до фильтра по типу выплаты. */
  const typeBase: { type: string }[] =
    tab === "Будущие"
      ? future
      : events.filter((e) => ["Дивиденды", "Купон"].includes(e.type));
  const visible = monthGroups.slice(0, limit);
  const visibleCount = visible.length ? visible[visible.length - 1].to + 1 : 0;

  return (
    <>
      <div className="kpi-grid">
        <Kpi
          title="Пассивный доход"
          value={rub(passive.net) + " в год"}
          lines={[
            { text: "≈ " + rub(passive.monthly) + " в месяц" },
            {
              text: num(passive.yieldPct, 2) + "% к стоимости активов",
              tone: "positive",
            },
            {
              text: "до налога: " + rub(passive.gross),
              tone: "muted",
            },
          ]}
          tip={TIP.passive}
        />
        <Kpi
          title="Получено за 12 месяцев"
          value={rub(received.net)}
          lines={[
            { text: "до налога: " + rub(received.gross), tone: "muted" },
            { text: received.count + " выплат по отчёту", tone: "muted" },
          ]}
          tip={TIP.received}
        />
        <Kpi
          title="Среднегодовая доходность"
          value={
            xirr.value == null
              ? "—"
              : (xirr.value >= 0 ? "+" : "−") +
                num(Math.abs(xirr.value), 2) +
                "%"
          }
          lines={[
            {
              text:
                xirr.basis === "period"
                  ? "за период (меньше года)"
                  : "годовых, методика XIRR",
              tone: "muted",
            },
            {
              text:
                "на вложенный капитал: " +
                (profitPct >= 0 ? "+" : "−") +
                num(Math.abs(profitPct), 2) +
                "%",
              tone: profitPct >= 0 ? "positive" : "negative",
            },
            { text: "налог на выплаты: " + taxRate + "%", tone: "muted" },
          ]}
          tip={TIP.yield}
        />
      </div>

      <section className="panel padded income-chart">
        <div className="panel-head flush">
          <h2>
            Выплаты по активам <Tip text={TIP.chart} label="Пояснение к диаграмме" />
          </h2>
          <span className="subtle-tag">12 месяцев назад и вперёд</span>
        </div>
        <IncomeChart
          buckets={buckets}
          metric={metric}
          onMetric={setMetric}
          group={group}
          onGroup={setGroup}
          positionsValue={0}
        />
      </section>

      <section className="panel padded">
        <div className="panel-head flush">
          <h2>
            Календарь выплат{" "}
            <span className="count">{shown.length}</span>
          </h2>
          <div className="segmented">
            {["Будущие", "Прошлые"].map((t) => (
              <button
                key={t}
                className={tab === t ? "active" : ""}
                onClick={() => {
                  setTab(t);
                  setLimit(3);
                }}
              >
                {t}
              </button>
            ))}
          </div>
        </div>
        <div className="tabs">
          {["Все", "Дивиденды", "Купон"].map((t) => (
            <button
              key={t}
              className={t === type ? "active" : ""}
              onClick={() => {
                setType(t);
                setLimit(3);
              }}
            >
              {t === "Купон" ? "Купоны и погашения" : t}
              {/* Счётчик сразу показывает, сколько всего таких выплат:
                  «Дивиденды» могут быть единичными, а купоны — сотнями. */}
              <span className="tab-count">
                {t === "Все"
                  ? typeBase.length
                  : typeBase.filter((e) => e.type === t).length}
              </span>
            </button>
          ))}
        </div>

        {tab === "Будущие" && futureRows.length === 0 && (
          <p className="notice">
            <Info size={17} />
            {tokenConfigured
              ? type === "Все"
                ? "Объявленных выплат на ближайшие 12 месяцев нет."
                : `Объявленных выплат «${
                    type === "Дивиденды" ? "дивиденды" : "купоны"
                  }» на ближайшие 12 месяцев нет.`
              : futureNote}
          </p>
        )}

        {visible.map((g) => (
          <div key={g.month} className="income-group">
            <div className="income-month">
              <span>{dateText(g.month, { month: "long", year: "numeric" })}</span>
              <b>
                {tab === "Будущие" ? "≈ " : "+"}
                {rub(g.sum)}
              </b>
            </div>
            {Array.from({ length: g.to - g.from + 1 }, (_, k) => {
              const i = g.from + k;
              if (tab === "Будущие") {
                const f = futureRows[i];
                if (!f) return null;
                return (
                  <button
                    className="event-row"
                    key={f.id}
                    onClick={() =>
                      onEvent({
                        id: f.id,
                        ticker: f.ticker,
                        title: f.title,
                        type: f.type,
                        date: f.date,
                        amount: futNet(f),
                        basis: "net",
                        gross: futGross(f),
                        net: futNet(f),
                        paymentDate: f.paymentDate,
                        recordDate: f.recordDate,
                        paymentUnknown: f.paymentUnknown,
                        source: f.source,
                        note: f.note || "Объявленная выплата",
                      })
                    }
                  >
                    <span className="date-tile blue">
                      <b>{new Date(f.date + "T12:00:00").getDate()}</b>
                      <span>
                        {dateText(f.date, { month: "short" }).replace(".", "")}
                      </span>
                    </span>
                    <span className="event-name">
                      <b>{f.title}</b>
                      <small>
                        {f.type} <i>·</i> {f.ticker}
                      </small>
                    </span>
                    <span className="event-money">+{rub(futNet(f))}</span>
                  </button>
                );
              }
              const e = pastRows[i];
              if (!e) return null;
              return (
                <button
                  className="event-row"
                  key={e.id}
                  onClick={() => onEvent(e)}
                >
                  <span
                    className={
                      "date-tile " + (e.type === "Купон" ? "violet" : "blue")
                    }
                  >
                    <b>{new Date(e.date + "T12:00:00").getDate()}</b>
                    <span>
                      {dateText(e.date, { month: "short" }).replace(".", "")}
                    </span>
                  </span>
                  <span className="event-name">
                    <b>{e.title}</b>
                    <small>
                      {e.type} <i>·</i> {e.ticker}
                    </small>
                  </span>
                  <span className="event-money">+{rub(e.amount)}</span>
                </button>
              );
            })}
          </div>
        ))}

        {shown.length === 0 && tab === "Прошлые" && (
          <div className="empty">
            <CalendarDays size={26} />
            <h3>Выплат не найдено</h3>
            <p>В отчёте нет выплат выбранного типа.</p>
          </div>
        )}

        {visibleCount < shown.length && (
          <button className="table-foot" onClick={() => setLimit(limit + 6)}>
            Показать ещё
            <ArrowRight size={14} />
          </button>
        )}
      </section>
    </>
  );
}
