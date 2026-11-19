/**
 * Проверки серверной части на изолированном экземпляре (отдельная папка,
 * свой порт): ключ устройства и сохранность ключа ИИ при работе с токеном.
 * Рабочий портфель пользователя не затрагивается.
 */
import { copyFileSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";

const say = (ok, m) => console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);
const dir = "checks/.tmp-server";
const port = 8899;
const base = `http://127.0.0.1:${port}`;

rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
copyFileSync("FinPort.mjs", join(dir, "FinPort.mjs"));
writeFileSync(
  join(dir, "FinPort.env"),
  [
    "T_INVEST_TOKEN=t.test-token-value",
    "AI_BASE_URL=https://api.example.com/v1",
    "AI_API_KEY=sk-test-key",
    "AI_MODEL=test-model",
    "",
  ].join("\n"),
  "utf8",
);

const server = spawn(process.execPath, [join(dir, "FinPort.mjs"), "--port", String(port), "--no-open"], {
  stdio: "ignore",
});
const stop = () => {
  try {
    server.kill();
  } catch {
    /* уже остановлен */
  }
};

try {
  /* ждём старта */
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      await fetch(base + "/api/device");
      up = true;
    } catch {
      /* ещё не поднялся */
    }
  }
  say(up, "изолированный сервер запустился");
  if (!up) throw Error("сервер не поднялся");

  /* ключ устройства */
  const dev = await (await fetch(base + "/api/device")).json();
  say(!!dev.key && dev.key.length >= 32, `ключ выдан: ${dev.key.length} символов`);
  say(existsSync(join(dir, "FinPort.device")), "ключ сохранён в FinPort.device");

  /* без ключа — отказ */
  const noKey = await fetch(base + "/api/portfolio");
  say(noKey.status === 401, `без ключа: HTTP ${noKey.status}`);
  const badKey = await fetch(base + "/api/portfolio", {
    headers: { Authorization: "Bearer wrong-key" },
  });
  say(badKey.status === 401, `с чужим ключом: HTTP ${badKey.status}`);

  const auth = { Authorization: "Bearer " + dev.key, "Content-Type": "application/json" };
  const withKey = await fetch(base + "/api/portfolio", { headers: auth });
  say(withKey.status === 200, `с ключом: HTTP ${withKey.status}`);

  /* удаление токена не должно стирать ключ ИИ */
  const del = await fetch(base + "/api/tinvest/token", { method: "DELETE", headers: auth });
  say(del.status === 200, `удаление токена: HTTP ${del.status}`);
  const env = readFileSync(join(dir, "FinPort.env"), "utf8");
  say(!/T_INVEST_TOKEN=/.test(env), "токен удалён из FinPort.env");
  say(/AI_API_KEY=sk-test-key/.test(env), "ключ ИИ на месте после удаления токена");
  say(/AI_BASE_URL=https:\/\/api\.example\.com\/v1/.test(env), "адрес ИИ на месте");
  say(/AI_MODEL=test-model/.test(env), "модель ИИ на месте");

  /* ИИ остался подключённым с точки зрения настроек */
  const ai = await (await fetch(base + "/api/ai/status", { headers: auth })).json();
  say(ai.configured === true, `ИИ по-прежнему подключён: ${ai.model}`);

  /* перезапись токена тоже не трогает остальное */
  const bad = await fetch(base + "/api/tinvest/token", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ token: "t.invalid-token-for-test" }),
  });
  const envAfter = readFileSync(join(dir, "FinPort.env"), "utf8");
  say(bad.status >= 400, `неверный токен отклонён: HTTP ${bad.status}`);
  say(
    /AI_API_KEY=sk-test-key/.test(envAfter) && !/T_INVEST_TOKEN=/.test(envAfter),
    "после отказа ключ ИИ цел, токен не записан",
  );
} catch (e) {
  say(false, "ошибка проверки: " + e.message);
} finally {
  stop();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dir, { recursive: true, force: true });
}
