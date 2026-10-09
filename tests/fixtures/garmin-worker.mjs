import { createInterface } from "node:readline";
const scenario = process.argv[2] || "success";
const emit = (event) => process.stdout.write(JSON.stringify(event) + "\n");
const reader = createInterface({ input: process.stdin });
for await (const line of reader) {
  const input = JSON.parse(line);
  if (input.command === "connect") {
    if (scenario === "slow") continue;
    if (scenario === "malformed") {
      process.stdout.write("private-data-bad-json\n");
      continue;
    }
    if (scenario === "null") {
      process.stdout.write("null\n");
      continue;
    }
    if (scenario === "large") {
      process.stdout.write("private-data".repeat(20000));
      continue;
    }
    if (scenario === "error") {
      emit({
        event: "error",
        code: "authentication",
        message: "fixture-private-password",
        token: "fixture-secret-token",
      });
      continue;
    }
    if (scenario === "rate_limited") {
      emit({
        event: "error",
        code: "rate_limited",
        message: "fixture-private-password",
      });
      continue;
    }
    if (scenario === "mfa" || scenario === "mfa_stalled") {
      emit({ event: "mfa_required", code: "must-never-leave-worker" });
      continue;
    }
    emit({ event: "connected" });
  } else if (input.command === "mfa") {
    if (scenario === "mfa_stalled") continue;
    emit({ event: "connected" });
  } else if (input.command === "activities") {
    emit({
      event: "activities",
      token: "must-never-leave-worker",
      activities: [
        {
          activity_id: "fake-123",
          title: "Тестовая пробежка",
          date: "2026-10-05",
          started_at: "2026-10-05T06:00:00Z",
          sport: "running",
          result: {
            source: "garmin",
            distance_km: 5,
            duration_sec: 1800,
            average_pace: "6:00",
            avg_hr: 140,
            fully_completed: true,
            latitude: 55.7,
            private: "must-never-leave-worker",
          },
          warnings: [],
          latitude: 55.7,
          raw: { secrets: "must-never-leave-worker" },
        },
      ],
    });
  } else if (input.command === "disconnect") break;
}
