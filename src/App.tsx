import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  LayoutDashboard,
  Wallet,
  ChartNoAxesCombined,
  CalendarDays,
  ArrowLeftRight,
  Files,
  Settings,
  Sun,
  Moon,
  ChevronRight,
  ChevronDown,
  PanelLeftClose,
  PanelLeftOpen,
  Bell,
  BriefcaseBusiness,
  Upload,
  ArrowUpRight,
  ArrowRight,
  FileText,
  Target,
  Layers3,
  Search,
  Star,
  X,
  Check,
  Download,
  Plus,
  CheckCheck,
  RefreshCw,
  Info,
  ShieldCheck,
  Menu,
  LoaderCircle,
  CalendarClock,
  ChevronLeft,
  Sparkles,
  TrendingUp,
  Percent,
  Banknote,
} from "lucide-react";
import {
  AssetIcon,
  Mark,
  Balance,
  Allocation,
  Spark,
  MainChart,
  DrawdownChart,
  MonthlyBars,
} from "./components/Visuals";
import IncomeSection from "./components/Income";
import Assistant, { AiPanel } from "./components/Assistant";
const Importer = lazy(() => import("./components/Import"));
const ReportImport = lazy(() => import("./components/ReportImport"));
import {
  netInvested,
  flowsFrom,
  xirr,
  annualizedOrPeriod,
  passiveIncome,
  receivedLastYear,
  paymentNet,
} from "./lib/calc";
import {
  type Asset,
  type Demo,
  type Personal,
  type Goal,
  type EventItem,
  type OpItem,
  type Trade,
  type FuturePayment,
  headers,
  defaultGoal,
  sum,
  rub,
  num,
  pct,
  kinds,
  colors,
  forecast,
  risk,
  csv,
  dateText,
} from "./lib/model";
import Plan from "./components/Plan";
import DividendHistory from "./components/DividendHistory";
import SyncPanel from "./components/SyncPanel";
import { BetaPanel, RealReturnPanel, TaxPanel } from "./components/Insights";
import "./App.css";
import "./polish.css";
import "./theme.css";
const pages = [
  { id: "overview", name: "Обзор", icon: LayoutDashboard },
  { id: "portfolio", name: "Портфель", icon: Wallet },
  { id: "analytics", name: "Аналитика", icon: ChartNoAxesCombined },
  { id: "plan", name: "План", icon: Target },
  { id: "events", name: "Календарь", icon: CalendarDays },
  { id: "trades", name: "Сделки", icon: ArrowLeftRight },
  { id: "reports", name: "Отчёты", icon: Files },
  { id: "ai", name: "ИИ-помощник", icon: Sparkles },
];
const names: Record<string, string> = {
  overview: "Обзор портфеля",
  portfolio: "Мой портфель",
  analytics: "Аналитика",
  plan: "План",
  events: "Календарь выплат",
  trades: "История сделок",
  reports: "Мои отчёты",
  settings: "Настройки",
  goals: "Инвестиционная цель",
  ai: "ИИ-помощник",
};
const descriptions: Record<string, string> = {
  overview: "Ваши инвестиции — в одном месте.",
  portfolio: "Состав, стоимость и доходность ваших активов.",
  analytics: "Структура, доходность и риски портфеля.",
  plan: "Ребалансировка, список наблюдения и несколько целей.",
  events: "Дивиденды и купоны по вашим бумагам.",
  trades: "Покупки и продажи в выбранном портфеле.",
  reports: "Импорт брокерских отчётов и экспорт портфеля.",
  settings: "Источники данных и параметры расчёта.",
  goals: "Спланируйте путь к своей финансовой цели.",
  ai: "Вопросы по портфелю и разбор стратегии.",
};
function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement;
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    ref.current?.focus();
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab") {
        const els = ref.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input,select,[tabindex="0"]',
        );
        if (!els?.length) return;
        const first = els[0],
          last = els[els.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", handler);
    return () => {
      document.body.style.overflow = old;
      document.removeEventListener("keydown", handler);
      prev?.focus();
    };
  }, [onClose]);
  return (
    <div
      className="backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal"
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <div className="modal-head">
          <h2>{title}</h2>
          <button
            aria-label="Закрыть"
            className="icon-button"
            onClick={onClose}
          >
            <X size={19} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="empty">
      <Layers3 size={26} />
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}
function AssetTable({
  assets,
  onAsset,
  compact = false,
}: {
  assets: Asset[];
  onAsset: (a: Asset) => void;
  compact?: boolean;
}) {
  return (
    <div className={"asset-table " + (compact ? "compact" : "")}>
      <div className="table-row table-labels">
        <span>Актив</span>
        <span>Динамика</span>
        <span>Стоимость</span>
        <span>Доходность</span>
      </div>
      {assets.map((a, i) => {
        const gain = a.cost ? (a.value / a.cost - 1) * 100 : 0;
        return (
          <button
            className="table-row security"
            key={a.ticker}
            onClick={() => onAsset(a)}
          >
            <span className="asset-name">
              <AssetIcon a={a} />
              <span>
                <b>{a.name}</b>
                <small>{a.ticker}</small>
              </span>
            </span>
            <span>
              <Spark
                values={a.trend}
                color={["#61bda5", "#e5a28b", "#80a5ee", "#ab95d7"][i % 4]}
              />
            </span>
            <b className="val">{rub(a.value)}</b>
            <span className={"yield " + (gain >= 0 ? "positive" : "negative")}>
              {pct(gain)}
            </span>
          </button>
        );
      })}
      {assets.length === 0 && (
        <Empty title="Активы не найдены" text="Измените запрос или фильтр." />
      )}
    </div>
  );
}
function EventRow({
  e,
  onClick,
}: {
  e: EventItem;
  onClick: () => void;
}) {
  return (
    <button className="event-row" onClick={onClick}>
      <span className={"date-tile " + (e.type === "Купон" ? "violet" : "blue")}>
        <b>{new Date(e.date + "T12:00:00").getDate()}</b>
        <span>{dateText(e.date, { month: "short" }).replace(".", "")}</span>
      </span>
      <span className="event-name">
        <b>{e.title}</b>
        <small>
          {e.type} <i>·</i> {e.ticker}
        </small>
      </span>
      {/* Выплаты уже после налога: повторно его не удерживаем. */}
      <span className={"event-money" + (e.amount < 0 ? " negative" : "")}>
        {e.amount < 0 ? "−" : "+"}
        {rub(Math.abs(e.amount))}
      </span>
    </button>
  );
}
function App() {
  const [page, setPage] = useState(() => {
      const p = location.hash.slice(1);
      return names[p] ? p : "overview";
    }),
    [demo, setDemo] = useState<Demo | null>(null),
    [personal, setPersonal] = useState<Personal>({}),
    [loadError, setLoadError] = useState(""),
    [offline, setOffline] = useState<{ at: string } | null>(null),
    [modal, setModal] = useState(""),
    [selected, setSelected] = useState<Asset | null>(null),
    [event, setEvent] = useState<EventItem | null>(null),
    [toast, setToast] = useState(""),
    [collapsed, setCollapsed] = useState(false),
    [picker, setPicker] = useState(false),
    [menu, setMenu] = useState(false),
    [read, setRead] = useState(false),
    [saving, setSaving] = useState(false),
    [syncMsg, setSyncMsg] = useState(""),
    [navHidden, setNavHidden] = useState(false),
    [period, setPeriod] = useState<string>(() => {
      const saved = localStorage.getItem("pf_period");
      return saved && ["1Д", "1Н", "1М", "1Г", "Все"].includes(saved)
        ? saved
        : "1М";
    }),
    [query, setQuery] = useState(""),
    [filter, setFilter] = useState("Все"),
    [favoriteOnly, setFavoriteOnly] = useState(false),
    [sort, setSort] = useState("По стоимости"),
    [eventType, setEventType] = useState("Все"),
    [month, setMonth] = useState(0),
    [tradeType, setTradeType] = useState("Все"),
    [futureFromApi, setFutureFromApi] = useState<FuturePayment[] | null>(null),
    [futureNote, setFutureNote] = useState(""),
    [tokenConfigured, setTokenConfigured] = useState(false),
    [incomeVersion, setIncomeVersion] = useState(0),
    [theme, setTheme] = useState(() => localStorage.getItem("pf_theme") || "dark"),
    [portfolios, setPortfolios] = useState<
      { id: string; name: string; icon: string; description?: string; total: number; positions: number }[]
    >([]),
    [activeId, setActiveId] = useState(""),
    [newPort, setNewPort] = useState({ name: "", icon: "🚀", description: "" }),
    [upcoming, setUpcoming] = useState<EventItem[]>([]);
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoadError("");
    try {
      const r = await fetch("/api/portfolio", {
        headers: headers(),
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        const err = Error(d.error || "Не удалось загрузить портфель");
        (err as Error & { status?: number; code?: string }).status = r.status;
        (err as Error & { code?: string }).code = d.code;
        throw err;
      }
      const d = await r.json();
      if (seq !== loadSeq.current) return;
      if (!d.demo?.holdings) throw Error("Повреждён ответ сервера");
      setDemo(d.demo);
      setPersonal(d.personal);
      setOffline(null);
      if (Array.isArray(d.portfolios)) setPortfolios(d.portfolios);
      if (d.activeId) {
        setActiveId(d.activeId);
        localStorage.setItem("pf_active_portfolio", d.activeId);
      }
      /* Запись кэша не должна превращать свежий ответ в ошибку загрузки. */
      try {
        const at = new Date().toISOString();
        const key = "pf_cache_" + (d.activeId || "none");
        localStorage.setItem(key, JSON.stringify({ at, d }));
        localStorage.setItem("pf_cache_meta", JSON.stringify({ key, at, activeId: d.activeId || "" }));
      } catch {
        /* переполнение localStorage не отменяет свежие данные */
      }
      return d;
    } catch (err) {
      if (seq !== loadSeq.current) return;
      const status = (err as Error & { status?: number }).status;
      const code = (err as Error & { code?: string }).code;
      if (status) setLoadError((err as Error).message || "Хранилище недоступно");
      /* Повреждённый файл хранилища не маскируем кэшем: показываем ошибку восстановления. */
      if (code === "STORE_CORRUPT" || code === "STORE_ACCESS") return;
      try {
        const active = localStorage.getItem("pf_active_portfolio") || "";
        const metaRaw = localStorage.getItem("pf_cache_meta");
        const meta = metaRaw ? JSON.parse(metaRaw) : null;
        const key = active ? "pf_cache_" + active : meta?.key || "";
        const cacheRaw =
          (key ? localStorage.getItem(key) : null) ||
          (!active ? localStorage.getItem("pf_cache") : null);
        if (!cacheRaw) throw Error("no cache");
        const parsed = JSON.parse(cacheRaw);
        const d = parsed.d || parsed;
        if (!d?.demo?.holdings) throw Error("bad cache");
        setDemo(d.demo);
        setPersonal(d.personal);
        if (Array.isArray(d.portfolios)) setPortfolios(d.portfolios);
        if (d.activeId) setActiveId(d.activeId);
        setOffline({ at: parsed.at || meta?.at || "" });
      } catch {
        if (!status) {
          try {
            const r = await fetch("/demo-snapshot.json");
            if (!r.ok) throw Error();
            setDemo(await r.json());
          } catch {
            setLoadError("Не удалось загрузить портфель. Проверьте подключение.");
          }
        }
      }
    }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);
  useEffect(() => {
    const change = () => {
      const p = location.hash.slice(1);
      setPage(names[p] ? p : "overview");
      setMenu(false);
      setPicker(false);
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("pf_theme", theme);
  }, [theme]);
  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => setToast(""), 4200);
      return () => clearTimeout(t);
    }
  }, [toast]);
  const navigate = (id: string) => {
    location.hash = id;
    setPage(id);
    setMenu(false);
    setPicker(false);
    setModal("");
    window.scrollTo({ top: 0, behavior: "instant" });
  };
  const close = useCallback(() => {
    setModal("");
    setSelected(null);
    setEvent(null);
  }, []);
  const save = async (next: Personal) => {
    setSaving(true);
    try {
      const r = await fetch("/api/portfolio", {
        method: "PUT",
        headers: headers(),
        body: JSON.stringify({
          ...next,
          portfolioId: next.portfolioId || activeId || personal.portfolioId || undefined,
          portfolioRevision: next.portfolioRevision ?? personal.portfolioRevision,
        }),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        if (r.status === 409) await load();
        throw Error(
          d.error ||
            (r.status === 409
              ? "Портфель уже изменён в другом окне. Данные обновлены, повторите действие."
              : "Изменения не сохранены: нет связи с хранилищем. Повторите попытку."),
        );
      }
      const data = await r.json();
      if (!data || typeof data !== "object") throw Error();
      setPersonal(data);
      await load();
    } catch (e) {
      if ((e as Error)?.name === "TypeError") {
        throw Error("Изменения не сохранены: нет связи с хранилищем. Повторите попытку.");
      }
      throw e instanceof Error ? e : Error("Изменения не сохранены.");
    } finally {
      setSaving(false);
    }
  };
  const act = (next: Personal, msg: string) =>
    save(next)
      .then(() => setToast(msg))
      .catch((e) => setToast(e.message));
  const isDemo = personal.mode !== "imported" || !personal.holdings;
  const assets = isDemo ? demo?.holdings || [] : personal.holdings || [];
  const events = isDemo ? demo?.events || [] : personal.events || [];
  const ops = isDemo ? [] : personal.ops || [];
  const trades = isDemo ? demo?.trades || [] : personal.trades || [];
  const chartSeries = isDemo ? demo?.series || {} : personal.series || {};
  /* Для риска берём доходность без пополнений: иначе депозиты выдают себя
     за рост и раздувают Шарпа. */
  const riskSeries = isDemo
    ? demo?.series["1Г"] || []
    : personal.seriesAdj?.["1Г"] || [];
  const total = sum(assets),
    goal = personal.goal || defaultGoal,
    /* Ставка применяется только к будущим выплатам (они приходят до налога).
       Прошлые выплаты в отчёте уже после удержания — их не трогаем. */
    tax = (personal.useTax ?? true) ? (personal.tax ?? 13) : 0;
  const goalValue =
    goal.kind === "Стоимость портфеля" ? total : (total * goal.yield) / 100;
  const progress = Math.min(100, (goalValue / goal.amount) * 100);

  /* --- метрики по определениям учёта: вложено, прибыль, XIRR, пассивный доход --- */
  const demoInvested = (demo?.holdings || []).reduce((s, h) => s + (Number(h.cost) || 0), 0);
  const invested = isDemo
    ? demoInvested
    : ops.length
      ? netInvested(ops)
      : (personal.totals?.netInvested ?? 0);
  const profit = total - invested;
  const asofDate = isDemo
    ? demo?.asof || ""
    : personal.asof || personal.priceDate || "";
  const firstDate = isDemo ? "" : personal.first || "";
  const dayMeta = personal.periodMeta?.["1Д"];
  const dayChange = isDemo
    ? { amount: 0, pct: null as number | null }
    : (() => {
        const s = (personal.series || {})["1Д"] || [];
        if (s.length < 2) return { amount: 0, pct: null as number | null };
        const amount = s[s.length - 1] - s[0] - (dayMeta?.flow || 0);
        const base = s[0] + (dayMeta?.flow || 0);
        return { amount, pct: base > 0 ? (amount / base) * 100 : null };
      })();
  const positionsValue = isDemo
    ? 0
    : (personal.holdings || [])
        .filter((h) => h.kind !== "Кэш")
        .reduce((s, h) => s + h.value, 0);
  /* Выплаты из API брокера заменяют купоны из снимка импорта, а не дополняют
     их: иначе те же купоны посчитались бы дважды. */
  const future = isDemo ? [] : futureFromApi ?? personal.future ?? [];
  /* Пассивный доход считаем по тому же списку, что и календарь, иначе KPI
     расходится с таблицей выплат. */
  const passive = passiveIncome(future, tax, positionsValue);
  const received = isDemo
    ? { gross: 0, net: 0, count: 0 }
    : receivedLastYear(personal.income || [], asofDate || "1970-01-01");
  const xirrValue = isDemo
    ? { value: null as number | null, basis: "annual" as "annual" | "period" }
    : annualizedOrPeriod(
        xirr(flowsFrom(ops), total, asofDate || "1970-01-01"),
        firstDate || asofDate,
        asofDate,
      );
  /* Реальная доходность считается от годовой ставки: сравнивать «за период»
     с годовой инфляцией нельзя. */
  const xirrRaw = isDemo ? null : xirr(flowsFrom(ops), total, asofDate || "1970-01-01");
  const goalRemain = Math.max(0, goal.amount - goalValue);
  const xirrDays =
    firstDate && asofDate
      ? Math.max(
          1,
          Math.round(
            (new Date(asofDate).getTime() - new Date(firstDate).getTime()) /
              864e5,
          ),
        )
      : 0;
  const upcomingNet =
    upcoming.reduce((sum, e) => sum + (Number(e.amount) || 0), 0) *
    (1 - tax / 100);
  const topAssets = [...assets].sort((a, b) => b.value - a.value).slice(0, 5);
  const dayPct = (a: Asset) => {
    const t = a.trend || [];
    if (t.length < 2) return null;
    const prev = t[t.length - 2];
    return prev > 0 ? ((t[t.length - 1] / prev - 1) * 100) : null;
  };
  const filtered = assets
    .filter(
      (a) =>
        (a.name + " " + a.ticker + " " + (a.isin || ""))
          .toLowerCase()
          .includes(query.toLowerCase()) &&
        (filter === "Все" || a.kind === filter) &&
        (!favoriteOnly || personal.favorites?.includes(a.ticker)),
    )
    .sort((a, b) =>
      sort === "По названию"
        ? a.name.localeCompare(b.name, "ru")
        : sort === "По доходности"
          ? b.value / b.cost - a.value / a.cost
          : b.value - a.value,
    );
  const openAsset = (a: Asset) => {
    setSelected(a);
    setModal("asset");
  };
  const openEvent = (e: EventItem) => {
    setEvent(e);
    setModal("event");
  };
  const sync = async () => {
    setSaving(true);
    setSyncMsg("");
    try {
      const r = await fetch("/api/quotes", {
        headers: headers(),
        signal: AbortSignal.timeout(20000),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || "Котировки недоступны");
      if (isDemo) {
        setSyncMsg("Демонстрационный портфель не обновляется.");
        return;
      }
      let matched = 0;
      const priceMap = new Map<string, { ticker: string; priceRub: number; priceType?: string; priceTime?: string | null }>(
        (d.prices || []).map((p: { ticker: string; priceRub: number; priceType?: string; priceTime?: string | null }) => [p.ticker, p]),
      );
      const updated = assets.map((a) => {
        if (a.kind === "Кэш") return a;
        const p = priceMap.get(a.ticker);
        if (!p) return a;
        matched++;
        const next = Math.round(a.quantity * p.priceRub * 100) / 100;
        return { ...a, value: next, price: p.priceRub, priceType: p.priceType, priceTime: p.priceTime || undefined };
      });
      if (matched) {
        await save({
          ...personal,
          holdings: updated,
          priceDate: d.asof || new Date().toISOString(),
          priceType: matched ? "LIVE" : personal.priceType,
          priceSource: d.source || "MOEX ISS",
        });
        /* Пересобираем весь ряд и производные метрики, а не только последнюю точку. */
        try {
          await fetch("/api/series/rebuild", { method: "POST", headers: headers() });
        } catch {
          /* аналитика обновится при следующем пересчёте */
        }
        await load();
      }
      setSyncMsg(
        matched
          ? `Котировки обновлены: ${matched} из ${assets.filter((a) => a.kind !== "Кэш").length} (${d.source}).` +
            (matched < assets.filter((a) => a.kind !== "Кэш").length
              ? " Часть бумаг без свежей цены — использованы прежние цены."
              : "")
          : "Свежих котировок не нашлось: цены из отчёта сохранены.",
      );
    } catch (e) {
      setSyncMsg((e as Error).message || "Не удалось получить котировки.");
    } finally {
      setSaving(false);
    }
  };

  /* Будущие выплаты: T-Invest при наличии токена, иначе купоны из импорта.
     Перезапрашиваем при смене портфеля, подключении токена и открытии
     календаря — иначе после ввода токена остаётся старая подсказка. */
  useEffect(() => {
    if (isDemo) return;
    const ctrl = new AbortController();
    fetch("/api/income/future?portfolioId=" + encodeURIComponent(activeId || ""), {
      headers: headers(),
      signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(60000)]),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d || ctrl.signal.aborted) return;
        setTokenConfigured(!!d.configured);
        const list = Array.isArray(d.payments) ? d.payments : [];
        /* Частичный прогноз — всё равно показываем: пустой ответ не равен нулю. */
        setFutureFromApi(list.length || d.reason === "ok" || d.reason === "no-data" ? list : null);
        setFutureNote(d.error || ["partial", "unavailable"].includes(d.reason) ? d.message || "" : "");
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [isDemo, activeId, personal.portfolioRevision, incomeVersion, page]);

  /* Ближайшие выплаты грузим независимо от основного портфеля: тайм-аут
     внешнего сервиса не блокирует шапку, позиции и переключение портфелей. */
  useEffect(() => {
    if (isDemo) return;
    const ctrl = new AbortController();
    fetch("/api/upcoming?days=365&portfolioId=" + encodeURIComponent(activeId || ""), {
      headers: headers(),
      signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(45000)]),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((ud) => {
        if (!ud || ctrl.signal.aborted) return;
        type RawUpcoming = {
          id: string; ticker: string; title: string; type: string; date: string;
          amount: number; basis?: "gross" | "net"; gross?: number | null; net?: number | null;
          paymentDate?: string | null; recordDate?: string | null; paymentUnknown?: boolean;
          source?: string;
        };
        setUpcoming(
          (ud.items || []).map((x: RawUpcoming) => {
            const net = paymentNet(x, tax);
            return {
            id: x.id,
            ticker: x.ticker,
            title: x.title,
            type: x.type,
            date: x.date,
            amount: net,
            basis: "net" as const,
            gross: x.gross ?? (x.basis === "gross" ? x.amount : null),
            net,
            paymentDate: x.paymentDate,
            recordDate: x.recordDate,
            paymentUnknown: x.paymentUnknown,
            source: x.source,
            note:
              x.paymentUnknown
                ? "Дата выплаты не объявлена — показана дата фиксации"
                : x.type === "Купон"
                  ? "Купон по графику MOEX"
                  : "Дивиденд по объявленной дате выплаты",
          };
          }),
        );
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setUpcoming([]);
      });
    return () => ctrl.abort();
  }, [isDemo, activeId, personal.portfolioRevision, incomeVersion, tax]);

  /* Котировки обновляются раз в 30 минут, пока идёт торговля (МСК 09:50-18:55).
     Ссылка на актуальный sync держим в ref: иначе эффект перезапускается
     на каждый рендер и обновление зацикливается. */
  const syncRef = useRef(sync);
  useEffect(() => {
    syncRef.current = sync;
  });
  const refreshed = useRef(false);
  /* Интервал автообновления задаётся в настройках, по умолчанию 30 минут. */
  const refreshCfg = personal.refresh || {
    enabled: true,
    hours: 0,
    minutes: 30,
  };
  const refreshMs =
    Math.max(
      1,
      (Number(refreshCfg.hours) || 0) * 60 + (Number(refreshCfg.minutes) || 0),
    ) * 60000;
  useEffect(() => {
    if (isDemo || !refreshCfg.enabled) return;
    const inSession = () => {
      const now = new Date();
      const msk = new Date(
        now.getTime() + (now.getTimezoneOffset() + 180) * 60000,
      );
      const day = msk.getDay();
      if (day === 0 || day === 6) return false;
      const minutes = msk.getHours() * 60 + msk.getMinutes();
      return minutes >= 590 && minutes <= 1135;
    };
    const tick = () => {
      if (inSession()) void syncRef.current();
    };
    if (!refreshed.current) {
      refreshed.current = true;
      tick();
    }
    const id = window.setInterval(tick, refreshMs);
    return () => window.clearInterval(id);
  }, [isDemo, refreshMs, refreshCfg.enabled]);
  /* Выбранный период графика запоминаем: он общий для всех вкладок. */
  useEffect(() => {
    localStorage.setItem("pf_period", period);
  }, [period]);
  /* Нижняя панель прячется при прокрутке вниз и возвращается при прокрутке
     вверх — на телефоне она иначе закрывает контент. */
  useEffect(() => {
    let last = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      const dy = y - last;
      if (Math.abs(dy) < 8) return;
      last = y;
      if (dy > 0 && y > 140) setNavHidden(true);
      else if (dy < 0) setNavHidden(false);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  const exportReport = () => {
    csv("Портфель-" + (isDemo ? "демо" : "отчёт"), [
      [
        "Тикер",
        "Название",
        "Количество",
        "Цена",
        "Цена покупки",
        "Тип актива",
        "Стоимость",
        "Прибыль",
      ],
      ...assets.map((a) => [
        a.ticker,
        a.name,
        a.quantity,
        a.value / a.quantity,
        a.cost / a.quantity,
        a.kind,
        a.value,
        a.value - a.cost,
      ]),
    ]);
    setToast("Отчёт CSV подготовлен");
  };
  const overviewEvents = isDemo
    ? events.filter((e) => e.date >= (demo?.asof || "")).slice(0, 3)
    : events.slice(0, 3);
  const goalForecast = forecast(total, goal);
  const goalMonths = goalForecast.attained;
  const goalCard = (
    <section className="panel goal-summary">
      <div className="goal-summary-head">
        <span className="goal-icon">
          <Target size={16} />
        </span>
        <div className="goal-summary-title">
          <b>
            {goal.kind === "Стоимость портфеля" ? "Капитал" : "Доход"}{" "}
            {rub(goal.amount)}
          </b>
          <small>
            {num(progress, 1)}% · {rub(goalValue)}
          </small>
        </div>
        <button
          onClick={() => navigate("goals")}
          className="icon-button small"
          aria-label="Открыть инвестиционную цель"
        >
          <ArrowUpRight size={16} />
        </button>
      </div>
      <div className="progress">
        <i style={{ width: progress + "%" }} />
      </div>
      <div className="goal-meta">
        {goalRemain > 0 ? (
          <>
            <span>
              Осталось <b>{rub(goalRemain)}</b>
            </span>
            <span>
              {goalMonths > 0
                ? `≈ ${goalMonths} мес.`
                : goalMonths === 0
                  ? "цель достигнута"
                  : "срок не рассчитан"}
            </span>
          </>
        ) : (
          <span className="positive">
            <Check size={13} /> Цель достигнута
          </span>
        )}
      </div>
    </section>
  );
  return (
    <div
      className={
        "app " +
        (collapsed ? "collapsed " : "") +
        (navHidden ? "nav-hidden" : "")
      }
    >
      <aside className={"sidebar " + (menu ? "mobile-open" : "")}>
        <div className="brand">
          <Mark />
          <span>
            Портфель<span className="brand-dot">.</span>
          </span>
          {menu && (
            <button
              className="icon-button menu-close"
              onClick={() => setMenu(false)}
              aria-label="Закрыть меню"
            >
              <X />
            </button>
          )}
        </div>
        <div className="nav-section-label">Рабочее пространство</div>
        <nav>
          {pages.slice(0, 4).map((p) => (
            <button
              key={p.id}
              className={"nav-link " + (page === p.id ? "selected" : "")}
              onClick={() => navigate(p.id)}
              title={p.name}
            >
              <p.icon />
              <span>{p.name}</span>
              {page === p.id && <i />}
            </button>
          ))}
        </nav>
        <div className="nav-divider" />
        <div className="nav-section-label">Управление</div>
        <nav>
          {pages.slice(4).map((p) => (
            <button
              key={p.id}
              className={"nav-link " + (page === p.id ? "selected" : "")}
              onClick={() => navigate(p.id)}
              title={p.name}
            >
              <p.icon />
              <span>{p.name}</span>
            </button>
          ))}
          <button
            className={"nav-link " + (page === "goals" ? "selected" : "")}
            title="Цели"
            onClick={() => navigate("goals")}
          >
            <Target />
            <span>Цели</span>
          </button>
        </nav>
        <div className="sidebar-bottom">
          <button
            className="source-card"
            onClick={() => navigate("settings")}
            title="Источник данных"
          >
            <span className="t-logo">Т</span>
            <span>
              <b>
                {portfolios.find((p) => p.id === activeId)?.icon || "💼"}{" "}
                {portfolios.find((p) => p.id === activeId)?.name || "Мой портфель"}
              </b>
              <small>
                <i />
                {isDemo ? "Демо-режим" : personal.priceSource || "Отчёт брокера"}
              </small>
            </span>
            <ChevronRight size={14} />
          </button>
          <button
            className={
              "nav-link settings-link " +
              (page === "settings" ? "selected" : "")
            }
            onClick={() => navigate("settings")}
            title="Настройки"
          >
            <Settings />
            <span>Настройки</span>
          </button>
          <div className="sidebar-foot">
            <span className="online-dot" />
            Личное пространство
            <ShieldCheck size={13} />
          </div>
        </div>
      </aside>
      {menu && (
        <button
          className="mobile-scrim"
          onClick={() => setMenu(false)}
          aria-label="Закрыть меню"
        />
      )}
      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumbs">
            <button
              className="icon-button sidebar-toggle"
              aria-label="Свернуть или развернуть меню"
              onClick={() => setCollapsed(!collapsed)}
            >
              {collapsed ? (
                <PanelLeftOpen size={18} />
              ) : (
                <PanelLeftClose size={18} />
              )}
            </button>
            <span className="crumb-divider" />
            <span>Рабочее пространство</span>
            <ChevronRight size={12} />
            <b>{pages.find((p) => p.id === page)?.name || names[page]}</b>
          </div>
          <button className="mobile-brand" onClick={() => navigate("overview")}>
            <Mark />
            Портфель<span>.</span>
          </button>
          <div className="top-actions">
            <div className="top-date">
              <CalendarDays size={15} />
              {dateText(new Date().toISOString(), {
                day: "numeric",
                month: "long",
                year: "numeric",
              }).replace(" г.", "")}
            </div>
            <button
              className="icon-button theme-toggle"
              aria-label={theme === "dark" ? "Светлая тема" : "Тёмная тема"}
              title={theme === "dark" ? "Светлая тема" : "Тёмная тема"}
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            >
              {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
            </button>
            <button
              className="bell"
              aria-label="Уведомления"
              onClick={() => setModal("notifications")}
            >
              <Bell size={18} />
              {!read && events.length > 0 && <i />}
            </button>
            <span className="top-divider" />
            <button
              onClick={() => navigate("settings")}
              aria-label="Личный профиль"
              className="avatar"
            >
              АИ
            </button>
          </div>
        </header>
        <main>
          <div className="page-heading">
            <div>
              {isDemo && (
                <span className="demo-label">
                  <i /> ДЕМО
                </span>
              )}
              <h1>
                {page === "events" && !isDemo ? "История выплат" : names[page]}
              </h1>
              <p>
                {page === "events" && !isDemo
                  ? "Дивиденды, купоны и погашения из вашего отчёта."
                  : descriptions[page]}
              </p>
            </div>
            {page !== "portfolio" && page !== "events" && (
            <div className="portfolio-picker">
              <button
                className="account-select"
                aria-expanded={picker}
                onClick={() => setPicker(!picker)}
              >
                <BriefcaseBusiness size={16} />
                <span>{isDemo ? "Основной портфель" : "Мой портфель"}</span>
                <ChevronDown size={14} />
              </button>
              {picker && (
                <>
                  <button
                    aria-label="Закрыть список портфелей"
                    className="popover-shade"
                    onClick={() => setPicker(false)}
                  />
                  <div className="picker-menu">
                    <small>Портфели</small>
                    {portfolios.map((p) => (
                      <div className={"picker-row" + (p.id === activeId && !isDemo ? " active" : "")} key={p.id}>
                        <button
                          className="picker-item"
                          onClick={async () => {
                            setPicker(false);
                            await fetch("/api/portfolios/select", {
                              method: "POST",
                              headers: headers(),
                              body: JSON.stringify({ id: p.id }),
                            });
                            await load();
                            setToast("Открыт портфель: " + p.name);
                          }}
                        >
                          <span className="picker-icon">{p.icon}</span>
                          <span>
                            {p.name}
                            <small>
                              {p.positions} поз. · {rub(p.total)}
                              {p.description ? " · " + p.description : ""}
                            </small>
                          </span>
                          {p.id === activeId && !isDemo && <Check size={16} />}
                        </button>
                        {portfolios.length > 1 && (
                          <button
                            className="icon-button picker-del"
                            aria-label={"Удалить " + p.name}
                            onClick={async (e) => {
                              e.stopPropagation();
                              await fetch("/api/portfolios?id=" + p.id, {
                                method: "DELETE",
                                headers: headers(),
                              });
                              await load();
                            }}
                          >
                            <X size={14} />
                          </button>
                        )}
                      </div>
                    ))}
                    <button
                      onClick={() => {
                        setPicker(false);
                        setModal("portfolio");
                      }}
                    >
                      <Plus size={16} /> Новый портфель
                    </button>
                    <button
                      onClick={() => {
                        setPicker(false);
                        setModal("import");
                      }}
                    >
                      <Upload size={16} /> Импортировать отчёт
                    </button>
                  </div>
                </>
              )}
            </div>
            )}
          </div>
          {loadError && (
            <div className="panel notice warning" role="alert">
              <Info size={16} /> {loadError}
              <button className="text-button" onClick={() => void load()}>
                Повторить
              </button>
            </div>
          )}
          {offline && (
            <div className="panel notice" role="status">
              <Info size={16} />
              Офлайн-режим: показан кэш${offline.at ? " от " + dateText(offline.at, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : ""}. Запись заблокирована до связи с сервером.
              <button className="text-button" onClick={() => void load()}>
                Обновить
              </button>
            </div>
          )}
          {!demo ? (
            <div className="panel loading">
              {loadError ? (
                <>
                  <p>{loadError}</p>
                  <button className="secondary" onClick={load}>
                    Повторить
                  </button>
                </>
              ) : (
                <>
                  <LoaderCircle className="spin" />
                  Загружаем портфель…
                </>
              )}
            </div>
          ) : (
            <>
              {page === "overview" && (
                <>
                  <Balance
                    assets={assets}
                    series={chartSeries}
                    meta={personal.periodMeta || {}}
                    invested={invested}
                    profit={profit}
                    dayChange={dayChange}
                    asof={isDemo ? demo.asof : personal.asof || demo.asof}
                    period={period}
                    onPeriod={setPeriod}
                  />
                  <div className="kpi-grid">
                    <div className="kpi">
                      <span className="kpi-label">
                        <i className="kpi-icon"><Wallet size={15} /></i>
                        Вложено
                      </span>
                      <b>{rub(invested)}</b>
                    </div>
                    <div className="kpi">
                      <span className="kpi-label">
                        <i className="kpi-icon"><TrendingUp size={15} /></i>
                        Прибыль за всё время
                      </span>
                      <b className={profit >= 0 ? "positive" : "negative"}>
                        {profit >= 0 ? "+" : "−"}
                        {rub(Math.abs(profit))}
                      </b>
                      <small className={profit >= 0 ? "positive" : "negative"}>
                        {invested > 0
                          ? `${profit >= 0 ? "+" : "−"}${num(Math.abs((profit / invested) * 100), 2)}%`
                          : "—"}
                      </small>
                    </div>
                    <div className="kpi">
                      <span className="kpi-label">
                        <i className="kpi-icon"><Percent size={15} /></i>
                        Средняя доходность
                      </span>
                      <b>
                        {xirrValue.value == null
                          ? "—"
                          : num(xirrValue.value, 2) + "%"}
                      </b>
                      <small>
                        {xirrValue.value == null
                          ? "нужна история"
                          : `годовых · XIRR ${xirrDays} дн.`}
                      </small>
                    </div>
                    <div className="kpi">
                      <span className="kpi-label">
                        <i className="kpi-icon"><Banknote size={15} /></i>
                        Пассивный доход
                      </span>
                      <b>{rub(isDemo ? 0 : upcomingNet)}</b>
                      <small>в год, после налога</small>
                    </div>                  </div>
                  {goalCard}
                  <section className="panel top-assets">
                    <div className="panel-head">
                      <h2 className="head-with-icon">
                        <BriefcaseBusiness size={16} />
                        В портфеле
                      </h2>
                      <button
                        className="text-button"
                        onClick={() => navigate("portfolio")}
                      >
                        Все {assets.length} <ArrowRight size={14} />
                      </button>
                    </div>
                    <div className="top-assets-list">
                      {topAssets.map((a) => {
                        const p = dayPct(a);
                        return (
                          <button
                            key={a.ticker}
                            className="top-asset"
                            onClick={() => openAsset(a)}
                          >
                            <AssetIcon a={a} />
                            <span className="top-asset-name">
                              <b>{a.name}</b>
                              <small>
                                {a.ticker} · {num(a.quantity, 0)} шт.
                              </small>
                            </span>
                            <span className="top-asset-value">
                              <b>{rub(a.value)}</b>
                              <small className={p == null ? "muted" : p >= 0 ? "positive" : "negative"}>
                                {p == null
                                  ? "—"
                                  : `${p >= 0 ? "+" : "−"}${num(Math.abs(p), 2)}%`}
                              </small>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                  <div className="overview-lower">
                    <div className="right-stack">
                      <section className="panel events-card">
                        <div className="panel-head">
                          <h2>
                            {isDemo
                              ? "Ближайшие события"
                              : "Последние выплаты"}
                          </h2>
                          <CalendarDays size={17} className="muted" />
                        </div>
                        {overviewEvents.length ? (
                          overviewEvents.map((e) => (
                            <EventRow
                              key={e.id}
                              e={e}
                              onClick={() => openEvent(e)}
                            />
                          ))
                        ) : (
                          <Empty
                            title="Событий пока нет"
                            text="Объявленных выплат нет."
                          />
                        )}
                        <button
                          className="calendar-link"
                          onClick={() => navigate("events")}
                        >
                          Календарь выплат
                          <ArrowRight size={14} />
                        </button>
                      </section>
                    </div>
                  </div>
                </>
              )}
              {page === "portfolio" && (
                <>
                  <Allocation
                    assets={assets}
                    large
                    onOpen={() => navigate("analytics")}
                  />
                  <section className="panel section-panel">
                    <div className="panel-head">
                      <h2>
                        Активы портфеля{" "}
                        <span className="count">{assets.length}</span>
                      </h2>
                      <button
                        className="primary"
                        onClick={() => setModal("import")}
                      >
                        <Upload size={15} />
                        Импорт
                      </button>
                    </div>
                    <div className="tools-row">
                      <div className="search">
                        <Search size={17} />
                        <input
                          placeholder="Название, тикер или ISIN"
                          value={query}
                          onChange={(e) => setQuery(e.target.value)}
                        />
                        {query && (
                          <button
                            aria-label="Очистить поиск"
                            onClick={() => setQuery("")}
                          >
                            <X size={14} />
                          </button>
                        )}
                      </div>
                      <select
                        aria-label="Сортировка активов"
                        value={sort}
                        onChange={(e) => setSort(e.target.value)}
                      >
                        <option>По стоимости</option>
                        <option>По доходности</option>
                        <option>По названию</option>
                      </select>
                      <button
                        className={
                          "icon-button " + (favoriteOnly ? "is-fav" : "")
                        }
                        aria-label="Только избранные"
                        onClick={() => setFavoriteOnly(!favoriteOnly)}
                      >
                        <Star
                          size={17}
                          fill={favoriteOnly ? "currentColor" : "none"}
                        />
                      </button>
                    </div>
                    <div className="tabs">
                      {["Все", ...kinds].map((f) => (
                        <button
                          className={filter === f ? "active" : ""}
                          key={f}
                          onClick={() => setFilter(f)}
                        >
                          {f}
                        </button>
                      ))}
                    </div>
                    <AssetTable assets={filtered} onAsset={openAsset} />
                  </section>
                </>
              )}
              {page === "analytics" && (
                <>
                  <div className="two-columns">
                    <BetaPanel personal={personal} xirr={xirrValue.value} />
                    <RealReturnPanel xirr={xirrRaw} />
                  </div>
                  <div className="overview-grid">
                    <Balance
                      assets={assets}
                      series={chartSeries}
                      meta={personal.periodMeta || {}}
                      invested={invested}
                      profit={profit}
                      dayChange={dayChange}
                      asof={isDemo ? demo.asof : personal.asof || demo.asof}
                      period={period}
                      onPeriod={setPeriod}
                      datedSeries={isDemo ? undefined : personal.datedSeries}
                    />
                    <Allocation assets={assets} />
                  </div>
                  <div className="two-columns">
                    <section className="panel padded">
                      <h2>Структура по секторам</h2>
                      {Object.entries(
                        assets.reduce<Record<string, number>>(
                          (o, a) => ({
                            ...o,
                            [a.sector]: (o[a.sector] || 0) + a.value,
                          }),
                          {},
                        ),
                      )
                        .sort((a, b) => b[1] - a[1])
                        .map(([sector, v], i) => (
                          <div className="sector" key={sector}>
                            <div>
                              <span>{sector}</span>
                              <b>{num((v / (total || 1)) * 100, 1)}%</b>
                            </div>
                            <div className="progress">
                              <i
                                style={{
                                  width: (v / (total || 1)) * 100 + "%",
                                  background: colors[i % 4],
                                }}
                              />
                            </div>
                          </div>
                        ))}
                    </section>
                    <section className="panel padded">
                      <h2>Показатели риска</h2>
                      <p className="muted small-text">
                        {isDemo
                          ? "Расчёт по наблюдениям за год с приведением к годовой ставке"
                          : "По дневной доходности за год без пополнений и выводов"}
                      </p>
                      <div className="detail-row">
                        <span>Концентрация (HHI)</span>
                        <b>
                          {num(
                            assets.reduce(
                              (s, a) => s + (a.value / (total || 1)) ** 2,
                              0,
                            ),
                            3,
                          )}
                        </b>
                      </div>
                      {riskSeries.length > 2 ? (
                        Object.entries(
                          risk(riskSeries, personal.rf ?? 10),
                        ).filter(([k]) => ["vol", "dd", "sharpe", "sortino"].includes(k)).map(([k, v]) => (
                          <div key={k} className="detail-row">
                            <span>
                              {
                                {
                                  vol: "Волатильность",
                                  dd: "Максимальная просадка",
                                  sharpe: "Коэффициент Шарпа",
                                  sortino: "Коэффициент Сортино",
                                }[k]
                              }
                            </span>
                            <b>
                              {v == null ? "—" : num(Number(v), 2)}
                              {v != null && ["vol", "dd"].includes(k) ? "%" : ""}
                            </b>
                          </div>
                        ))
                      ) : (
                        <p className="notice">
                          Для расчёта риска нужна история котировок.
                        </p>
                      )}
                      <p className="notice">
                        <Info size={16} />
                        Риск: минимум 3 точки, годовая база 252 торговых дня, downside-порог 0.
                        Прочерк означает, что метрика не определена (например, нулевая волатильность),
                        а не нулевой риск. Историческая доходность не гарантирует результат в будущем.
                      </p>
                    </section>
                  </div>
                  <div className="two-columns">
                    <section className="panel padded">
                      <div className="panel-head flush">
                        <h2>Просадка портфеля</h2>
                        <span className="subtle-tag">за год</span>
                      </div>
                      <DrawdownChart series={riskSeries} />
                    </section>
                    <section className="panel padded">
                      <div className="panel-head flush">
                        <h2>Доходность по месяцам</h2>
                        <span className="subtle-tag">без пополнений</span>
                      </div>
                      <MonthlyBars
                        data={isDemo ? [] : personal.monthly || []}
                      />
                    </section>
                  </div>
                  <TaxPanel personal={personal} />
                </>
              )}
              {page === "events" && (isDemo ? (
                <>
                  <div className="metric-strip">
                    <Metric
                      label="Ожидаемые выплаты за 12 месяцев"
                      value={rub(
                        events.reduce((s, e) => s + e.amount, 0) *
                          (1 - tax / 100),
                      )}
                    />
                    <Metric
                      label="Дивиденды"
                      value={rub(
                        events
                          .filter((e) => e.type === "Дивиденды")
                          .reduce((s, e) => s + e.amount, 0) *
                          (1 - tax / 100),
                      )}
                    />
                    <Metric
                      label="Купоны"
                      value={rub(
                        events
                          .filter((e) => e.type === "Купон")
                          .reduce((s, e) => s + e.amount, 0) *
                          (1 - tax / 100),
                      )}
                    />
                  </div>
                  <section className="panel padded">
                    <div className="panel-head flush">
                      <h2>Календарь событий</h2>
                      <span className="subtle-tag">
                        {tax ? "После налога " + tax + "%" : "До налога"}
                      </span>
                    </div>
                    <div className="calendar-tools">
                      <div className="month-nav">
                        <button
                          className="icon-button"
                          disabled={month === 0}
                          aria-label="Предыдущий месяц"
                          onClick={() => setMonth(month - 1)}
                        >
                          <ChevronLeft size={17} />
                        </button>
                        <b>
                          {new Date(
                            new Date(demo.asof).getFullYear(),
                            new Date(demo.asof).getMonth() + month,
                            1,
                          ).toLocaleDateString("ru-RU", {
                            month: "long",
                            year: "numeric",
                          })}
                        </b>
                        <button
                          className="icon-button"
                          disabled={month === 11}
                          aria-label="Следующий месяц"
                          onClick={() => setMonth(month + 1)}
                        >
                          <ChevronRight size={17} />
                        </button>
                      </div>
                      <div className="tabs">
                        {["Все", "Дивиденды", "Купон"].map((t) => (
                          <button
                            key={t}
                            className={t === eventType ? "active" : ""}
                            onClick={() => setEventType(t)}
                          >
                            {t === "Купон" ? "Купоны" : t}
                          </button>
                        ))}
                      </div>
                    </div>
                    <CalendarView
                      demo={demo}
                      events={events.filter(
                        (e) => eventType === "Все" || e.type === eventType,
                      )}
                      month={month}
                      onEvent={openEvent}
                    />
                  </section>
                </>
              ) : (
                <IncomeSection
                  events={events}
                  future={future}
                  passive={passive}
                  received={received}
                  taxRate={tax}
                  holdings={assets}
                  asof={asofDate}
                  onEvent={openEvent}
                  futureNote={
                    futureNote ||
                    "Будущие выплаты приходят из Т-Инвестиций: подключите токен в настройках. Купоны облигаций пока считаются по графику MOEX."
                  }
                  tokenConfigured={tokenConfigured}
                  xirr={xirrValue}
                  profitPct={invested > 0 ? (profit / invested) * 100 : 0}
                />
              ))}
              {page === "events" && !isDemo && <DividendHistory personal={personal} />}
              {page === "plan" && (
                <Plan personal={personal} save={save} toast={setToast} reload={() => void load()} />
              )}
              {page === "trades" && (
                <OperationsList
                  ops={ops}
                  trades={trades}
                  isDemo={isDemo}
                  type={tradeType}
                  onType={setTradeType}
                  onImport={() => setModal("import")}
                />
              )}
              {page === "reports" && (
                <>
                  <div className="two-columns report-actions">
                    <section className="panel padded">
                      <span className="feature-icon blue">
                        <Upload />
                      </span>
                      <h2>Импорт отчёта</h2>
                      <p>
                        Загрузите таблицу позиций или сделок в формате CSV или
                        Excel.
                      </p>
                      <button
                        className="primary"
                        onClick={() => setModal("import")}
                      >
                        Выбрать отчёт <ArrowRight size={15} />
                      </button>
                    </section>
                    <section className="panel padded">
                      <span className="feature-icon violet">
                        <Download />
                      </span>
                      <h2>Экспорт портфеля</h2>
                      <p>
                        Выгрузите активы, стоимость и прибыль в таблицу для
                        анализа.
                      </p>
                      <div className="inline-actions">
                        <button className="secondary" onClick={exportReport}>
                          <Download size={15} /> CSV позиций
                        </button>
                        <a className="secondary" href="/api/export/xlsx">
                          <Download size={15} /> Excel с операциями
                        </a>
                        <a className="secondary" href="/api/export/backup">
                          <Download size={15} /> Копия портфеля JSON
                        </a>
                        <a className="secondary" href="/api/export/backup/all">
                          <Download size={15} /> Полный бэкап всех портфелей
                        </a>
                        <button className="secondary" onClick={() => window.print()}>
                          PDF (печать)
                        </button>
                      </div>
                    </section>
                  </div>
                  <Suspense fallback={<div className="panel loading">Загружаем импорт отчёта…</div>}>
                    <ReportImport
                      onImported={async () => { await load(); }}
                      onToast={setToast}
                    />
                  </Suspense>
                  <section className="panel padded">
                    <h2>История импорта</h2>
                    {personal.reports?.length ? (
                      personal.reports.map((r) => (
                        <div className="list-line" key={r.id}>
                          <FileText size={21} />
                          <div>
                            <b>{r.name}</b>
                            <small>
                              {dateText(r.date)} · {r.count} строк
                            </small>
                          </div>
                          <span className="positive">
                            <Check size={15} />
                            Импортирован
                          </span>
                        </div>
                      ))
                    ) : (
                      <Empty
                        title="Отчётов пока нет"
                        text="Здесь появятся сохранённые импорты вашего портфеля."
                      />
                    )}
                  </section>
                </>
              )}
              {page === "ai" && (
                <Assistant
                  key={personal.portfolioId || "none"}
                  onOpenSettings={() => navigate("settings")}
                  onToast={setToast}
                />
              )}
              {page === "goals" && (
                <GoalForm
                  total={total}
                  goal={goal}
                  save={async (g) => {
                    await save({ ...personal, goal: g });
                    setToast("Инвестиционная цель сохранена");
                  }}
                />
              )}
              {page === "settings" && (
                <>
                  <TinvestPanel
                    personal={personal}
                    isDemo={isDemo}
                    saving={saving}
                    sync={sync}
                    syncMsg={syncMsg}
                    onTokenChange={() => setIncomeVersion((v) => v + 1)}
                  />
                  <SyncPanel key={personal.portfolioId || "none"} personal={personal} save={save} reload={() => void load()} toast={setToast} />
                  <AiPanel onConfigured={() => setToast("ИИ подключён")} />
                  <SettingsForm
                    personal={personal}
                    save={async (p) => {
                      await save({ ...personal, ...p });
                      setToast("Настройки сохранены");
                    }}
                  />
                  <section className="panel padded settings-panel">
                    <h2>О рабочем пространстве</h2>
                    <p className="muted small-text">
                      Доступ привязан к этому браузеру. Исходные файлы отчётов
                      не отправляются на сервер: сохраняются только разобранные
                      позиции. Приложение не выставляет торговые поручения.
                    </p>
                    <button
                      className="text-button"
                      onClick={() => setModal("help")}
                    >
                      Как начать работу <ArrowRight size={14} />
                    </button>
                  </section>
                </>
              )}
              <footer>
                <span>
                  <span className={"status-dot " + (isDemo ? "demo" : "")} />
                  {isDemo
                    ? "Демонстрационные данные"
                    : "Данные вашего портфеля"}
                </span>
                <span>
                  <ShieldCheck size={12} />
                  Только для учёта инвестиций
                </span>
              </footer>
            </>
          )}
        </main>
      </div>
      <nav className="bottom-nav">
        <button
          className={page === "overview" ? "active" : ""}
          onClick={() => navigate("overview")}
        >
          <LayoutDashboard />
          Обзор
        </button>
        <button
          className={page === "portfolio" ? "active" : ""}
          onClick={() => navigate("portfolio")}
        >
          <Wallet />
          Портфель
        </button>
        <button className="mobile-import" onClick={() => setModal("import")}>
          <span>
            <Upload />
          </span>
          Импорт
        </button>
        <button
          className={page === "events" ? "active" : ""}
          onClick={() => navigate("events")}
        >
          <CalendarDays />
          Календарь
        </button>
        <button onClick={() => setMenu(!menu)}>
          <Menu />
          Меню
        </button>
      </nav>
      {modal === "import" && demo && (
        <Modal title="Импорт брокерского отчёта" onClose={close}>
          <Suspense fallback={<div className="panel loading">Загружаем импортёр…</div>}>
            <Importer
              demo={demo}
              personal={personal}
              onSave={async (p) => {
                await save(p);
                close();
                navigate("portfolio");
                setToast("Отчёт импортирован. Ваш портфель готов.");
              }}
            />
          </Suspense>
        </Modal>
      )}
      {modal === "portfolio" && (
        <Modal title="Новый портфель" onClose={close}>
          <p className="modal-description">
            Портфель объединяет любые источники: Т-Инвест по API, отчёт Сбербанка или экспорт Snowball.
            Все движения считаются вместе.
          </p>
          <label className="field-block">
            Название
            <input
              value={newPort.name}
              placeholder="Например, Инвестиционная ракета"
              onChange={(e) => setNewPort({ ...newPort, name: e.target.value })}
            />
          </label>
          <label className="field-block">
            Описание
            <input
              value={newPort.description}
              placeholder="Необязательно"
              onChange={(e) => setNewPort({ ...newPort, description: e.target.value })}
            />
          </label>
          <div className="field-block">
            Иконка
            <div className="icon-choice">
              {["💼", "🚀", "🏦", "📈", "🧭", "🪙", "🏠", "🎯", "🌱", "⚡"].map((ic) => (
                <button
                  key={ic}
                  className={"icon-choice-item" + (newPort.icon === ic ? " selected" : "")}
                  onClick={() => setNewPort({ ...newPort, icon: ic })}
                  aria-label={"Иконка " + ic}
                >
                  {ic}
                </button>
              ))}
            </div>
          </div>
          <button
            className="primary wide"
            disabled={!newPort.name.trim()}
            onClick={async () => {
              await fetch("/api/portfolios", {
                method: "POST",
                headers: headers(),
                body: JSON.stringify(newPort),
              });
              setNewPort({ name: "", icon: "🚀", description: "" });
              close();
              await load();
              setToast("Портфель создан");
            }}
          >
            Создать портфель
          </button>
        </Modal>
      )}
      {modal === "asset" && selected && (
        <Modal title="Карточка актива" onClose={close}>
          <div className="asset-detail-head">
            <AssetIcon a={selected} />
            <div>
              <h2>{selected.name}</h2>
              <p>
                {selected.ticker} · {selected.kind}
              </p>
            </div>
            <button
              className={
                "icon-button " +
                (personal.favorites?.includes(selected.ticker) ? "is-fav" : "")
              }
              disabled={saving}
              aria-label="В избранное"
              onClick={() =>
                void act(
                  {
                    ...personal,
                    favorites: personal.favorites?.includes(selected.ticker)
                      ? personal.favorites.filter((t) => t !== selected.ticker)
                      : [...(personal.favorites || []), selected.ticker],
                  },
                  personal.favorites?.includes(selected.ticker)
                    ? "Удалено из избранного"
                    : "Добавлено в избранное",
                )
              }
            >
              <Star
                size={20}
                fill={
                  personal.favorites?.includes(selected.ticker)
                    ? "currentColor"
                    : "none"
                }
              />
            </button>
          </div>
          <div className="asset-total">
            {rub(selected.value)}
            {selected.cost > 0 && (
              <span
                className={
                  selected.value - selected.cost >= 0 ? "positive" : "negative"
                }
              >
                {pct((selected.value / selected.cost - 1) * 100)}
              </span>
            )}
          </div>
          {selected.trend.length > 1 && (
            <div className="asset-detail-chart">
              {/* Ось в рублях за бумагу: пунктир — средняя цена покупки. */}
              <MainChart
                values={selected.trend}
                period="1М"
                asof={asofDate}
                priceAxis
                marker={{
                  value: selected.quantity
                    ? selected.cost / selected.quantity
                    : 0,
                  text: `${rub(selected.quantity ? selected.cost / selected.quantity : 0, 2)} · средняя`,
                }}
              />
            </div>
          )}
          {[
            ["Количество", num(selected.quantity, 2) + " шт."],
            ["Цена бумаги", rub(selected.value / selected.quantity, 2)],
            ["Средняя цена покупки", rub(selected.cost / selected.quantity, 2)],
            ["Прибыль", rub(selected.value - selected.cost, 2)],
            [
              "Доля портфеля",
              num((selected.value / (total || 1)) * 100, 2) + "%",
            ],
            ["Сектор", selected.sector],
            ["Лот", num(selected.lot || 1) + " шт."],
            ...(selected.priceType ? [["Тип цены", selected.priceType === "PREVPRICE" ? "Закрытие предыдущего дня" : selected.priceType]] : []),
            ...(selected.isin ? [["ISIN", selected.isin]] : []),
          ].map(([k, v]) => (
            <div className="detail-row" key={k}>
              <span>{k}</span>
              <b>{v}</b>
            </div>
          ))}
          <h3 className="subhead">Ближайшие выплаты</h3>
          {!isDemo && upcoming.filter((e) => e.ticker === selected.ticker).length ? (
            upcoming
              .filter((e) => e.ticker === selected.ticker)
              .slice(0, 3)
              .map((e) => (
                <EventRow
                  key={e.id}
                  e={e}
                  onClick={() => openEvent(e)}
                />
              ))
          ) : (
            <p className="muted small-text">
              Объявленных будущих выплат нет — ближайшая дата ещё не назначена.
            </p>
          )}
        </Modal>
      )}
      {modal === "event" && event && (() => {
        const evNet = event.basis === "gross" ? paymentNet(event, tax) : event.amount;
        const evStatus = event.date <= asofDate ? "Выплачено / в истории" : "Ожидается";
        return (
        <Modal title={event.date <= asofDate ? "Выплата" : "Предстоящая выплата"} onClose={close}>
          <span className="feature-icon violet">
            <CalendarClock />
          </span>
          <h2>{event.title}</h2>
          <p className="modal-description">{event.note}</p>
          <div className="asset-total">
            +{rub(Math.abs(evNet))}
          </div>
          {[
            [
              event.paymentUnknown ? "Дата фиксации (дата выплаты не объявлена)" : "Дата выплаты",
              dateText(event.paymentDate || event.date, {
                day: "numeric",
                month: "long",
                year: "numeric",
              }),
            ],
            ...(event.recordDate && event.recordDate !== (event.paymentDate || event.date)
              ? [["Дата фиксации", dateText(event.recordDate, { day: "numeric", month: "long", year: "numeric" })]]
              : []),
            ["Бумага", event.ticker],
            ["Тип", event.type],
            ["Налог", event.basis === "net" ? "Уже учтён в сумме источника" : tax ? tax + "%" : "Не учтён"],
            ["Источник", event.source || (isDemo ? "Демо" : "Отчёт / прогноз")],
            ["Статус", evStatus],
          ].map(([k, v]) => (
            <div className="detail-row" key={k}>
              <span>{k}</span>
              <b>{v}</b>
            </div>
          ))}
          <p className="notice">
            <Info size={16} />
            {isDemo
              ? "Демонстрационное событие, не прогноз выплаты."
              : "Прогноз выплаты: итоговая сумма зависит от решения эмитента и удержанного налога."}
          </p>
        </Modal>
        );
      })()}
      {modal === "notifications" && (
        <Modal title="Уведомления" onClose={close}>
          {events.length ? (
            <>
              <div className="notification-intro">
                <span className="subtle-tag">
                  {read ? "Всё прочитано" : "Новые события"}
                </span>
                <button
                  className="text-button"
                  onClick={() => {
                    setRead(true);
                    setToast("Уведомления прочитаны");
                  }}
                >
                  <CheckCheck size={15} />
                  Прочитать все
                </button>
              </div>
              {events.slice(0, 3).map((e) => (
                <EventRow
                  key={e.id}
                  e={e}
                  onClick={() => openEvent(e)}
                />
              ))}
              <button
                className="secondary full"
                onClick={() => navigate("events")}
              >
                Перейти в календарь
              </button>
            </>
          ) : (
            <Empty
              title="Нет новых уведомлений"
              text="События портфеля появятся здесь."
            />
          )}
        </Modal>
      )}
      {modal === "help" && (
        <Modal title="Начало работы" onClose={close}>
          {[
            [
              "1",
              "Изучите демо-портфель",
              "Переключайте периоды и открывайте карточки активов.",
            ],
            [
              "2",
              "Импортируйте свой отчёт",
              "Выберите CSV или Excel с тикером, количеством и ценой.",
            ],
            [
              "3",
              "Проверьте результат",
              "Сопоставьте столбцы и подтвердите импорт.",
            ],
          ].map(([n, h, p]) => (
            <div className="info-line" key={n}>
              <span className="step">{n}</span>
              <div>
                <b>{h}</b>
                <p>{p}</p>
              </div>
            </div>
          ))}
          <button className="primary full" onClick={() => setModal("import")}>
            Импортировать отчёт
          </button>
        </Modal>
      )}
      {toast && (
        <div className="toast" role="status">
          <Info size={16} />
          {toast}
          <button onClick={() => setToast("")} aria-label="Закрыть сообщение">
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
const opTone = (type: string) =>
  type === "Покупка" || type === "Пополнение"
    ? "green"
    : type === "Продажа" || type === "Вывод"
      ? "peach"
      : type === "Дивиденд" || type === "Дивиденды" || type === "Купон"
        ? "blue"
        : "violet";
const moneyInCurrency = (amount: number, currency: string) => {
  const cur = (currency || "RUB").toUpperCase();
  if (cur === "RUB") return rub(amount, 2);
  try {
    return new Intl.NumberFormat("ru-RU", {
      style: "currency",
      currency: cur === "SUR" ? "RUB" : cur,
      maximumFractionDigits: 2,
      minimumFractionDigits: 2,
    }).format(amount);
  } catch {
    return num(amount, 2) + " " + cur;
  }
};
const incomeTypes = ["Дивиденд", "Дивиденды", "Купон", "Амортизация", "Погашение"];
function OperationsList({
  ops,
  trades,
  isDemo,
  type,
  onType,
  onImport,
}: {
  ops: OpItem[];
  trades: Trade[];
  isDemo: boolean;
  type: string;
  onType: (t: string) => void;
  onImport: () => void;
}) {
  const [limit, setLimit] = useState(60);
  const rows: OpItem[] = isDemo
    ? trades
        .map((t, i) => ({
          id: "t" + i,
          date: t.date,
          type: t.type,
          ticker: t.ticker,
          quantity: t.quantity,
          price: t.price,
          amount: t.type === "Покупка" || t.type === "BUY" ? -t.quantity * t.price : t.quantity * t.price,
          fee: 0,
          currency: "RUB",
        }))
        .sort((a, b) => b.date.localeCompare(a.date))
    : [...ops].sort((a, b) => b.date.localeCompare(a.date));
  const match = (o: OpItem) =>
    type === "Все" ||
    o.type === type ||
    (type === "Выплаты" && incomeTypes.includes(o.type)) ||
    (type === "Деньги" && ["Пополнение", "Вывод"].includes(o.type));
  const filtered = rows.filter(match);
  const shown = filtered.slice(0, limit);
  const tabs = isDemo
    ? ["Все", "Покупка", "Продажа"]
    : ["Все", "Покупка", "Продажа", "Выплаты", "Деньги"];
  return (
    <section className="panel padded">
      <div className="panel-head flush">
        <h2>
          Операции <span className="count">{filtered.length}</span>
        </h2>
        <button className="secondary" onClick={onImport}>
          <Upload size={15} />
          Импорт
        </button>
      </div>
      <div className="tabs">
        {tabs.map((t) => (
          <button
            key={t}
            onClick={() => {
              onType(t);
              setLimit(60);
            }}
            className={type === t ? "active" : ""}
          >
            {t === "Покупка"
              ? "Покупки"
              : t === "Продажа"
                ? "Продажи"
                : t}
          </button>
        ))}
      </div>
      {shown.length ? (
        <>
          {shown.map((o) => (
            <div className="list-line" key={o.id}>
              <span className={"action-symbol " + opTone(o.type)}>
                {incomeTypes.includes(o.type) ? (
                  <ArrowUpRight size={19} />
                ) : o.type === "Пополнение" || o.type === "Вывод" ? (
                  <Download size={18} />
                ) : (
                  <ArrowLeftRight size={19} />
                )}
              </span>
              <div>
                <b>
                  {o.type}
                  {o.ticker && !["RUB", "CNY"].includes(o.ticker)
                    ? " · " + o.ticker
                    : ""}
                </b>
                <small>
                  {dateText(o.date)}
                  {o.type === "Покупка" || o.type === "Продажа"
                    ? ` · ${num(o.quantity, 0)} шт. по ${rub(o.price, 2)}`
                    : incomeTypes.includes(o.type)
                      ? " · выплата"
                      : ""}
                  {o.fee ? ` · комиссия ${rub(o.fee, 2)}` : ""}
                </small>
              </div>
              <strong className={o.amount < 0 ? "" : "positive"}>
                {(() => {
                  const original = (o as OpItem & { amountOriginal?: number }).amountOriginal;
                  const base = original !== undefined && original !== null ? original : o.amount;
                  const cur = String(o.currency || "RUB").toUpperCase();
                  const sign = base < 0 ? "−" : "+";
                  return (
                    <>
                      {sign}
                      {moneyInCurrency(Math.abs(base), cur)}
                      {cur !== "RUB" && o.amount !== 0 && original !== undefined && original !== null && (
                        <small className="muted"> · {rub(Math.abs(o.amount), 2)}</small>
                      )}
                    </>
                  );
                })()}
              </strong>
            </div>
          ))}
          {filtered.length > shown.length && (
            <button className="table-foot" onClick={() => setLimit(limit + 60)}>
              Показать ещё {Math.min(60, filtered.length - shown.length)}
              <ChevronDown size={14} />
            </button>
          )}
        </>
      ) : (
        <Empty
          title="Операций пока нет"
          text="Загрузите полную историю операций из отчёта брокера."
        />
      )}
    </section>
  );
}
type TinvestStatus = {
  configured: boolean;
  ok?: boolean;
  source?: string | null;
  accounts?: { id: string; name: string; type?: string; status?: string }[];
  error?: string;
  message?: string;
  ca?: boolean;
};
const accountKind = (type?: string) =>
  type === "ACCOUNT_TYPE_TINKOFF_IIS"
    ? "ИИС"
    : type === "ACCOUNT_TYPE_INVEST_BOX"
      ? "Инвест-копилка"
      : type === "ACCOUNT_TYPE_TINKOFF"
        ? "Брокерский счёт"
        : type?.replace("ACCOUNT_TYPE_", "") || "Счёт";
function TinvestPanel({
  personal,
  isDemo,
  saving,
  sync,
  syncMsg,
  onTokenChange,
}: {
  personal: Personal;
  isDemo: boolean;
  saving: boolean;
  sync: () => Promise<void>;
  syncMsg: string;
  onTokenChange: () => void;
}) {
  const [status, setStatus] = useState<TinvestStatus | null>(null),
    [token, setToken] = useState(""),
    [busy, setBusy] = useState(""),
    [err, setErr] = useState(""),
    [note, setNote] = useState("");
  const check = useCallback(async () => {
    try {
      const r = await fetch("/api/tinvest/status", { headers: headers() });
      const d = await r.json();
      setStatus(d);
      setErr("");
    } catch {
      setStatus(null);
      setErr(
        "Локальный сервер не отвечает. Запустите приложение файлом FinPort.mjs.",
      );
    }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void check(), 0);
    return () => window.clearTimeout(timer);
  }, [check]);
  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    setBusy("connect");
    setErr("");
    setNote("");
    try {
      const r = await fetch("/api/tinvest/token", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ token: token.trim() }),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || "Токен не принят.");
      setToken("");
      setNote(
        "Токен сохранён в FinPort.env и проверен: Т-Инвестиции ответили списком счетов.",
      );
      await check();
      onTokenChange();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const disconnect = async () => {
    setBusy("disconnect");
    setNote("");
    try {
      await fetch("/api/tinvest/token", {
        method: "DELETE",
        headers: headers(),
      });
      await check();
      onTokenChange();
      setNote("Токен удалён с сервера.");
    } catch {
      setErr("Не удалось удалить токен.");
    } finally {
      setBusy("");
    }
  };
  const connected = !!status?.configured && !!status?.ok;
  return (
    <section className="panel padded settings-panel">
      <div className="panel-head flush">
        <h2>Т-Инвестиции API</h2>
        <span className="subtle-tag">Только чтение</span>
      </div>
      <div className="provider">
        <span className="t-logo big">Т</span>
        <div>
          <h3>Соединение с брокером</h3>
          <p>
            {connected
              ? "Подключено · " + (status?.accounts?.length || 0) + " счёт(а)"
              : status?.configured
                ? "Токен задан, но не принят"
                : "Токен не задан"}
          </p>
        </div>
      </div>
      {isDemo && (
        <p className="muted small-text">
          Открыт демонстрационный портфель. Импортируйте отчёт, чтобы котировки
          применялись к вашим бумагам.
        </p>
      )}
      {!isDemo && (
        <p className="muted small-text">
          Источник цен: {personal.priceSource || "отчёт брокера"}.
          {personal.priceDate
            ? " Обновление: " + dateText(personal.priceDate) + "."
            : ""}
        </p>
      )}
      {status === null && err ? (
        <p className="error">{err}</p>
      ) : (
        <form onSubmit={connect}>
          <label>
            {status?.configured ? "Заменить токен" : "Токен Т-Инвестиций"}
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="t.XXXXXXXX…"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </label>
          <p className="muted small-text">
            Токен хранится на этом компьютере в файле FinPort.env и в браузер не
            передаётся. Нужны только права на чтение портфеля и котировок.
          </p>
          <div className="inline-actions">
            <button className="primary" disabled={busy === "connect" || !token.trim()}>
              {busy === "connect" ? "Проверяем…" : "Подключить"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={saving}
              onClick={() => void sync()}
            >
              <RefreshCw size={15} className={saving ? "spin" : ""} />
              {saving ? "Обновляем…" : "Обновить котировки"}
            </button>
            {status?.configured && (
              <button
                type="button"
                className="text-button"
                disabled={busy === "disconnect"}
                onClick={() => void disconnect()}
              >
                <X size={14} /> Отключить
              </button>
            )}
          </div>
        </form>
      )}
      {connected && !!status?.accounts?.length && (
        <>
          <h3 className="subhead">Счета</h3>
          {status.accounts.map((a) => (
            <div className="detail-row" key={a.id}>
              <span>
                {a.name || "Счёт"} · {accountKind(a.type)}
              </span>
              <b>{"•••• " + a.id.slice(-4)}</b>
            </div>
          ))}
        </>
      )}
      {status?.configured && status.ok === false && (
        <p className="error">{status.error || "Т-Инвестиции отклонили токен."}</p>
      )}
      {status && !status.ca && (
        <p className="notice">
          <Info size={17} />
          Не найден корневой сертификат Минцифры: соединение с T-Invest может
          отклоняться.
        </p>
      )}
      {err && status !== null && <p className="error">{err}</p>}
      {note && (
        <p className="notice" role="status">
          <Check size={17} />
          {note}
        </p>
      )}
      {syncMsg && (
        <p className="notice" role="status">
          <Info size={17} />
          {syncMsg}
        </p>
      )}
    </section>
  );
}
function Metric({
  label,
  value,
  positive = false,
  hint,
  sub,
}: {
  label: string;
  value: string;
  positive?: boolean;
  hint?: string;
  sub?: string;
}) {
  /* Знак валюты отдельным элементом: он меньше цифр и не отрывается от числа. */
  const parts = String(value).split(/\s*₽/);
  return (
    <div className="panel metric" title={hint}>
      <span>{label}</span>
      <b className={positive ? "positive" : ""}>
        <em>{parts[0]}</em>
        {parts[1] !== undefined && <i>₽</i>}
      </b>
      {sub && <small className="metric-sub">{sub}</small>}
      {hint && <small className="metric-hint muted">{hint}</small>}
    </div>
  );
}
function CalendarView({
  demo,
  events,
  month,
  onEvent,
}: {
  demo: Demo;
  events: EventItem[];
  month: number;
  onEvent: (e: EventItem) => void;
}) {
  const d = new Date(demo.asof + "T12:00:00"),
    m = new Date(d.getFullYear(), d.getMonth() + month, 1);
  const days = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
  const offset = (m.getDay() + 6) % 7;
  const es = events.filter((e) => {
    const x = new Date(e.date + "T12:00:00");
    return x.getMonth() === m.getMonth() && x.getFullYear() === m.getFullYear();
  });
  return (
    <>
      <div className="calendar-grid">
        {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((v) => (
          <b key={v}>{v}</b>
        ))}
        {Array.from({ length: offset }, (_, i) => (
          <span key={"empty" + i} />
        ))}
        {Array.from({ length: days }, (_, i) => {
          const day = i + 1,
            found = es.filter((e) => Number(e.date.slice(-2)) === day);
          return found.length ? (
            <button
              key={day}
              className="has-event"
              onClick={() => onEvent(found[0])}
            >
              {day}
              <i />
            </button>
          ) : (
            <span
              key={day}
              className={month === 0 && day === d.getDate() ? "today" : ""}
            >
              {day}
            </span>
          );
        })}
      </div>
      <h3 className="subhead">Выплаты за месяц</h3>
      {es.length ? (
        es.map((e) => (
          <EventRow key={e.id} e={e} onClick={() => onEvent(e)} />
        ))
      ) : (
        <Empty
          title="Выплат не запланировано"
          text="Попробуйте выбрать другой месяц или тип выплаты."
        />
      )}
    </>
  );
}
function SettingsForm({
  personal,
  save,
}: {
  personal: Personal;
  save: (p: Personal) => Promise<void>;
}) {
  const [tax, setTax] = useState(personal.tax ?? 13),
    [rf, setRf] = useState(personal.rf ?? 10),
    [enabled, enable] = useState(personal.useTax ?? true),
    [refreshOn, setRefreshOn] = useState(personal.refresh?.enabled ?? true),
    [hours, setHours] = useState(personal.refresh?.hours ?? 0),
    [minutes, setMinutes] = useState(personal.refresh?.minutes ?? 30),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const interval =
    !hours && !minutes
      ? "1 мин"
      : [hours ? `${hours} ч` : "", minutes ? `${minutes} мин` : ""]
          .filter(Boolean)
          .join(" ");
  return (
    <form
      className="panel padded settings-panel"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          await save({
            tax,
            rf,
            useTax: enabled,
            refresh: { enabled: refreshOn, hours, minutes },
          });
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>Параметры расчёта</h2>
      <div className="toggle-row">
        <div>
          <b>Учитывать налог на выплаты</b>
          <small>Показывать дивиденды и купоны после налога</small>
        </div>
        <button
          type="button"
          className={"switch " + (enabled ? "on" : "")}
          role="switch"
          aria-checked={enabled}
          aria-label="Учитывать налог"
          onClick={() => enable(!enabled)}
        >
          <i />
        </button>
      </div>
      <div className="form-grid">
        <label>
          Ставка налога, %
          <input
            type="number"
            min="0"
            max="100"
            step="0.1"
            required
            value={tax}
            onChange={(e) => setTax(+e.target.value)}
          />
        </label>
        <label>
          Безрисковая ставка, %
          <input
            type="number"
            min="0"
            max="100"
            step="0.1"
            required
            value={rf}
            onChange={(e) => setRf(+e.target.value)}
          />
        </label>
      </div>
      <h3 className="subhead">Автообновление данных</h3>
      <div className="toggle-row">
        <div>
          <b>Обновлять автоматически</b>
          <small>Цены и будущие выплаты, пока идёт торговля</small>
        </div>
        <button
          type="button"
          className={"switch " + (refreshOn ? "on" : "")}
          role="switch"
          aria-checked={refreshOn}
          aria-label="Автообновление данных"
          onClick={() => setRefreshOn(!refreshOn)}
        >
          <i />
        </button>
      </div>
      {refreshOn && (
        <>
          <div className="form-grid">
            <label>
              Часы
              <input
                type="number"
                min="0"
                max="23"
                step="1"
                value={hours}
                onChange={(e) => setHours(Math.max(0, Math.min(23, +e.target.value)))}
              />
            </label>
            <label>
              Минуты
              <input
                type="number"
                min="0"
                max="59"
                step="1"
                value={minutes}
                onChange={(e) => setMinutes(Math.max(0, Math.min(59, +e.target.value)))}
              />
            </label>
          </div>
          <p className="muted small-text">
            Интервал: {interval}. Цены дополнительно обновляются при запуске
            приложения.
          </p>
        </>
      )}
      <button className="primary" disabled={busy}>
        {busy ? "Сохраняем…" : "Сохранить настройки"}
      </button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}
function GoalForm({
  total,
  goal,
  save,
}: {
  total: number;
  goal: Goal;
  save: (g: Goal) => Promise<void>;
}) {
  const [g, setG] = useState(goal),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState("");
  const f = forecast(total, g);
  const field = (key: keyof Goal, value: string | number) =>
    setG({ ...g, [key]: value });
  return (
    <div className="two-columns goal-layout">
      <form
        className="panel padded"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr("");
          try {
            await save(g);
          } catch (e) {
            setErr((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2>Параметры цели</h2>
        <label>
          Цель
          <select
            value={g.kind}
            onChange={(e) => field("kind", e.target.value)}
          >
            <option>Стоимость портфеля</option>
            <option>Пассивный доход в год</option>
          </select>
        </label>
        <label>
          Целевая сумма, ₽
          <input
            required
            min="1"
            max="999999999999"
            type="number"
            value={g.amount}
            onChange={(e) => field("amount", +e.target.value)}
          />
        </label>
        <label>
          Сценарий
          <select
            value={g.scenario}
            onChange={(e) => field("scenario", e.target.value)}
          >
            <option>С пополнениями</option>
            <option>Только реинвестирование</option>
            <option>Без реинвестирования</option>
          </select>
        </label>
        {g.scenario === "С пополнениями" && (
          <label>
            Ежемесячное пополнение, ₽
            <input
              type="number"
              min="0"
              max="999999999999"
              required
              value={g.monthly}
              onChange={(e) => field("monthly", +e.target.value)}
            />
          </label>
        )}
        <div className="form-grid">
          {[
            ["rate", "Рост цены, % в год"],
            ["yield", "Доход от выплат, %"],
            ["growth", "Рост выплат, % в год"],
          ].map(([k, l]) => (
            <label key={k}>
              {l}
              <input
                type="number"
                min="0"
                max="100"
                step="0.1"
                required
                value={g[k as "rate"]}
                onChange={(e) => field(k as keyof Goal, +e.target.value)}
              />
            </label>
          ))}
        </div>
        <button className="primary full" disabled={busy}>
          <Target size={15} />
          {busy ? "Сохраняем…" : "Сохранить цель"}
        </button>
        {err && <p className="error">{err}</p>}
      </form>
      <section className="panel padded forecast">
        <span className="feature-icon violet">
          <Target />
        </span>
        <p className="over-label">Прогноз достижения</p>
        <h2>
          {f.attained < 0
            ? "Более 50 лет"
            : f.attained === 0
              ? "Цель достигнута"
              : new Date(
                  new Date().getFullYear(),
                  new Date().getMonth() + f.attained,
                  1,
                ).toLocaleDateString("ru-RU", {
                  month: "long",
                  year: "numeric",
                })}
        </h2>
        <p className="muted small-text">Начальный капитал — {rub(total)}</p>
        <div className="forecast-bars">
          {f.years.slice(0, 8).map((y) => (
            <div key={y.year}>
              <i
                style={{
                  height: Math.max(1, (y.value / f.years[7].value) * 100) + "%",
                }}
              />
              <span>{String(y.year).slice(2)}</span>
            </div>
          ))}
        </div>
        <div className="detail-row">
          <span>Год</span>
          <span>Капитал</span>
          <span>Доход в год</span>
        </div>
        {f.years.slice(0, 5).map((y) => (
          <div key={y.year} className="detail-row">
            <span>{y.year}</span>
            <b>{rub(y.value)}</b>
            <b>{rub(y.income)}</b>
          </div>
        ))}
        <p className="notice">
          <Info size={16} />
          Модельный расчёт, а не гарантия доходности.
        </p>
      </section>
    </div>
  );
}
export default App;
