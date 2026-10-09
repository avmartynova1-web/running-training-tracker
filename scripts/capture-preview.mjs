import { chromium } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
const base = process.env.PREVIEW_URL || "http://127.0.0.1:3000";
await mkdir("docs/screenshots", { recursive: true });
const browser = await chromium.launch({ headless: true });
const checks = [];
const errors = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1100 },
    timezoneId: "Europe/Moscow",
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.install({ time: new Date("2026-10-04T09:00:00Z") });
  const capture = async (name) => {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        Array.from(document.images, (image) => image.decode().catch(() => {})),
      );
    });
    checks.push({
      name,
      ...(await page.evaluate(() => ({
        viewport: window.innerWidth,
        pageWidth: document.documentElement.scrollWidth,
        font: getComputedStyle(document.body).fontFamily,
        imagesLoaded: Array.from(document.images).every(
          (image) => image.complete && image.naturalWidth > 0,
        ),
      }))),
    });
    await page.screenshot({
      path: `docs/screenshots/${name}.png`,
      fullPage: true,
      animations: "disabled",
    });
  };
  await page.goto(base);
  await page.getByLabel("Введите имя / логин").waitFor();
  await capture("login-desktop");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("login-mobile");
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.getByLabel("Введите имя / логин").fill("runner-demo");
  await page.getByLabel("Пароль", { exact: true }).fill("runner-demo-2026");
  await page
    .getByRole("button", { name: "Открыть календарь", exact: true })
    .click();
  await page.locator(".calendar-workout").first().waitFor();
  await capture("calendar-desktop");
  await page.locator(".calendar-workout").first().click();
  await page.getByRole("dialog").waitFor();
  await capture("workout-desktop");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("workout-mobile");
  await page.getByRole("button", { name: "Закрыть тренировку" }).click();
  await capture("calendar-mobile");
  await page.setViewportSize({ width: 768, height: 1024 });
  await capture("calendar-tablet");
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page
    .getByRole("button", { name: "Статистика", exact: true })
    .first()
    .click();
  await capture("statistics-desktop");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("statistics-mobile");
  await page
    .getByRole("button", { name: "Импорт / экспорт", exact: true })
    .last()
    .click();
  await capture("exchange-mobile");
  await page
    .getByRole("button", { name: "Настройки", exact: true })
    .last()
    .click();
  await capture("settings-mobile");
  await writeFile(
    "docs/screenshots/visual-check.json",
    JSON.stringify({ checks, errors }, null, 2) + "\n",
  );
  console.log(JSON.stringify({ checks, errors }, null, 2));
  if (
    errors.length ||
    checks.some(
      (check) => check.pageWidth > check.viewport || !check.imagesLoaded,
    )
  ) {
    throw new Error(
      "Visual smoke check failed. See docs/screenshots/visual-check.json.",
    );
  }
} finally {
  await browser.close();
}
