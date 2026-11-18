/** Мок OpenAI-совместимого API для проверки ИИ-модуля без реального ключа. */
import { createServer } from "node:http";

const answer = [
  "**Коротко:** структура сбалансирована, но вес одной бумаги выше 15% — это стоит держать под контролем.",
  "",
  "**Что вижу:**",
  "- Основной риск — концентрация в одном эмитенте",
  "- Облигации дают предсказуемый купонный поток",
  "- Кэш покрывает несколько месяцев выплат",
  "",
  "**Что можно сделать:**",
  "- Сократить самую крупную позицию до 10–12% портфеля",
  "- Добавить короткие ОФЗ под цель по доходу",
  "- Направлять часть купонов на ребалансировку",
].join("\n");

const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const auth = req.headers.authorization || "";
    console.log(req.method, req.url, "auth:", auth.slice(0, 12) + "…");
    if (req.url.endsWith("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ data: [{ id: "mock-model" }] }));
    }
    if (req.url.endsWith("/chat/completions")) {
      let parsed = {};
      try {
        parsed = JSON.parse(body);
      } catch {
        /* пусто */
      }
      const sys = parsed.messages?.[0]?.content || "";
      console.log("  модель:", parsed.model, "| системный промпт:", sys.length, "символов");
      console.log("  контекст содержит портфель:", sys.includes("ПОРТФЕЛЬ"));
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: answer } }],
          usage: { prompt_tokens: 900, completion_tokens: 120 },
        }),
      );
    }
    res.writeHead(404).end("{}");
  });
});
server.listen(8799, "127.0.0.1", () => console.log("мок ИИ на http://127.0.0.1:8799/v1"));
