import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2, Target, RefreshCw, Star } from "lucide-react";
import { headers, rub, num, pct, type Personal } from "../lib/model";

type RebRow = {
  ticker: string; name: string; weight: number; target: number; value: number;
  targetValue: number; delta: number; lots: number; lotPrice: number; action: string;
};
type Reb = { total: number; deposit: number; rows: RebRow[]; plan: { ticker: string; action: string; lots: number; sum: number }[] };
type Watch = {
  ticker: string; note: string; target: number | null; price: number; nkd: number;
  dividend: number | null; yieldPct: number | null; toTarget: number | null;
};
type GoalRow = { id: string; name: string; amount: number; date: string; current: number; rate: number };

const monthlyNeed = (g: GoalRow) => {
  const months = Math.max(
    1,
    Math.round((new Date(g.date + "T12:00:00").getTime() - Date.now()) / (30.44 * 86400e3)),
  );
  const r = (Number(g.rate) || 12) / 100 / 12;
  const fv = (Number(g.current) || 0) * Math.pow(1 + r, months);
  const need = Number(g.amount) - fv;
  if (need <= 0) return { months, need: 0 };
  const pay = r ? (need * r) / (Math.pow(1 + r, months) - 1) : need / months;
  return { months, need: Math.max(0, pay) };
};

export default function Plan({
  personal,
  save,
  toast,
}: {
  personal: Personal;
  save: (p: Personal) => Promise<void>;
  toast: (m: string) => void;
}) {
  const [reb, setReb] = useState<Reb | null>(null);
  const [deposit, setDeposit] = useState(0);
  const [draft, setDraft] = useState<Record<string, number>>({});
  const [watch, setWatch] = useState<Watch[]>([]);
  const [newWatch, setNewWatch] = useState({ ticker: "", target: "", note: "" });
  const [busy, setBusy] = useState(false);

  const loadReb = useCallback(async () => {
    const r = await fetch("/api/rebalance?deposit=" + (deposit || 0), { headers: headers() });
    const d = await r.json();
    if (d.ok) {
      setReb(d.rebalance);
      setDraft(Object.fromEntries(d.rebalance.rows.map((x: RebRow) => [x.ticker, x.target])));
    }
  }, [deposit]);

  const loadWatch = useCallback(async () => {
    const r = await fetch("/api/watchlist", { headers: headers(), signal: AbortSignal.timeout(30000) });
    const d = await r.json();
    if (d.ok) setWatch(d.items || []);
  }, []);

  useEffect(() => {
    void loadReb();
  }, [loadReb]);
  useEffect(() => {
    void loadWatch();
  }, [loadWatch]);

  const saveTargets = async () => {
    setBusy(true);
    try {
      const targets = Object.entries(draft)
        .filter(([t]) => t)
        .map(([ticker, weight]) => ({ ticker, weight: Number(weight) || 0 }));
      const sum = targets.reduce((s, t) => s + t.weight, 0);
      if (sum > 100.5) {
        toast("Сумма целевых долей больше 100%");
        return;
      }
      const r = await fetch("/api/rebalance", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ targets, deposit }),
      });
      const d = await r.json();
      if (d.ok) {
        setReb(d.rebalance);
        toast("Целевые доли сохранены");
      }
    } finally {
      setBusy(false);
    }
  };

  const addWatch = async () => {
    if (!newWatch.ticker.trim()) return;
    await fetch("/api/watchlist", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        ticker: newWatch.ticker.trim().toUpperCase(),
        target: Number(newWatch.target) || null,
        note: newWatch.note,
      }),
    });
    setNewWatch({ ticker: "", target: "", note: "" });
    toast("Бумага добавлена в список наблюдения");
    void loadWatch();
  };

  const goals: GoalRow[] = (personal.goals || []) as GoalRow[];
  const addGoal = async () => {
    const g: GoalRow = {
      id: "goal-" + Date.now(),
      name: "Новая цель",
      amount: 1000000,
      date: new Date(Date.now() + 3 * 365 * 86400e3).toISOString().slice(0, 10),
      current: 0,
      rate: 12,
    };
    await save({ ...personal, goals: [...goals, g] });
  };
  const patchGoal = async (id: string, patch: Partial<GoalRow>) => {
    await save({ ...personal, goals: goals.map((g) => (g.id === id ? { ...g, ...patch } : g)) });
  };
  const dropGoal = async (id: string) => {
    await save({ ...personal, goals: goals.filter((g) => g.id !== id) });
  };

  return (
    <>
      <section className="panel padded">
        <div className="panel-head flush">
          <h2>Ребалансировка</h2>
          <div className="inline-actions">
            <label className="field-inline">
              <span>Пополнение, ₽</span>
              <input
                type="number"
                min={0}
                step={1000}
                value={deposit || ""}
                placeholder="0"
                onChange={(e) => setDeposit(Number(e.target.value) || 0)}
              />
            </label>
            <button className="secondary" onClick={() => void loadReb()} disabled={busy}>
              <RefreshCw size={14} /> Пересчитать
            </button>
          </div>
        </div>
        <p className="muted small-text">
          Целевые доли считаются от всей суммы: бумаги + кэш + пополнение. Лоты округляются до целых.
        </p>
        {!reb || !reb.rows.length ? (
          <p className="notice">Задайте целевые доли кнопкой «Пересчитать» после ввода — они сохранятся.</p>
        ) : (
          <>
            <div className="scroll-x">
              <table className="mini-table">
                <thead>
                  <tr>
                    <th>Бумага</th><th>Сейчас</th><th>Доля</th><th>Цель, %</th><th>Действие</th><th>Лоты</th><th>Сумма</th>
                  </tr>
                </thead>
                <tbody>
                  {reb.rows.map((r) => (
                    <tr key={r.ticker}>
                      <td><b>{r.ticker}</b><small>{r.name}</small></td>
                      <td>{rub(r.value)}</td>
                      <td>{num(r.weight, 1)}%</td>
                      <td>
                        <input
                          className="weight-input"
                          type="number"
                          min={0}
                          max={100}
                          value={draft[r.ticker] ?? r.target}
                          onChange={(e) => setDraft({ ...draft, [r.ticker]: Number(e.target.value) })}
                        />
                      </td>
                      <td className={r.lots > 0 ? "positive" : r.lots < 0 ? "negative" : ""}>{r.action}</td>
                      <td>{r.lots || "—"}</td>
                      <td>{r.lots ? rub(Math.abs(r.lots) * r.lotPrice) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="inline-actions" style={{ marginTop: 12 }}>
              <button className="primary" onClick={() => void saveTargets()} disabled={busy}>
                Сохранить цели
              </button>
              <span className="muted small-text">
                Всего с пополнением: {rub(reb.total)}.
                {reb.plan.length
                  ? " План: " +
                    reb.plan.map((p) => `${p.action} ${p.lots} лот. ${p.ticker}`).join(", ") +
                    "."
                  : " Покупок не требуется."}
              </span>
            </div>
          </>
        )}
      </section>

      <section className="panel padded">
        <div className="panel-head flush">
          <h2>Список наблюдения</h2>
          <span className="subtle-tag"><Star size={12} /> вне портфеля</span>
        </div>
        <div className="watch-form">
          <input
            placeholder="Тикер"
            value={newWatch.ticker}
            onChange={(e) => setNewWatch({ ...newWatch, ticker: e.target.value.toUpperCase() })}
          />
          <input
            placeholder="Цена-цель, ₽"
            type="number"
            value={newWatch.target}
            onChange={(e) => setNewWatch({ ...newWatch, target: e.target.value })}
          />
          <input
            placeholder="Идея"
            value={newWatch.note}
            onChange={(e) => setNewWatch({ ...newWatch, note: e.target.value })}
          />
          <button className="secondary" onClick={() => void addWatch()}>
            <Plus size={15} /> Добавить
          </button>
        </div>
        {watch.length ? (
          <div className="scroll-x">
            <table className="mini-table">
              <thead>
                <tr><th>Бумага</th><th>Цена</th><th>Дивиденд</th><th>Доходность</th><th>До цели</th><th>Заметка</th><th /></tr>
              </thead>
              <tbody>
                {watch.map((w) => (
                  <tr key={w.ticker}>
                    <td><b>{w.ticker}</b></td>
                    <td>{w.price ? rub(w.price) : "—"}{w.nkd ? <small> + НКД {num(w.nkd, 2)}</small> : null}</td>
                    <td>{w.dividend ? num(w.dividend, 2) + " ₽" : "—"}</td>
                    <td>{w.yieldPct != null ? num(w.yieldPct, 2) + "%" : "—"}</td>
                    <td className={w.toTarget != null && w.toTarget < 0 ? "negative" : "positive"}>
                      {w.toTarget != null ? pct(w.toTarget) : "—"}
                    </td>
                    <td className="muted">{w.note || ""}</td>
                    <td>
                      <button
                        className="icon-button"
                        aria-label="Убрать"
                        onClick={async () => {
                          await fetch("/api/watchlist?ticker=" + w.ticker, { method: "DELETE", headers: headers() });
                          void loadWatch();
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="notice">Добавьте бумаги, которые присматриваете: цена и дивидендная доходность подтянутся сами.</p>
        )}
      </section>

      <section className="panel padded">
        <div className="panel-head flush">
          <h2>Цели</h2>
          <button className="secondary" onClick={() => void addGoal()}>
            <Target size={14} /> Добавить цель
          </button>
        </div>
        {goals.length ? (
          <div className="goal-grid">
            {goals.map((g) => {
              const need = monthlyNeed(g);
              const progress = g.amount ? Math.min(100, (g.current / g.amount) * 100) : 0;
              return (
                <div className="goal-card" key={g.id}>
                  <div className="goal-head">
                    <input
                      className="goal-name"
                      value={g.name}
                      onChange={(e) => void patchGoal(g.id, { name: e.target.value })}
                    />
                    <button className="icon-button" aria-label="Удалить" onClick={() => void dropGoal(g.id)}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <div className="goal-values">
                    <label>Цель, ₽<input type="number" value={g.amount} onChange={(e) => void patchGoal(g.id, { amount: Number(e.target.value) })} /></label>
                    <label>Уже есть, ₽<input type="number" value={g.current} onChange={(e) => void patchGoal(g.id, { current: Number(e.target.value) })} /></label>
                    <label>Срок<input type="date" value={g.date} onChange={(e) => void patchGoal(g.id, { date: e.target.value })} /></label>
                    <label>Доходность, %<input type="number" value={g.rate} onChange={(e) => void patchGoal(g.id, { rate: Number(e.target.value) })} /></label>
                  </div>
                  <div className="progress"><i style={{ width: progress + "%" }} /></div>
                  <div className="goal-foot">
                    <span>{num(progress, 1)}% · {need.months} мес.</span>
                    <b>{need.need ? rub(need.need) + " / мес." : "цель достигнута"}</b>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="notice">Пока одна цель на странице «Цели». Здесь можно вести несколько: квартира, подушка, пассивный доход.</p>
        )}
      </section>
    </>
  );
}
