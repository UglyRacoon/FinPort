import { useRef, useState } from "react";
import {
  Upload,
  FileSpreadsheet,
  Download,
  CheckCircle2,
  ArrowRight,
  ChevronLeft,
  ShieldCheck,
} from "lucide-react";
import { type Asset, type Personal, type Demo, csv, rub } from "../lib/model";
const fields = [
  ["ticker", "Тикер"],
  ["name", "Название"],
  ["quantity", "Количество"],
  ["price", "Цена"],
  ["average", "Цена покупки"],
  ["kind", "Тип актива"],
] as const;
export default function Importer({
  demo,
  personal,
  onSave,
}: {
  demo: Demo;
  personal: Personal;
  onSave: (p: Personal) => Promise<void>;
}) {
  const [data, setData] = useState<(string | number)[][]>([]),
    [mapping, setMapping] = useState<Record<string, number>>({}),
    [name, setName] = useState(""),
    [err, setErr] = useState(""),
    [busy, setBusy] = useState(false),
    [drag, setDrag] = useState(false),
    [mode, setMode] = useState("Позиции");
  const input = useRef<HTMLInputElement>(null);
  const load = async (file: File) => {
    setErr("");
    if (!/\.(xlsx?|csv)$/i.test(file.name)) {
      setErr("Выберите файл CSV, XLS или XLSX.");
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setErr("Размер файла не должен превышать 8 МБ.");
      return;
    }
    setBusy(true);
    try {
      const XLSX = await import("xlsx");
      const buff = await file.arrayBuffer();
      let wb;
      if (/\.csv$/i.test(file.name)) {
        let text = new TextDecoder().decode(buff);
        if (text.includes("�"))
          text = new TextDecoder("windows-1251").decode(buff);
        wb = XLSX.read(text, { type: "string", raw: true });
      } else wb = XLSX.read(buff, { type: "array" });
      let rows: (string | number)[][] = [];
      for (const sheet of wb.SheetNames) {
        const r = XLSX.utils.sheet_to_json<(string | number)[]>(
          wb.Sheets[sheet],
          { header: 1, defval: "", blankrows: false },
        );
        const h = r.findIndex((t) =>
          t.some((v) => /тикер|ticker|isin|код бумаги/i.test(String(v))),
        );
        if (h >= 0) {
          rows = r.slice(h);
          break;
        }
        if (!rows.length) rows = r;
      }
      if (rows.length < 2)
        throw Error("В файле нет строк данных. Скачайте образец формата.");
      if (rows.length > 5001)
        throw Error("Максимум 5 000 строк за один импорт.");
      const tests: Record<string, RegExp> = {
        ticker: /тикер|ticker|isin|код бумаги/i,
        name: /название|наименование|name/i,
        quantity: /кол-?во|количество|quantity|qty/i,
        price: /^цена$|текущая цена|^price$|цена сделки/i,
        average: /средняя|покупки|average/i,
        kind: /тип актива|класс|asset type/i,
        operation: /операция|operation|направление/i,
        date: /дата|date/i,
      };
      setMapping(
        Object.fromEntries(
          Object.entries(tests).map(([k, re]) => [
            k,
            rows[0].findIndex((v) => re.test(String(v).trim())),
          ]),
        ),
      );
      setMode(
        rows[0].some((v) => tests.operation.test(String(v)))
          ? "Сделки"
          : "Позиции",
      );
      setData(rows);
      setName(file.name);
    } catch (e) {
      setErr((e as Error).message || "Не удалось прочитать файл.");
    } finally {
      setBusy(false);
    }
  };
  const get = (row: (string | number)[], f: string) =>
    String(row[mapping[f]] ?? "").trim();
  const toNum = (v: string) =>
    Number(v.replace(/[\s₽]/g, "").replace(",", "."));
  const positions: Asset[] = [];
  const trades: NonNullable<Personal["trades"]> = [];
  const problems: string[] = [];
  if (data.length) {
    for (let i = 1; i < data.length; i++) {
      const r = data[i];
      if (!r.some((v) => String(v).trim())) continue;
      const ticker = get(r, "ticker").toUpperCase(),
        q = toNum(get(r, "quantity")),
        pr = toNum(get(r, "price")),
        av = get(r, "average") ? toNum(get(r, "average")) : pr;
      if (
        !/^[A-ZА-Я0-9_.-]{1,24}$/.test(ticker) ||
        !Number.isFinite(q) ||
        q <= 0 ||
        !Number.isFinite(pr) ||
        pr <= 0 ||
        !Number.isFinite(av) ||
        av <= 0
      ) {
        problems.push(`Строка ${i + 1}: проверьте тикер, количество и цену.`);
        continue;
      }
      const known = demo.holdings.find(
        (a) => a.ticker === ticker || a.isin === ticker,
      );
      const code = known?.ticker || ticker;
      let kind = get(r, "kind") || known?.kind || "Акции";
      if (!["Акции", "Облигации", "Фонды", "Кэш"].includes(kind))
        kind = "Акции";
      const a: Asset = {
        ticker: code,
        name: get(r, "name") || known?.name || code,
        kind,
        sector: known?.sector || "Прочее",
        quantity: q,
        value: q * pr,
        cost: q * av,
        trend: [],
        figi: known?.figi,
        isin: known?.isin,
      };
      if (mode === "Сделки") {
        const op = get(r, "operation").toLowerCase();
        if (!/покупка|продажа|buy|sell/.test(op)) {
          problems.push(`Строка ${i + 1}: неизвестный тип операции.`);
          continue;
        }
        const raw = get(r, "date");
        const dt = /^\d{5}$/.test(raw) ? new Date((Number(raw)-25569)*86400000).toISOString().slice(0,10) : /^\d{2}\.\d{2}\.\d{4}$/.test(raw)
          ? raw.split(".").reverse().join("-")
          : raw;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dt) || Number.isNaN(Date.parse(dt)) || new Date(dt).toISOString().slice(0,10) !== dt) {
          problems.push(
            `Строка ${i + 1}: дата должна быть в формате ДД.ММ.ГГГГ или ГГГГ-ММ-ДД.`,
          );
          continue;
        }
        const sale = /продажа|sell/.test(op);
        const ex = positions.find((x) => x.ticker === code);
        if (sale && (!ex || ex.quantity < q)) {
          problems.push(
            `Строка ${i + 1}: продажа превышает остаток. Нужна полная история по порядку дат.`,
          );
          continue;
        }
        trades.push({
          ticker: code,
          date: dt,
          quantity: q,
          price: pr,
          type: sale ? "Продажа" : "Покупка",
        });
        if (ex) {
          const oldAvg = ex.cost / ex.quantity;
          ex.quantity += sale ? -q : q;
          ex.cost += sale ? -q * oldAvg : q * pr;
          ex.value = ex.quantity * pr;
        } else positions.push(a);
      } else {
        const ex = positions.find((x) => x.ticker === code);
        if (ex) {
          ex.quantity += q;
          ex.value += a.value;
          ex.cost += a.cost;
        } else positions.push(a);
      }
    }
  }
  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      const kept = positions.filter((a) => a.quantity > 0);
      const costSum = kept.reduce((s, a) => s + (a.cost || 0), 0);
      const valueSum = kept.reduce((s, a) => s + (a.value || 0), 0);
      const importedOps =
        mode === "Сделки"
          ? trades.map((t, i) => ({
              id: "legacy-" + Date.now() + "-" + i,
              date: t.date,
              type: t.type,
              ticker: t.ticker,
              quantity: t.quantity,
              price: t.price,
              amount:
                t.type === "Покупка" || t.type === "BUY"
                  ? -t.quantity * t.price
                  : t.quantity * t.price,
              cashDelta:
                t.type === "Покупка" || t.type === "BUY"
                  ? -t.quantity * t.price
                  : t.quantity * t.price,
              externalFlow: 0,
              fee: 0,
              currency: "RUB",
              external: false,
              source: "Ручной импорт",
              note: "Импорт таблицы сделок",
            }))
          : [];
      await onSave({
        ...personal,
        mode: "imported",
        broker: "Ручной импорт",
        holdings: kept,
        trades,
        ops: importedOps,
        income: [],
        events: [],
        future: [],
        series: {},
        seriesAdj: {},
        monthly: [],
        periodMeta: {},
        datedSeries: {},
        /* Своих операций в импорте позиций нет: «Вложено» считаем по цене
           покупки позиций, иначе оно равно нулю, а прибыль — всей стоимости. */
        totals: {
          value: Math.round(valueSum),
          cost: Math.round(costSum),
          cash: 0,
          dividends: 0,
          coupons: 0,
          fees: 0,
          invested: Math.round(costSum),
          withdrawn: 0,
          netInvested: Math.round(costSum),
        },
        priceSource: "Отчёт брокера",
        priceDate: new Date().toISOString(),
        reports: [
          {
            id: crypto.randomUUID(),
            name,
            date: new Date().toISOString(),
            count: data.length - 1,
          },
          ...(personal.reports || []),
        ],
      });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="importer">
      <p className="modal-description">
        Загрузите брокерский отчёт, чтобы собрать свой портфель. Файл
        обрабатывается в браузере.
      </p>
      {!data.length ? (
        <>
          <div
            className={"dropzone " + (drag ? "drag" : "")}
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              if (e.dataTransfer.files[0]) void load(e.dataTransfer.files[0]);
            }}
          >
            <span className="upload-icon">
              <Upload size={29} />
            </span>
            <h3>Перетащите отчёт сюда</h3>
            <p>CSV, XLS или XLSX · до 8 МБ</p>
            <button
              className="primary"
              disabled={busy}
              onClick={() => input.current?.click()}
            >
              {busy ? "Читаем файл…" : "Выбрать файл"}
            </button>
            <input
              ref={input}
              aria-label="Файл отчёта"
              type="file"
              accept=".csv,.xls,.xlsx"
              hidden
              onChange={(e) => {
                if (e.target.files?.[0]) void load(e.target.files[0]);
              }}
            />
          </div>
          <div className="info-line">
            <FileSpreadsheet />
            <div>
              <b>Таблица позиций или сделок</b>
              <p>
                Обязательные поля: тикер, количество и цена в рублях. Для сделок
                нужны операция и дата.
              </p>
            </div>
          </div>
          <button
            className="text-button"
            onClick={() =>
              csv("Образец-позиций", [
                [
                  "Тикер",
                  "Название",
                  "Количество",
                  "Цена",
                  "Цена покупки",
                  "Тип актива",
                ],
                ...demo.holdings
                  .slice(0, 3)
                  .map((a) => [
                    a.ticker,
                    a.name,
                    a.quantity,
                    +(a.value / a.quantity).toFixed(2),
                    +(a.cost / a.quantity).toFixed(2),
                    a.kind,
                  ]),
              ])
            }
          >
            <Download size={15} /> Скачать образец CSV
          </button>
        </>
      ) : (
        <>
          <div className="file-ok">
            <FileSpreadsheet size={22} />
            <div>
              <b>{name}</b>
              <small>{data.length - 1} строк в файле</small>
            </div>
            <button
              className="text-button"
              onClick={() => {
                setData([]);
                setErr("");
              }}
            >
              Заменить
            </button>
          </div>
          <label>
            Содержимое отчёта
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              <option>Позиции</option>
              <option>Сделки</option>
            </select>
          </label>
          <h3 className="subhead">Сопоставление столбцов</h3>
          <div className="form-grid">
            {[
              ...fields,
              ...(mode === "Сделки"
                ? [
                    ["operation", "Операция"],
                    ["date", "Дата"],
                  ]
                : []),
            ].map(([key, title]) => (
              <label key={key}>
                {title}
                {["ticker", "quantity", "price", "date", "operation"].includes(
                  key,
                )
                  ? " *"
                  : ""}
                <select
                  value={mapping[key] ?? -1}
                  onChange={(e) =>
                    setMapping({ ...mapping, [key]: +e.target.value })
                  }
                >
                  <option value={-1}>Не выбран</option>
                  {data[0].map((v, i) => (
                    <option value={i} key={i}>
                      {String(v) || "Столбец " + (i + 1)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <h3 className="subhead">Предварительный просмотр</h3>
          {positions.slice(0, 5).map((a) => (
            <div className="detail-row" key={a.ticker}>
              <span>
                {a.name} · {a.quantity} шт.
              </span>
              <b>{rub(a.value)}</b>
            </div>
          ))}
          {problems.length > 0 && (
            <div className="error">
              Ошибок: {problems.length}. {problems[0]}
            </div>
          )}
          <p className="notice">
            <ShieldCheck size={18} />{" "}
            {personal.holdings
              ? "Позиции заменят предыдущий импорт."
              : "Будет создан отдельный портфель."}{" "}
            Демо-данные не изменятся.
          </p>
          <button
            className="primary full"
            disabled={busy || !!problems.length || !positions.length}
            onClick={save}
          >
            <CheckCircle2 size={17} />
            {busy
              ? "Сохраняем…"
              : `Импортировать позиции (${positions.filter((a) => a.quantity > 0).length})`}
            <ArrowRight size={16} />
          </button>
          <button className="text-button" onClick={() => setData([])}>
            <ChevronLeft size={15} /> Назад
          </button>
        </>
      )}
      {err && (
        <p role="alert" className="error">
          {err}
        </p>
      )}
    </div>
  );
}
