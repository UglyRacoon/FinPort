import { auth, api, deviceKey } from "./api.mjs";
/** Проверка ИИ-модуля через мок-провайдер и очистка после теста. */
const BASE = process.argv[2] || "http://127.0.0.1:8787";
const MOCK = process.argv[3] || "http://127.0.0.1:8799/v1";
const say = (ok, m) => console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);
const j = async (path, init = {}) => {
  const r = await fetch(BASE + path, {
    ...init,
    headers: auth({ "Content-Type": "application/json", ...(init.headers || {}) }),
  });
  let body = null;
  try {
    body = await r.json();
  } catch {
    body = null;
  }
  return { status: r.status, body };
};
const post = (p, b) =>
  j(p, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(b || {}),
  });

console.log("1) До подключения");
const s0 = await j("/api/ai/status");
say(s0.body?.configured === false, "ИИ не подключён");

console.log("\n2) Неверный адрес отклоняется");
const bad = await post("/api/ai/config", {
  baseUrl: "not-a-url",
  model: "x",
  apiKey: "y",
});
say(bad.status === 400, `валидация адреса: ${bad.body?.error}`);

console.log("\n3) Подключение к мок-провайдеру");
const cfg = await post("/api/ai/config", {
  baseUrl: MOCK,
  model: "mock-model",
  apiKey: "test-key-not-real",
});
say(cfg.status === 200 && cfg.body?.configured, `подключено: ${cfg.body?.host} · ${cfg.body?.model}`);

console.log("\n4) Вопрос по портфелю");
const chat = await post("/api/ai/chat", {
  messages: [{ role: "user", content: "Что в портфеле самое рискованное?" }],
});
say(chat.status === 200 && (chat.body?.reply || "").includes("портфель"), `ответ ${(chat.body?.reply || "").length} символов`);
console.log("   первый абзац:", (chat.body?.reply || "").split("\n")[0].slice(0, 80));

console.log("\n5) Разбор портфеля");
const rev = await post("/api/ai/review", {});
say(rev.status === 200 && !!rev.body?.review?.text, `разбор сохранён (${rev.body?.review?.at})`);
const s1 = await j("/api/ai/status");
say(!!s1.body?.review?.text, "разбор виден в статусе (сохранён в портфель)");

console.log("\n6) Ошибка провайдера обрабатывается");
const wrong = await post("/api/ai/chat", { messages: [] });
say(wrong.status === 400, `пустой вопрос: ${wrong.body?.error}`);

console.log("\n7) Отключение");
const del = await j("/api/ai/config", { method: "DELETE" });
say(del.body?.configured === false, "ИИ отключён");
const s2 = await j("/api/ai/status");
say(s2.body?.configured === false, "статус обновлён");
const chatAfter = await post("/api/ai/chat", {
  messages: [{ role: "user", content: "привет" }],
});
say(chatAfter.status === 400, `после отключения: ${chatAfter.body?.error}`);
