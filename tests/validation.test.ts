import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  validatePlan,
  validateWorkout,
  validateResult,
  checkExport,
} from "../shared/validation.js";
import { calculateStats } from "../shared/stats.js";
import type { Workout } from "../shared/model.js";
test("Published schemas and examples agree with runtime validators", () => {
  const p = validatePlan(
    JSON.parse(readFileSync("public/examples/training-plan.json", "utf8")),
  );
  assert.equal(p.workouts.length, 12);
  assert.equal(
    checkExport(
      JSON.parse(readFileSync("public/examples/training-export.json", "utf8")),
    ),
    true,
  );
  assert.equal(
    JSON.parse(readFileSync("public/schemas/training-plan.schema.json", "utf8"))
      .properties.workouts.maxItems,
    1000,
  );
});
test("Reject nonexistent dates, invalid intervals, pulse ranges and unexpected fields", () => {
  for (const date of ["2026-02-30", "2026-13-01", "2026-2-01"])
    assert.throws(() => validateWorkout({ date, type: "easy", title: "Run" }));
  assert.throws(() =>
    validatePlan({
      plan_name: "Test",
      workouts: [
        {
          date: "2026-10-05",
          type: "intervals",
          title: "Run",
          intervals: { repetitions: 0 },
        },
      ],
    }),
  );
  assert.throws(() =>
    validateWorkout({
      date: "2026-10-05",
      type: "easy",
      title: "Run",
      target_hr_min: 180,
      target_hr_max: 140,
    }),
  );
  assert.throws(() =>
    validateResult({ fully_completed: true, avg_hr: 170, max_hr: 160 }),
  );
  assert.throws(() => validateResult({ fully_completed: true, rpe: 11 }));
  assert.throws(() =>
    validateResult({ fully_completed: true, user_id: "other" }),
  );
});
test("Pace is distance weighted and ignores unpaired time or distance", () => {
  const base = {
    date: "2026-10-05",
    type: "easy",
    title: "Run",
    status: "completed",
    attachments: [],
    history: [],
  } as unknown as Workout;
  const workouts = [
    {
      ...base,
      result: { distance_km: 5, duration_sec: 1800, fully_completed: true },
    },
    {
      ...base,
      result: { distance_km: 10, duration_sec: 4200, fully_completed: true },
    },
    { ...base, result: { duration_sec: 300, fully_completed: true } },
  ] as Workout[];
  const stats = calculateStats(workouts);
  assert.equal(stats.average_pace_sec, 400);
  assert.equal(stats.distance_km, 15);
  assert.equal(stats.duration_sec, 6300);
  assert.equal(stats.weeks[0].week, "2026-10-05");
  const paceOnly = calculateStats([
    {
      ...base,
      result: { average_pace: "6:20", fully_completed: true },
    } as Workout,
  ]);
  assert.equal(paceOnly.average_pace_sec, 380);
  assert.equal(paceOnly.weeks[0].average_pace_sec, 380);
});
