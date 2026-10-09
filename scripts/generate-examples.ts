import { mkdirSync, writeFileSync } from "node:fs";
import type {
  TrainingPlanInput,
  ExportData,
  WorkoutInput,
} from "../shared/model.js";
import { validatePlan, checkExport } from "../shared/validation.js";
const workouts: WorkoutInput[] = [];
for (let week = 0; week < 4; week++) {
  const day = (offset: number) =>
    new Date(Date.UTC(2026, 9, 6 + week * 7 + offset))
      .toISOString()
      .slice(0, 10);
  workouts.push({
    date: day(0),
    type: "easy",
    title: "Лёгкий бег",
    distance_km: 4 + week * 0.5,
    duration_min: 40 + week * 5,
    heart_rate_zone: 2,
    description: "Спокойный разговорный темп",
    goal: "Аэробная выносливость",
  });
  workouts.push({
    date: day(2),
    type: "intervals",
    title: `Интервалы ${week === 3 ? 4 : 6} × 400 м`,
    warmup_min: 10,
    intervals: {
      repetitions: week === 3 ? 4 : 6,
      distance_m: 400,
      target_pace: "6:30-6:45",
      recovery_min: 2,
    },
    cooldown_min: 10,
    goal: "Работа над скоростью",
    notes: "План-пример для формата JSON. Адаптируйте нагрузку под себя.",
  });
  workouts.push({
    date: day(5),
    type: "long_run",
    title: "Длительный бег",
    distance_km: week === 3 ? 5 : 6 + week,
    duration_min: week === 3 ? 50 : 60 + week * 10,
    heart_rate_zone: 2,
  });
}
const plan: TrainingPlanInput = {
  plan_name: "5K Speed Block — пример на 4 недели",
  athlete: "Anna",
  workouts,
};
validatePlan(plan);
const example: ExportData = {
  schema_version: "1.0",
  exported_at: "2026-10-31T12:00:00.000Z",
  athlete: "Anna",
  period: { from: "2026-10-01", to: "2026-10-31" },
  plans: [{ id: "plan-example", plan_name: plan.plan_name }],
  workouts: [
    {
      id: "workout-example",
      plan_id: "plan-example",
      status: "completed",
      planned: { ...workouts[0], date: "2026-10-07" },
      actual: {
        id: "result-example",
        distance_km: 4.12,
        duration_sec: 2385,
        average_pace: "9:39",
        avg_hr: 146,
        max_hr: 162,
        cadence: 162,
        calories: 290,
        rpe: 3,
        fully_completed: true,
        comment: "Легко, без усталости. Перенесла из-за дождя.",
        source: "manual",
        updated_at: "2026-10-07T08:40:00.000Z",
      },
      attachments: [],
      history: [
        {
          id: "history-example",
          kind: "rescheduled",
          from_date: "2026-10-06",
          to_date: "2026-10-07",
          reason: "Дождь",
          created_at: "2026-10-06T16:00:00.000Z",
        },
      ],
    },
  ],
};
if (!checkExport(example)) throw new Error(JSON.stringify(checkExport.errors));
mkdirSync("public/examples", { recursive: true });
writeFileSync(
  "public/examples/training-plan.json",
  JSON.stringify(plan, null, 2) + "\n",
);
writeFileSync(
  "public/examples/training-export.json",
  JSON.stringify(example, null, 2) + "\n",
);
