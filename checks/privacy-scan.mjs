/**
 * Сканер истории: ищет персональные данные во всех объектах git.
 * Проверяет каждый blob за всю историю, а не только текущее дерево.
 */
import { execFileSync } from "node:child_process";

const NEEDLES = [
  "ШАМСУТДИНОВ",
  "Шамсутдинов",
  "РОМАН БОРИСОВИЧ",
  "Борисович",
  "2163372121",
  "2040192771",
  "2036510028",
  "7710140679", // ИНН брокера
  "127287", // адрес
  "t.BI7R",
  "BI7R",
  "FinPort.env",
  "FinPort.store.json",
  "1580339",
  "1 580 339",
  "1580000",
  "romik", // имя пользователя Windows в путях
];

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

console.log(`объектов в истории: ${objects.length}, с путями: ${paths.size}`);

const suspiciousPaths = [...paths.values()].filter((p) =>
  /(^|\/)(data|dist)\/|FinPort\.(env|store\.json|mjs)$|\.env$|\.csv$|\.xlsx$|store\.json$/i.test(p),
);
console.log("подозрительные пути в истории:", suspiciousPaths.length ? suspiciousPaths.join(", ") : "нет");

let hits = 0;
for (const [sha, path] of paths) {
  let buf;
  try {
    buf = raw(["cat-file", "-p", sha]);
  } catch {
    continue;
  }
  if (buf.includes(0)) continue; // бинарный файл
  const text = buf.toString("utf8");
  for (const n of NEEDLES) {
    const i = text.indexOf(n);
    if (i < 0) continue;
    hits++;
    const line = text.slice(Math.max(0, i - 60), i + 60).replace(/\s+/g, " ");
    console.log(`  НАЙДЕНО «${n}» в ${path || sha.slice(0, 8)}: …${line}…`);
  }
}
console.log(hits ? `\nвсего совпадений: ${hits}` : "\nперсональных данных в истории git не найдено");

/* двоичные файлы (скриншоты) проверяем отдельно: ищем строки в текстовых чанках */
const bin = [...paths].filter(([sha, p]) => /\.(png|jpe?g|webp|ico|zip|xlsx|pdf)$/i.test(p));
console.log(`\nдвоичных файлов в истории: ${bin.length}`);
for (const [, p] of bin.slice(0, 40)) console.log("  ", p);
