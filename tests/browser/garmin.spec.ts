import { test, expect, type Page } from "@playwright/test";
import type {
  GarminOverview,
  GarminActivityDetails,
} from "../../shared/garmin";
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

const detailsFixture: GarminActivityDetails = {
  version: 1,
  recorded_samples: 100,
  intervals: [
    {
      index: 1,
      kind: "work",
      start_offset_sec: 0,
      end_offset_sec: 20,
      duration_sec: 18,
      elapsed_sec: 20,
      distance_m: 70,
      avg_cadence: 180,
      max_cadence: 190,
      avg_power_w: 0,
      max_power_w: 0,
      ascent_m: 0,
      descent_m: 3,
      avg_altitude_m: -10,
      min_altitude_m: -12,
      max_altitude_m: -6,
    },
    {
      index: 2,
      kind: "recovery",
      start_offset_sec: 25,
      end_offset_sec: 35,
      duration_sec: 10,
      elapsed_sec: 10,
      distance_m: 25,
    },
  ],
  samples: [
    {
      elapsed_sec: 0,
      speed_mps: 10 / 3,
      heart_rate: 140,
      power_w: 0,
      cadence: 178,
      altitude_m: -12,
      distance_m: 0,
    },
    {
      elapsed_sec: 5,
      speed_mps: 3.5,
      power_w: 0,
      cadence: 180,
      altitude_m: -11,
    },
    {
      elapsed_sec: 10,
      speed_mps: 0,
      heart_rate: 145,
      power_w: 0,
      cadence: 182,
      altitude_m: -10,
    },
    {
      elapsed_sec: 15,
      speed_mps: 3.8,
      heart_rate: 150,
      power_w: 0,
      cadence: 185,
      altitude_m: -8,
    },
    {
      elapsed_sec: 20,
      speed_mps: 3.6,
      heart_rate: 151,
      power_w: 0,
      cadence: 182,
      altitude_m: -6,
    },
    { elapsed_sec: 25, speed_mps: 2.8, altitude_m: -3 },
    { elapsed_sec: 30, altitude_m: -2 },
    { elapsed_sec: 35, speed_mps: 2.5, altitude_m: -1 },
    { elapsed_sec: 80, speed_mps: 3.3, heart_rate: 160, altitude_m: 0 },
  ],
};

async function mockImportedRuns(page: Page, runs: Workout[]) {
  await page.route("**/api/workouts**", (route) =>
    route.fulfill({ json: { workouts: runs } }),
  );
  await page.route("**/api/garmin**", (route) =>
    route.fulfill({ json: overview(true) }),
  );
}
async function openImportedResult(page: Page, title: string) {
  const entry = page
    .locator(".calendar-workout, .agenda-workout")
    .filter({ hasText: title })
    .filter({ visible: true })
    .first();
  await entry.click();
  await page
    .getByRole("dialog")
    .getByRole("tab", { name: "Результат", exact: true })
    .click();
}

for (const width of [1440, 390]) {
  test(`Cached Garmin charts filter real recorded points by interval at ${width}px; missing series and gaps remain honest`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    const run = {
      ...workout(),
      status: "completed" as const,
      result: importedResult,
    };
    await mockImportedRuns(page, [run]);
    let detailReads = 0;
    await page.route("**/api/workouts/*/garmin-details", (route) => {
      detailReads++;
      return route.fulfill({ json: { details: detailsFixture } });
    });
    await register(page);
    await openImportedResult(page, run.title);
    expect(detailReads).toBe(0);
    await page
      .getByText("Графики и подробности Garmin", { exact: true })
      .click();
    const picker = page.getByLabel("Интервал Garmin", { exact: true });
    await expect(picker).toBeVisible();
    expect(detailReads).toBe(1);
    const pace = page.locator(".garmin-recorded-chart-pace");
    const heart = page.locator(".garmin-recorded-chart-heart");
    await expect(pace.locator("[data-series-segment]")).toHaveCount(2);
    await expect(heart.locator("[data-series-segment]")).toHaveCount(1);
    await expect(page.locator(".garmin-details-count")).toContainText(
      "9 из 100",
    );
    await picker.selectOption("0");
    const metrics = page.getByLabel("Показатели выбранного интервала");
    await expect(metrics).toContainText("0 / 0 Вт");
    await expect(metrics).toContainText("180 / 190 шаг/мин");
    await expect(metrics).toContainText("-12 / -6 м");
    const readout = page.getByLabel("Выбранная точка Garmin");
    await expect(readout).toContainText("0 Вт");
    await expect(readout).toContainText("-12 м");
    const cursor = page.getByLabel("Точка активности Garmin", { exact: true });
    await cursor.focus();
    await cursor.press("End");
    await expect(readout).toContainText("151 уд/мин");
    await picker.selectOption("1");
    await expect(heart).toContainText(
      "Нет записанных данных пульса в выбранном интервале.",
    );
    await expect(heart.locator("svg")).toHaveCount(0);
    await expect(metrics).toContainText("— / — Вт");
    await expect(pace.locator(".garmin-series-point")).toHaveCount(2);
    await cursor.focus();
    await cursor.press("ArrowRight");
    await expect(readout).toContainText("-2 м");
    await expect(readout.getByText("0 Вт", { exact: true })).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(detailReads).toBe(1);
  });
}

test("Garmin details retry reads the local cache; null details preserve the existing interval table", async ({
  page,
}) => {
  const run = {
    ...workout(),
    status: "completed" as const,
    result: importedResult,
  };
  await mockImportedRuns(page, [run]);
  let detailReads = 0;
  await page.route("**/api/workouts/*/garmin-details", (route) => {
    detailReads++;
    return detailReads === 1
      ? route.fulfill({ status: 503, json: { error: "fixture failure" } })
      : route.fulfill({ json: { details: null } });
  });
  await register(page);
  await openImportedResult(page, run.title);
  await page.getByText("Интервалы и круги Garmin · 3", { exact: true }).click();
  await page.getByText("Графики и подробности Garmin", { exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Не удалось загрузить сохранённые подробности",
  );
  await page
    .getByRole("button", {
      name: "Повторить загрузку подробностей",
      exact: true,
    })
    .click();
  await expect(
    page.getByText(
      "Подробные точки для этой активности не сохранены. Доступные интервалы остаются в таблице выше.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.locator(".garmin-interval-scroll")).toContainText("0,4 км");
  expect(detailReads).toBe(2);
});

test("Closing an in-flight Garmin detail view prevents its late response appearing in a different workout", async ({
  page,
}) => {
  const first = {
    ...workout("details-first"),
    title: "Первая пробежка",
    status: "completed" as const,
    result: importedResult,
  };
  const second = {
    ...workout("details-second"),
    title: "Вторая пробежка",
    status: "completed" as const,
    result: { ...importedResult, id: "second-result" },
  };
  await mockImportedRuns(page, [first, second]);
  let releaseFirst!: () => void;
  let firstStarted = false;
  let firstFinished = false;
  const pending = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  await page.route("**/api/workouts/*/garmin-details", async (route) => {
    if (new URL(route.request().url()).pathname.includes("details-first")) {
      firstStarted = true;
      await pending;
      try {
        await route.fulfill({ json: { details: detailsFixture } });
      } catch {
        /* The closed view aborts this request. */
      }
      firstFinished = true;
    } else
      await route.fulfill({
        json: {
          details: {
            version: 1,
            intervals: [],
            recorded_samples: 1,
            samples: [{ elapsed_sec: 0, altitude_m: 42, power_w: 10 }],
          },
        },
      });
  });
  await register(page);
  await openImportedResult(page, first.title);
  await page.getByText("Графики и подробности Garmin", { exact: true }).click();
  await expect.poll(() => firstStarted).toBe(true);
  await page
    .getByRole("button", { name: "Закрыть тренировку", exact: true })
    .click();
  await openImportedResult(page, second.title);
  await page.getByText("Графики и подробности Garmin", { exact: true }).click();
  await expect(page.getByLabel("Выбранная точка Garmin")).toContainText("42 м");
  releaseFirst();
  await expect.poll(() => firstFinished).toBe(true);
  await expect(page.locator(".garmin-details-count")).toContainText(
    "1 записанных точек",
  );
  await expect(page.getByLabel("Выбранная точка Garmin")).not.toContainText(
    "-12 м",
  );
});
