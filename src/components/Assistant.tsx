import { useEffect, useRef, useState } from "react";
import { Bot, Send, Sparkles, ShieldAlert, Settings2, LoaderCircle } from "lucide-react";
import { headers } from "../lib/model";

type Msg = { role: "user" | "assistant"; content: string };
type Status = {
  configured: boolean;
  baseUrl?: string;
  model?: string;
  host?: string | null;
  review?: { at: string; text: string } | null;
};

/** Простейшее форматирование ответа: абзацы, списки, **жирный**. */
function Rich({ text }: { text: string }) {
  const bold = (s: string) =>
    s.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
      part.startsWith("**") && part.endsWith("**") ? (
        <b key={i}>{part.slice(2, -2)}</b>
      ) : (
        <span key={i}>{part}</span>
      ),
    );
  const blocks: { type: "p" | "ul"; items: string[] }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const bullet = line.match(/^(?:[-•*]|\d+[.)])\s+(.*)$/);
    if (bullet) {
      const last = blocks[blocks.length - 1];
      if (last?.type === "ul") last.items.push(bullet[1]);
      else blocks.push({ type: "ul", items: [bullet[1]] });
    } else {
      const last = blocks[blocks.length - 1];
      if (last?.type === "p") last.items.push(line);
      else blocks.push({ type: "p", items: [line] });
    }
  }
  return (
    <div className="ai-text">
      {blocks.map((b, i) =>
        b.type === "ul" ? (
          <ul key={i}>
            {b.items.map((it, k) => (
              <li key={k}>{bold(it)}</li>
            ))}
          </ul>
        ) : (
          <p key={i}>
            {b.items.map((it, k) => (
              <span key={k}>
                {bold(it)}
                {k < b.items.length - 1 && <br />}
              </span>
            ))}
          </p>
        ),
      )}
    </div>
  );
}

export default function Assistant({
  onOpenSettings,
  onToast,
}: {
  onOpenSettings: () => void;
  onToast: (m: string) => void;
}) {
  const [status, setStatus] = useState<Status | null>(null),
    [messages, setMessages] = useState<Msg[]>([]),
    [question, setQuestion] = useState(""),
    [busy, setBusy] = useState(""),
    [err, setErr] = useState("");
  const logRef = useRef<HTMLDivElement>(null);

  const refresh = () =>
    fetch("/api/ai/status", { headers: headers() })
      .then((r) => r.json())
      .then((d) => setStatus(d))
      .catch(() => setStatus({ configured: false }));
  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy]);

  const [consent, setConsent] = useState(() => localStorage.getItem("pf_ai_consent") === "1");
  const [pending, setPending] = useState<{ kind: "chat"; text: string } | { kind: "review" } | null>(null);
  const sendNow = async (text: string) => {
    const q = text.trim();
    if (!q || busy) return;
    setErr("");
    const next = [...messages, { role: "user" as const, content: q }];
    setMessages(next);
    setQuestion("");
    setBusy("chat");
    try {
      const r = await fetch("/api/ai/chat", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ messages: next, consent: true }),
        signal: AbortSignal.timeout(140000),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || "ИИ не ответил.");
      setMessages([...next, { role: "assistant", content: d.reply }]);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const send = async (text: string) => {
    if (!consent) {
      setPending({ kind: "chat", text });
      return;
    }
    await sendNow(text);
  };
  const reviewNow = async () => {
    setErr("");
    setBusy("review");
    try {
      const r = await fetch("/api/ai/review", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ consent: true }),
        signal: AbortSignal.timeout(150000),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || "ИИ не ответил.");
      setStatus((s) => ({ ...(s || { configured: true }), review: d.review }));
      setMessages((m) => [
        ...m,
        { role: "user", content: "Разбери мой портфель" },
        { role: "assistant", content: d.review.text },
      ]);
      onToast("Разбор портфеля готов");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const review = async () => {
    if (!consent) {
      setPending({ kind: "review" });
      return;
    }
    await reviewNow();
  };
  const allowPending = async () => {
    const p = pending;
    if (!p) return;
    setConsent(true);
    localStorage.setItem("pf_ai_consent", "1");
    setPending(null);
    if (p.kind === "chat") await sendNow(p.text);
    else await reviewNow();
  };
  const revokeConsent = () => {
    setConsent(false);
    localStorage.removeItem("pf_ai_consent");
  };

  const suggestions = [
    "Что в портфеле самое рискованное?",
    "Какие бумаги докупить под мою цель?",
    "Что сделать с убыточными позициями?",
    "Как новости влияют на мои акции?",
  ];

  if (!status) return <div className="panel loading">Проверяем подключение ИИ…</div>;

  if (!status.configured)
    return (
      <section className="panel padded ai-empty">
        <span className="feature-icon violet">
          <Sparkles />
        </span>
        <h2>ИИ-помощник не подключён</h2>
        <p>
          Подключите свой API: адрес, модель и ключ. Ключ хранится только на этом
          компьютере, в браузер и в интерфейс он не передаётся.
        </p>
        <div className="ai-facts">
          <div className="detail-row">
            <span>Что умеет</span>
            <b>отвечать по вашему портфелю</b>
          </div>
          <div className="detail-row">
            <span>Контекст</span>
            <b>позиции, прибыль, цель, выплаты</b>
          </div>
          <div className="detail-row">
            <span>Новости</span>
            <b>заголовки РБК, Интерфакса, Финама</b>
          </div>
        </div>
        <button className="primary" onClick={onOpenSettings}>
          <Settings2 size={15} /> Перейти в настройки
        </button>
      </section>
    );

  return (
    <section className="panel padded ai-chat">
      <div className="panel-head flush">
        <h2>
          <Bot size={17} className="ai-head-icon" /> ИИ-помощник
        </h2>
        <span className="subtle-tag">{status.model || "модель не указана"}</span>
      </div>

      <div className="ai-actions">
        <button className="primary" disabled={!!busy} onClick={() => void review()}>
          {busy === "review" ? (
            <LoaderCircle size={15} className="spin" />
          ) : (
            <Sparkles size={15} />
          )}
          {busy === "review" ? "Разбираем портфель…" : "Разобрать портфель"}
        </button>
        <span className="muted small-text">
          ИИ получит состав портфеля, прибыль, цель и свежие заголовки новостей
        </span>
      </div>

      <div className="ai-log" ref={logRef}>
        {messages.length === 0 && (
          <div className="ai-hint">
            <p>Спросите что угодно о своём портфеле — или начните с готового вопроса:</p>
            <div className="ai-suggestions">
              {suggestions.map((s) => (
                <button key={s} onClick={() => void send(s)} disabled={!!busy}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={"ai-msg " + m.role}>
            <span className="ai-who">{m.role === "user" ? "Вы" : "ИИ"}</span>
            <Rich text={m.content} />
          </div>
        ))}
        {busy === "chat" && (
          <div className="ai-msg assistant">
            <span className="ai-who">ИИ</span>
            <div className="ai-typing">
              <i />
              <i />
              <i />
            </div>
          </div>
        )}
      </div>

      {err && <p className="error">{err}</p>}

      {pending && (
        <div className="notice warning" role="alert">
          <ShieldAlert size={16} />
          Отправить провайдеру {status.host || status.baseUrl || "ИИ"} ({status.model || "модель"}) состав портфеля, позиции, прибыль, цель и заголовки новостей?
          {" "}Данные не отправляются без вашего согласия.
          <button className="text-button" onClick={() => void allowPending()}>
            Разрешить
          </button>
          <button className="text-button" onClick={() => setPending(null)}>
            Отмена
          </button>
        </div>
      )}
      <div className="ai-consent muted small-text">
        {consent ? (
          <>
            Согласие на отправку данных действует до отзыва.{" "}
            <button className="text-button" onClick={revokeConsent}>Отозвать</button>
          </>
        ) : (
          "Перед первой отправкой спросим подтверждение."
        )}
      </div>

      <form
        className="ai-form"
        onSubmit={(e) => {
          e.preventDefault();
          void send(question);
        }}
      >
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Спросить про портфель, бумагу или стратегию…"
          aria-label="Вопрос к ИИ"
          disabled={!!busy}
        />
        <button className="primary" disabled={!!busy || !question.trim()} aria-label="Отправить">
          <Send size={16} />
        </button>
      </form>
      <p className="notice">
        <ShieldAlert size={16} />
        Ответы ИИ — не инвестиционная рекомендация и не гарантия доходности.
        Проверяйте цифры сами.
      </p>
    </section>
  );
}

/** Панель подключения ИИ в настройках. */
export function AiPanel({ onConfigured }: { onConfigured?: () => void }) {
  const [status, setStatus] = useState<Status | null>(null),
    [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1"),
    [model, setModel] = useState("gpt-4o-mini"),
    [apiKey, setApiKey] = useState(""),
    [busy, setBusy] = useState(""),
    [err, setErr] = useState(""),
    [note, setNote] = useState("");

  const refresh = () =>
    fetch("/api/ai/status", { headers: headers() })
      .then((r) => r.json())
      .then((d) => {
        setStatus(d);
        if (d.baseUrl) setBaseUrl(d.baseUrl);
        if (d.model) setModel(d.model);
      })
      .catch(() => setStatus({ configured: false }));
  useEffect(() => {
    void refresh();
  }, []);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy("save");
    setErr("");
    setNote("");
    try {
      const r = await fetch("/api/ai/config", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ baseUrl, model, apiKey }),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || "Не удалось подключить ИИ.");
      setApiKey("");
      setNote("ИИ подключён: " + (d.host || "") + " · " + d.model);
      await refresh();
      onConfigured?.();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const off = async () => {
    setBusy("off");
    try {
      await fetch("/api/ai/config", { method: "DELETE", headers: headers() });
      await refresh();
      setNote("ИИ отключён, ключ удалён с компьютера.");
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="panel padded settings-panel">
      <div className="panel-head flush">
        <h2>ИИ-помощник</h2>
        <span className="subtle-tag">
          {status?.configured ? "подключён" : "не подключён"}
        </span>
      </div>
      <p className="muted small-text">
        Любой совместимый с OpenAI API: OpenAI, OpenRouter, DeepSeek, локальный
        Ollama. Ключ сохраняется в FinPort.env рядом с приложением и никогда не
        попадает в браузер или в репозиторий.
      </p>
      <form onSubmit={save}>
        <div className="form-grid">
          <label>
            Адрес API
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.openai.com/v1"
              spellCheck={false}
            />
          </label>
          <label>
            Модель
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="gpt-4o-mini"
              spellCheck={false}
            />
          </label>
        </div>
        <label>
          Ключ API
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={status?.configured ? "ключ сохранён — введите новый, чтобы заменить" : "sk-…"}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <div className="inline-actions">
          <button className="primary" disabled={busy === "save"}>
            {busy === "save" ? "Проверяем…" : status?.configured ? "Обновить" : "Подключить"}
          </button>
          {status?.configured && (
            <button type="button" className="text-button" onClick={() => void off()} disabled={busy === "off"}>
              Отключить
            </button>
          )}
        </div>
      </form>
      {err && <p className="error">{err}</p>}
      {note && (
        <p className="notice" role="status">
          {note}
        </p>
      )}
    </section>
  );
}
