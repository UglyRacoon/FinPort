#!/usr/bin/env node
/**
 * Сборка одноместного приложения: FinPort.mjs в корне проекта
 *
 * Интерфейс, демо-снимок, импортированный портфель и корневой сертификат
 * встраиваются в серверный файл, поэтому запуск — одна команда:
 *
 *   node dist/FinPort.mjs
 *
 * Если data/portfolio.json нет, в файл попадёт только демо-портфель.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, copyFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";

const ROOT = resolve(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const DIST = join(ROOT, "dist");
/* Готовый файл кладём рядом с исходниками, а не в dist: Vite очищает dist при
   каждой сборке и вместе с ним стирал бы FinPort.env и FinPort.store.json. */
const OUT = join(ROOT, "FinPort.mjs");

const readIf = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);

/* ------------------------------------------------------------- UI ---- */
const html = readIf(join(DIST, "index.html"));
if (!html) {
  console.error("Нет dist/index.html — сначала выполните npm run build.");
  process.exit(1);
}

/** Встраивает содержимое локальных <script>/<link>, пока не останется ничего внешнего. */
function inlineHtml(source) {
  let out = source;
  out = out.replace(
    /<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g,
    (whole, href) => {
      if (/^https?:|^data:/.test(href)) return whole;
      const css = readIf(join(DIST, href.replace(/^\//, "")));
      return css ? `<style>\n${css}\n</style>` : whole;
    },
  );
  out = out.replace(/<link\b[^>]*rel="modulepreload"[^>]*>/g, "");
  out = out.replace(
    /<script\b([^>]*)src="([^"]+)"([^>]*)><\/script>/g,
    (whole, pre, src, post) => {
      if (/^https?:|^data:/.test(src)) return whole;
      const js = readIf(join(DIST, src.replace(/^\//, "")));
      if (!js) return whole;
      return `<script${pre}${post}>${js.replace(/<\/script/gi, "<\\/script")}</script>`;
    },
  );
  out = out.replace(/<link\b[^>]*rel="icon"[^>]*href="([^"]+)"[^>]*>/g, (whole, href) => {
    if (/^https?:|^data:/.test(href)) return whole;
    const svg = readIf(join(DIST, href.replace(/^\//, ""))) || readIf(join(ROOT, "public", href.replace(/^\//, "")));
    return svg
      ? `<link rel="icon" href="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}" />`
      : whole;
  });
  return out;
}

const ui = inlineHtml(html);
const leftover = ui.match(/(?:src|href)="\/(?!\/)[^"]*"/g) || [];
if (leftover.length) {
  console.warn("Встроить не удалось (останутся внешние ссылки):", leftover.join(", "));
}

/* --------------------------------------------------------- данные ---- */
const argv = process.argv.slice(2);
const PERSONAL = argv.includes("--personal");
const data = PERSONAL ? readIf(join(ROOT, "data", "portfolio.json")) : null;
const demo = readIf(join(ROOT, "public", "demo-snapshot.json"));
const ca = readIf(join(ROOT, "certs", "russian-trusted-ca.pem"));
if (PERSONAL && data) {
  console.warn("Внимание: сборка с --personal содержит личный портфель. Не распространяйте этот файл.");
  try {
    const parsed = JSON.parse(data);
    const ops = Array.isArray(parsed.ops) ? parsed.ops.length : 0;
    const holdings = Array.isArray(parsed.holdings) ? parsed.holdings.length : 0;
    console.log(`  состав: портфелей ${Array.isArray(parsed.portfolios) ? parsed.portfolios.length : 1}, позиций ${holdings}, операций ${ops}`);
  } catch {
    console.warn("  data/portfolio.json не разобран как JSON — проверьте файл до распространения.");
  }
} else if (PERSONAL) {
  console.warn("data/portfolio.json не найден — сборка пойдёт без личного портфеля.");
} else {
  console.log("  режим: только демо (для личной сборки используйте --personal)");
}

/* -------------------------------------------------------- сервер ---- */
let server = readFileSync(join(ROOT, "server.mjs"), "utf8");
const put = (name, value) => {
  const re = new RegExp(`const (\\w+) = null; /\\*__${name}__\\*/`);
  if (!re.test(server)) throw Error("Маркер не найден: " + name);
  server = server.replace(re, `const $1 = ${JSON.stringify(value)}; /*__${name}__*/`);
};
put("UI", ui);
put("DATA", data ? JSON.parse(data) : null);
put("DEMO", demo ? JSON.parse(demo) : null);
put("CA", ca || null);

mkdirSync(DIST, { recursive: true });
writeFileSync(OUT, server, "utf8");

/* Если данные остались в старой папке сборки — переносим их к приложению. */
for (const name of ["FinPort.store.json", "FinPort.env"]) {
  const legacy = join(DIST, name);
  const target = join(ROOT, name);
  if (existsSync(legacy) && !existsSync(target)) {
    copyFileSync(legacy, target);
    console.log("Перенесено из dist:", name);
  }
}

const kb = (n) => (n / 1024).toFixed(0) + " КБ";
console.log("Готово:", OUT);
console.log("  размер:", kb(statSync(OUT).size));
console.log("  интерфейс:", kb(Buffer.byteLength(ui)));
console.log("  портфель:", data ? kb(Buffer.byteLength(data)) : "демо");
console.log("  сертификат ЦБ РФ:", ca ? "встроен" : "нет");
console.log("\nЗапуск: node FinPort.mjs");
