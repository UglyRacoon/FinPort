import { auth, api, deviceKey } from "./api.mjs";
/** Проверка привязки T-Invest: путь запроса, доверие сертификату, обработка ошибок. */
const base = process.argv[2] || "http://127.0.0.1:8787";
const j = async (path, init = {}) => {
  const r = await fetch(base + path, {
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

console.log("1. Статус без токена");
console.log("  ", JSON.stringify(await j("/api/tinvest/status")));

console.log("\n2. Слишком короткий токен (валидация на входе)");
console.log(
  "  ",
  JSON.stringify(
    await j("/api/tinvest/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "short" }),
    }),
  ),
);

console.log("\n3. Заведомо неверный токен: проверяем реальный ответ T-Invest");
const fake = "t." + "A".repeat(60);
const bad = await j("/api/tinvest/token", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ token: fake }),
});
console.log("   status", bad.status, "|", JSON.stringify(bad.body));

console.log("\n4. После неудачи токен не сохранён");
console.log("  ", JSON.stringify(await j("/api/tinvest/status")));

console.log("\n5. Котировки без токена (штатное поведение)");
const m = await j("/api/quotes");
console.log("   status", m.status, "| источник:", m.body?.source, "| цен:", m.body?.prices?.length);
