/**
 * Дробление/консолидация: количество на конец не сходится со сделками —
 * импорт должен создать операцию «Дробление» и умножить количество.
 */
import { chromium } from "playwright-core";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";

const say = (ok, m) => console.log(`${ok ? "  ok  " : " FAIL "} ${m}`);
const dir = "checks/.tmp-split";
const port = 8896;
const base = `http://127.0.0.1:${port}`;
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";

const html = `<html><head><title>Отчет брокера TEST01</title></head><body>
<p>Инвестор: ТЕСТ / Договор на ведение индивидуального инвестиционного счета TEST01</p>
<p>Портфель Ценных Бумаг</p>
<table>
<tr><td>Наименование</td><td>ISIN ценной бумаги</td><td>Валюта рыночной цены</td><td>Количество, шт</td><td>Номинал</td><td>Рыночная цена</td><td>Рыночная стоимость</td><td>НКД</td><td>Количество, шт</td><td>Рыночная цена</td></tr>
<tr><td>Сбербанк</td><td>RU0009029540</td><td>RUB</td><td>0</td><td>1</td><td>300</td><td>0.00</td><td>0</td><td>100</td><td>30</td></tr>
</table>
<p>Движение денежных средств за период</p>
<table>
<tr><td>Дата</td><td>Торговая площадка</td><td>Описание операции</td><td>Валюта</td><td>Сумма зачисления</td><td>Сумма списания</td></tr>
<tr><td>10.01.2026</td><td>Основной рынок</td><td>Зачисление д/с</td><td>RUB</td><td>10 000.00</td><td>0.00</td></tr>
</table>
<p>Сделки купли/продажи ценных бумаг</p>
<table>
<tr><td>Дата заключения</td><td>Дата расчетов</td><td>Время заключения</td><td>Наименование ЦБ</td><td>Код ЦБ</td><td>Валюта</td><td>Вид</td><td>Количество, шт.</td><td>Цена</td><td>Сумма</td><td>НКД</td><td>Комиссия Брокера</td><td>Комиссия Биржи</td></tr>
<tr><td>15.01.2026</td><td>16.01.2026</td><td>10:00:00</td><td>Сбербанк</td><td>SBER</td><td>RUB</td><td>Покупка</td><td>10</td><td>300</td><td>3 000.00</td><td>0.00</td><td>1.00</td><td>0.00</td></tr>
</table>
<p>Справочник Ценных Бумаг</p>
<table>
<tr><td>Наименование</td><td>Код</td><td>ISIN ценной бумаги</td><td>Эмитент</td><td>Вид, Категория, Тип</td><td>Выпуск</td></tr>
<tr><td>Сбербанк</td><td>SBER</td><td>RU0009029540</td><td>ПАО Сбербанк</td><td>Обыкновенная акция</td><td>10301481B</td></tr>
</table>
</body></html>`;

rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
copyFileSync("FinPort.mjs", join(dir, "FinPort.mjs"));
writeFileSync(join(dir, "split.html"), html, "utf8");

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
  const beforeQty = await page.evaluate(async () => {
    const key = localStorage.getItem("pf_device_key") || "";
    const r = await fetch("/api/portfolio", {
      headers: { Authorization: "Bearer " + key },
    });
    const d = (await r.json()).personal;
    return (d.holdings || []).find((h) => h.ticker === "SBER")?.quantity || 0;
  });
  const panel = page.locator(".import-panel");
  await panel.locator('input[type="file"]').setInputFiles(join(dir, "split.html"));
  await page.waitForTimeout(2500);

  const text = await panel.innerText();
  say(/Корпоративные действия/.test(text), "в предпросмотре есть корпоративное действие");
  say(/1:10|коэффициент 10/.test(text) || /10 → 100|0 → 100/.test(text), "показан коэффициент дробления");

  await panel.locator('button:has-text("Подтвердить импорт")').click();
  await page.waitForTimeout(2000);

  const state = await page.evaluate(async () => {
    const key = localStorage.getItem("pf_device_key") || "";
    const r = await fetch("/api/portfolio", { headers: { Authorization: "Bearer " + key } });
    const d = (await r.json()).personal;
    const sber = (d.holdings || []).find((h) => h.ticker === "SBER");
    const split = (d.ops || []).find((o) => o.type === "Дробление");
    return { qty: sber?.quantity, split: split ? { q: split.quantity, note: split.note } : null };
  });
  say(!!state.split, `операция «Дробление» записана: ${JSON.stringify(state.split)}`);
  const expectedQty = (beforeQty + 10) * 10;
  say(
    state.qty === expectedQty,
    `количество SBER: ${state.qty} = (было ${beforeQty} + 10 покупка) × 10`,
  );
  say(
    (state.split?.q ?? 0) === 10,
    `коэффициент в операции: ${state.split?.q}`,
  );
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
  await new Promise((r) => setTimeout(r, 300));
  rmSync(dir, { recursive: true, force: true });
}
