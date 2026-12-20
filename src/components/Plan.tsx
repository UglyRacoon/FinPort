import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2, Target, RefreshCw, Star } from "lucide-react";
import { headers, rub, num, pct, type Personal } from "../lib/model";

type RebRow = {
  ticker: string; name: string; weight: number; target: number; value: number;
  targetValue: number; delta: number; lots: number; lotPrice: number; action: string;
};
type Reb = {
  total: number; deposit: number; cashLeft?: number; allowSells?: boolean; warnings?: string[];
  rows: RebRow[]; plan: { ticker: string; action: string; lots: number; sum: number; fee?: number }[];
};
type Watch = {
  ticker: string; note: string; target: number | null; price: number; nkd: number;
  dividend: number | null; yieldPct: number | null; toTarget: number | null;
};
type GoalRow = { id: string; name: string; amount: number; date: string; current: number; rate: number };

const monthlyNeed = (g: GoalRow) => {
  const target = new Date(g.date + "T12:00:00").getTime();
  if (!Number.isFinite(target)) return { months: 0, need: 0, status: "нет даты" };
  if (target <= Date.now()) {
    return { months: 0, need: 0, status: (Number(g.current) || 0) >= Number(g.amount) ? "достигнута" : "просрочена" };
  }
  const months = Math.max(1, Math.ceil((target - Date.now()) / (30.4375 * 86400e3)));
  /* Эффективная месячная ставка — та же, что в forecast() из model.ts. */
  const r = Math.pow(1 + (Number(g.rate) || 0) / 100, 1 / 12) - 1;
  const fv = (Number(g.current) || 0) * Math.pow(1 + r, months);
  const need = Number(g.amount) - fv;
  if (need <= 0) return { months, need: 0, status: "достигнута" };
  const pay = r ? (need * r) / (Math.pow(1 + r, months) - 1) : need / months;
  return { months, need: Math.max(0, pay), status: "ok" };
};

export default function Plan({
  personal,
  save,
  toast,
  reload,
}: {
  personal: Personal;
  save: (p: Personal) => Promise<void>;
  toast: (m: string) => void;
  reload?: () => void;
}) {
  const [reb, setReb] = useState<Reb | null>(null);
  const [deposit, setDeposit] = useState(0);
  const [allowSells, setAllowSells] = useState(true);
  const [draft, setDraft] = useState<Record<string, number>>({});
  const [goalDraft, setGoalDraft] = useState<Record<string, GoalRow>>({});
  const [watch, setWatch] = useState<Watch[]>([]);
  const [newWatch, setNewWatch] = useState({ ticker: "", target: "", note: "" });
  const [busy, setBusy] = useState(false);

  const fetchReb = useCallback(async () => {
    const r = await fetch(
      "/api/rebalance?deposit=" + (deposit || 0) + "&allowSells=" + (allowSells ? "1" : "0") + "&portfolioId=" + encodeURIComponent(personal.portfolioId || ""),
      { headers: headers() },
    );
    return r.json();
  }, [deposit, allowSells, personal.portfolioId]);
  const loadReb = async () => {
    const d = await fetchReb();
    if (d.ok) {
      setReb(d.rebalance);
      setDraft(Object.fromEntries(d.rebalance.rows.map((x: RebRow) => [x.ticker, x.target])));
    }
  };
  const fetchWatch = useCallback(
    () => fetch("/api/watchlist?portfolioId=" + encodeURIComponent(personal.portfolioId || ""), { headers: headers(), signal: AbortSignal.timeout(30000) }).then((r) => r.json()),
    [personal.portfolioId],
  );
  const loadWatch = async () => {
    const d = await fetchWatch();
    if (d.ok) setWatch(d.items || []);
  };
  useEffect(() => {
    let alive = true;
    void fetchReb().then((d) => {
      if (!alive || !d.ok) return;
      setReb(d.rebalance);
      setDraft(Object.fromEntries(d.rebalance.rows.map((x: RebRow) => [x.ticker, x.target])));
    }).catch(() => {});
    return () => { alive = false; };
  }, [fetchReb]);
  useEffect(() => {
    let alive = true;
    void fetchWatch().then((d) => {
      if (alive && d.ok) setWatch(d.items || []);
    }).catch(() => {});
    return () => { alive = false; };
  }, [fetchWatch]);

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
        body: JSON.stringify({ targets, deposit, allowSells, portfolioId: personal.portfolioId }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) {
        toast(d.error || "Не удалось сохранить цели");
        return;
      }
      if (d.ok) {
        setReb(d.rebalance);
        toast("Целевые доли сохранены");
        reload?.();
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
        portfolioId: personal.portfolioId,
      }),
    });
    setNewWatch({ ticker: "", target: "", note: "" });
    toast("Бумага добавлена в список наблюдения");
    void loadWatch();
    reload?.();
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
    setGoalDraft((d) => {
      const next = { ...d };
      delete next[id];
      return next;
    });
  };
  const saveGoalDraft = async (g: GoalRow) => {
    const d = goalDraft[g.id];
    if (!d) return;
    await patchGoal(g.id, d);
    toast("Цель сохранена");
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
            <label className="field-inline">
              <span>Продажи</span>
              <input
                type="checkbox"
                checked={allowSells}
                onChange={(e) => setAllowSells(e.target.checked)}
              />
            </label>
            <button className="secondary" onClick={() => void loadReb()} disabled={busy}>
              <RefreshCw size={14} /> Пересчитать
            </button>
          </div>
        </div>
        <p className="muted small-text">
          Целевые доли считаются от всей суммы: бумаги + кэш + пополнение. Лоты целые, комиссия и общий бюджет учитываются; при выключенных продажах докупка только на доступные деньги.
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
                Всего с пополнением: {rub(reb.total)}. Свободный остаток: {rub(reb.cashLeft ?? 0)}.
                {reb.warnings?.length ? " " + reb.warnings.join(" ") : ""}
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
                          await fetch("/api/watchlist?ticker=" + encodeURIComponent(w.ticker) + "&portfolioId=" + encodeURIComponent(personal.portfolioId || ""), { method: "DELETE", headers: headers() });
                          void loadWatch();
                          reload?.();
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
              const d = goalDraft[g.id] || g;
              const changed = !!goalDraft[g.id];
              const need = monthlyNeed(d);
              const progress = d.amount ? Math.min(100, (d.current / d.amount) * 100) : 0;
              const update = (patch: Partial<GoalRow>) =>
                setGoalDraft((prev) => ({ ...prev, [g.id]: { ...d, ...patch } }));
              return (
                <div className="goal-card" key={g.id}>
                  <div className="goal-head">
                    <input
                      className="goal-name"
                      value={d.name}
                      onChange={(e) => update({ name: e.target.value })}
                    />
                    <button className="icon-button" aria-label="Удалить" onClick={() => void dropGoal(g.id)}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <div className="goal-values">
                    <label>Цель, ₽<input type="number" value={d.amount} onChange={(e) => update({ amount: Number(e.target.value) })} /></label>
                    <label>Уже есть, ₽<input type="number" value={d.current} onChange={(e) => update({ current: Number(e.target.value) })} /></label>
                    <label>Срок<input type="date" value={d.date} onChange={(e) => update({ date: e.target.value })} /></label>
                    <label>Доходность, %<input type="number" value={d.rate} onChange={(e) => update({ rate: Number(e.target.value) })} /></label>
                  </div>
                  <div className="progress"><i style={{ width: progress + "%" }} /></div>
                  <div className="goal-foot">
                    <span>{num(progress, 1)}% · {need.months} мес. · эффективная ставка {num(d.rate, 1)}%</span>
                    <b>
                      {need.status === "достигнута"
                        ? "цель достигнута"
                        : need.status === "просрочена"
                          ? "срок прошёл"
                          : need.status === "нет даты"
                            ? "укажите дату"
                            : rub(need.need) + " / мес."}
                    </b>
                  </div>
                  {changed && (
                    <button className="secondary" onClick={() => void saveGoalDraft(g)}>
                      Сохранить цель
                    </button>
                  )}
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
