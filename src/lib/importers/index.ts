/** Определение формата отчёта и разбор своим адаптером. */
import { isSber, parseSber } from "./sber";
import { parseTinvest } from "./tinvest";
import type { ImportReport } from "./rows";

export type { ImportOp, ImportReport } from "./rows";
export { opKey, summarize } from "./rows";

export async function parseReportFile(file: File): Promise<ImportReport> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".html") || name.endsWith(".htm")) {
    const buf = await file.arrayBuffer();
    let html = "";
    const head = new TextDecoder("ascii").decode(buf.slice(0, 2048)).toLowerCase();
    const charset = (head.match(/charset=["']?([\w-]+)/) || [])[1] || "";
    if (/windows-1251|cp1251/.test(charset)) {
      html = new TextDecoder("windows-1251").decode(buf);
    } else {
      try {
        html = new TextDecoder("utf-8", { fatal: true }).decode(buf);
      } catch {
        html = new TextDecoder("windows-1251").decode(buf);
      }
    }
    if (!isSber(html))
      throw Error("Это не отчёт Сбербанка: не нашёл таблицы движений и сделок.");
    return parseSber(html);
  }
  if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
    const buffer = await file.arrayBuffer();
    const report = parseTinvest(buffer);
    if (!report.ops.length)
      throw Error(
        "В файле не нашлось операций. Поддерживаются отчёты Т-Инвестиций (broker_rep) и Сбербанка (HTML).",
      );
    return report;
  }
  throw Error("Формат не поддержан: нужен HTML отчёта Сбербанка или xlsx Т-Инвестиций.");
}
