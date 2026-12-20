import { useEffect, useState } from "react";
import { CalendarClock, Info } from "lucide-react";
import { headers, num, dateText, type Personal } from "../lib/model";

type Row = {
  ticker: string;
  amount: number;
  amountNet: number;
  declared: string;
  record: string;
  t1: string;
  payment: string;
  period: string;
  price: number | null;
  source: string;
};
type Item = { ticker: string; name: string; rows: Row[] };

/** Полная история и будущие дивиденды по каждой бумаге портфеля. */
export default function DividendHistory({ personal }: { personal: Personal }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [configured, setConfigured] = useState(false);
  const [open, setOpen] = useState<string>("");
  const [error, setError] = useState("");

  useEffect(() => {
    const ctrl = new AbortController();
    void (async () => {
      try {
        const r = await fetch(
          "/api/dividends?portfolioId=" + encodeURIComponent(personal.portfolioId || ""),
          { headers: headers(), signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(60000)]) },
        );
        if (!r.ok) throw Error("HTTP " + r.status);
        const d = await r.json();
        if (ctrl.signal.aborted) return;
        if (d.ok) {
          setItems(d.items || []);
          setConfigured(!!d.configured);
          setOpen((d.items || [])[0]?.ticker || "");
          setError("");
        } else setError(d.error || "Нет данных");
      } catch {
        if (!ctrl.signal.aborted) setError("Дивиденды недоступны");
      }
    })();
    return () => ctrl.abort();
  }, [personal.portfolioId, personal.portfolioRevision, personal.asof]);

  const priceOf = (ticker: string) => {
    const h = (personal.holdings || []).find((x) => x.ticker === ticker);
    return h && h.quantity ? h.value / h.quantity : 0;
  };
  const today = new Date().toISOString().slice(0, 10);

  return (
    <section className="panel padded">
      <div className="panel-head flush">
        <h2>Дивиденды по бумагам</h2>
        <span className="subtle-tag">
          <CalendarClock size={12} /> {configured ? "Т-Инвест" : "smart-lab"}
        </span>
      </div>
      {!items ? (
        <p className="notice"><Info size={16} /> {error || "Загружаем историю выплат…"}</p>
      ) : (
        <div className="div-history">
          {items.map((it) => {
            const price = priceOf(it.ticker);
            const last = it.rows[0];
            const future = it.rows.filter((r) => (r.record || r.payment) >= today).length;
            return (
              <div className={"div-group " + (open === it.ticker ? "open" : "")} key={it.ticker}>
                <button className="div-head" onClick={() => setOpen(open === it.ticker ? "" : it.ticker)}>
                  <b>{it.ticker}</b>
                  <span>{it.name}</span>
                  <small>
                    {it.rows.length ? `${it.rows.length} выплат` : "нет данных"}
                    {future ? ` · впереди ${future}` : ""}
                  </small>
                  {last && price > 0 && (
                    <em>{num((last.amount / price) * 100, 2)}% к текущей цене</em>
                  )}
                </button>
                {open === it.ticker && it.rows.length > 0 && (
                  <div className="scroll-x">
                    <table className="mini-table">
                      <thead>
                        <tr><th>Отсечка</th><th>Купить до</th><th>На акцию</th><th>После налога</th><th>Доходность</th><th>Период</th></tr>
                      </thead>
                      <tbody>
                        {it.rows.slice(0, 24).map((r, i) => {
                          const ref = r.price || price;
                          const isFuture = (r.record || r.payment) >= today;
                          return (
                            <tr key={i} className={isFuture ? "future" : ""}>
                              <td>{r.record ? dateText(r.record) : "—"}</td>
                              <td>{r.t1 ? dateText(r.t1) : "—"}</td>
                              <td>{num(r.amount, 2)} ₽</td>
                              <td>{num(r.amountNet, 2)} ₽</td>
                              <td>{ref ? num((r.amount / ref) * 100, 2) + "%" : "—"}</td>
                              <td className="muted">{r.period || "—"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <p className="muted small-text">
        «Купить до» — последний торговый день перед отсечкой (расчёты T+1). Суммы указаны до налога;
        колонка «после налога» — оценка 13%. Источник: Т-Инвест GetDividends, без токена — smart-lab.
      </p>
    </section>
  );
}
