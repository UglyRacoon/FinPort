import { useEffect, useState } from "react";
import { Info, Percent } from "lucide-react";
import { headers, rub, num, pct, type Personal } from "../lib/model";

type Bench = {
  ok: boolean;
  beta?: number | null;
  corr?: number | null;
  alpha?: number | null;
  points?: number;
  index?: { date: string; value: number }[];
  period?: { from?: string; to?: string };
  reason?: string;
  coverage?: number;
  status?: string;
};

type Infl = { ok: boolean; value?: number; asof?: string; source?: string };

type TaxReport = {
  year: number;
  dividends: number;
  coupons: number;
  withheld: number;
  gain: number;
  loss: number;
  base: number;
  tax: number;
  rate: number;
  effectiveRate?: number;
  estimate?: boolean;
  complete?: boolean;
  missingCost?: number;
  warnings?: string[];
  positions: { ticker: string; name: string; quantity: number; value: number; cost: number; gain: number; tax: number }[];
};

/** Бета и корреляция к индексу МосБиржи: раньше здесь стояло «ряда нет». */
export function BetaPanel({ personal, xirr }: { personal: Personal; xirr: number | null }) {
  const [data, setData] = useState<Bench | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    void (async () => {
      try {
        const r = await fetch("/api/benchmark?portfolioId=" + encodeURIComponent(personal.portfolioId || ""), {
          headers: headers(),
          signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(30000)]),
        });
        if (!r.ok) throw Error("HTTP " + r.status);
        const d = (await r.json()) as Bench;
        if (ctrl.signal.aborted) return;
        setData(d);
        setError("");
        setUpdatedAt(new Date().toISOString());
      } catch (e) {
        if (!ctrl.signal.aborted) {
          setData(null);
          setError(e instanceof Error && e.name === "TimeoutError" ? "Индекс не ответил вовремя" : "Индекс недоступен");
        }
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    })();
    return () => ctrl.abort();
  }, [personal.portfolioId, personal.portfolioRevision, personal.asof, personal.first, retry]);
  return (
    <section className="panel padded">
      <div className="panel-head flush">
        <h2>Сравнение с индексом МосБиржи</h2>
        <span className="subtle-tag">IMOEX</span>
      </div>
      {loading && !data ? (
        <p className="notice"><Info size={16} /> Загружаем ряд индекса…</p>
      ) : error || !data ? (
        <div className="notice">
          <Info size={16} /> {error || "Нет данных для сравнения с IMOEX"}
          <button className="text-button" onClick={() => { setLoading(true); setRetry((v) => v + 1); }}>Повторить</button>
        </div>
      ) : !data.ok || data.status === "insufficient" ? (
        <p className="notice"><Info size={16} /> {data.reason || "Нет истории для сравнения"}</p>
      ) : data.beta == null ? (
        <p className="notice"><Info size={16} /> {data.reason || "Бета не определена: недостаточно вариации доходностей"}</p>
      ) : (
        <>
          <div className="detail-row">
            <span>Бета к IMOEX</span>
            <b>{num(data.beta, 2)}</b>
          </div>
          <div className="detail-row">
            <span>Корреляция</span>
            <b>{data.corr == null ? "—" : num(data.corr, 2)}</b>
          </div>
          <div className="detail-row">
            <span>Альфа (годовая)</span>
            <b className={data.alpha != null && data.alpha < 0 ? "negative" : "positive"}>
              {data.alpha != null ? pct(data.alpha) : "—"}
            </b>
          </div>
          <div className="detail-row">
            <span>Дней в ряде</span>
            <b>{data.points}{data.coverage ? ` из ${data.coverage}` : ""}</b>
          </div>
          <p className="muted small-text">
            Доходности дневные по общим торговым датам, период {data.period?.from} — {data.period?.to}. Бета &gt; 1 — портфель
            ходит за индексом с большим размахом; альфа считается против безрисковой ставки{" "}
            {num(personal.rf ?? 10, 0)}%.
            {xirr != null ? " XIRR портфеля: " + pct(xirr) + "." : ""}
            {updatedAt ? " Обновлено: " + new Date(updatedAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) + "." : ""}
          </p>
        </>
      )}
    </section>
  );
}

/** Реальная доходность: XIRR минус инфляция РФ (Росстат). */
export function RealReturnPanel({ xirr }: { xirr: number | null }) {
  const [infl, setInfl] = useState<Infl | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/inflation", { headers: headers(), signal: AbortSignal.timeout(30000) })
      .then((r) => r.json())
      .then((d) => alive && setInfl(d))
      .catch(() => alive && setInfl({ ok: false }));
    return () => {
      alive = false;
    };
  }, []);
  const real = xirr != null && infl?.value != null ? xirr - infl.value : null;
  return (
    <section className="panel padded">
      <div className="panel-head flush">
        <h2>Реальная доходность</h2>
        <span className="subtle-tag"><Percent size={12} /> после инфляции</span>
      </div>
      <div className="real-return">
        <b className={real == null ? "" : real < 0 ? "negative" : "positive"}>
          {real == null ? "—" : pct(real)}
        </b>
        <span>годовых</span>
      </div>
      <div className="detail-row">
        <span>Доходность портфеля (XIRR)</span>
        <b>{xirr != null ? pct(xirr) : "—"}</b>
      </div>
      <div className="detail-row">
        <span>Инфляция РФ</span>
        <b>{infl?.value != null ? num(infl.value, 2) + "%" : "—"}</b>
      </div>
      <p className="muted small-text">
        {infl?.source || "Источник инфляции недоступен"}.
        {infl?.value != null && real != null && real < 0
          ? " Покупательная способность портфеля за год уменьшилась."
          : infl?.value != null
            ? " Доходность выше инфляции — капитал реально растёт."
            : ""}
      </p>
    </section>
  );
}

/** Налоги: НДФЛ за год, сальдирование убытков, налог при продаже по позиции. */
export function TaxPanel({ personal }: { personal: Personal }) {
  const [year, setYear] = useState(new Date().getFullYear());
  const [report, setReport] = useState<TaxReport | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const ctrl = new AbortController();
    void (async () => {
      try {
        const r = await fetch(
          "/api/tax?year=" + year + "&portfolioId=" + encodeURIComponent(personal.portfolioId || ""),
          { headers: headers(), signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(20000)]) },
        );
        if (!r.ok) throw Error("HTTP " + r.status);
        const d = await r.json();
        if (ctrl.signal.aborted) return;
        if (d.ok) { setReport(d.report); setError(""); }
        else { setReport(null); setError(d.error || "Нет данных"); }
      } catch {
        if (!ctrl.signal.aborted) { setReport(null); setError("Налоги недоступны"); }
      }
    })();
    return () => ctrl.abort();
  }, [year, personal.portfolioId, personal.portfolioRevision, personal.asof, personal.income?.length]);
  const years = Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - i);
  return (
    <section className="panel padded">
      <div className="panel-head flush">
        <h2>Налоги за год</h2>
        <div className="inline-actions">
          <select value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Год">
            {years.map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        </div>
      </div>
      {!report ? (
        <p className="notice"><Info size={16} /> {error || "Считаем…"}</p>
      ) : (
        <>
          <div className="metric-strip compact">
            <div><span>Дивиденды</span><b>{rub(report.dividends)}</b></div>
            <div><span>Купоны</span><b>{rub(report.coupons)}</b></div>
            <div><span>Удержано</span><b>{rub(report.withheld)}</b></div>
            <div><span>НДФЛ с продаж</span><b>{rub(report.tax)}</b></div>
          </div>
          <div className="detail-row">
            <span>Реализованная прибыль</span><b className="positive">{rub(report.gain)}</b>
          </div>
          <div className="detail-row">
            <span>Убытки к сальдированию</span><b className="negative">−{rub(report.loss)}</b>
          </div>
          <div className="detail-row">
            <span>Налоговая база</span><b>{rub(report.base)}</b>
          </div>
          {report.positions.length > 0 && (
            <div className="scroll-x">
              <table className="mini-table">
                <thead>
                  <tr><th>Бумага</th><th>Стоимость</th><th>Прибыль</th><th>НДФЛ при продаже</th></tr>
                </thead>
                <tbody>
                  {report.positions.map((p) => (
                    <tr key={p.ticker}>
                      <td><b>{p.ticker}</b><small>{p.name}</small></td>
                      <td>{rub(p.value)}</td>
                      <td className={p.gain < 0 ? "negative" : "positive"}>{rub(p.gain)}</td>
                      <td>{rub(p.tax)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="muted small-text">
            Оценка по ставке {report.rate}%: брокер — налоговый агент, убытки сальдируются в пределах года,
            перенос на будущие годы здесь не считается.
          </p>
        </>
      )}
    </section>
  );
}
