/** Общий доступ к API в проверках: ключ устройства из FinPort.device. */
import { readFileSync } from "node:fs";

export const BASE = process.env.FINPORT_BASE || "http://127.0.0.1:8787";

export function deviceKey() {
  for (const path of ["../FinPort.device", "../dist/FinPort.device"]) {
    try {
      const key = readFileSync(new URL(path, import.meta.url), "utf8").trim();
      if (key) return key;
    } catch {
      /* пробуем следующий */
    }
  }
  return "";
}

export const auth = (extra = {}) => ({
  Authorization: "Bearer " + deviceKey(),
  ...extra,
});

/** Запрос к API с ключом устройства. */
export const api = (path, init = {}) =>
  fetch(BASE + path, {
    ...init,
    headers: auth({ "Content-Type": "application/json", ...(init.headers || {}) }),
  });
