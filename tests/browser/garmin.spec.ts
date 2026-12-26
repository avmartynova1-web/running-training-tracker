import { test, expect, type Page } from "@playwright/test";
import type { GarminOverview } from "../../shared/garmin";
import type { Workout } from "../../shared/model";
import { calculateStats } from "../../shared/stats";

const fakeKey = "synthetic-ui-key-no-real-person";
function overview(connected = false): GarminOverview {
  return {
    connection: {
      connected,
      syncing: false,
      state: connected ? "connected" : "disconnected",
      last_attempt_at: null,
      last_sync_at: connected ? "2026-10-10T09:00:00Z" : null,
      next_sync_at: null,
      error: null,
      imported: connected ? 1 : 0,
      matched: connected ? 1 : 0,
      pending_count: 0,
    },
    activities: [],
    wellness: connected
      ? [
          {
            date: "2026-10-10",
            steps: 8123,
            sleep_seconds: 27000,
            sleep_score: 82,
          },
        ]
      : [],
  };
}
function workout(id = "planned-run"): Workout {
  return {
    id,
    user_id: "synthetic-user",
    plan_id: null,
    date: "2026-10-10",
    type: "intervals",
    title: "Интервальный план",
    distance_km: 5,
    status: "planned",
    created_at: "2026-10-01T10:00:00Z",
    updated_at: "2026-10-01T10:00:00Z",
    result: null,
    attachments: [],
    history: [],
  };
}
const importedResult = {
  id: "synthetic-result",
  updated_at: "2026-10-10T09:00:00Z",
  fully_completed: true,
  distance_km: 5.2,
  duration_sec: 1560,
  average_pace: "5:00",
  avg_hr: 145,
  max_hr: 169,
  source: "garmin" as const,
  garmin_activity_id: "90001",
  garmin_started_at: "2026-10-10T06:00:00Z",
  intervals: [
    { index: 1, kind: "warmup" as const, distance_m: 1000, duration_sec: 360 },
    {
      index: 2,
      kind: "work" as const,
      distance_m: 400,
      duration_sec: 120,
      average_pace: "5:00",
    },
    { index: 3, kind: "recovery" as const, distance_m: 200, duration_sec: 90 },
  ],
};
async function register(page: Page) {
  await page.clock.install({ time: new Date("2026-10-10T09:00:00Z") });
  await page.goto("/");
  await page.getByRole("tab", { name: "Регистрация", exact: true }).click();
  await page.getByLabel("Введите имя / логин").fill(`garmin-ui-${Date.now()}`);
  await page
    .getByLabel("Пароль", { exact: true })
    .fill("browser-garmin-fixture-password");
  await page
    .getByLabel("Повторите пароль", { exact: true })
    .fill("browser-garmin-fixture-password");
  await page.getByLabel("Код приглашения").fill("browser-club-invite-2026");
  await page
    .getByRole("button", { name: "Создать аккаунт", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Каждый бег имеет значение." }),
  ).toBeVisible();
}
async function navigate(page: Page, name: string) {
  await page
    .getByRole("button", { name, exact: true })
    .filter({ visible: true })
    .first()
    .click();
}

for (const scenario of [
  { width: 1440, lostResponse: false },
  { width: 390, lostResponse: true },
]) {
  test(`A Garmin run is saved without a plan at ${scenario.width}px${scenario.lostResponse ? "; a lost response still reconciles the saved workout" : ""}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: scenario.width, height: 900 });
    const state = overview(true);
    state.connection.matched = 0;
    state.connection.pending_count = 1;
    state.activities = [
      {
        id: "90001",
        name: "Пробежка вне плана",
        started_at: "2026-10-10T06:00:00Z",
        local_date: "2026-10-10",
        sport: "running",
        result: importedResult,
        matched_workout_id: null,
        match_reason: "На эту дату нет тренировки без результата.",
      },
    ];
    let runs: Workout[] = [],
      saves = 0;
    let finishSave!: () => void;
    const pendingResponse = new Promise<void>((resolve) => {
      finishSave = resolve;
    });
    await page.route("**/api/workouts**", (route) =>
      route.fulfill({ json: { workouts: runs } }),
    );
    await page.route("**/api/stats**", (route) =>
      route.fulfill({ json: calculateStats(runs) }),
    );
    await page.route("**/api/garmin**", async (route) => {
      const request = route.request(),
        path = new URL(request.url()).pathname;
      if (path.endsWith("/save-unplanned")) {
        expect(request.method()).toBe("POST");
        expect(request.postDataJSON()).toEqual({});
        saves++;
        runs = [
          {
            ...workout("unplanned-run"),
            title: "Пробежка вне плана",
            type: "other",
            distance_km: undefined,
            is_unplanned: true,
            status: "completed",
            result: importedResult,
          },
        ];
        state.activities[0].matched_workout_id = "unplanned-run";
        state.connection.pending_count = 0;
        state.connection.matched = 1;
        await pendingResponse;
        if (scenario.lostResponse) {
          await route.abort("failed");
          return;
        }
      }
      await route.fulfill({ json: state });
    });
    await register(page);
    await navigate(page, "Настройки");
    const action = page.getByRole("button", {
      name: "Сохранить без плана",
      exact: true,
    });
    await expect(action).toBeVisible();
    await expect(page.locator(".garmin-attach select")).toHaveCount(0);
    await action.click();
    await expect(action).toBeDisabled();
    finishSave();
    await expect(action).toHaveCount(0);
    expect(saves).toBe(1);
    if (!scenario.lostResponse)
      await expect(
        page.getByText(
          "Пробежка сохранена без плана и добавлена в календарь на дату активности.",
          { exact: true },
        ),
      ).toBeVisible();
    await navigate(page, "Календарь");
    const entry = page
      .locator(scenario.width < 600 ? ".agenda-workout" : ".calendar-workout")
      .filter({ hasText: "Пробежка вне плана" });
    await expect(entry).toBeVisible();
    await expect(entry).toContainText("Без плана");
    await expect(
      page
        .getByText("Нет плана", { exact: true })
        .filter({ visible: true })
        .first(),
    ).toBeVisible();
    await entry.click();
    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("tab", { name: "План", exact: true }),
    ).toHaveCount(0);
    await expect(
      dialog.getByRole("tab", { name: "Результат", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(dialog.locator(".garmin-result-details")).toBeVisible();
    await expect(
      dialog.getByLabel("Фактическая дистанция, км", { exact: true }),
    ).toHaveValue("5.2");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });
}

test("Garmin key is cleared, sync refreshes the plan result, real-lap view and wellness render without browser storage", async ({
  page,
}) => {
  let state = overview(),
    plan = workout(),
    syncs = 0;
  const outside: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== "http://127.0.0.1:3100")
      outside.push(request.url());
  });
  await page.route("**/api/workouts**", (route) =>
    route.fulfill({ json: { workouts: [plan] } }),
  );
  await page.route("**/api/garmin**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (path.endsWith("/connection") && request.method() === "PUT") {
      expect(request.postDataJSON()).toEqual({ api_key: fakeKey });
      state = overview(true);
      plan = { ...plan, status: "completed", result: importedResult };
    }
    if (path.endsWith("/sync")) syncs++;
    await route.fulfill({ json: state });
  });
  await register(page);
  await navigate(page, "Настройки");
  await page
    .getByLabel("Garmin Personal API Key", { exact: true })
    .fill(fakeKey);
  await page
    .getByRole("button", { name: "Подключить Garmin", exact: true })
    .click();
  await expect(page.getByText("Ключ сохранён.", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Обновить ключ", exact: true })
    .click();
  await expect(
    page.getByLabel("Garmin Personal API Key", { exact: true }),
  ).toHaveValue("");
  expect(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
  ).not.toContain(fakeKey);
  await navigate(page, "Календарь");
  await expect(page.locator(".garmin-wellness")).toContainText("7 ч 30 мин");
  await page
    .locator(".calendar-workout")
    .filter({ hasText: "Интервальный план" })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: "Результат", exact: true }).click();
  await expect(dialog.locator(".garmin-result-details")).toBeVisible();
  await dialog
    .getByText("Интервалы и круги Garmin · 3", { exact: true })
    .click();
  await expect(dialog.locator(".garmin-result-details")).toContainText(
    "0,4 км",
  );
  await expect(dialog.locator(".garmin-result-details")).toContainText("5:00");
  expect(syncs).toBe(0);
  expect(outside).toEqual([]);
});

test("Restoring a session syncs once; mobile manual association and confirmed disconnect preserve imported data", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let state = overview(true),
    plans = [workout("plan-a"), { ...workout("plan-b"), title: "Другой план" }],
    syncs = 0,
    attachments = 0,
    disconnects = 0;
  state.connection.matched = 0;
  state.connection.pending_count = 1;
  state.activities = [
    {
      id: "90001",
      name: "Спорная пробежка",
      started_at: "2026-10-10T06:00:00Z",
      local_date: "2026-10-10",
      sport: "running",
      result: importedResult,
      matched_workout_id: null,
      match_reason: "Несколько подходящих планов; выберите тренировку.",
    },
  ];
  await page.route("**/api/workouts**", (route) =>
    route.fulfill({ json: { workouts: plans } }),
  );
  await page.route("**/api/garmin**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (path.endsWith("/sync")) syncs++;
    if (path.endsWith("/attach")) {
      expect(request.postDataJSON()).toEqual({ workout_id: "plan-b" });
      attachments++;
      state.activities[0].matched_workout_id = "plan-b";
      state.connection.pending_count = 0;
      state.connection.matched = 1;
      plans = plans.map((plan) =>
        plan.id === "plan-b"
          ? { ...plan, status: "completed" as const, result: importedResult }
          : plan,
      );
    }
    if (path.endsWith("/connection") && request.method() === "DELETE") {
      disconnects++;
      state.connection = {
        ...state.connection,
        connected: false,
        state: "disconnected",
      };
    }
    await route.fulfill({ json: state });
  });
  await register(page);
  await expect.poll(() => syncs).toBe(1);
  await page.reload();
  await expect.poll(() => syncs).toBe(2);
  await navigate(page, "Настройки");
  await page.locator(".garmin-attach select").selectOption("plan-b");
  await page
    .getByRole("button", { name: "Привязать к тренировке", exact: true })
    .click();
  await expect(
    page.getByText("Активность записана в результат тренировки."),
  ).toBeVisible();
  expect(attachments).toBe(1);
  expect(syncs).toBe(2);
  await page
    .getByRole("button", { name: "Отключить Garmin", exact: true })
    .click();
  const confirm = page.getByRole("dialog", { name: "Отключить Garmin?" });
  await expect(confirm).toContainText("сохранятся");
  await confirm.getByRole("button", { name: "Оставить подключение" }).click();
  expect(disconnects).toBe(0);
  await page
    .getByRole("button", { name: "Отключить Garmin", exact: true })
    .click();
  await confirm.getByRole("button", { name: "Отключить", exact: true }).click();
  await expect(confirm).not.toBeVisible();
  expect(disconnects).toBe(1);
  await navigate(page, "Календарь");
  await expect(
    page.locator(".agenda-workout").filter({ hasText: "Другой план" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
