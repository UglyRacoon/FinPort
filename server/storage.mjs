/**
 * Безопасное хранилище FinPort.
 * Один документ = все портфели. Любая запись идёт через атомарную замену файла
 * и увеличивает ревизию; клиент может передать expectedRevision для защиты
 * от записи поверх более свежих данных.
 */
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  openSync,
  fsyncSync,
  closeSync,
  copyFileSync,
  readdirSync,
  unlinkSync,
  statSync,
} from "node:fs";
import { dirname, join, basename } from "node:path";
import { randomBytes } from "node:crypto";

export const SCHEMA_VERSION = 3;
export const MAX_BACKUPS = 20;

export class StoreError extends Error {
  constructor(code, message, status = 500) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const validPortfolio = (p) =>
  p && typeof p === "object" && typeof p.id === "string" && p.id.length > 0;

export function emptyPortfolioData() {
  return {
    mode: "imported",
    holdings: [],
    ops: [],
    income: [],
    events: [],
    future: [],
    series: {},
    seriesAdj: {},
    monthly: [],
    periodMeta: {},
    totals: {
      value: 0,
      cost: 0,
      cash: 0,
      dividends: 0,
      coupons: 0,
      fees: 0,
      invested: 0,
      withdrawn: 0,
      netInvested: 0,
    },
    first: "",
    asof: "",
    source: "Новый портфель",
  };
}

/** Приводит v1/v2/v3 к одной схеме, не меняя данные портфелей. */
export function migrateDoc(raw, { seed = null } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    if (seed && typeof seed === "object") {
      return {
        schemaVersion: SCHEMA_VERSION,
        revision: 0,
        activeId: "p1",
        portfolios: [
          {
            id: "p1",
            name: seed.name || "Мой портфель",
            icon: seed.icon || "💼",
            description: seed.description || "",
            revision: 0,
            data: { ...seed, name: undefined, icon: undefined, description: undefined },
          },
        ],
        seeded: true,
      };
    }
    return { schemaVersion: SCHEMA_VERSION, revision: 0, activeId: "", portfolios: [] };
  }
  if (Array.isArray(raw.portfolios)) {
    const seen = new Set();
    const portfolios = raw.portfolios.filter(validPortfolio).map((p, i) => {
      let id = String(p.id);
      if (seen.has(id)) id = id + "-" + (i + 1);
      seen.add(id);
      return {
        id,
        name: String(p.name || "Портфель " + (i + 1)).slice(0, 80),
        icon: String(p.icon || "💼"),
        description: String(p.description || "").slice(0, 200),
        revision: Number.isFinite(Number(p.revision)) ? Number(p.revision) : 0,
        data: p.data && typeof p.data === "object" && !Array.isArray(p.data) ? { ...p.data } : {},
      };
    });
    const active = portfolios.find((p) => p.id === raw.activeId) || portfolios[0];
    return {
      schemaVersion: SCHEMA_VERSION,
      revision: Number.isFinite(Number(raw.revision)) ? Number(raw.revision) : 0,
      activeId: active?.id || "",
      portfolios,
    };
  }
  /* v1: плоский портфель */
  const { name, icon, description, ...data } = raw;
  const dataClone = { ...data };
  delete dataClone.schemaVersion;
  delete dataClone.revision;
  delete dataClone.activeId;
  delete dataClone.portfolios;
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 0,
    activeId: "p1",
    portfolios: [
      {
        id: "p1",
        name: String(name || "Мой портфель").slice(0, 80),
        icon: String(icon || "💼"),
        description: String(description || "").slice(0, 200),
        revision: 0,
        data: dataClone,
      },
    ],
  };
}

/** Читает файл, различая отсутствие, повреждение и ошибку доступа. */
export function readStoreFile(path) {
  if (!existsSync(path)) return { status: "missing", doc: null };
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    return { status: "error", error: e, doc: null };
  }
  if (!text.trim()) return { status: "corrupt", error: new Error("Файл хранилища пуст"), doc: null };
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { status: "corrupt", error: e, doc: null };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { status: "corrupt", error: new Error("Некорректный формат хранилища"), doc: null };
  }
  return { status: "ok", raw, doc: migrateDoc(raw), text };
}

/** Проверяет документ для восстановления из резервной копии. */
export function validateBackup(payload) {
  if (!payload || typeof payload !== "object") throw new StoreError("BAD_BACKUP", "Пустая резервная копия", 400);
  const raw = payload.doc || payload.store || (payload.portfolios ? payload : null);
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.portfolios)) {
    throw new StoreError("BAD_BACKUP", "В копии нет списка портфелей", 400);
  }
  const doc = migrateDoc(raw);
  if (!doc.portfolios.length) throw new StoreError("BAD_BACKUP", "В копии нет портфелей", 400);
  for (const p of doc.portfolios) {
    if (!p.data || typeof p.data !== "object" || Array.isArray(p.data)) {
      throw new StoreError("BAD_BACKUP", "Повреждены данные портфеля " + p.id, 400);
    }
    for (const key of ["ops", "holdings", "income", "events"]) {
      if (p.data[key] !== undefined && !Array.isArray(p.data[key])) {
        throw new StoreError("BAD_BACKUP", "Повреждён раздел " + key + " портфеля " + p.id, 400);
      }
    }
  }
  return doc;
}

export function createStorage({ storePath, seed = null, now = () => new Date() }) {
  const dir = dirname(storePath);
  const file = basename(storePath);
  const backupPrefix = file + ".bak-";

  const atomicWrite = (doc) => {
    mkdirSync(dir, { recursive: true });
    const text = JSON.stringify(doc, null, 1);
    const tmp = join(dir, "." + file + ".tmp-" + process.pid + "-" + randomBytes(6).toString("hex"));
    let fd;
    try {
      fd = openSync(tmp, "w");
      writeFileSync(fd, text, "utf8");
      try {
        fsyncSync(fd);
      } catch {
        /* fsync не везде поддерживается файловой системой */
      }
      closeSync(fd);
      fd = undefined;
      try {
        renameSync(tmp, storePath);
      } catch {
        /* Windows иногда не даёт заменить файл, если его держит антивирус/сканер */
        if (existsSync(storePath)) {
          copyFileSync(storePath, storePath + ".replace-" + randomBytes(4).toString("hex"));
        }
        writeFileSync(storePath, text, "utf8");
        try { unlinkSync(tmp); } catch { /* ignore */ }
      }
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd); } catch { /* ignore */ }
      }
      try { if (existsSync(tmp)) unlinkSync(tmp); } catch { /* ignore */ }
    }
  };

  const backup = () => {
    if (!existsSync(storePath)) return null;
    try {
      const stamp = now().toISOString().replace(/[:.]/g, "-");
      const name = backupPrefix + stamp + "-" + randomBytes(3).toString("hex");
      copyFileSync(storePath, join(dir, name));
      const backups = readdirSync(dir)
        .filter((f) => f.startsWith(backupPrefix))
        .sort()
        .reverse();
      for (const old of backups.slice(MAX_BACKUPS)) {
        try { unlinkSync(join(dir, old)); } catch { /* ignore */ }
      }
      return join(dir, name);
    } catch {
      return null;
    }
  };

  const readOrThrow = () => {
    const r = readStoreFile(storePath);
    if (r.status === "missing") {
      return { doc: migrateDoc(null, { seed: seed ? seed() : null }), raw: null, missing: true };
    }
    if (r.status === "error") {
      throw new StoreError("STORE_ACCESS", "Нет доступа к файлу хранилища: " + r.error.message, 500);
    }
    if (r.status === "corrupt") {
      throw new StoreError(
        "STORE_CORRUPT",
        "Файл хранилища повреждён. Запись остановлена, используйте резервную копию.",
        500,
      );
    }
    return { doc: r.doc, raw: r.raw, missing: false };
  };

  const writeDoc = (doc) => {
    doc.schemaVersion = SCHEMA_VERSION;
    doc.revision = (Number(doc.revision) || 0) + 1;
    backup();
    atomicWrite(doc);
    return doc;
  };

  const findPortfolio = (doc, id, { strict = false } = {}) => {
    const wanted = id || doc.activeId;
    if (!wanted) return doc.portfolios[0] || null;
    const p = doc.portfolios.find((x) => x.id === wanted);
    if (!p && strict) throw new StoreError("PORTFOLIO_NOT_FOUND", "Портфель не найден", 404);
    return p || (strict ? null : doc.portfolios[0] || null);
  };

  /* Все операции чтения-изменения-записи синхронные и не пересекаются
     в одном процессе; очередь оставлена как точка расширения. */
  const enqueue = (fn) => fn();

  return {
    path: storePath,
    readInfo() {
      const r = readStoreFile(storePath);
      if (r.status === "missing") {
        const doc = migrateDoc(null, { seed: seed ? seed() : null });
        return { doc, status: "missing" };
      }
      if (r.status !== "ok") return { doc: null, status: r.status, error: r.error };
      return { doc: r.doc, status: "ok" };
    },
    /** Документ для чтения. При повреждении бросает STORE_CORRUPT (без записи). */
    doc() {
      const { doc } = readOrThrow();
      return doc;
    },
    portfolio(id, opts) {
      const doc = this.doc();
      return findPortfolio(doc, id, opts);
    },
    savePortfolio(id, data, { expectedRevision, activeId } = {}) {
      return enqueue(() => {
        const { doc } = readOrThrow();
        const wanted = id || activeId || doc.activeId;
        let current = wanted
          ? doc.portfolios.find((p) => p.id === wanted)
          : doc.portfolios[0] || null;
        if (!current) {
          if (wanted && wanted !== "p1" && doc.portfolios.length) {
            throw new StoreError("PORTFOLIO_NOT_FOUND", "Портфель не найден", 404);
          }
          const firstSeed = doc.seeded && seed ? seed() : null;
          current = {
            id: wanted || "p1",
            name: firstSeed?.name || "Мой портфель",
            icon: firstSeed?.icon || "💼",
            description: firstSeed?.description || "",
            revision: 0,
            data: {},
          };
          doc.portfolios.push(current);
          doc.activeId = current.id;
          delete doc.seeded;
        }
        const given = expectedRevision !== undefined
          ? Number(expectedRevision)
          : data && data.portfolioRevision !== undefined
            ? Number(data.portfolioRevision)
            : undefined;
        if (given !== undefined && Number.isFinite(given) && given !== current.revision) {
          throw new StoreError(
            "REVISION_CONFLICT",
            "Портфель уже изменён в другом окне. Загрузите актуальные данные.",
            409,
          );
        }
        const clean = { ...(data || {}) };
        delete clean.portfolioId;
        delete clean.portfolioRevision;
        if (clean.revision !== undefined) delete clean.revision;
        current.data = clean;
        current.revision = (Number(current.revision) || 0) + 1;
        if (activeId) doc.activeId = current.id;
        writeDoc(doc);
        return { ...clean, portfolioId: current.id, portfolioRevision: current.revision };
      });
    },
    createPortfolio({ name, icon, description, data } = {}) {
      return enqueue(() => {
        const { doc } = readOrThrow();
        const existing = new Set(doc.portfolios.map((p) => p.id));
        let id;
        do {
          id = "p" + (doc.portfolios.length + 1) + "-" + randomBytes(3).toString("hex");
        } while (existing.has(id));
        const next = {
          id,
          name: String(name || "Новый портфель").slice(0, 60),
          icon: icon || "💼",
          description: String(description || "").slice(0, 160),
          revision: 0,
          data: data && typeof data === "object" ? { ...data } : emptyPortfolioData(),
        };
        doc.portfolios.push(next);
        doc.activeId = id;
        delete doc.seeded;
        writeDoc(doc);
        return next;
      });
    },
    selectPortfolio(id) {
      return enqueue(() => {
        const { doc } = readOrThrow();
        const target = findPortfolio(doc, id, { strict: true });
        doc.activeId = target.id;
        writeDoc(doc);
        return doc;
      });
    },
    deletePortfolio(id) {
      return enqueue(() => {
        const { doc } = readOrThrow();
        if (doc.portfolios.length <= 1) {
          throw new StoreError("LAST_PORTFOLIO", "Нельзя удалить единственный портфель", 400);
        }
        const target = findPortfolio(doc, id, { strict: true });
        doc.portfolios = doc.portfolios.filter((p) => p.id !== target.id);
        if (!doc.portfolios.find((p) => p.id === doc.activeId)) doc.activeId = doc.portfolios[0].id;
        writeDoc(doc);
        return doc;
      });
    },
    fullBackup() {
      const { doc } = readOrThrow();
      return {
        format: "finport-backup",
        schemaVersion: SCHEMA_VERSION,
        exported: now().toISOString(),
        doc,
      };
    },
    restoreBackup(payload) {
      return enqueue(() => {
        const doc = validateBackup(payload);
        const current = readStoreFile(storePath);
        if (current.status === "ok") backup();
        /* восстановленный документ получает новую ревизию, чтобы старые вкладки не перезаписали его */
        doc.revision = (Number(doc.revision) || 0) + 1;
        doc.schemaVersion = SCHEMA_VERSION;
        atomicWrite(doc);
        return doc;
      });
    },
    listBackups() {
      try {
        return readdirSync(dir)
          .filter((f) => f.startsWith(backupPrefix))
          .sort()
          .reverse()
          .map((f) => ({ name: f, size: statSync(join(dir, f)).size }));
      } catch {
        return [];
      }
    },
  };
}
