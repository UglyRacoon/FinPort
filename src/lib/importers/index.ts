/** Определение формата отчёта и разбор своим адаптером. */
import { isSber, parseSber } from "./sber";
import { parseTinvest } from "./tinvest";
import type { ImportReport } from "./rows";

export type { ImportOp, ImportReport } from "./rows";
export { opKey, summarize } from "./rows";

export async function parseReportFile(file: File): Promise<ImportReport> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".html") || name.endsWith(".htm")) {
    const html = await file.text();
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
