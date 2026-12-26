import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../server/database.js";
import { createGarminPersonalService } from "../server/garmin-sync.js";
import { GarminError } from "../server/garmin-personal.js";
import { Encoder, Profile, type Mesg } from "@garmin/fitsdk";
import { zipSync } from "fflate";

const baseNow = Date.parse("2026-10-10T12:00:00Z");
const activity = (id = 123, extra: Record<string, unknown> = {}) => ({
  activityId: id,
  activityName: "Fixture run",
  activityType: { typeKey: "running" },
  startTimeLocal: "2026-10-10 10:00:00",
  startTimeGMT: "2026-10-10 07:00:00",
  distance: 5000,
  duration: 1800,
  ...extra,
});
function fixture(t: test.TestContext, options: { fitBudgetMs?: number } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "garmin-sync-")),
    store = new Store(dataDir);
  const users = [randomUUID(), randomUUID()];
  for (const [index, id] of users.entries())
    store.db
      .prepare(
        "INSERT INTO users(id,username,username_key,created_at) VALUES (?,?,?,?)",
      )
      .run(id, `user${index}`, `user${index}`, new Date(baseNow).toISOString());
  let time = baseNow,
    rows: Record<string, unknown>[] = [activity()],
    failure = 0;
  const calls: string[] = [];
  let custom:
    | ((
        url: string,
        init: RequestInit,
      ) => Promise<Response | undefined> | Response | undefined)
    | undefined;
  const fetcher = (async (input, init = {}) => {
    const url = String(input);
    calls.push(url);
    const override = await custom?.(url, init);
    if (override !== undefined) return override;
    if (url.includes("personal-api-key/token")) {
      if (new Headers(init.headers).get("authorization")?.includes("invalid"))
        return new Response("PRIVATE_BAD_KEY", { status: 401 });
      const token = `header.${Buffer.from(JSON.stringify({ exp: time / 1000 + 86400 })).toString("base64url")}.signature`;
      return new Response(token);
    }
    if (failure)
      return new Response("PRIVATE_UPSTREAM", {
        status: failure,
        headers: { "retry-after": "600" },
      });
    if (url.includes("activitylist")) return Response.json(rows);
    if (url.includes("download-service"))
      return new Response("", { status: 404 });
    return Response.json([]);
  }) as typeof fetch;
  const make = () =>
    createGarminPersonalService({
      store,
      dataDir,
      fetch: fetcher,
      now: () => time,
      encryptionKey: new Uint8Array(32).fill(7),
      ...options,
    });
  let service = make();
  t.after(() => {
    service.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return {
    store,
    users,
    calls,
    get service() {
      return service;
    },
    advance(ms = 300001) {
      time += ms;
    },
    rows(value: Record<string, unknown>[]) {
      rows = value;
    },
    fail(status: number) {
      failure = status;
    },
    custom(fn: typeof custom) {
      custom = fn;
    },
    reopen() {
      service.close();
      service = make();
      return service;
    },
  };
}

test("Connect encrypts one owner's key, validates before replacement, caches bearer in memory and leaves another account isolated", async (t) => {
  const f = fixture(t),
    [alice, bob] = f.users;
  await f.service.connect(alice, "fixture-private-alice-key");
  const before = f.store.db
    .prepare(
      "SELECT encrypted_api_key,generation FROM garmin_connections WHERE user_id=?",
    )
    .get(alice);
  assert.ok(!JSON.stringify(before).includes("fixture-private-alice-key"));
  assert.equal(f.service.overview(bob).connection.connected, false);
  f.advance(30001);
  await assert.rejects(
    f.service.connect(alice, "invalid-private-replacement"),
    GarminError,
  );
  assert.deepEqual(
    f.store.db
      .prepare(
        "SELECT encrypted_api_key,generation FROM garmin_connections WHERE user_id=?",
      )
      .get(alice),
    before,
  );
  await f.service.sync(alice, { force: true });
  assert.equal(f.calls.filter((url) => url.includes("/token")).length, 2);
  assert.equal(f.service.overview(alice).activities.length, 1);
  assert.equal(f.service.overview(bob).activities.length, 0);
  assert.ok(
    !JSON.stringify(f.service.overview(alice)).includes("fixture-private"),
  );
});

test("Unique running match writes completed result/history once; overlap updates inbox without overwriting manual edits", async (t) => {
  const f = fixture(t),
    user = f.users[0],
    workoutId = f.store.createWorkout(user, {
      date: "2026-10-10",
      type: "easy",
      title: "Planned",
      distance_km: 5,
    });
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user, { force: true });
  let workout = f.store.workout(user, workoutId)!;
  assert.equal(workout.status, "completed");
  assert.equal(workout.result?.garmin_activity_id, "123");
  assert.equal(workout.result?.distance_km, 5);
  f.store.db
    .prepare("UPDATE workout_results SET result_json=? WHERE workout_id=?")
    .run(
      JSON.stringify({
        ...workout.result,
        distance_km: 5.4,
        comment: "edited",
        rpe: 4,
        id: undefined,
        updated_at: undefined,
      }),
      workoutId,
    );
  f.advance();
  f.rows([activity(123, { distance: 6000 })]);
  await f.service.sync(user);
  workout = f.store.workout(user, workoutId)!;
  assert.equal(workout.result?.distance_km, 5.4);
  assert.equal(workout.result?.comment, "edited");
  assert.equal(f.service.overview(user).activities[0].result.distance_km, 6);
  assert.equal(
    workout.history.filter((item) => item.kind === "garmin_result_added")
      .length,
    1,
  );
  assert.equal(f.service.overview(user).connection.imported, 1);
});

test("Ambiguity in either direction, skipped/manual-filled plans, distance mismatch and other sports never auto-attach", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  f.store.createWorkout(user, {
    date: "2026-10-10",
    type: "easy",
    title: "Only plan",
    distance_km: 5,
  });
  f.rows([activity(1), activity(2)]);
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user, { force: true });
  assert.equal(f.service.overview(user).connection.matched, 0);
  assert.ok(
    f.service
      .overview(user)
      .activities.every((item) => item.match_reason?.includes("несколько")),
  );
  const other = f.store.createWorkout(user, {
    date: "2026-10-11",
    type: "easy",
    title: "Second day",
    distance_km: 5,
  });
  f.store.createWorkout(user, {
    date: "2026-10-11",
    type: "easy",
    title: "Also second day",
    distance_km: 5,
  });
  f.store.createWorkout(user, {
    date: "2026-10-12",
    type: "easy",
    title: "Skipped",
    status: "skipped",
  });
  f.store.createWorkout(user, {
    date: "2026-10-13",
    type: "easy",
    title: "Distance mismatch",
    distance_km: 20,
  });
  f.advance();
  f.rows([
    activity(3, { startTimeLocal: "2026-10-11 10:00:00" }),
    activity(4, { startTimeLocal: "2026-10-12 10:00:00" }),
    activity(5, { startTimeLocal: "2026-10-13 10:00:00" }),
    activity(6, { activityType: { typeKey: "cycling" } }),
  ]);
  f.advance(4 * 86400000);
  await f.service.sync(user);
  assert.equal(f.service.overview(user).connection.matched, 0);
  assert.equal(f.store.workout(user, other)?.result, null);
});

test("Manual attach checks ownership, duplicate use and preexisting results and survives disconnect/reconnect", async (t) => {
  const f = fixture(t),
    [alice, bob] = f.users;
  await f.service.connect(alice, "fixture-personal-key");
  await f.service.sync(alice, { force: true });
  const a = f.store.createWorkout(alice, {
      date: "2026-10-09",
      type: "easy",
      title: "Chosen",
    }),
    b = f.store.createWorkout(bob, {
      date: "2026-10-09",
      type: "easy",
      title: "Private",
    });
  assert.throws(
    () => f.service.attach(bob, "123", b),
    (error) => error instanceof GarminError && error.httpStatus === 404,
  );
  assert.throws(
    () => f.service.attach(alice, "123", b),
    (error) => error instanceof GarminError && error.httpStatus === 404,
  );
  f.service.attach(alice, "123", a);
  const second = f.store.createWorkout(alice, {
    date: "2026-10-09",
    type: "easy",
    title: "Other",
  });
  assert.throws(
    () => f.service.attach(alice, "123", second),
    (error) => error instanceof GarminError && error.httpStatus === 409,
  );
  f.service.disconnect(alice);
  assert.equal(f.service.overview(alice).connection.connected, false);
  assert.ok(f.store.workout(alice, a)?.result);
  f.advance(30001);
  await f.service.connect(alice, "fixture-personal-key");
  await f.service.sync(alice, { force: true });
  assert.equal(f.service.overview(alice).connection.matched, 1);
});

test("Singleflight, five-minute automatic and thirty-second manual cooldown avoid duplicate network work", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  await f.service.connect(user, "fixture-personal-key");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.custom(async (url) => {
    if (url.includes("activitylist")) {
      await gate;
      return Response.json([activity()]);
    }
    return undefined;
  });
  const one = f.service.sync(user),
    two = f.service.sync(user);
  assert.equal(one, two);
  release();
  await one;
  const calls = f.calls.length;
  await f.service.sync(user);
  await f.service.sync(user, { force: true });
  assert.equal(f.calls.length, calls);
  f.advance(30001);
  await f.service.sync(user, { force: true });
  assert.ok(f.calls.length > calls);
});

test("Persisted Retry-After cannot be bypassed by force, restart or reconnect; auth rejection requires a new key", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  await f.service.connect(user, "fixture-personal-key");
  f.fail(429);
  await assert.rejects(
    f.service.sync(user),
    (error) => error instanceof GarminError && error.code === "rate_limited",
  );
  const calls = f.calls.length;
  f.reopen();
  await assert.rejects(f.service.sync(user, { force: true }), GarminError);
  await assert.rejects(
    f.service.connect(user, "fixture-personal-key"),
    GarminError,
  );
  assert.equal(f.calls.length, calls);
  assert.equal(f.service.overview(user).connection.state, "rate_limited");
  f.advance(600001);
  f.fail(401);
  await assert.rejects(f.service.sync(user, { force: true }), GarminError);
  assert.equal(f.service.overview(user).connection.state, "reauth_required");
  const blocked = f.calls.length;
  await assert.rejects(f.service.sync(user, { force: true }), GarminError);
  assert.equal(f.calls.length, blocked);
});

test("Disconnect during delayed response aborts and prevents stale rows/results or reconnect resurrection", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  await f.service.connect(user, "fixture-personal-key");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  f.custom(async (url) => {
    if (url.includes("activitylist")) {
      started();
      await gate;
      return Response.json([activity()]);
    }
    return undefined;
  });
  const sync = f.service.sync(user);
  await waiting;
  f.service.disconnect(user);
  release();
  await sync;
  assert.equal(f.service.overview(user).activities.length, 0);
  assert.equal(f.service.overview(user).connection.connected, false);
  let releaseConnect!: () => void;
  const tokenGate = new Promise<void>((resolve) => {
    releaseConnect = resolve;
  });
  let tokenStarted!: () => void;
  const tokenWaiting = new Promise<void>((resolve) => {
    tokenStarted = resolve;
  });
  f.custom(async (url) => {
    if (url.includes("/token")) {
      tokenStarted();
      await tokenGate;
      return new Response("header.payload.signature");
    }
    return undefined;
  });
  f.advance(30001);
  const connect = f.service.connect(user, "fixture-personal-key");
  await tokenWaiting;
  f.service.disconnect(user);
  releaseConnect();
  await assert.rejects(connect, GarminError);
  assert.equal(f.service.overview(user).connection.connected, false);
});

test("Local next-day runs are fetched at UTC midnight boundary and matched by Garmin's own local date", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  f.advance(11.5 * 3600000);
  const id = f.store.createWorkout(user, {
    date: "2026-10-11",
    type: "easy",
    title: "Tomorrow locally",
    distance_km: 5,
  });
  f.rows([
    activity(99, {
      startTimeLocal: "2026-10-11 13:30:00",
      startTimeGMT: "2026-10-10 23:30:00",
    }),
  ]);
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user);
  const activityCall = f.calls.find((url) => url.includes("activitylist"))!;
  assert.equal(new URL(activityCall).searchParams.get("endDate"), "2026-10-11");
  assert.equal(f.store.workout(user, id)?.result?.garmin_activity_id, "99");
  assert.equal(f.service.overview(user).wellness.length, 0);
});

test("Connection attempts have a persisted separate thirty-second cooldown without blocking the first sync", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  await assert.rejects(f.service.connect(user, "short"), GarminError);
  await assert.rejects(
    f.service.connect(user, "invalid-personal-key"),
    (error) => error instanceof GarminError && error.code === "authentication",
  );
  const calls = f.calls.length;
  f.reopen();
  await assert.rejects(
    f.service.connect(user, "fixture-personal-key"),
    (error) => error instanceof GarminError && error.code === "cooldown",
  );
  assert.equal(f.calls.length, calls);
  f.advance(30001);
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user, { force: true });
  assert.equal(f.service.overview(user).activities.length, 1);
});

test("The twenty-file FIT queue continues outside the overlap window and enriches only readonly intervals", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  f.rows(Array.from({ length: 21 }, (_, index) => activity(index + 1)));
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user);
  assert.equal(
    f.calls.filter((url) => url.includes("download-service")).length,
    20,
  );
  assert.ok(
    f.service
      .overview(user)
      .activities.find((item) => item.id === "21")
      ?.match_reason?.includes("Подробные данные FIT"),
  );
  const workoutId = f.store.createWorkout(user, {
    date: "2026-10-09",
    type: "intervals",
    title: "Chosen old activity",
  });
  f.service.attach(user, "21", workoutId);
  const saved = f.store.workout(user, workoutId)!.result!;
  const { id: _id, updated_at: _updated, ...existing } = saved;
  f.store.db
    .prepare("UPDATE workout_results SET result_json=? WHERE workout_id=?")
    .run(
      JSON.stringify({
        ...existing,
        distance_km: 5.4,
        comment: "manual notes",
        rpe: 4,
        fully_completed: false,
      }),
      workoutId,
    );
  f.store.db
    .prepare("UPDATE workouts SET status='partially_completed' WHERE id=?")
    .run(workoutId);
  const encoder = new Encoder();
  encoder.onMesg(Profile.MesgNum.LAP, {
    messageIndex: 0,
    intensity: "active",
    totalDistance: 500,
    totalTimerTime: 120,
    avgHeartRate: 160,
    maxHeartRate: 175,
  } as Mesg);
  const body = zipSync({ "activity.fit": encoder.close() });
  f.custom((url) =>
    url.includes("download-service/files/activity/21")
      ? new Response(body)
      : undefined,
  );
  f.advance(8 * 86400000);
  await f.service.sync(user);
  const result = f.store.workout(user, workoutId)!.result!;
  assert.equal(result.intervals?.[0].kind, "work");
  assert.equal(result.intervals?.[0].distance_m, 500);
  assert.equal(result.distance_km, 5.4);
  assert.equal(result.comment, "manual notes");
  assert.equal(result.rpe, 4);
  assert.equal(result.fully_completed, false);
  assert.equal(f.store.workout(user, workoutId)?.status, "partially_completed");
  assert.equal(
    f.calls.filter((url) => url.includes("download-service")).length,
    21,
  );
});

test("Optional FIT wall-clock budget commits base data, keeps unfinished FIT pending, and later sync progresses", async (t) => {
  const f = fixture(t, { fitBudgetMs: 50 }),
    user = f.users[0];
  let aborted = 0;
  f.custom((url, init) => {
    if (url.includes("steps/daily"))
      return Response.json([{ calendarDate: "2026-10-10", totalSteps: 4321 }]);
    if (!url.includes("download-service")) return undefined;
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(
        () => resolve(new Response("", { status: 404 })),
        2000,
      );
      const cancel = () => {
        clearTimeout(timer);
        aborted++;
        reject(new DOMException("fixture abort", "AbortError"));
      };
      init.signal!.addEventListener("abort", cancel, { once: true });
      if (init.signal!.aborted) cancel();
    });
  });
  await f.service.connect(user, "fixture-personal-key");
  const started = performance.now();
  const first = await f.service.sync(user);
  assert.ok(performance.now() - started < 1500);
  assert.equal(aborted, 1);
  assert.equal(first.connection.state, "connected");
  assert.equal(first.activities.length, 1);
  assert.equal(first.wellness[0].steps, 4321);
  assert.equal(
    f.store.db
      .prepare(
        "SELECT fit_checked_at FROM garmin_activities WHERE user_id=? AND id='123'",
      )
      .get(user)!.fit_checked_at,
    null,
  );
  f.custom(undefined);
  f.advance();
  await f.service.sync(user);
  assert.ok(
    f.store.db
      .prepare(
        "SELECT fit_checked_at FROM garmin_activities WHERE user_id=? AND id='123'",
      )
      .get(user)!.fit_checked_at,
  );
  assert.equal(
    f.calls.filter((url) => url.includes("download-service")).length,
    2,
  );

  // The separate optional budget must not turn a user's disconnect into a partial commit.
  const secondUser = f.users[1];
  let began!: () => void;
  const waiting = new Promise<void>((resolve) => {
    began = resolve;
  });
  f.custom((url, init) => {
    if (!url.includes("download-service")) return undefined;
    began();
    return new Promise<Response>((_resolve, reject) => {
      const cancel = () =>
        reject(new DOMException("fixture abort", "AbortError"));
      init.signal!.addEventListener("abort", cancel, { once: true });
      if (init.signal!.aborted) cancel();
    });
  });
  await f.service.connect(secondUser, "fixture-another-key");
  const cancelled = f.service.sync(secondUser);
  await waiting;
  f.service.disconnect(secondUser);
  await cancelled;
  assert.equal(f.service.overview(secondUser).activities.length, 0);
});

test("FIT authentication and rate-limit failures are fatal rather than optional budget omissions", async (t) => {
  for (const [status, code] of [
    [401, "authentication"],
    [429, "rate_limited"],
  ] as const) {
    const f = fixture(t),
      user = f.users[0];
    f.custom((url) =>
      url.includes("download-service")
        ? new Response("fixture failure", {
            status,
            headers: { "retry-after": "600" },
          })
        : undefined,
    );
    await f.service.connect(user, "fixture-personal-key");
    await assert.rejects(
      f.service.sync(user),
      (error) => error instanceof GarminError && error.code === code,
    );
    assert.equal(f.service.overview(user).activities.length, 0);
    assert.equal(
      f.service.overview(user).connection.state,
      status === 401 ? "reauth_required" : "rate_limited",
    );
  }
});

test("Missing wellness fields/endpoints preserve history while authoritative zero replaces an older count", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  f.custom((url) =>
    url.includes("steps/daily")
      ? Response.json([{ calendarDate: "2026-10-10", totalSteps: 5000 }])
      : url.includes("sleepSummaries") || url.includes("dailySleepSummaries")
        ? Response.json([
            {
              calendarDate: "2026-10-10",
              sleepTimeSeconds: 24000,
              sleepScores: { overall: { value: 80 } },
            },
          ])
        : undefined,
  );
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user);
  assert.deepEqual(
    { ...f.service.overview(user).wellness[0] },
    { date: "2026-10-10", steps: 5000, sleep_seconds: 24000, sleep_score: 80 },
  );
  f.custom((url) =>
    url.includes("steps/daily")
      ? new Response("", { status: 404 })
      : url.includes("dailySleepSummaries")
        ? Response.json([
            { calendarDate: "2026-10-10", sleepTimeSeconds: 25000 },
          ])
        : undefined,
  );
  f.advance();
  await f.service.sync(user);
  assert.deepEqual(
    { ...f.service.overview(user).wellness[0] },
    { date: "2026-10-10", steps: 5000, sleep_seconds: 25000, sleep_score: 80 },
  );
  f.custom((url) =>
    url.includes("steps/daily")
      ? Response.json([{ calendarDate: "2026-10-10", totalSteps: 0 }])
      : url.includes("dailySleepSummaries")
        ? new Response("", { status: 404 })
        : undefined,
  );
  f.advance();
  await f.service.sync(user);
  assert.deepEqual(
    { ...f.service.overview(user).wellness[0] },
    { date: "2026-10-10", steps: 0, sleep_seconds: 25000, sleep_score: 80 },
  );
});

test("A running activity stays pending for an other-type plan until the user explicitly attaches it", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  const id = f.store.createWorkout(user, {
    date: "2026-10-10",
    type: "other",
    title: "Strength and stretching",
    distance_km: 5,
  });
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user);
  assert.equal(f.store.workout(user, id)?.result, null);
  assert.equal(f.service.overview(user).connection.pending_count, 1);
  f.service.attach(user, "123", id);
  assert.equal(f.store.workout(user, id)?.result?.garmin_activity_id, "123");
});

test("Missing or zero distance and duration never auto-complete a plan without a distance target", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  const id = f.store.createWorkout(user, {
    date: "2026-10-10",
    type: "easy",
    title: "No distance target",
  });
  f.rows([
    activity(123, { distance: null, duration: null, elapsedDuration: null }),
  ]);
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user);
  assert.equal(f.store.workout(user, id)?.result, null);
  assert.equal(f.service.overview(user).connection.pending_count, 1);
  f.advance();
  f.rows([activity(123, { distance: 0, duration: 0 })]);
  await f.service.sync(user);
  assert.equal(f.store.workout(user, id)?.result, null);
  assert.equal(f.store.workout(user, id)?.status, "planned");
  f.advance();
  f.rows([activity(123, { distance: null, duration: 1800 })]);
  await f.service.sync(user);
  assert.equal(f.store.workout(user, id)?.result?.duration_sec, 1800);
  assert.equal(f.store.workout(user, id)?.status, "completed");
});

test("Saving a cached run without a plan uses Garmin local date and preserves actual metrics/laps without planned targets or network", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  f.rows([
    activity(123, {
      activityName: "Ночная пробежка",
      startTimeLocal: "2026-10-11 00:30:00",
      startTimeGMT: "2026-10-10 21:30:00",
    }),
  ]);
  const encoder = new Encoder();
  encoder.onMesg(Profile.MesgNum.LAP, {
    messageIndex: 0,
    intensity: "active",
    totalDistance: 500,
    totalTimerTime: 120,
    avgHeartRate: 160,
    maxHeartRate: 175,
  } as Mesg);
  const body = zipSync({ "activity.fit": encoder.close() });
  f.custom((url) =>
    url.includes("download-service") ? new Response(body) : undefined,
  );
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user);
  f.service.disconnect(user);
  const requests = f.calls.length;
  const overview = f.service.saveUnplanned(user, "123");
  assert.equal(f.calls.length, requests);
  assert.equal(overview.connection.connected, false);
  assert.equal(overview.connection.pending_count, 0);
  const id = overview.activities[0].matched_workout_id!;
  const workout = f.store.workout(user, id)!;
  assert.equal(workout.is_unplanned, true);
  assert.equal(workout.plan_id, null);
  assert.equal(workout.date, "2026-10-11");
  assert.equal(workout.title, "Ночная пробежка");
  assert.equal(workout.type, "other");
  assert.equal(workout.status, "completed");
  assert.equal(workout.distance_km, undefined);
  assert.equal(workout.duration_min, undefined);
  assert.equal(workout.goal, undefined);
  assert.equal(workout.target_pace, undefined);
  assert.equal(workout.result?.distance_km, 5);
  assert.equal(workout.result?.duration_sec, 1800);
  assert.equal(workout.result?.average_pace, "6:00");
  assert.equal(workout.result?.source, "garmin");
  assert.equal(workout.result?.garmin_activity_id, "123");
  assert.equal(workout.result?.garmin_started_at, "2026-10-10T21:30:00.000Z");
  assert.equal(workout.result?.intervals?.[0].distance_m, 500);
  assert.equal(workout.result?.intervals?.[0].duration_sec, 120);
  assert.equal(workout.result?.intervals?.[0].kind, "work");
  assert.deepEqual(
    workout.history.map((item) => [item.kind, item.reason]),
    [["garmin_result_added", "Сохранено без плана"]],
  );
  assert.equal(
    f.store.db
      .prepare("SELECT COUNT(*) AS n FROM training_plans WHERE user_id=?")
      .get(user)!.n,
    0,
  );
  assert.equal(f.store.workouts(user).length, 1);
});

test("Saving without a plan is idempotent, preserves manual edits, and reconnect/sync cannot create or apply a second result", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user);
  const saved = f.service.saveUnplanned(user, "123"),
    id = saved.activities[0].matched_workout_id!;
  const {
    id: _resultId,
    updated_at: _updated,
    ...existing
  } = f.store.workout(user, id)!.result!;
  f.store.db
    .prepare("UPDATE workout_results SET result_json=? WHERE workout_id=?")
    .run(
      JSON.stringify({
        ...existing,
        distance_km: 5.4,
        duration_sec: 1900,
        average_pace: "5:52",
        comment: "Моя правка",
        rpe: 4,
        fully_completed: false,
      }),
      id,
    );
  f.store.db
    .prepare(
      "UPDATE workouts SET status='partially_completed' WHERE user_id=? AND id=?",
    )
    .run(user, id);
  const before = f.store.workout(user, id)!;
  const writes = f.store.db.prepare("SELECT total_changes() AS n").get()!.n;
  const requests = f.calls.length;
  const again = f.service.saveUnplanned(user, "123");
  assert.equal(again.activities[0].matched_workout_id, id);
  assert.deepEqual(f.store.workout(user, id), before);
  assert.equal(
    f.store.db.prepare("SELECT total_changes() AS n").get()!.n,
    writes,
  );
  assert.equal(f.calls.length, requests);
  f.service.disconnect(user);
  f.advance();
  f.rows([activity(123, { distance: 6500, duration: 2000 })]);
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user);
  assert.equal(f.service.overview(user).activities[0].result.distance_km, 6.5);
  assert.deepEqual(f.store.workout(user, id), before);
  f.service.saveUnplanned(user, "123");
  assert.equal(f.store.workouts(user).length, 1);
  assert.equal(f.store.workout(user, id)?.history.length, 1);
  assert.equal(
    f.store.db.prepare("SELECT COUNT(*) AS n FROM workout_results").get()!.n,
    1,
  );
});

test("Saving without a plan rejects another user's activity, non-running activities and activities already attached to a plan", async (t) => {
  const f = fixture(t),
    [alice, bob] = f.users;
  f.rows([
    activity(123),
    activity(456, { activityType: { typeKey: "cycling" } }),
  ]);
  await f.service.connect(alice, "fixture-personal-key");
  await f.service.sync(alice);
  assert.throws(
    () => f.service.saveUnplanned(bob, "123"),
    (error) => error instanceof GarminError && error.httpStatus === 404,
  );
  assert.throws(
    () => f.service.saveUnplanned(alice, "missing"),
    (error) => error instanceof GarminError && error.httpStatus === 404,
  );
  assert.throws(
    () => f.service.saveUnplanned(alice, "456"),
    (error) => error instanceof GarminError && error.httpStatus === 409,
  );
  assert.equal(f.store.workouts(alice).length, 0);
  assert.equal(f.store.workouts(bob).length, 0);
  const planId = f.store.createWorkout(alice, {
    date: "2026-10-09",
    type: "easy",
    title: "Existing plan",
    distance_km: 5,
  });
  f.service.attach(alice, "123", planId);
  const planned = f.store.workout(alice, planId)!;
  assert.throws(
    () => f.service.saveUnplanned(alice, "123"),
    (error) => error instanceof GarminError && error.httpStatus === 409,
  );
  assert.deepEqual(f.store.workout(alice, planId), planned);
  assert.equal(f.store.workouts(alice).length, 1);
  assert.notEqual(planned.is_unplanned, true);
});

test("A deleted standalone Garmin workout is never resurrected or duplicated by saving or later sync", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user);
  const id = f.service.saveUnplanned(user, "123").activities[0]
    .matched_workout_id!;
  f.store.db
    .prepare("UPDATE workouts SET deleted_at=? WHERE user_id=? AND id=?")
    .run("2026-10-10T13:00:00Z", user, id);
  assert.throws(
    () => f.service.saveUnplanned(user, "123"),
    (error) => error instanceof GarminError && error.httpStatus === 409,
  );
  assert.equal(f.store.workouts(user).length, 0);
  assert.equal(
    f.store.db
      .prepare("SELECT COUNT(*) AS n FROM workouts WHERE user_id=?")
      .get(user)!.n,
    1,
  );
  f.service.disconnect(user);
  f.advance();
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user);
  assert.equal(f.service.overview(user).activities[0].matched_workout_id, id);
  assert.equal(f.store.workouts(user).length, 0);
  assert.equal(
    f.store.db
      .prepare("SELECT deleted_at FROM workouts WHERE user_id=? AND id=?")
      .get(user, id)!.deleted_at,
    "2026-10-10T13:00:00Z",
  );
  assert.equal(
    f.store.db
      .prepare("SELECT COUNT(*) AS n FROM workouts WHERE user_id=?")
      .get(user)!.n,
    1,
  );
});

test("Old checked FIT upgrades outside the overlap window, caches versioned samples separately and enriches missing interval fields without replacing saved facts", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  const workoutId = f.store.createWorkout(user, {
    date: "2026-10-10",
    type: "intervals",
    title: "Original plan",
    distance_km: 5,
  });
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user);
  const {
    id: _id,
    updated_at: _updated,
    ...existing
  } = f.store.workout(user, workoutId)!.result!;
  const oldInterval = {
    index: 1,
    kind: "work",
    duration_sec: 135,
    distance_m: 500,
    avg_hr: 150,
  };
  const saved = {
    ...existing,
    intervals: [oldInterval],
    distance_km: 5.4,
    comment: "Manual summary",
    rpe: 4,
    fully_completed: false,
  };
  f.store.db
    .prepare("UPDATE workout_results SET result_json=? WHERE workout_id=?")
    .run(JSON.stringify(saved), workoutId);
  f.store.db
    .prepare("UPDATE workouts SET status='partially_completed' WHERE id=?")
    .run(workoutId);
  f.store.db
    .prepare(
      "UPDATE garmin_activities SET fit_details_version=0,result_json=?,details_json=NULL WHERE user_id=? AND id='123'",
    )
    .run(JSON.stringify({ ...existing, intervals: [oldInterval] }), user);
  assert.ok(
    f.store.db
      .prepare(
        "SELECT fit_checked_at FROM garmin_activities WHERE user_id=? AND id='123'",
      )
      .get(user)!.fit_checked_at,
  );
  const encoder = new Encoder(),
    start = new Date("2026-10-10T07:00:00Z");
  encoder.onMesg(Profile.MesgNum.SESSION, {
    startTime: start,
    sport: "running",
  } as Mesg);
  for (const seconds of [0, 30, 120])
    encoder.onMesg(Profile.MesgNum.RECORD, {
      timestamp: new Date(start.getTime() + seconds * 1000),
      distance: seconds * 4,
      heartRate: 160,
      cadence: 85,
      fractionalCadence: 0.5,
      power: 250,
      enhancedAltitude: 100,
    } as Mesg);
  encoder.onMesg(Profile.MesgNum.LAP, {
    messageIndex: 0,
    startTime: start,
    timestamp: new Date(start.getTime() + 150000),
    intensity: "active",
    totalDistance: 500,
    totalTimerTime: 120,
    totalElapsedTime: 150,
    avgHeartRate: 160,
    avgCadence: 85,
    avgFractionalCadence: 0.5,
    avgPower: 250,
  } as Mesg);
  const body = zipSync({ "activity.fit": encoder.close() });
  f.custom((url) =>
    url.includes("download-service") ? new Response(body) : undefined,
  );
  f.rows([]);
  f.advance(8 * 86400000);
  await f.service.sync(user);
  const stored = f.store.db
    .prepare(
      "SELECT result_json,details_json,fit_details_version FROM garmin_activities WHERE user_id=? AND id='123'",
    )
    .get(user)!;
  assert.equal(stored.fit_details_version, 1);
  assert.ok(!String(stored.result_json).includes('"samples"'));
  assert.ok(!JSON.stringify(f.service.overview(user)).includes('"samples"'));
  const details = f.service.details(user, workoutId)!;
  assert.equal(details.version, 1);
  assert.equal(details.recorded_samples, 3);
  assert.equal(details.samples.length, 3);
  assert.equal(details.intervals[0].avg_cadence, 171);
  assert.equal(details.intervals[0].elapsed_sec, 150);
  const result = f.store.workout(user, workoutId)!.result!;
  assert.equal(result.distance_km, 5.4);
  assert.equal(result.comment, "Manual summary");
  assert.equal(result.rpe, 4);
  assert.equal(result.fully_completed, false);
  assert.equal(result.intervals?.[0].duration_sec, 135);
  assert.equal(result.intervals?.[0].avg_hr, 150);
  assert.equal(result.intervals?.[0].avg_cadence, 171);
  assert.equal(result.intervals?.[0].avg_power_w, 250);
  assert.equal(result.intervals?.[0].end_offset_sec, 150);
  assert.equal(f.store.workout(user, workoutId)?.status, "partially_completed");
  const downloads = f.calls.filter((url) =>
    url.includes("download-service"),
  ).length;
  f.advance();
  await f.service.sync(user);
  assert.equal(
    f.calls.filter((url) => url.includes("download-service")).length,
    downloads,
  );
});

test("Detailed cache access checks ownership, source provenance and deletion and rejects injected GPS/invalid cache", async (t) => {
  const f = fixture(t),
    [user, other] = f.users;
  const workoutId = f.store.createWorkout(user, {
    date: "2026-10-10",
    type: "easy",
    title: "Owned",
  });
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user);
  const cache = {
    version: 1,
    intervals: [],
    samples: [{ elapsed_sec: 0, heart_rate: 140 }],
    recorded_samples: 1,
  };
  const updateCache = (value: unknown) =>
    f.store.db
      .prepare(
        "UPDATE garmin_activities SET details_json=? WHERE user_id=? AND id='123'",
      )
      .run(JSON.stringify(value), user);
  updateCache(cache);
  assert.deepEqual(f.service.details(user, workoutId), cache);
  assert.equal(f.service.details(other, workoutId), null);
  assert.equal(f.service.details(user, "missing"), null);
  updateCache({ ...cache, samples: [{ elapsed_sec: 0, positionLat: 55 }] });
  assert.equal(f.service.details(user, workoutId), null);
  updateCache({ ...cache, samples: [{ elapsed_sec: 0 }, { elapsed_sec: 0 }] });
  assert.equal(f.service.details(user, workoutId), null);
  updateCache(cache);
  const {
    id: _id,
    updated_at: _updated,
    ...saved
  } = f.store.workout(user, workoutId)!.result!;
  f.store.db
    .prepare("UPDATE workout_results SET result_json=? WHERE workout_id=?")
    .run(JSON.stringify({ ...saved, source: "manual" }), workoutId);
  assert.equal(f.service.details(user, workoutId), null);
  f.store.db
    .prepare("UPDATE workout_results SET result_json=? WHERE workout_id=?")
    .run(
      JSON.stringify({ ...saved, garmin_activity_id: "different" }),
      workoutId,
    );
  assert.equal(f.service.details(user, workoutId), null);
  f.store.db
    .prepare("UPDATE workout_results SET result_json=? WHERE workout_id=?")
    .run(JSON.stringify(saved), workoutId);
  f.store.db
    .prepare("UPDATE workouts SET deleted_at=? WHERE id=?")
    .run("2026-10-10T13:00:00Z", workoutId);
  assert.equal(f.service.details(user, workoutId), null);
});

test("Unavailable FIT preserves existing intervals and transient failures do not mark the details version complete", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user);
  const record = f.service.overview(user).activities[0];
  const intervals = [{ index: 1, kind: "lap", duration_sec: 120 }];
  f.store.db
    .prepare(
      "UPDATE garmin_activities SET result_json=?,fit_details_version=0 WHERE user_id=? AND id='123'",
    )
    .run(JSON.stringify({ ...record.result, intervals }), user);
  f.custom((url) =>
    url.includes("download-service")
      ? new Response("", { status: 503 })
      : undefined,
  );
  f.advance();
  await f.service.sync(user);
  assert.equal(
    f.store.db
      .prepare(
        "SELECT fit_details_version FROM garmin_activities WHERE user_id=? AND id='123'",
      )
      .get(user)!.fit_details_version,
    0,
  );
  assert.deepEqual(
    f.service.overview(user).activities[0].result.intervals,
    intervals,
  );
  f.custom(undefined);
  f.advance();
  await f.service.sync(user);
  assert.equal(
    f.store.db
      .prepare(
        "SELECT fit_details_version FROM garmin_activities WHERE user_id=? AND id='123'",
      )
      .get(user)!.fit_details_version,
    1,
  );
  assert.deepEqual(
    f.service.overview(user).activities[0].result.intervals,
    intervals,
  );
});

test("Recent missing FIT is retried at most daily and cached details stop subsequent retries", async (t) => {
  const f = fixture(t),
    user = f.users[0];
  await f.service.connect(user, "fixture-personal-key");
  await f.service.sync(user);
  const id = f.service.saveUnplanned(user, "123").activities[0]
    .matched_workout_id!;
  assert.equal(f.service.details(user, id), null);
  const count = () =>
    f.calls.filter((url) => url.includes("download-service")).length;
  assert.equal(count(), 1);
  f.advance(23 * 3600000);
  await f.service.sync(user);
  assert.equal(count(), 1);
  const encoder = new Encoder();
  encoder.onMesg(Profile.MesgNum.LAP, {
    messageIndex: 0,
    intensity: "active",
    totalDistance: 500,
    totalTimerTime: 120,
  } as Mesg);
  const body = zipSync({ "late.fit": encoder.close() });
  f.custom((url) =>
    url.includes("download-service") ? new Response(body) : undefined,
  );
  f.advance(3600001);
  await f.service.sync(user);
  assert.equal(count(), 2);
  assert.equal(f.service.details(user, id)?.intervals[0].distance_m, 500);
  f.advance(86400001);
  await f.service.sync(user);
  assert.equal(count(), 2);
});
