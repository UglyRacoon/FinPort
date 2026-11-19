/**
 * Сканер приватности: ищет персональные данные во всех объектах git.
 *
 * Проверяет каждый файл за всю историю. Точные строки (ФИО, номера счетов)
 * держатся в checks/private-needles.json — файл в .gitignore, чтобы сам
 * сканер не публиковал то, что ищет. Без него работают общие шаблоны:
 * десятизначные номера, пути с именем пользователя, токены, почта.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const generic = [
  { name: "номер счёта (10 цифр)", re: /\b\d{10}\b/g },
  { name: "путь с пользователем", re: /[Cc]:[\\/]Users[\\/](?!Public\b|Default\b|All )[A-Za-z0-9._-]+/g },
  { name: "токен T-Invest", re: /\bt\.[A-Za-z0-9_-]{25,}/g },
  { name: "ключ API", re: /\b(sk-[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{30,})/g },
  { name: "почта", re: /\b[\w.+-]+@(?!users\.noreply\.github\.com)[\w-]+\.[a-z]{2,}\b/gi },
];

let needles = [];
const local = "checks/private-needles.json";
if (existsSync(local)) {
  needles = JSON.parse(readFileSync(local, "utf8")).strings || [];
  console.log(`локальный список строк: ${needles.length}`);
} else {
  console.log("локального списка нет — только общие шаблоны");
}

const git = (args) => execFileSync("git", args, { maxBuffer: 1 << 30 }).toString();
const raw = (args) => execFileSync("git", args, { maxBuffer: 1 << 30 });

const objects = git(["rev-list", "--all", "--objects"])
  .split("\n")
  .map((l) => l.trim())
  .filter(Boolean)
  .map((l) => {
    const [sha, ...rest] = l.split(" ");
    return { sha, path: rest.join(" ") };
  });
const paths = new Map();
for (const o of objects) if (o.path) paths.set(o.sha, o.path);

console.log(`объектов в истории: ${objects.length}, файлов: ${paths.size}`);

const suspicious = [...paths.values()].filter((p) =>
  /(^|\/)(data|dist)\/|FinPort\.(env|store\.json|mjs)$|\.env$|\.csv$|\.xlsx$|store\.json$/i.test(p),
);
console.log("служебные пути в истории:", suspicious.length ? suspicious.join(", ") : "нет");

const SKIP = /^checks\/(privacy-scan\.mjs|private-needles\.json)$/;
let hits = 0;
for (const [sha, path] of paths) {
  if (SKIP.test(path)) continue;
  let buf;
  try {
    buf = raw(["cat-file", "-p", sha]);
  } catch {
    continue;
  }
  if (buf.includes(0)) continue;
  const text = buf.toString("utf8");
  for (const n of needles) {
    const i = text.indexOf(n);
    if (i < 0) continue;
    hits++;
    console.log(`  ЛИЧНОЕ в ${path}: …${text.slice(Math.max(0, i - 40), i + 40).replace(/\s+/g, " ")}…`);
  }
  for (const g of generic) {
    const m = text.match(g.re);
    if (!m) continue;
    hits++;
    console.log(`  ${g.name} в ${path}: ${[...new Set(m)].slice(0, 3).join(", ")}`);
  }
}
console.log(hits ? `\nсовпадений: ${hits}` : "\nперсональных данных в истории git не найдено");
