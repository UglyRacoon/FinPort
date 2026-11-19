/**
 * Импорт всех образцов подряд на изолированном экземпляре:
 * проверяем, что каждый месяц разбирается, дубликаты не копятся,
 * а повторный прогон по всем файлам не добавляет ничего.
 */
import { chromium } from "playwright-core";
import { copyFileSync, mkdirSync, rmSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";

const say = (ok, m) => console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);
const DIR = process.env.SAMPLES || "D:/Script/import";
const dir = "checks/.tmp-import-all";
const port = 8897;
const base = `http://127.0.0.1:${port}`;
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";

if (!existsSync(DIR)) {
  console.log(`  —  нет папки ${DIR}, проверка пропущена`);
  process.exit(0);
}
const files = readdirSync(DIR)
  .filter((f) => /\.(html?|xlsx?)$/i.test(f))
  .sort()
  .map((f) => join(DIR, f));
say(files.length > 0, `образцов: ${files.length}`);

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
      /* ждём */
    }
  }
  if (!up) throw Error("сервер не поднялся");
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  await page.goto(`${base}/#reports`, { waitUntil: "networkidle" });
  await page.waitForTimeout(700);
  const panel = page.locator(".import-panel");

  let addedTotal = 0;
  let dupTotal = 0;
  for (const file of files) {
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(500);
    await panel.locator('input[type="file"]').setInputFiles(file);
    await page.waitForTimeout(2500);
    const text = await panel.innerText();
    const fresh = Number((text.match(/Новых к импорту\s+(\d+)/) || [])[1] || 0);
    const dups = Number((text.match(/Уже есть в портфеле\s+(\d+)/) || [])[1] || 0);
    if (!text.includes("Сбербанк") && !text.includes("Т-Инвестиции")) {
      say(false, `${file.split(/[\\/]/).pop()}: формат не распознан`);
      continue;
    }
    addedTotal += fresh;
    dupTotal += dups;
    if (fresh > 0) {
      await panel.locator('button:has-text("Подтвердить импорт")').click();
      await page.waitForTimeout(1500);
    }
    console.log(`   ${file.split(/[\\/]/).pop()}: новых ${fresh}, дублей ${dups}`);
  }
  say(addedTotal > 0, `всего импортировано операций: ${addedTotal}`);

  /* повторный прогон — всё должно быть дублями */
  let secondFresh = 0;
  for (const file of files) {
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(400);
    await panel.locator('input[type="file"]').setInputFiles(file);
    await page.waitForTimeout(2200);
    const text = await panel.innerText();
    secondFresh += Number((text.match(/Новых к импорту\s+(\d+)/) || [])[1] || 0);
  }
  say(secondFresh === 0, `повторный прогон по всем файлам добавил бы: ${secondFresh}`);

  const state = await page.evaluate(async () => {
    const key = localStorage.getItem("pf_device_key") || "";
    const r = await fetch("/api/portfolio", { headers: { Authorization: "Bearer " + key } });
    const d = (await r.json()).personal;
    return {
      ops: (d.ops || []).length,
      reports: (d.reports || []).length,
      holdings: (d.holdings || []).length,
      invested: d.totals?.netInvested,
      value: d.totals?.value,
    };
  });
  say(state.reports >= files.filter(() => true).length - 1, `в истории импорта записей: ${state.reports}`);
  say(Number.isFinite(state.invested) && Number.isFinite(state.value), `итоги: вложено ${Math.round(state.invested)}, стоимость ${Math.round(state.value)}`);
  say(state.holdings > 0, `активов в портфеле: ${state.holdings}`);
  await page.close();
} catch (e) {
  say(false, "ошибка: " + e.message);
} finally {
  await browser.close();
  try {
    server.kill();
  } catch {
    /* остановлен */
  }
  await new Promise((r) => setTimeout(r, 400));
  rmSync(dir, { recursive: true, force: true });
}
