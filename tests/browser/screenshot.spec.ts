import { test, expect, type Page } from "@playwright/test";

async function fixtureImage(page: Page, dark = false) {
  return page
    .evaluate(async (dark) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1200;
      canvas.height = 1250;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = dark ? "#151515" : "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = dark ? "#ffffff" : "#111111";
      ctx.font = "bold 56px Arial";
      ctx.fillText("Бег · Garmin Connect", 64, 90);
      ctx.font = "44px Arial";
      const rows = [
        ["Расстояние", "5,23 км"],
        ["Общее время", "31:24"],
        ["Средний темп", "6:00 /км"],
        ["Средний пульс", "142 уд/мин"],
        ["Максимальный пульс", "169 уд/мин"],
        ["Средний каденс", "174 шаг/мин"],
        ["Калории", "325 ккал"],
      ];
      rows.forEach(([label, value], index) => {
        ctx.fillText(label, 64, 220 + index * 130);
        ctx.fillText(value, 790, 220 + index * 130);
      });
      const blob = await new Promise<Blob>((resolve) =>
        canvas.toBlob((blob) => resolve(blob!), "image/png"),
      );
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    }, dark)
    .then((bytes) => Buffer.from(bytes));
}
async function openResult(page: Page) {
  await page.clock.install({ time: new Date("2026-10-05T10:00:00Z") });
  await page.goto("/");
  await page.getByRole("tab", { name: "Регистрация", exact: true }).click();
  await page.getByLabel("Введите имя / логин").fill(`ocr-${Date.now()}`);
  await page
    .getByLabel("Пароль", { exact: true })
    .fill("screenshot-fixture-password-2026");
  await page
    .getByLabel("Повторите пароль", { exact: true })
    .fill("screenshot-fixture-password-2026");
  await page
    .getByLabel("Код приглашения", { exact: true })
    .fill("browser-club-invite-2026");
  await page
    .getByRole("button", { name: "Создать аккаунт", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Каждый бег имеет значение." }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Добавить тренировку", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Название тренировки").fill("Результат со скриншота");
  await dialog.getByLabel("Дата", { exact: true }).fill("2026-10-06");
  await dialog.getByRole("button", { name: "Сохранить тренировку" }).click();
  await expect(dialog).not.toBeVisible();
  await page
    .locator(".calendar-workout")
    .filter({ hasText: "Результат со скриншота" })
    .click();
  await dialog.getByRole("tab", { name: "Результат", exact: true }).click();
  return dialog;
}

for (const dark of [false, true]) {
  test(`Real local OCR reads a ${dark ? "dark" : "light"} Garmin summary; only reviewed values are saved`, async ({
    page,
  }) => {
    test.setTimeout(120000);
    let writes = 0,
      uploads = 0;
    const external: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.protocol.startsWith("http") &&
        url.origin !== "http://127.0.0.1:3100"
      )
        external.push(url.origin);
      if (request.method() === "PUT" && url.pathname.endsWith("/result"))
        writes++;
      if (request.method() === "POST" && url.pathname.endsWith("/attachments"))
        uploads++;
    });
    const dialog = await openResult(page);
    await dialog.getByLabel("Сложность RPE, 1–10").selectOption("4");
    await dialog
      .getByLabel("Комментарий после пробежки")
      .fill("Сохранить мой комментарий");
    await dialog.getByLabel("Тренировка выполнена полностью").uncheck();
    const image = await fixtureImage(page, dark);
    const area = dialog.locator(".screenshot-import");
    await area.locator('input[type="file"]').setInputFiles({
      name: "garmin-statistics.png",
      mimeType: "image/png",
      buffer: image,
    });
    await area
      .getByRole("button", { name: "Распознать скриншот", exact: true })
      .click();
    await expect(
      area.getByRole("button", { name: "Подставить в результат", exact: true }),
    ).toBeVisible({ timeout: 90000 });
    expect(writes).toBe(0);
    expect(uploads).toBe(0);
    await expect(
      area.getByLabel("Со скриншота: Дистанция", { exact: true }),
    ).toHaveValue("5.23");
    await expect(
      area.getByLabel("Со скриншота: Время", { exact: true }),
    ).toHaveValue("31:24");
    await expect(
      area.getByLabel("Со скриншота: Средний пульс", { exact: true }),
    ).toHaveValue("142");
    await expect(
      area.getByLabel("Со скриншота: Средний темп", { exact: true }),
    ).toHaveValue("6:00");
    await expect(
      area.getByLabel("Со скриншота: Максимальный пульс", { exact: true }),
    ).toHaveValue("169");
    await expect(
      area.getByLabel("Со скриншота: Каденс", { exact: true }),
    ).toHaveValue("174");
    await expect(
      area.getByLabel("Со скриншота: Калории", { exact: true }),
    ).toHaveValue("325");
    // Applying one HR field must validate against the other value already in the result.
    for (const checkbox of await area.locator('input[type="checkbox"]').all())
      await checkbox.uncheck();
    await area.getByLabel("Использовать показатель «Средний пульс»").check();
    await dialog.getByLabel("Максимальный пульс, уд/мин").fill("140");
    await area
      .getByRole("button", { name: "Подставить в результат", exact: true })
      .click();
    await expect(area.getByRole("alert")).toContainText(
      "Средний пульс не должен превышать максимальный",
    );
    await expect(dialog.getByLabel("Максимальный пульс, уд/мин")).toHaveValue(
      "140",
    );
    await expect(dialog.getByLabel("Фактическая дистанция, км")).toBeEmpty();
    await dialog.getByLabel("Максимальный пульс, уд/мин").fill("169");
    await area.getByLabel("Использовать показатель «Дистанция»").check();
    await area.getByLabel("Использовать показатель «Время»").check();
    await area
      .getByLabel("Со скриншота: Дистанция", { exact: true })
      .fill("5.25");
    await area
      .getByRole("button", { name: "Подставить в результат", exact: true })
      .click();
    await expect(dialog.getByLabel("Фактическая дистанция, км")).toHaveValue(
      "5.25",
    );
    await expect(dialog.getByLabel("Фактическое время")).toHaveValue("31:24");
    await expect(dialog.getByLabel("Сложность RPE, 1–10")).toHaveValue("4");
    await expect(dialog.getByLabel("Комментарий после пробежки")).toHaveValue(
      "Сохранить мой комментарий",
    );
    expect(writes).toBe(0);
    expect(uploads).toBe(0);
    expect(external).toEqual([]);
    await dialog
      .getByRole("button", { name: "Сохранить результат", exact: true })
      .click();
    await expect(dialog).not.toBeVisible();
    expect(writes).toBe(1);
    await page.reload();
    await page
      .locator(".calendar-workout")
      .filter({ hasText: "Результат со скриншота" })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("tab", { name: "Результат", exact: true })
      .click();
    await expect(page.getByLabel("Фактическая дистанция, км")).toHaveValue(
      "5.25",
    );
    await expect(
      page.getByLabel("Тренировка выполнена полностью"),
    ).not.toBeChecked();
  });
}

test("Cancel stops OCR during initialization; corrupt and oversized images never write", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const state = { created: 0, terminated: 0 };
    (window as unknown as { ocrWorkerState: typeof state }).ocrWorkerState =
      state;
    window.Worker = class extends NativeWorker {
      private isScreenshotWorker: boolean;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.isScreenshotWorker = options?.name === "training-screenshot";
        if (this.isScreenshotWorker) state.created++;
      }
      terminate() {
        if (this.isScreenshotWorker) state.terminated++;
        super.terminate();
      }
    };
  });
  let writes = 0;
  page.on("request", (request) => {
    if (
      request.method() === "PUT" &&
      new URL(request.url()).pathname.endsWith("/result")
    )
      writes++;
  });
  const dialog = await openResult(page);
  const area = dialog.locator(".screenshot-import");
  await area.locator('input[type="file"]').setInputFiles({
    name: "broken.png",
    mimeType: "image/png",
    buffer: Buffer.from("not an image"),
  });
  await expect(area.getByRole("alert")).toBeVisible();
  await area.locator('input[type="file"]').setInputFiles({
    name: "oversized.png",
    mimeType: "image/png",
    buffer: Buffer.alloc(10 * 1024 * 1024 + 1),
  });
  await expect(area.getByRole("alert")).toContainText("до 10 МБ");
  const image = await fixtureImage(page, true);
  await page.route("**/ocr/**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    await route.continue().catch(() => {});
  });
  await area
    .locator('input[type="file"]')
    .setInputFiles({ name: "dark.png", mimeType: "image/png", buffer: image });
  await area
    .getByRole("button", { name: "Распознать скриншот", exact: true })
    .click();
  await expect(
    area.getByRole("button", { name: "Отменить", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { ocrWorkerState: { created: number } })
            .ocrWorkerState.created,
      ),
    )
    .toBe(1);
  await area.getByRole("button", { name: "Отменить", exact: true }).click();
  await expect(area.getByText(/Распознавание отменено/)).toBeVisible();
  await expect(dialog.getByLabel("Фактическая дистанция, км")).toBeEmpty();
  await expect(
    area.getByRole("button", { name: "Подставить в результат", exact: true }),
  ).not.toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { ocrWorkerState: { terminated: number } })
          .ocrWorkerState.terminated,
    ),
  ).toBe(1);
  expect(writes).toBe(0);
  await dialog
    .getByRole("button", { name: "Закрыть тренировку", exact: true })
    .click();
});
