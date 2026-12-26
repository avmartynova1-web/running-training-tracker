import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../server/database.js";
import type {
  ExportData,
  Workout,
  WorkoutInput,
  WorkoutResult,
} from "../shared/model.js";
import { calculateStats } from "../shared/stats.js";
import {
  checkExport,
  validatePlan,
  validateWorkout,
} from "../shared/validation.js";

const timestamp = "2026-10-05T12:00:00.000Z";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "running-unplanned-model-"));
  let store: Store | undefined;
  t.after(() => {
    store?.close();
    const target = resolve(directory);
    assert.equal(dirname(target), resolve(tmpdir()));
    assert.ok(basename(target).startsWith("running-unplanned-model-"));
    rmSync(target, { recursive: true, force: true });
  });
  return {
    directory,
    open() {
      store?.close();
      store = new Store(directory);
      return store;
    },
  };
}

function addUser(db: DatabaseSync, id = "test-user") {
  db.prepare(
    "INSERT INTO users(id,username,username_key,created_at) VALUES (?,?,?,?)",
  ).run(id, id, id, timestamp);
  return id;
}

function actual(
  distance: number,
  duration: number,
  complete = true,
): WorkoutResult {
  return {
    id: "test-result",
    updated_at: timestamp,
    distance_km: distance,
    duration_sec: duration,
    fully_completed: complete,
    source: "garmin",
  };
}

function workout(id: string, changes: Partial<Workout> = {}): Workout {
  return {
    id,
    user_id: "test-user",
    plan_id: null,
    date: "2026-10-05",
    type: "easy",
    title: id,
    status: "planned",
    created_at: timestamp,
    updated_at: timestamp,
    result: null,
    attachments: [],
    history: [],
    ...changes,
  };
}

test("Migrations preserve version-3 workouts, results and previously checked Garmin activities", (t) => {
  const f = fixture(t);
  const legacy = new DatabaseSync(join(f.directory, "database.sqlite"));
  legacy.exec(
    "PRAGMA foreign_keys=ON; CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  for (const [index, filename] of [
    "001_initial.sql",
    "002_password_auth.sql",
    "003_garmin_sync.sql",
  ].entries()) {
    legacy.exec(
      readFileSync(
        new URL(`../migrations/${filename}`, import.meta.url),
        "utf8",
      ),
    );
    legacy
      .prepare("INSERT INTO schema_migrations(version,applied_at) VALUES (?,?)")
      .run(index + 1, timestamp);
  }
  const user = addUser(legacy);
  const planned = {
    date: "2026-10-05",
    type: "easy",
    title: "Existing planned run",
    distance_km: 5,
  };
  const result = {
    fully_completed: true,
    distance_km: 4.2,
    duration_sec: 1500,
    comment: "Keep the existing result",
  };
  legacy
    .prepare(
      "INSERT INTO workouts(id,user_id,date,status,planned_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
    )
    .run(
      "old-workout",
      user,
      planned.date,
      "completed",
      JSON.stringify(planned),
      timestamp,
      timestamp,
    );
  legacy
    .prepare(
      "INSERT INTO workout_results(id,workout_id,result_json,updated_at) VALUES (?,?,?,?)",
    )
    .run("old-result", "old-workout", JSON.stringify(result), timestamp);
  legacy
    .prepare(
      "INSERT INTO garmin_activities(user_id,id,name,started_at,local_date,sport,result_json,matched_workout_id,fit_checked_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    )
    .run(
      user,
      "123",
      "Existing activity",
      timestamp,
      planned.date,
      "running",
      JSON.stringify(result),
      "old-workout",
      timestamp,
      timestamp,
      timestamp,
    );
  legacy.close();

  const store = f.open();
  const migrated = store.workout(user, "old-workout")!;
  assert.equal(migrated.is_unplanned, false);
  assert.equal(migrated.status, "completed");
  assert.equal(migrated.title, planned.title);
  assert.deepEqual(migrated.result, {
    ...result,
    id: "old-result",
    updated_at: timestamp,
  });
  assert.equal(
    store.db
      .prepare("SELECT planned_json FROM workouts WHERE id=?")
      .get("old-workout")!.planned_json,
    JSON.stringify(planned),
  );
  assert.deepEqual(
    store.db
      .prepare("SELECT version FROM schema_migrations ORDER BY version")
      .all()
      .map((row) => row.version),
    [1, 2, 3, 4, 5],
  );
  assert.deepEqual(
    {
      ...store.db
        .prepare(
          "SELECT matched_workout_id,fit_checked_at,fit_details_version,details_json FROM garmin_activities WHERE user_id=? AND id=?",
        )
        .get(user, "123"),
    },
    {
      matched_workout_id: "old-workout",
      fit_checked_at: timestamp,
      fit_details_version: 0,
      details_json: null,
    },
  );
  assert.equal(
    f.open().workout(user, "old-workout")!.is_unplanned,
    false,
    "migration remains idempotent after reopening",
  );
});

test("Unplanned metadata persists across updates and reopen; planned callers keep false defaults", (t) => {
  const f = fixture(t);
  let store = f.open();
  const user = addUser(store.db);
  const input: WorkoutInput = {
    date: "2026-10-05",
    type: "easy",
    title: "Recorded run",
    status: "completed",
  };
  const unplanned = store.createWorkout(user, input, null, true);
  const planned = store.createWorkout(user, {
    ...input,
    title: "Manually planned",
    status: "planned",
  });
  store.db
    .prepare(
      "INSERT INTO workout_results(id,workout_id,result_json,updated_at) VALUES (?,?,?,?)",
    )
    .run(
      "recorded-result",
      unplanned,
      JSON.stringify({
        fully_completed: true,
        source: "garmin",
        distance_km: 5,
        duration_sec: 1800,
      }),
      timestamp,
    );
  store.updateWorkout(
    user,
    unplanned,
    { ...input, title: "Updated title" },
    "completed",
  );
  assert.equal(store.workout(user, unplanned)!.is_unplanned, true);
  assert.equal(store.workout(user, planned)!.is_unplanned, false);
  assert.throws(() =>
    store.db
      .prepare("UPDATE workouts SET is_unplanned=2 WHERE id=?")
      .run(unplanned),
  );
  assert.throws(() =>
    store.db
      .prepare("UPDATE workouts SET is_unplanned=NULL WHERE id=?")
      .run(unplanned),
  );
  store = f.open();
  assert.equal(store.workout(user, unplanned)!.is_unplanned, true);
  assert.equal(store.workout(user, unplanned)!.title, "Updated title");
  assert.equal(store.workout(user, unplanned)!.result!.distance_km, 5);
  assert.equal(
    store.workouts(user).find((item) => item.id === planned)!.is_unplanned,
    false,
  );
});

test("Mixed plan and unplanned runs retain all actual volume without inflating plan progress", () => {
  const items = [
    workout("planned-complete", {
      distance_km: 10,
      status: "completed",
      result: { ...actual(8, 2400), avg_hr: 140, rpe: 3 },
    }),
    workout("planned-partial", {
      is_unplanned: false,
      distance_km: 6,
      status: "partially_completed",
      result: { ...actual(3, 1200, false), avg_hr: 150, rpe: 5 },
    }),
    workout("planned-skipped", { distance_km: 4, status: "skipped" }),
    workout("planned-rescheduled", { distance_km: 5, status: "rescheduled" }),
    workout("unplanned-complete", {
      is_unplanned: true,
      distance_km: 99,
      status: "completed",
      result: { ...actual(5, 1800), avg_hr: 130, rpe: 4 },
    }),
    workout("unplanned-partial", {
      is_unplanned: true,
      date: "2026-10-12",
      distance_km: 88,
      status: "partially_completed",
      result: { ...actual(2, 600, false), avg_hr: 160, rpe: 6 },
    }),
  ];
  const stats = calculateStats(items);
  assert.equal(stats.total, 6);
  assert.equal(stats.planned_total, 4);
  assert.equal(stats.planned_completed, 1);
  assert.equal(stats.unplanned, 2);
  assert.equal(stats.completed, 2);
  assert.equal(stats.partial, 2);
  assert.equal(stats.skipped, 1);
  assert.equal(stats.planned, 1);
  assert.equal(stats.completion_percent, 25);
  assert.equal(stats.planned_distance_km, 25);
  assert.equal(stats.distance_km, 18);
  assert.equal(stats.duration_sec, 6000);
  assert.equal(stats.average_pace_sec, 6000 / 18);
  assert.equal(stats.average_hr, 145);
  assert.equal(stats.average_rpe, 4.5);
  assert.deepEqual(
    stats.weeks.map((week) => [
      week.week,
      week.planned_km,
      week.actual_km,
      week.workouts,
    ]),
    [
      ["2026-10-05", 25, 16, 3],
      ["2026-10-12", 0, 2, 1],
    ],
  );
});

test("An unplanned-only period has actual volume and zero plan progress, including the empty period", () => {
  const stats = calculateStats([
    workout("standalone", {
      is_unplanned: true,
      status: "completed",
      distance_km: 99,
      result: actual(5, 1800),
    }),
    workout("standalone-partial", {
      is_unplanned: true,
      status: "partially_completed",
      result: actual(2, 600, false),
    }),
  ]);
  assert.equal(stats.planned_total, 0);
  assert.equal(stats.planned_completed, 0);
  assert.equal(stats.unplanned, 2);
  assert.equal(stats.completion_percent, 0);
  assert.equal(stats.planned_distance_km, 0);
  assert.equal(stats.distance_km, 7);
  assert.equal(stats.duration_sec, 2400);
  assert.equal(stats.completed, 1);
  assert.equal(stats.partial, 1);
  assert.equal(stats.weeks[0].planned_km, 0);
  assert.equal(stats.weeks[0].workouts, 2);
  const empty = calculateStats([]);
  assert.deepEqual(
    [
      empty.total,
      empty.planned_total,
      empty.planned_completed,
      empty.unplanned,
      empty.completion_percent,
    ],
    [0, 0, 0, 0, 0],
  );
});

test("Export schema accepts optional unplanned metadata but planned inputs cannot set it", () => {
  const planned: WorkoutInput = {
    date: "2026-10-05",
    type: "easy",
    title: "Recorded run",
    status: "completed",
  };
  const data: ExportData = {
    schema_version: "1.0",
    exported_at: timestamp,
    athlete: "Synthetic runner",
    period: { from: planned.date, to: planned.date },
    plans: [],
    workouts: [
      {
        id: "unplanned",
        plan_id: null,
        is_unplanned: true,
        status: "completed",
        planned,
        actual: actual(5, 1800),
        attachments: [],
        history: [],
      },
    ],
  };
  assert.equal(checkExport(data), true);
  const oldExport = structuredClone(data);
  delete oldExport.workouts[0].is_unplanned;
  assert.equal(checkExport(oldExport), true, "previous exports remain valid");
  assert.equal(
    checkExport({
      ...data,
      workouts: [{ ...data.workouts[0], is_unplanned: "true" }],
    }),
    false,
  );
  assert.equal(
    checkExport({
      ...data,
      workouts: [
        { ...data.workouts[0], planned: { ...planned, is_unplanned: true } },
      ],
    }),
    false,
  );
  assert.throws(() => validateWorkout({ ...planned, is_unplanned: true }));
  assert.throws(() =>
    validatePlan({
      plan_name: "Plan",
      workouts: [{ ...planned, is_unplanned: true }],
    }),
  );
});
