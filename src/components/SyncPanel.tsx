import { useState } from "react";
import { RefreshCw, Clock } from "lucide-react";
import { headers, type Personal } from "../lib/model";

/** Синхронизация сделок из Т-Инвест API и расписание. */
export default function SyncPanel({
  personal,
  save,
  reload,
  toast,
}: {
  personal: Personal;
  save: (p: Personal) => Promise<void>;
  reload: () => void;
  toast: (m: string) => void;
}) {
  const [days, setDays] = useState(personal.syncDays ?? 365);
  const [minutes, setMinutes] = useState(personal.syncEvery ?? 60);
  const [enabled, setEnabled] = useState(personal.syncEnabled ?? true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");

  const run = async () => {
    setBusy(true);
    setResult("");
    try {
      const r = await fetch("/api/tinvest/sync", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ days, portfolioId: personal.portfolioId }),
        signal: AbortSignal.timeout(120000),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || "Синхронизация не удалась");
      setResult(
        d.message ||
          `Добавлено ${d.added}, уже было ${d.skipped}` +
            (d.operationsComplete === false ? ` · История неполная: ${d.operationsReason || "лимит страниц"}` : "") +
            (d.snapshotComplete === false ? " · Снимок брокера неполный" : "") +
            (d.priceUpdated === false ? " · Котировки не обновлены, использована оценка брокера" : ""),
      );
      toast(d.message || (d.added ? `Загружено сделок: ${d.added}` : "Новых сделок нет"));
      reload();
    } catch (e) {
      setResult((e as Error).message);
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const commit = async (patch: Partial<Personal>) => {
    await save({ ...personal, ...patch });
    toast("Расписание сохранено");
  };

  return (
    <section className="panel padded">
      <div className="panel-head flush">
        <h2>Синхронизация сделок</h2>
        <span className="subtle-tag"><Clock size={12} /> по расписанию</span>
      </div>
      <p className="muted small-text">
        Сделки и выплаты тянутся напрямую через OperationsService/GetOperationsByCursor, без файлов отчётов.
        Повторная загрузка не создаёт дублей.
      </p>
      <div className="sync-grid">
        <label>Глубина, дней
          <input type="number" min={30} max={3650} step={30} value={days} onChange={(e) => setDays(Number(e.target.value))} />
        </label>
        <label>Каждые, минут
          <input type="number" min={15} max={1440} step={15} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} />
        </label>
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Автоматически
        </label>
      </div>
      <div className="inline-actions" style={{ marginTop: 10 }}>
        <button className="primary" onClick={() => void run()} disabled={busy}>
          <RefreshCw size={15} className={busy ? "spin" : ""} /> Синхронизировать
        </button>
        <button
          className="secondary"
          onClick={() => void commit({ syncDays: days, syncEvery: minutes, syncEnabled: enabled })}
        >
          Сохранить расписание
        </button>
        {result && <span className="muted small-text">{result}</span>}
      </div>
    </section>
  );
}
