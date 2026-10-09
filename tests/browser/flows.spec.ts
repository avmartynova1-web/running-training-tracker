import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
const clubInviteCode = "browser-club-invite-2026";
async function registerAccount(page: Page, prefix: string) {
  const username = `${prefix}-${Date.now()}`;
  const password = "browser-runner-password-2026";
  await page.clock.install({ time: new Date("2026-10-04T09:00:00Z") });
  await page.goto("/");
  await page.getByRole("tab", { name: "Регистрация", exact: true }).click();
  await page.getByLabel("Введите имя / логин").fill(username);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page.getByLabel("Повторите пароль", { exact: true }).fill(password);
  await page
    .getByLabel("Код приглашения", { exact: true })
    .fill(clubInviteCode);
  await page
    .getByRole("button", { name: "Создать аккаунт", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Каждый бег имеет значение." }),
  ).toBeVisible();
  return { username, password };
}
test("Flows 1–3 and 5: create, reload, move, record result, statistics and month export", async ({
  page,
}) => {
  await registerAccount(page, "browser-main");
  await expect(
    page.getByText("Здесь начнётся ваш тренировочный план."),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Добавить тренировку", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Название тренировки").fill("Проверочная пробежка");
  await dialog.getByLabel("Дата", { exact: true }).fill("2026-10-06");
  await dialog.getByLabel("Дистанция, км", { exact: true }).fill("5");
  await dialog.getByLabel("Длительность, мин").fill("40");
  await dialog.getByRole("button", { name: "Сохранить тренировку" }).click();
  await expect(dialog).not.toBeVisible();
  await page.reload();
  const card = page
    .locator(".calendar-workout")
    .filter({ hasText: "Проверочная пробежка" });
  await expect(card).toBeVisible();
  await card.click();
  await dialog.getByRole("button", { name: "Перенести", exact: true }).click();
  await dialog.getByLabel("Новая дата").fill("2026-10-07");
  await dialog.getByLabel("Причина переноса (необязательно)").fill("Дождь");
  await dialog.getByRole("button", { name: "Перенести", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await page.reload();
  await expect(
    card
      .locator("..")
      .locator("..")
      .getByRole("button", { name: "Выбрать 7 октября" }),
  ).toBeVisible();
  await card.click();
  await dialog.getByRole("tab", { name: "Результат", exact: true }).click();
  await dialog.getByLabel("Фактическая дистанция, км").fill("5.1");
  await dialog.getByLabel("Фактическое время").fill("40:00");
  await dialog.getByLabel("Средний пульс, уд/мин", { exact: true }).fill("146");
  await dialog.getByLabel("Сложность RPE, 1–10").selectOption("4");
  await dialog.getByLabel("Комментарий после пробежки").fill("Легко");
  await dialog.getByRole("button", { name: "Сохранить результат" }).click();
  await expect(dialog).not.toBeVisible();
  await expect(card).toContainText("Выполнено");
  await expect(page.locator(".month-summary")).toContainText("5,1");
  await page
    .getByRole("button", { name: "Статистика", exact: true })
    .first()
    .click();
  await expect(page.locator(".stats-metrics")).toContainText("5,1");
  await page
    .getByRole("button", { name: "Импорт / экспорт", exact: true })
    .first()
    .click();
  await page
    .getByRole("combobox", { name: "Период", exact: true })
    .selectOption("month");
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Скачать данные JSON" }).click();
  const download = await pending;
  const exported = JSON.parse(await readFile((await download.path())!, "utf8"));
  expect(exported.workouts).toHaveLength(1);
  expect(exported.workouts[0].planned.distance_km).toBe(5);
  expect(exported.workouts[0].actual.distance_km).toBe(5.1);
  expect(
    exported.workouts[0].history.some(
      (h: { reason: string }) => h.reason === "Дождь",
    ),
  ).toBeTruthy();
});
test("Flow 4: JSON preview, validation failure, confirmation and correct four-week import; attachments and drag-drop", async ({
  page,
}) => {
  await registerAccount(page, "browser-import");
  await page
    .getByRole("button", { name: "Импорт / экспорт", exact: true })
    .first()
    .click();
  await page.locator("#plan-file").setInputFiles({
    name: "invalid.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      '{"plan_name":"broken","workouts":[{"date":"2026-02-30","type":"easy","title":"invalid"}]}',
    ),
  });
  await expect(page.getByRole("alert")).toBeVisible();
  await page
    .locator("#plan-file")
    .setInputFiles("public/examples/training-plan.json");
  const confirm = page.getByRole("button", { name: "Подтвердить импорт (12)" });
  await expect(confirm).toBeVisible();
  expect(
    (await (await page.request.get("/api/workouts")).json()).workouts,
  ).toHaveLength(0);
  await confirm.click();
  await expect(page.locator(".calendar-workout")).toHaveCount(12);
  const first = page
    .locator(".calendar-workout")
    .filter({ hasText: "Лёгкий бег" })
    .first();
  await first.dragTo(
    page.locator(".calendar-day").filter({
      has: page.getByRole("button", {
        name: "Выбрать 7 октября",
        exact: true,
      }),
    }),
  );
  await expect(
    page.locator(".calendar-day").filter({
      has: page.getByRole("button", {
        name: "Выбрать 7 октября",
        exact: true,
      }),
    }),
  ).toContainText("Лёгкий бег");
  await first.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: "Файлы и история" }).click();
  await dialog.locator("input[type=file]").setInputFiles("public/icon-192.png");
  await expect(dialog.getByText("icon-192.png", { exact: true })).toBeVisible();
  const pending = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "Скачать icon-192.png" }).click();
  expect((await pending).suggestedFilename()).toBe("icon-192.png");
  await dialog.getByRole("button", { name: "Готово" }).click();
  await page.reload();
  await expect(page.locator(".calendar-workout")).toHaveCount(12);
});
test("Flow 6: phone calendar, editor, move, navigation and no horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await registerAccount(page, "browser-mobile");
  const noOverflow = async () =>
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBeTruthy();
  await noOverflow();
  await page
    .getByRole("button", { name: "Добавить тренировку", exact: true })
    .last()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Название тренировки").fill("Мобильная пробежка");
  await dialog.getByLabel("Дистанция, км", { exact: true }).fill("3");
  await noOverflow();
  await dialog.getByRole("button", { name: "Сохранить тренировку" }).click();
  await expect(page.locator(".agenda-workout")).toContainText(
    "Мобильная пробежка",
  );
  await page.locator(".agenda-workout").click();
  await dialog.getByRole("button", { name: "Перенести", exact: true }).click();
  await dialog.getByLabel("Новая дата").fill("2026-10-05");
  await dialog.getByRole("button", { name: "Перенести", exact: true }).click();
  await page
    .getByRole("button", { name: "Выбрать 5 октября", exact: true })
    .click();
  await expect(page.locator(".agenda-workout")).toContainText(
    "Мобильная пробежка",
  );
  for (const name of [
    "Статистика",
    "Импорт / экспорт",
    "Настройки",
    "Календарь",
  ]) {
    await page.getByRole("button", { name, exact: true }).last().click();
    await noOverflow();
  }
  await page.screenshot({
    path: "test-results/mobile-calendar.png",
    fullPage: true,
  });
});
test("PWA manifest, icons and service worker install; private API stays outside cache", async ({
  page,
}) => {
  await registerAccount(page, "browser-pwa");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  const manifest = await (
    await page.request.get("/manifest.webmanifest")
  ).json();
  expect(manifest.display).toBe("standalone");
  for (const icon of manifest.icons)
    expect((await page.request.get(icon.src)).ok()).toBeTruthy();
  const cached = await page.evaluate(async () => {
    const keys = await caches.keys();
    const requests = (
      await Promise.all(
        keys.map(async (key) =>
          (await (await caches.open(key)).keys()).map(
            (req) => new URL(req.url).pathname,
          ),
        ),
      )
    ).flat();
    return requests;
  });
  expect(cached.some((url) => url.startsWith("/api/"))).toBeFalsy();
  expect(
    cached.some((url) => url.startsWith("/assets/") && url.endsWith(".js")),
  ).toBeTruthy();
  expect(
    cached.some((url) => url.startsWith("/assets/") && url.endsWith(".css")),
  ).toBeTruthy();
  await page.context().setOffline(true);
  await page.reload();
  await expect(
    page.getByRole("link", { name: "Running Training Tracker", exact: true }),
  ).toBeVisible();
  await page.context().setOffline(false);
});

test("Account protection: sign out, reject an incorrect password and restore only an authenticated session", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { username, password } = await registerAccount(page, "browser-auth");
  await page
    .getByRole("button", { name: "Настройки", exact: true })
    .last()
    .click();
  await page
    .getByRole("button", { name: "Сменить пользователя", exact: true })
    .click();
  await expect(
    page.getByRole("tab", { name: "Вход", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  expect((await page.request.get("/api/workouts")).status()).toBe(401);
  await page.getByLabel("Введите имя / логин").fill(username);
  await page
    .getByLabel("Пароль", { exact: true })
    .fill("incorrect-password-2026");
  await page
    .getByRole("button", { name: "Открыть календарь", exact: true })
    .click();
  await expect(page.getByRole("alert")).toBeVisible();
  expect((await page.request.get("/api/workouts")).status()).toBe(401);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page
    .getByRole("button", { name: "Открыть календарь", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Каждый бег имеет значение." }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Каждый бег имеет значение." }),
  ).toBeVisible();
  await page.request.delete("/api/session");
  await page.reload();
  await expect(page.getByLabel("Введите имя / логин")).toHaveValue(username);
  await expect(page.getByLabel("Пароль", { exact: true })).toHaveValue("");
  expect((await page.request.get("/api/workouts")).status()).toBe(401);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
  await page.screenshot({
    path: "artifacts/auth-login-mobile.png",
    fullPage: true,
  });
  await page.getByRole("tab", { name: "Регистрация", exact: true }).click();
  await page.screenshot({
    path: "artifacts/auth-register-mobile.png",
    fullPage: true,
  });
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page
    .getByLabel("Повторите пароль", { exact: true })
    .fill("different-password-2026");
  await page
    .getByRole("button", { name: "Создать аккаунт", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("Пароли не совпадают");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
});
