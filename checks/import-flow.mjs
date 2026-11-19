/**
 * Сквозная проверка импорта отчёта: файл → предпросмотр → подтверждение →
 * повторная загрузка (дубликаты не добавляются).
 * Идёт на изолированном экземпляре, портфель пользователя не затрагивается.
 */
import { chromium } from "playwright-core";
import { copyFileSync, mkdirSync, rmSync, readFileSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";

const say = (ok, m) => console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);
const SAMPLE = process.env.SAMPLE || "D:/Script/import/S226ZW5_01012026_31012026.html";
const dir = "checks/.tmp-import";
const port = 8898;
const base = `http://127.0.0.1:${port}`;
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";

if (!existsSync(SAMPLE)) {
  console.log(`  —  нет образца ${SAMPLE}, проверка пропущена`);
  process.exit(0);
}

rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
copyFileSync("FinPort.mjs", join(dir, "FinPort.mjs"));

const server = spawn(process.execPath, [join(dir, "FinPort.mjs"), "--port", String(port), "--no-open"], { stdio: "ignore" });
const browser = await chromium.launch({ executablePath: EXE, headless: true });

try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      await fetch(base + "/api/device");
      up = true;
    } catch {
      /* ещё поднимается */
    }
  }
  say(up, "изолированный сервер запустился");
  if (!up) throw Error("сервер не поднялся");

  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/#reports`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  const panel = page.locator(".import-panel");
  say((await panel.count()) === 1, "блок импорта есть на странице отчётов");

  const before = await page.evaluate(async () => {
    const key = localStorage.getItem("pf_device_key") || "";
    const r = await fetch("/api/portfolio", { headers: { Authorization: "Bearer " + key } });
    const d = await r.json();
    return { ops: (d.personal.ops || []).length, reports: (d.personal.reports || []).length };
  });

  await panel.locator('input[type="file"]').setInputFiles(SAMPLE);
  await page.waitForTimeout(3000);
  const previewText = await panel.innerText();
  say(/Новых к импорту/.test(previewText), "показан предпросмотр с числом новых операций");
  const fresh = Number((previewText.match(/Новых к импорту\s+(\d+)/) || [])[1] || 0);
  say(fresh > 0, `новых операций к импорту: ${fresh}`);

  const dupMatch = previewText.match(/Уже есть в портфеле\s+(\d+)/);
  say(dupMatch !== null, `дубликатов в отчёте: ${dupMatch?.[1] ?? "—"}`);
  say(/Сбербанк/.test(previewText), "определён брокер: Сбербанк");
  say(/Покупки|Выплаты|Пополнения/.test(previewText), "показана разбивка по типам операций");
  say(
    (await panel.locator(".import-sample tbody tr").count()) > 0,
    "показаны примеры операций отчёта",
  );

  const confirm = panel.locator('button:has-text("Подтвердить импорт")');
  say((await confirm.count()) === 1, "есть кнопка подтверждения");
  await confirm.click();
  await page.waitForTimeout(2500);

  const after = await page.evaluate(async () => {
    const key = localStorage.getItem("pf_device_key") || "";
    const r = await fetch("/api/portfolio", { headers: { Authorization: "Bearer " + key } });
    const d = await r.json();
    return {
      ops: (d.personal.ops || []).length,
      reports: (d.personal.reports || []).length,
      invested: d.personal.totals?.netInvested,
    };
  });
  say(after.ops - before.ops === fresh, `в портфель добавилось ${after.ops - before.ops} операций`);
  say(after.reports === before.reports + 1, `отчёт записан в историю (${after.reports})`);
  say(Number.isFinite(after.invested), `вложено пересчитано: ${after.invested}`);

  /* повторная загрузка того же файла — всё дубликаты */
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(700);
  await panel.locator('input[type="file"]').setInputFiles(SAMPLE);
  await page.waitForTimeout(3000);
  const text2 = await panel.innerText();
  const fresh2 = Number((text2.match(/Новых к импорту\s+(\d+)/) || [])[1] || 0);
  say(fresh2 === 0, `при повторной загрузке новых операций: ${fresh2}`);
  say(
    /уже есть в портфеле/i.test(text2),
    "интерфейс сообщает, что всё уже импортировано",
  );
  say(
    (await panel.locator('button:has-text("Подтвердить импорт")').count()) === 0,
    "кнопка подтверждения скрыта, когда добавлять нечего",
  );

  const after2 = await page.evaluate(async () => {
    const key = localStorage.getItem("pf_device_key") || "";
    const r = await fetch("/api/portfolio", { headers: { Authorization: "Bearer " + key } });
    return (await r.json()).personal.ops.length;
  });
  say(after2 === after.ops, `операций после повтора: ${after2} (не выросло)`);

  say(errors.length === 0, `ошибок страницы: ${errors.length ? errors.slice(0, 2).join("; ") : "нет"}`);
  await page.close();
} catch (e) {
  say(false, "ошибка проверки: " + e.message);
} finally {
  await browser.close();
  try {
    server.kill();
  } catch {
    /* уже остановлен */
  }
  await new Promise((r) => setTimeout(r, 400));
  rmSync(dir, { recursive: true, force: true });
}
