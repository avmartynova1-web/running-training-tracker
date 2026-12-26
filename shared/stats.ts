import type { Workout, Stats } from "./model.js";
export function monday(date: string): string {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
export function calculateStats(workouts: Workout[]): Stats {
  const plannedWorkouts = workouts.filter((workout) => !workout.is_unplanned);
  const plannedCompleted = plannedWorkouts.filter(
    (workout) => workout.status === "completed",
  ).length;
  const withResults = workouts.filter((w) => w.result);
  const distance = withResults.reduce(
    (s, w) => s + (w.result?.distance_km || 0),
    0,
  );
  const duration = withResults.reduce(
    (s, w) => s + (w.result?.duration_sec || 0),
    0,
  );
  const pacePairs = withResults.filter(
    (w) =>
      (w.result?.distance_km || 0) > 0 && (w.result?.duration_sec || 0) > 0,
  );
  const paceDistance = pacePairs.reduce(
    (s, w) => s + w.result!.distance_km!,
    0,
  );
  const avg = (arr: number[]) =>
    arr.length ? arr.reduce((s, n) => s + n, 0) / arr.length : null;
  const recordedPaces = (items: Workout[]) =>
    items.flatMap((w) => {
      const value = w.result?.average_pace;
      if (!value) return [];
      const [min, sec] = value.split(":").map(Number);
      return [min * 60 + sec];
    });
  const completed = workouts.filter((w) => w.status === "completed").length;
  const weeks = [...new Set(workouts.map((w) => monday(w.date)))]
    .sort()
    .map((week) => {
      const items = workouts.filter((w) => monday(w.date) === week);
      const results = items.filter((w) => w.result);
      const pairs = results.filter(
        (w) =>
          (w.result?.distance_km || 0) > 0 && (w.result?.duration_sec || 0) > 0,
      );
      const km = pairs.reduce((s, w) => s + w.result!.distance_km!, 0);
      return {
        week,
        planned_km: items.reduce(
          (s, w) => s + (w.is_unplanned ? 0 : w.distance_km || 0),
          0,
        ),
        actual_km: results.reduce(
          (s, w) => s + (w.result?.distance_km || 0),
          0,
        ),
        workouts: results.length,
        average_pace_sec: km
          ? pairs.reduce((s, w) => s + w.result!.duration_sec!, 0) / km
          : avg(recordedPaces(results)),
        average_hr: avg(
          results.flatMap((w) => (w.result?.avg_hr ? [w.result.avg_hr] : [])),
        ),
      };
    });
  return {
    total: workouts.length,
    planned_total: plannedWorkouts.length,
    planned_completed: plannedCompleted,
    unplanned: workouts.length - plannedWorkouts.length,
    completed,
    partial: workouts.filter((w) => w.status === "partially_completed").length,
    skipped: workouts.filter((w) => w.status === "skipped").length,
    planned: workouts.filter(
      (w) => w.status === "planned" || w.status === "rescheduled",
    ).length,
    distance_km: distance,
    duration_sec: duration,
    average_pace_sec: paceDistance
      ? pacePairs.reduce((s, w) => s + w.result!.duration_sec!, 0) /
        paceDistance
      : avg(recordedPaces(withResults)),
    average_hr: avg(
      withResults.flatMap((w) => (w.result?.avg_hr ? [w.result.avg_hr] : [])),
    ),
    average_rpe: avg(
      withResults.flatMap((w) => (w.result?.rpe ? [w.result.rpe] : [])),
    ),
    completion_percent: plannedWorkouts.length
      ? (100 * plannedCompleted) / plannedWorkouts.length
      : 0,
    planned_distance_km: plannedWorkouts.reduce(
      (s, w) => s + (w.distance_km || 0),
      0,
    ),
    weeks,
  };
}
