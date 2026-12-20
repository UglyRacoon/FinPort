import { useRef, useState } from "react";
import { FileUp, ShieldCheck, TriangleAlert, X, Check } from "lucide-react";
import { headers } from "../lib/model";
import { parseReportFile, type ImportOp, type ImportReport } from "../lib/importers";

const TYPE_NAMES: Record<string, string> = {
  BUY: "Покупки",
  SELL: "Продажи",
  DIVIDEND: "Выплаты",
  AMORTISATION: "Амортизация",
  CASH_IN: "Пополнения",
  CASH_OUT: "Списания",
  SPLIT: "Корпоративные действия",
};

type Preview = {
  total: number;
  fresh: number;
  duplicates: number;
  from: string;
  to: string;
  byType: Record<string, number>;
  sample: ImportOp[];
  portfolioId?: string;
  revision?: number;
  previewToken?: string;
  warnings?: string[];
};

const money = (v: number) =>
  new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(v) + " ₽";

/**
 * Импорт отчёта брокера: файл → разбор → проверка дубликатов → подтверждение.
 * Повторная загрузка того же отчёта ничего не добавит.
 */
export default function ReportImport({
  onImported,
  onToast,
}: {
  onImported: () => void | Promise<void>;
  onToast: (m: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [fileName, setFileName] = useState("");
  const [report, setReport] = useState<ImportReport | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [showAllWarnings, setShowAllWarnings] = useState(false);

  const reset = () => {
    setReport(null);
    setPreview(null);
    setFileName("");
    setError("");
    setShowAllWarnings(false);
    if (input.current) input.current.value = "";
  };

  const pick = async (file: File | null) => {
    if (!file) return;
    setBusy("parse");
    setError("");
    setReport(null);
    setPreview(null);
    setFileName(file.name);
    try {
      if (file.size > 40 * 1024 * 1024) throw Error("Файл больше 40 МБ — уменьшите период отчёта или разделите его.");
      const parsed = await parseReportFile(file);
      if (!parsed.ops.length) throw Error("В файле не нашлось операций.");
      const r = await fetch("/api/import/preview", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ ops: parsed.ops, warnings: parsed.warnings }),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || "Не удалось проверить отчёт.");
      setReport(parsed);
      setPreview(d);
    } catch (e) {
      setError((e as Error).message);
      setFileName("");
    } finally {
      setBusy("");
    }
  };

  const apply = async () => {
    if (!report || !preview) return;
    setBusy("apply");
    setError("");
    try {
      const r = await fetch("/api/import/apply", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          ops: report.ops,
          warnings: report.warnings,
          portfolioId: preview.portfolioId,
          previewRevision: preview.revision,
          previewToken: preview.previewToken,
          meta: { name: fileName, broker: report.broker },
        }),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || "Импорт не удался.");
      await onImported();
      onToast(
        d.added
          ? `Импортировано ${d.added} операций${d.skipped ? `, пропущено ${d.skipped} дублей` : ""}` +
              (d.analyticsStatus === "incomplete" || d.analyticsStatus === "partial"
                ? " · аналитика будет неполной до загрузки котировок"
                : "")
          : "Новых операций нет — всё уже есть в портфеле",
      );
      reset();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="panel padded import-panel">
      <div className="panel-head flush">
        <h2>Импорт отчёта брокера</h2>
        <span className="subtle-tag">Сбербанк · Т-Инвестиции</span>
      </div>
      <p className="muted small-text">
        Загрузите отчёт (HTML Сбербанка или xlsx Т-Инвестиций). Сначала покажем,
        что будет добавлено: операции, которые уже есть в портфеле, пропускаются.
      </p>

      <input
        ref={input}
        type="file"
        accept=".html,.htm,.xlsx,.xls"
        className="file-hidden"
        onChange={(e) => void pick(e.target.files?.[0] || null)}
      />
      <div className="import-pick">
        <button
          className="primary"
          disabled={!!busy}
          onClick={() => input.current?.click()}
        >
          <FileUp size={15} /> {busy === "parse" ? "Разбираем…" : "Выбрать отчёт"}
        </button>
        {fileName && <span className="muted small-text">{fileName}</span>}
        {(report || preview) && (
          <button className="text-button" onClick={reset} disabled={!!busy}>
            <X size={14} /> Сбросить
          </button>
        )}
      </div>

      {error && <p className="error">{error}</p>}

      {report && preview && (
        <div className="import-preview">
          <div className="import-head">
            <b>{report.broker}</b>
            <span className="muted">
              {preview.from ? `${preview.from} — ${preview.to}` : ""}
            </span>
          </div>

          <div className="import-facts">
            <div className="detail-row">
              <span>Операций в отчёте</span>
              <b>{preview.total}</b>
            </div>
            <div className="detail-row">
              <span>Новых к импорту</span>
              <b className="positive">{preview.fresh}</b>
            </div>
            <div className="detail-row">
              <span>Уже есть в портфеле</span>
              <b>{preview.duplicates}</b>
            </div>
          </div>

          <div className="import-types">
            {Object.entries(preview.byType).map(([type, count]) => (
              <span key={type} className="import-chip">
                {TYPE_NAMES[type] || type}
                <b>{count}</b>
              </span>
            ))}
          </div>

          {preview.sample.length > 0 && (
            <div className="import-sample">
              <table>
                <thead>
                  <tr>
                    <th>Дата</th>
                    <th>Операция</th>
                    <th>Бумага</th>
                    <th className="right">Сумма</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.sample.map((o, i) => (
                    <tr key={i}>
                      <td>{o.date}</td>
                      <td>{TYPE_NAMES[o.type] || o.type}</td>
                      <td className="muted">{o.ticker || o.note}</td>
                      <td className="right">
                        {o.amount ? money(o.amount) : `${o.quantity} × ${o.price}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.fresh > preview.sample.length && (
                <p className="muted small-text">
                  …и ещё {preview.fresh - preview.sample.length}
                </p>
              )}
            </div>
          )}

          {report.warnings.length > 0 && (
            <div className="notice warning">
              <TriangleAlert size={16} />
              <span>
                Предупреждений: {report.warnings.length}.{" "}
                {(showAllWarnings ? report.warnings : report.warnings.slice(0, 3)).join("; ")}
                {!showAllWarnings && report.warnings.length > 3 ? " …" : ""}
              </span>
              {report.warnings.length > 3 && (
                <button className="text-button" onClick={() => setShowAllWarnings((v) => !v)}>
                  {showAllWarnings ? "Свернуть" : "Показать все"}
                </button>
              )}
            </div>
          )}

          {preview.fresh > 0 ? (
            <div className="import-actions">
              <button className="primary" onClick={() => void apply()} disabled={!!busy}>
                <Check size={15} />
                {busy === "apply"
                  ? "Импортируем…"
                  : `Подтвердить импорт (${preview.fresh})`}
              </button>
              <button className="text-button" onClick={reset} disabled={!!busy}>
                Отмена
              </button>
            </div>
          ) : (
            <p className="notice success" role="status">
              <ShieldCheck size={16} />
              Все операции из этого отчёта уже есть в портфеле — дубликаты не
              добавляются.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
