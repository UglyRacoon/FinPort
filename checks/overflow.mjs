/** Горизонтальная прокрутка страницы на вкладке выплат (метки внутри скроллера). */
import { chromium } from "playwright-core";
const BASE = process.argv[2] || "http://127.0.0.1:8787";
const EXE =
  process.env.CHROME ||
  (process.env.LOCALAPPDATA || process.env.HOME || "") +
    "/ms-playwright/chromium-1208/chrome-win64/chrome.exe";
const browser = await chromium.launch({ executablePath: EXE, headless: true });
for (const w of [320, 390, 768, 1440]) {
  const page = await browser.newPage({ viewport: { width: w, height: 800 }, isMobile: w < 700 });
  await page.goto(`${BASE}/#events`, { waitUntil: "networkidle" });
  await page.waitForTimeout(700);
  const r = await page.evaluate(() => {
    const de = document.documentElement;
    const scroller = document.querySelector(".bars-scroll");
    return {
      pageOverflow: de.scrollWidth - window.innerWidth,
      scrollerScrolls: scroller ? scroller.scrollWidth > scroller.clientWidth : false,
      scrollerWidth: scroller?.clientWidth,
      barsWidth: document.querySelector(".bars")?.scrollWidth,
    };
  });
  console.log(
    `${w}px: переполнение страницы ${r.pageOverflow}px | скроллер ${r.scrollerWidth}px, диаграмма ${r.barsWidth}px, прокрутка ${r.scrollerScrolls ? "есть" : "нет"}`,
  );
  await page.close();
}
await browser.close();
