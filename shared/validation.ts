import { Ajv } from "ajv";
import type {
  TrainingPlanInput,
  WorkoutInput,
  ResultInput,
  GarminActivityDetails,
} from "./model.js";
import {
  planSchema,
  workoutSchema,
  resultSchema,
  exportSchema,
  garminDetailsSchema,
} from "./schemas.js";
export function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1000-01-01") return false;
  const d = new Date(value + "T12:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
const ajv = new Ajv({ allErrors: true, strict: true });
ajv.addFormat("date", { type: "string", validate: isDate });
ajv.addFormat("date-time", {
  type: "string",
  validate: (v: string) =>
    /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v)),
});
const checkPlan = ajv.compile(planSchema),
  checkWorkout = ajv.compile(workoutSchema),
  checkResult = ajv.compile(resultSchema);
const checkGarminDetails = ajv.compile(garminDetailsSchema);
export const checkExport = ajv.compile(exportSchema);
function assert(check: typeof checkPlan, data: unknown): void {
  if (!check(data))
    throw new Error(
      (check.errors || [])
        .slice(0, 8)
        .map(
          (e) =>
            `${e.instancePath || "/"}: ${e.message}${e.keyword === "additionalProperties" ? ` (${e.params.additionalProperty})` : ""}`,
        )
        .join("; "),
    );
}
function semantic(workout: WorkoutInput): void {
  if (!workout.title.trim())
    throw new Error("Название тренировки не может быть пустым.");
  if (
    workout.target_hr_min &&
    workout.target_hr_max &&
    workout.target_hr_min > workout.target_hr_max
  )
    throw new Error("Минимальный пульс не может превышать максимальный.");
}
export function validateWorkout(data: unknown): WorkoutInput {
  assert(checkWorkout, data);
  const w = data as WorkoutInput;
  semantic(w);
  return w;
}
export function validatePlan(data: unknown): TrainingPlanInput {
  assert(checkPlan, data);
  const p = data as TrainingPlanInput;
  if (!p.plan_name.trim()) throw new Error("Введите название плана.");
  p.workouts.forEach(semantic);
  return p;
}
export function validateResult(data: unknown): ResultInput {
  assert(checkResult, data);
  const r = data as ResultInput;
  if (r.avg_hr && r.max_hr && r.avg_hr > r.max_hr)
    throw new Error("Средний пульс не может превышать максимальный.");
  return r;
}

export function validateGarminDetails(data: unknown): GarminActivityDetails {
  assert(checkGarminDetails, data);
  const details = data as GarminActivityDetails;
  if (details.recorded_samples < details.samples.length)
    throw new Error("Число исходных измерений меньше числа сохранённых точек.");
  for (let i = 1; i < details.samples.length; i++)
    if (details.samples[i].elapsed_sec <= details.samples[i - 1].elapsed_sec)
      throw new Error("Измерения Garmin должны идти по возрастанию времени.");
  for (const lap of details.intervals)
    if (
      lap.start_offset_sec !== undefined &&
      lap.end_offset_sec !== undefined &&
      lap.end_offset_sec < lap.start_offset_sec
    )
      throw new Error("Конец интервала предшествует его началу.");
  return details;
}
