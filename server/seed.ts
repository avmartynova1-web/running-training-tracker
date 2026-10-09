import { randomUUID } from "node:crypto";
import { Store } from "./database.js";
import type { ResultInput, TrainingPlanInput } from "../shared/model.js";
import { validatePlan, validateResult } from "../shared/validation.js";
import { hashPassword } from "./auth.js";

const plan: TrainingPlanInput = {
  plan_name: "October • возвращаем ритм",
  athlete: "runner-demo",
  workouts: [
    {
      date: "2026-10-01",
      type: "easy",
      title: "Лёгкий бег",
      distance_km: 5,
      duration_min: 40,
      heart_rate_zone: 2,
      goal: "Спокойный разговорный темп",
    },
    {
      date: "2026-10-03",
      type: "long_run",
      title: "Длинная по парку",
      distance_km: 8,
      duration_min: 65,
      heart_rate_zone: 2,
    },
    {
      date: "2026-10-04",
      type: "recovery",
      title: "Восстановительный бег",
      distance_km: 3,
      duration_min: 25,
      heart_rate_zone: 1,
    },
    {
      date: "2026-10-06",
      type: "easy",
      title: "Лёгкий бег",
      distance_km: 4,
      duration_min: 35,
      heart_rate_zone: 2,
      description: "Бежим легко, сохраняем комфортное дыхание.",
    },
    {
      date: "2026-10-08",
      type: "intervals",
      title: "Интервалы 6 × 400",
      distance_km: 5,
      warmup_min: 10,
      cooldown_min: 10,
      intervals: {
        repetitions: 6,
        distance_m: 400,
        target_pace: "6:30-6:45",
        recovery_min: 2,
      },
      goal: "Работа над скоростью",
    },
    {
      date: "2026-10-10",
      type: "long_run",
      title: "Длинная по парку",
      distance_km: 8,
      duration_min: 65,
      heart_rate_zone: 2,
    },
    {
      date: "2026-10-13",
      type: "easy",
      title: "Лёгкий бег",
      distance_km: 5,
      duration_min: 40,
      heart_rate_zone: 2,
    },
    {
      date: "2026-10-15",
      type: "tempo",
      title: "Темповый блок",
      distance_km: 5,
      warmup_min: 10,
      duration_min: 35,
      cooldown_min: 10,
      target_pace: "7:00-7:15",
    },
    {
      date: "2026-10-17",
      type: "long_run",
      title: "Длинная — 9 км",
      distance_km: 9,
      duration_min: 72,
      heart_rate_zone: 2,
    },
    {
      date: "2026-10-20",
      type: "easy",
      title: "Лёгкий бег",
      distance_km: 5,
      duration_min: 40,
      heart_rate_zone: 2,
    },
    {
      date: "2026-10-22",
      type: "intervals",
      title: "Интервалы 5 × 600",
      distance_km: 6,
      warmup_min: 10,
      cooldown_min: 10,
      intervals: {
        repetitions: 5,
        distance_m: 600,
        target_pace: "6:30-6:45",
        recovery_min: 2,
      },
    },
    {
      date: "2026-10-24",
      type: "long_run",
      title: "Длинная — 10 км",
      distance_km: 10,
      duration_min: 80,
      heart_rate_zone: 2,
    },
    {
      date: "2026-10-27",
      type: "recovery",
      title: "Спокойные 4 км",
      distance_km: 4,
      duration_min: 34,
      heart_rate_zone: 1,
    },
    {
      date: "2026-10-29",
      type: "easy",
      title: "Лёгкий бег + ускорения",
      distance_km: 5,
      duration_min: 40,
      notes: "В конце 4 коротких расслабленных ускорения.",
    },
    {
      date: "2026-10-31",
      type: "test",
      title: "Контрольные 5 км",
      distance_km: 5,
      warmup_min: 10,
      cooldown_min: 10,
      goal: "Оценить прогресс, без максимального усилия",
    },
  ],
};

export async function seedDemo(dataDir = process.env.DATA_DIR ?? "./data"): Promise<{
  created: boolean;
  username: string;
}> {
  if (process.env.NODE_ENV === "production") throw new Error("Demo seed is disabled in production.");
  const store = new Store(dataDir);
  try {
    const username = "runner-demo";
    const existing = store.db
      .prepare("SELECT id FROM users WHERE username_key=?")
      .get(username) as { id: string } | undefined;
    if (existing) return { created: false, username };
    const userId = randomUUID();
    const planId = randomUUID();
    const now = new Date().toISOString();
    const valid = validatePlan(plan);
    const passwordHash = await hashPassword("runner-demo-2026");
    store.transaction(() => {
      store.db
        .prepare(
          "INSERT INTO users(id,username,username_key,password_hash,created_at) VALUES (?,?,?,?,?)",
        )
        .run(userId, username, username, passwordHash, now);
      store.db
        .prepare(
          "INSERT INTO training_plans(id,user_id,plan_name,athlete,created_at) VALUES (?,?,?,?,?)",
        )
        .run(planId, userId, valid.plan_name, username, now);
      const ids = valid.workouts.map((input) => {
        const id = store.createWorkout(userId, input, planId);
        store.history(id, "imported", null, input.date, valid.plan_name);
        return id;
      });
      const results: ResultInput[] = [
        {
          distance_km: 5.12,
          duration_sec: 2455,
          avg_hr: 144,
          max_hr: 160,
          cadence: 166,
          rpe: 3,
          fully_completed: true,
          comment: "Спокойная тренировка, хорошее самочувствие.",
          source: "manual",
        },
        {
          distance_km: 7.5,
          duration_sec: 3675,
          avg_hr: 147,
          max_hr: 162,
          cadence: 165,
          rpe: 5,
          fully_completed: false,
          comment: "Сократила маршрут из-за дождя.",
          source: "manual",
        },
      ];
      results.forEach((result, index) => {
        store.db
          .prepare(
            "INSERT INTO workout_results(id,workout_id,result_json,updated_at) VALUES (?,?,?,?)",
          )
          .run(
            randomUUID(),
            ids[index],
            JSON.stringify(validateResult(result)),
            now,
          );
        store.db
          .prepare("UPDATE workouts SET status=? WHERE id=?")
          .run(
            result.fully_completed ? "completed" : "partially_completed",
            ids[index],
          );
        store.history(ids[index], "result_added");
      });
    });
    return { created: true, username };
  } finally {
    store.close();
  }
}

// Importing the function from tests does not seed a database as a side effect.
if (process.argv[1]?.replace(/\\/g, "/").match(/\/server\/seed\.(?:ts|js)$/)) {
  const result = await seedDemo();
  console.log(
    result.created
      ? `Демо создано только для разработки. Логин: ${result.username}; пароль: runner-demo-2026. Не используйте демо в публичном сервисе.`
      : `Пользователь ${result.username} уже существует; данные сохранены без изменений.`,
  );
}
