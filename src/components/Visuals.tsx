import { useId, useState, type KeyboardEvent } from "react";
import {
  ArrowUpRight,
  Banknote,
  Landmark,
  Layers3,
  Flame,
  Eye,
  EyeOff,
  TrendingUp,
} from "lucide-react";
import {
  colors,
  kinds,
  sum,
  num,
  rub,
  dateText,
  type Asset,
} from "../lib/model";
export function Mark() {
  return (
    <svg className="brand-mark" viewBox="0 0 36 36" fill="none">
      <path
        d="M3 21V5h17"
        stroke="#e6edfa"
        strokeWidth="4.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M12 30v-8"
        stroke="#628fff"
        strokeWidth="5.7"
        strokeLinecap="round"
      />
      <path
        d="M21 30V15"
        stroke="#9b8bdc"
        strokeWidth="5.7"
        strokeLinecap="round"
      />
      <path
        d="M30 30V7"
        stroke="#ed9189"
        strokeWidth="5.7"
        strokeLinecap="round"
      />
    </svg>
  );
}
/** Логотип компании: /api/logo кеширует favicon; без него остаётся знак-заглушка. */
function CompanyLogo({ ticker, name }: { ticker: string; name?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <img
      className="company-logo"
      src={`/api/logo?ticker=${encodeURIComponent(ticker)}${name ? `&name=${encodeURIComponent(name)}` : ""}`}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

export function AssetIcon({ a }: { a: Asset }) {
  if (!["Кэш", "Фонды"].includes(a.kind as string)) {
    return (
      <span className="asset-icon logo">
        <CompanyLogo ticker={a.ticker} name={a.name} />
      </span>
    );
  }
  let icon = <span>{a.name[0]}</span>;
  let c = "neutral";
  if (a.ticker === "SBER") {
    c = "sber";
    icon = (
      <svg viewBox="0 0 32 32">
        <path
          d="M25.7 17a11.5 11.5 0 1 1-5.4-10.4"
          fill="none"
          stroke="white"
          strokeWidth="3"
        />
        <path
          d="m9 13 6.3 4.6L28 7.5"
          fill="none"
          stroke="white"
          strokeWidth="3.1"
        />
      </svg>
    );
  } else if (a.ticker === "LKOH") {
    c = "lukoil";
    icon = (
      <svg
        viewBox="0 0 34 34"
        fill="none"
        stroke="white"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m4 23 6-14 5 14M16 10v13h6V10m4 0v13m5-13-5 7 5 6" />
      </svg>
    );
  } else if (a.ticker === "YDEX") {
    c = "yandex";
    icon = <b>Я</b>;
  } else if (a.ticker === "GAZP") {
    c = "gaz";
    icon = <Flame size={25} />;
  } else if (a.kind === "Облигации") {
    c = "bond";
    icon = <Landmark size={21} />;
  } else if (a.kind === "Фонды") {
    c = "fund";
    icon = <Layers3 size={21} />;
  } else if (a.kind === "Кэш") {
    c = "cash";
    icon = <Banknote size={21} />;
  }
  return <span className={"asset-icon " + c}>{icon}</span>;
}
function points(
  values: number[],
  w: number,
  h: number,
  pad = 5,
  domain?: [number, number],
) {
  const mn = domain ? domain[0] : Math.min(...values),
    mx = domain ? domain[1] : Math.max(...values);
  return values.map((v, i) => [
    pad + (i / Math.max(values.length - 1, 1)) * (w - pad * 2),
    h - pad - ((v - mn) / (mx - mn || 1)) * (h - pad * 2),
  ]);
}
function curve(p: number[][]) {
  if (!p.length) return "";
  return (
    "M" +
    p[0].join(" ") +
    p
      .slice(1)
      .map((b, i) => {
        const a = p[i],
          prev = p[Math.max(0, i - 1)],
          next = p[Math.min(p.length - 1, i + 2)];
        return ` C${a[0] + (b[0] - prev[0]) / 6},${a[1] + (b[1] - prev[1]) / 6} ${b[0] - (next[0] - a[0]) / 6},${b[1] - (next[1] - a[1]) / 6} ${b[0]},${b[1]}`;
      })
      .join("")
  );
}
export function Spark({
  values,
  color = "#68c7aa",
}: {
  values: number[];
  color?: string;
}) {
  const id = useId().replace(/:/g, "");
  if (values.length < 2) return <span className="muted">—</span>;
  const path = curve(points(values, 88, 32, 3));
  return (
    <svg className="spark" viewBox="0 0 88 32" aria-label="Динамика стоимости">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor={color} stopOpacity=".14" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={path + " L85 32H3Z"} fill={"url(#" + id + ")"} />
      <path d={path} stroke={color} fill="none" strokeWidth="1.8" />
    </svg>
  );
}
export function MainChart({
  values,
  period,
  asof,
  marker,
  priceAxis = false,
  dated,
}: {
  values: number[];
  period: string;
  asof: string;
  /** Фактические точки с датами для подписей оси и клавиатурной навигации. */
  dated?: { date: string; value: number }[];
  /** Пунктирная линия-ориентир: value — в единицах графика, text — подпись. */
  marker?: { value: number; text: string; label?: string };
  /** Ось в рублях за бумагу, а не в миллионах стоимости позиции. */
  priceAxis?: boolean;
}) {
  const id = useId().replace(/:/g, "");
  const [hover, setHover] = useState<number | null>(null);
  if (values.length < 2)
    return (
      <div className="chart-empty">
        <TrendingUp size={26} />
        <span>В отчёте нет истории стоимости за период</span>
      </div>
    );
  const mx = Math.max(...values),
    mn = Math.min(...values);
  /* Диапазон оси расширяем до ориентира, иначе средняя цена оказывается
     за пределами графика и линия липнет к самому краю. */
  const hasMarker = !!marker && Number.isFinite(marker.value);
  const span = (mx - mn) || Math.abs(mx) || 1;
  /* Небольшой запас сверху: подпись средней цены должна помещаться над
     пунктиром, а не липнуть к краю графика. */
  const lo = hasMarker ? Math.min(mn, marker!.value) - span * 0.04 : mn;
  const hi = hasMarker ? Math.max(mx, marker!.value) + span * 0.22 : mx;
  const pts = points(values, 640, 145, 7, [lo, hi]),
    path = curve(pts);
  const end = pts[pts.length - 1];
  const idx =
    hover === null ? null : Math.min(values.length - 1, Math.max(0, hover));
  const yMarker = hasMarker
    ? 145 - 7 - ((marker!.value - lo) / (hi - lo || 1)) * (145 - 14)
    : null;
  const days =
    period === "1Д"
      ? 1
      : period === "1Н"
        ? 7
        : period === "1М"
          ? 30
          : period === "1Г"
            ? 365
            : 0;
  const dates = Array.from({ length: 5 }, (_, i) => {
    if (dated && dated.length >= 2) {
      const p = dated[Math.round((dated.length - 1) * (i / 4))];
      return dateText(p.date, {
        day: "numeric",
        month: "short",
        ...(period === "1Г" || period === "Все" ? { year: "2-digit" } : {}),
      }).replace(".", "");
    }
    if (!days) {
      /* без датированного ряда показываем реальную дату оценки, а не вымышленные часы */
      const d = new Date(asof || new Date().toISOString());
      if (Number.isNaN(d.getTime())) return "";
      const dt = new Date(d.getTime() - Math.round((days || 4) * (1 - i / 4) * 86400e3));
      return dateText(dt.toISOString(), { day: "numeric", month: "short" }).replace(".", "");
    }
    const d = new Date(asof + "T12:00:00");
    d.setDate(d.getDate() - Math.round(days * (1 - i / 4)));
    return dateText(d.toISOString(), {
      month: "short",
      ...(days < 35 ? { day: "numeric" } : { year: "2-digit" }),
    }).replace(".", "");
  });
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const cur = idx ?? values.length - 1;
    if (e.key === "Home") setHover(0);
    else if (e.key === "End") setHover(values.length - 1);
    else if (e.key === "ArrowLeft") setHover(Math.max(0, cur - 1));
    else setHover(Math.min(values.length - 1, cur + 1));
  };
  const selectedIdx = idx ?? (hover === null ? null : idx);
  const selectedDate = selectedIdx != null && dated?.[selectedIdx]?.date;
  return (
    <div className="chart-area">
      <div
        className="chart-plot"
        tabIndex={0}
        role="group"
        aria-label={
          "График стоимости за период " + period + ". Стрелки влево и вправо перемещают по точкам."
        }
        onKeyDown={onKeyDown}
        onFocus={() => setHover((h) => h ?? values.length - 1)}
        onBlur={() => setHover(null)}
        onPointerMove={(e) =>
          setHover(
            Math.round(
              ((e.clientX - e.currentTarget.getBoundingClientRect().left) /
                e.currentTarget.clientWidth) *
                (values.length - 1),
            ),
          )
        }
        onPointerLeave={() => setHover(null)}
      >
        <svg
          viewBox="0 0 640 145"
          preserveAspectRatio="none"
          role="img"
          aria-label={"Динамика стоимости за период " + period}
        >
          <defs>
            <linearGradient id={id + "line"}>
              <stop stopColor="#568df9" />
              <stop offset=".38" stopColor="#8090f4" />
              <stop offset=".65" stopColor="#be8fc4" />
              <stop offset="1" stopColor="#fa9a87" />
            </linearGradient>
            <linearGradient id={id + "fill"} x1="0" y1="0" x2="0" y2="1">
              <stop stopColor="white" stopOpacity=".4" />
              <stop offset="1" stopColor="white" stopOpacity="0" />
            </linearGradient>
            <mask id={id + "mask"}>
              <path d={path + " L633 145H7Z"} fill={"url(#" + id + "fill)"} />
            </mask>
            <filter
              id={id + "glow"}
              x="-50%"
              y="-50%"
              width="200%"
              height="200%"
            >
              <feGaussianBlur stdDeviation="3.5" />
            </filter>
          </defs>
          {[8, 50, 92, 137].map((y) => (
            <line
              key={y}
              x1="0"
              x2="640"
              y1={y}
              y2={y}
              stroke="#374052"
              strokeDasharray="3 5"
              strokeOpacity=".58"
            />
          ))}
          <rect
            width="640"
            height="145"
            fill={"url(#" + id + "line)"}
            mask={"url(#" + id + "mask)"}
          />
          <path
            d={path}
            fill="none"
            stroke={"url(#" + id + "line)"}
            strokeWidth="6"
            opacity=".3"
            filter={"url(#" + id + "glow)"}
          />
          <path
            d={path}
            fill="none"
            stroke={"url(#" + id + "line)"}
            strokeWidth="2.7"
            vectorEffect="non-scaling-stroke"
            strokeLinecap="round"
          />
          <circle
            cx={end[0]}
            cy={end[1]}
            r="8"
            fill="#ff9a86"
            opacity=".55"
            filter={"url(#" + id + "glow)"}
          />
          <circle
            cx={end[0]}
            cy={end[1]}
            r="4.3"
            fill="#ffe8dc"
            stroke="#f3a496"
            strokeWidth="2"
          />
          {idx !== null && (
            <>
              <line
                x1={pts[idx][0]}
                x2={pts[idx][0]}
                y1="0"
                y2="145"
                stroke="#9099ac"
                strokeDasharray="3 3"
              />
              <circle cx={pts[idx][0]} cy={pts[idx][1]} r="4" fill="white" />
            </>
          )}
          {yMarker !== null && (
            <line
              x1="0"
              x2="640"
              y1={yMarker}
              y2={yMarker}
              stroke="#b3a0ea"
              strokeWidth="1.7"
              strokeDasharray="7 5"
              opacity="0.9"
            />
          )}
        </svg>
        {yMarker !== null && marker && (
          <div
            className="chart-marker"
            data-pos={
              yMarker < 22 ? "top" : yMarker > 118 ? "bottom" : "middle"
            }
            style={{ top: `${(yMarker / 145) * 100}%` }}
          >
            {marker.label && <span>{marker.label}</span>}
            <b>{marker.text}</b>
          </div>
        )}
        {idx !== null && (
          <div
            className="chart-tip"
            style={{
              left: `${Math.min(82, Math.max(8, (idx / (values.length - 1)) * 100))}%`,
            }}
          >
            {selectedDate ? dateText(selectedDate, { day: "numeric", month: "short", year: "numeric" }) + " · " : ""}
            {priceAxis ? rub(values[idx], 2) : rub(values[idx])}
          </div>
        )}
      </div>
      <div className="y-axis">
        {[0, 1, 2, 3].map((i) => (
          <span key={i}>
            {priceAxis
              ? `${num(hi - ((hi - lo) * i) / 3, 2)} ₽`
              : `${num((hi - ((hi - lo) * i) / 3) / 1000000, 2)} млн`}
          </span>
        ))}
      </div>
      <div className="x-axis">
        {dates.map((d, i) => (
          <span key={i}>{d}</span>
        ))}
      </div>
      {hover !== null && idx !== null && (
        <span className="sr-only" aria-live="polite">
          {selectedDate ? dateText(selectedDate, { day: "numeric", month: "long", year: "numeric" }) + ": " : ""}
          {priceAxis ? rub(values[idx], 2) : rub(values[idx])}
        </span>
      )}
    </div>
  );
}
export function Balance({
  assets,
  series,
  meta,
  invested,
  profit,
  dayChange,
  asof,
  period,
  onPeriod,
  datedSeries,
}: {
  assets: Asset[];
  series: Record<string, number[]>;
  meta: Record<string, { from: string; to: string; points: number; flow: number }>;
  invested: number;
  profit: number;
  dayChange: { amount: number; pct: number | null };
  asof: string;
  period: string;
  onPeriod: (p: string) => void;
  datedSeries?: Record<string, { date: string; value: number; adj: number }[]>;
}) {
  const [hidden, hide] = useState(false);
  const values = series[period] || [];
  const total = sum(assets);
  const change = (p: string) => {
    const flow = meta[p]?.flow || 0;
    if (p === "Все")
      return {
        amount: profit,
        pct: invested > 0 ? (profit / invested) * 100 : null,
      };
    const base = values[0] || 0;
    if (values.length < 2) return { amount: 0, pct: null };
    const amount = values[values.length - 1] - base - flow;
    /* База — вложенный капитал: стартовая стоимость плюс пополнения периода.
       Так процент не раздувается от взносов и всегда совпадает по знаку. */
    const capital = base + flow;
    return { amount, pct: capital > 0 ? (amount / capital) * 100 : null };
  };
  const c = change(period);
  const adjPoints = datedSeries?.[period];
  const twrPct = adjPoints && adjPoints.length >= 2 && adjPoints[0].adj > 0
    ? (adjPoints[adjPoints.length - 1].adj / adjPoints[0].adj - 1) * 100
    : c.pct;
  const pctShown = twrPct;
  const up = c.amount >= 0;
  const label: Record<string, string> = {
    "1Д": "за день",
    "1Н": "за неделю",
    "1М": "за месяц",
    "1Г": "за год",
    Все: "за всё время, к вложенному",
  };
  return (
    <section className="panel balance">
      <div className="balance-head">
        <span className="over-label">
          Стоимость портфеля{" "}
          <button
            className="eye"
            title={hidden ? "Показать суммы" : "Скрыть суммы"}
            onClick={() => hide(!hidden)}
          >
            {hidden ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
        </span>
        <div className="periods" aria-label="Период графика">
          {Object.keys(label).map((k) => (
            <button
              key={k}
              onClick={() => onPeriod(k)}
              className={period === k ? "active" : ""}
            >
              {k}
            </button>
          ))}
        </div>
      </div>
      <div className="balance-number">
        {hidden ? "••• •••" : num(total)} <span>₽</span>
      </div>
      <div className="balance-change">
        <span
          className={
            (up ? "positive " : "negative ") + "change-amount"
          }
        >
          <TrendingUp size={14} style={up ? undefined : { transform: "scaleY(-1)" }} />
          {hidden ? "•••" : (up ? "+" : "−") + rub(Math.abs(c.amount))}
        </span>
        <span className={"change-percent " + (up ? "positive" : "negative")}>
          {hidden
            ? "•••"
            : pctShown == null
              ? "—"
              : `${pctShown >= 0 ? "+" : "−"}${num(Math.abs(pctShown), 2)}%`}
        </span>
        <span className="tiny muted">
          {label[period]}{adjPoints && adjPoints.length >= 2 ? " · TWR" : ""}
        </span>
      </div>
      <div className="balance-day tiny muted">
        за последний торговый день{" "}
        <b className={dayChange.amount >= 0 ? "positive" : "negative"}>
          {dayChange.amount >= 0 ? "+" : "−"}
          {rub(Math.abs(dayChange.amount))}
          {dayChange.pct != null
            ? ` (${dayChange.pct >= 0 ? "+" : "−"}${num(Math.abs(dayChange.pct), 2)}%)`
            : ""}
        </b>
      </div>
      {hidden ? (
        <div className="chart-empty">Стоимость скрыта</div>
      ) : (
        <MainChart values={values} period={period} asof={asof} dated={datedSeries?.[period]} />
      )}
    </section>
  );
}

export function Allocation({
  assets,
  onOpen,
  large = false,
}: {
  assets: Asset[];
  onOpen?: () => void;
  large?: boolean;
}) {
  const total = sum(assets),
    arr = kinds.map(
      (k) =>
        (assets.filter((a) => a.kind === k).reduce((v, a) => v + a.value, 0) /
          (total || 1)) *
        100,
    );
  const ringId = useId().replace(/:/g,'');
  return (
    <section className={"panel allocation " + (large ? "large" : "")}>
      <div className="panel-head">
        <h2 className="head-with-icon">
          <Layers3 size={16} />
          Структура портфеля
        </h2>
        {onOpen && (
          <button
            className="icon-button small"
            onClick={onOpen}
            aria-label="Посмотреть структуру портфеля"
          >
            <ArrowUpRight size={17} />
          </button>
        )}
      </div>
      <div className="donut-wrap">
        <svg viewBox="0 0 180 180" className="donut">
          <defs>{colors.map((c,i)=><linearGradient id={ringId+i} key={c} x1="0.1" y1="0" x2="0.8" y2="1"><stop stopColor={c}/><stop offset=".55" stopColor={c}/><stop offset="1" stopColor={['#789fff','#bd9ae9','#f6b59c','#83d6bd'][i]}/></linearGradient>)}</defs>
          <circle
            cx="90"
            cy="90"
            r="69"
            fill="none"
            stroke="#252f40"
            strokeWidth="22"
          />
          {arr.map((v, i) => {
            const offset = arr.slice(0,i).reduce((s,n)=>s+n,0);
            if (!v) return null;
            return (
              <circle
                key={i}
                cx="90"
                cy="90"
                r="69"
                fill="none"
                stroke={'url(#'+ringId+i+')'}
                strokeWidth="22"
                pathLength="100"
                strokeDasharray={`${Math.max(0, v - 1.25)} ${100 - Math.max(0, v - 1.25)}`}
                strokeDashoffset={-offset}
                transform="rotate(-88 90 90)"
              >
                <title>
                  {kinds[i]}: {num(v, 1)}%
                </title>
              </circle>
            );
          })}
        </svg>
        <div className="donut-center">
          <b>{assets.length}</b>
          <span>
            {assets.length === 1
              ? "актив"
              : assets.length > 1 && assets.length < 5
                ? "актива"
                : "активов"}
          </span>
        </div>
      </div>
      <div className="legend">
        {kinds.map((k, i) => (
          <div key={k}>
            <span className="dot" style={{ background: colors[i] }} />
            <span>{k}</span>
            <b>{num(arr[i], arr[i] % 1 > 0.05 ? 1 : 0)}%</b>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Просадка портфеля от максимума: наглядно показывает риск. */
export function DrawdownChart({ series }: { series: number[] }) {
  const dd: number[] = [];
  let peak = series[0] || 1;
  for (const v of series) {
    peak = Math.max(peak, v);
    dd.push(peak > 0 ? (v / peak - 1) * 100 : 0);
  }
  if (dd.length < 3)
    return (
      <div className="chart-empty">
        <TrendingUp size={26} />
        <span>Нужна история стоимости за период</span>
      </div>
    );
  const min = Math.min(-0.5, ...dd);
  const w = 640;
  const h = 120;
  const pts = dd.map((v, i) => [
    (i / Math.max(dd.length - 1, 1)) * w,
    (v / min) * (h - 6),
  ]);
  const path = "M0 0" + pts.map((p) => ` L${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join("");
  const area = path + ` L${w} 0 Z`;
  const worst = Math.min(...dd);
  const idx = dd.indexOf(worst);
  return (
    <div className="dd-wrap">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label="Просадка портфеля">
        <defs>
          <linearGradient id="dd-fill" x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="#e59a91" stopOpacity=".05" />
            <stop offset="1" stopColor="#e59a91" stopOpacity=".45" />
          </linearGradient>
        </defs>
        <line x1="0" x2={w} y1="0" y2="0" stroke="#2b3546" />
        <path d={area} fill="url(#dd-fill)" />
        <path d={path} fill="none" stroke="#e59a91" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
        <circle
          cx={pts[idx][0]}
          cy={pts[idx][1]}
          r="3.6"
          fill="#ffe8dc"
          stroke="#e59a91"
          strokeWidth="1.6"
        />
      </svg>
      <div className="dd-foot">
        <span className="muted small-text">
          от максимума стоимости, без пополнений
        </span>
        <b className="negative">{num(worst, 2)}%</b>
      </div>
    </div>
  );
}

/** Доходность по месяцам: столбцы вверх и вниз от нуля. */
export function MonthlyBars({
  data,
}: {
  data: { month: string; pct: number }[];
}) {
  if (!data.length)
    return (
      <div className="chart-empty">
        <TrendingUp size={26} />
        <span>Пока нет месяцев с историей</span>
      </div>
    );
  const rows = data.slice(-12);
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.pct)));
  return (
    <div className="mb-wrap">
      <div className="mb-bars">
        {rows.map((r) => {
          const hgt = (Math.abs(r.pct) / max) * 50;
          return (
            <div className="mb-col" key={r.month} title={`${r.month}: ${r.pct >= 0 ? "+" : ""}${num(r.pct, 2)}%`}>
              <i
                className={r.pct >= 0 ? "up" : "down"}
                style={{ height: `${Math.max(2, hgt)}%` }}
              />
            </div>
          );
        })}
      </div>
      <div className="mb-axis">
        {rows.map((r) => (
          <span key={r.month}>
            {dateText(r.month + "-01", { month: "short" }).replace(".", "")}
          </span>
        ))}
      </div>
    </div>
  );
}