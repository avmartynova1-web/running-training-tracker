import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import request from "supertest";
import { createApp } from "../server/app.js";
import type { Store } from "../server/database.js";
import { checkExport } from "../shared/validation.js";

const password = "synthetic-detail-test-password";
const timestamp = "2026-12-20T08:00:00.000Z";
const interval = {
  index: 1,
  kind: "work",
  distance_m: 500,
  duration_sec: 120,
  average_pace: "4:00",
  avg_hr: 150,
  max_hr: 175,
  avg_cadence: 176,
  max_cadence: 184,
  avg_power_w: 250,
  max_power_w: 400,
  ascent_m: 0,
  descent_m: 3,
  avg_altitude_m: -12,
  min_altitude_m: -20,
  max_altitude_m: 0,
  start_offset_sec: 0,
  end_offset_sec: 125,
  elapsed_sec: 125,
};
const details = {
  version: 1,
  intervals: [interval],
  samples: [
    {
      elapsed_sec: 0,
      distance_m: 0,
      heart_rate: 145,
      speed_mps: 4,
      cadence: 174,
      power_w: 240,
      altitude_m: -20,
    },
    {
      elapsed_sec: 125,
      distance_m: 500,
      heart_rate: 160,
      speed_mps: 0,
      cadence: 0,
      power_w: 0,
      altitude_m: 0,
    },
  ],
  recorded_samples: 12,
};

async function fixture(t: test.TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "garmin-details-api-"));
  let upstreamCalls = 0;
  const app = createApp({
    dataDir,
    secureCookies: false,
    publicOrigin: "https://club.example",
    garmin: {
      fetch: async () => {
        upstreamCalls++;
        throw new Error("This cached-data API must never contact Garmin");
      },
      encryptionKey: new Uint8Array(32).fill(7),
    },
  });
  t.after(() => {
    app.locals.close();
    const target = resolve(dataDir);
    assert.equal(dirname(target), resolve(tmpdir()));
    assert.ok(basename(target).startsWith("garmin-details-api-"));
    rmSync(target, { recursive: true, force: true });
  });
  const alice = request.agent(app),
    bob = request.agent(app);
  const aliceId = (
    await alice
      .post("/api/register")
      .send({ username: "details-alice", password })
      .expect(201)
  ).body.user.id as string;
  const bobId = (
    await bob
      .post("/api/register")
      .send({ username: "details-bob", password })
      .expect(201)
  ).body.user.id as string;
  const store = app.locals.store as Store;

  function saved(
    userId: string,
    activityId = "90001",
    cached: unknown = details,
  ) {
    const workoutId = store.createWorkout(
      userId,
      {
        date: "2026-12-20",
        type: "other",
        title: "Synthetic recorded run",
        status: "completed",
      },
      null,
      true,
    );
    const result = {
      fully_completed: true,
      distance_km: 0.5,
      duration_sec: 120,
      source: "garmin",
      garmin_activity_id: activityId,
      garmin_started_at: timestamp,
      intervals: [interval],
    };
    store.db
      .prepare(
        "INSERT INTO workout_results(id,workout_id,result_json,updated_at) VALUES (?,?,?,?)",
      )
      .run(randomUUID(), workoutId, JSON.stringify(result), timestamp);
    store.db
      .prepare(
        "INSERT INTO garmin_activities(user_id,id,name,started_at,local_date,sport,result_json,matched_workout_id,fit_checked_at,details_json,fit_details_version,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        userId,
        activityId,
        "Synthetic recorded run",
        timestamp,
        "2026-12-20",
        "running",
        JSON.stringify(result),
        workoutId,
        timestamp,
        cached === null ? null : JSON.stringify(cached),
        cached === null ? 0 : 1,
        timestamp,
        timestamp,
      );
    return { workoutId, activityId, result };
  }
  return {
    app,
    alice,
    bob,
    aliceId,
    bobId,
    store,
    saved,
    get upstreamCalls() {
      return upstreamCalls;
    },
  };
}

test("Cached Garmin details need the live workout owner, not a connection, upstream request or CSRF token", async (t) => {
  const f = await fixture(t);
  const aliceRun = f.saved(f.aliceId);
  const bobDetails = {
    ...details,
    samples: [{ elapsed_sec: 0, power_w: 777 }],
    recorded_samples: 1,
  };
  const bobRun = f.saved(f.bobId, aliceRun.activityId, bobDetails);
  const path = `/api/workouts/${aliceRun.workoutId}/garmin-details`;
  await request(f.app).get(path).expect(401);
  await f.bob.get(path).expect(404);
  await f.alice.get("/api/workouts/missing/garmin-details").expect(404);
  const response = await f.alice.get(path).expect(200);
  assert.deepEqual(response.body, { details });
  assert.deepEqual(
    (
      await f.bob
        .get(`/api/workouts/${bobRun.workoutId}/garmin-details`)
        .expect(200)
    ).body,
    { details: bobDetails },
  );
  assert.equal(
    f.store.db.prepare("SELECT COUNT(*) AS n FROM garmin_connections").get()!.n,
    0,
  );
  await f.alice.delete("/api/garmin/connection").expect(200);
  assert.deepEqual(
    (await f.alice.get(path).expect(200)).body,
    { details },
    "cached details remain available after disconnect",
  );
  await f.alice
    .delete(`/api/workouts/${aliceRun.workoutId}`)
    .send({ confirm: true })
    .expect(204);
  await f.alice.get(path).expect(404);
  assert.equal(f.upstreamCalls, 0);
});

test("Missing cache and mismatched saved activity provenance return null instead of unrelated details", async (t) => {
  const f = await fixture(t);
  const manual = f.store.createWorkout(f.aliceId, {
    date: "2026-12-20",
    type: "easy",
    title: "Manual planned run",
  });
  assert.deepEqual(
    (await f.alice.get(`/api/workouts/${manual}/garmin-details`).expect(200))
      .body,
    { details: null },
  );
  const run = f.saved(f.aliceId, "90002", null);
  const path = `/api/workouts/${run.workoutId}/garmin-details`;
  assert.deepEqual((await f.alice.get(path).expect(200)).body, {
    details: null,
  });
  f.store.db
    .prepare(
      "UPDATE garmin_activities SET details_json=?,fit_details_version=1 WHERE user_id=? AND id=?",
    )
    .run(JSON.stringify(details), f.aliceId, run.activityId);
  for (const result of [
    { ...run.result, source: "manual" },
    { ...run.result, garmin_activity_id: "99999" },
  ]) {
    f.store.db
      .prepare("UPDATE workout_results SET result_json=? WHERE workout_id=?")
      .run(JSON.stringify(result), run.workoutId);
    assert.deepEqual((await f.alice.get(path).expect(200)).body, {
      details: null,
    });
  }
  f.store.db
    .prepare("UPDATE workout_results SET result_json=? WHERE workout_id=?")
    .run(JSON.stringify(run.result), run.workoutId);
  f.store.db
    .prepare(
      "UPDATE garmin_activities SET matched_workout_id=? WHERE user_id=? AND id=?",
    )
    .run(manual, f.aliceId, run.activityId);
  assert.deepEqual((await f.alice.get(path).expect(200)).body, {
    details: null,
  });
  assert.equal(f.upstreamCalls, 0);
});

test("Editing an imported result preserves extended lap fields and cannot forge activity identity or samples", async (t) => {
  const f = await fixture(t),
    run = f.saved(f.aliceId);
  await f.alice
    .put(`/api/workouts/${run.workoutId}/result`)
    .send({
      fully_completed: false,
      distance_km: 0.49,
      comment: "Owner correction",
      source: "manual",
      garmin_activity_id: "99999",
      garmin_started_at: "2026-12-21T01:00:00Z",
      intervals: [
        {
          ...interval,
          avg_cadence: 99,
          avg_power_w: 1,
          ascent_m: 0,
          start_offset_sec: 99,
          end_offset_sec: 224,
        },
      ],
    })
    .expect(200);
  const saved = (
    await f.alice.get(`/api/workouts/${run.workoutId}`).expect(200)
  ).body.workout;
  assert.equal(saved.result.distance_km, 0.49);
  assert.equal(saved.result.comment, "Owner correction");
  assert.equal(saved.result.fully_completed, false);
  assert.equal(saved.result.source, "garmin");
  assert.equal(saved.result.garmin_activity_id, run.activityId);
  assert.equal(saved.result.garmin_started_at, timestamp);
  assert.deepEqual(saved.result.intervals, [interval]);
  assert.deepEqual(
    (
      await f.alice
        .get(`/api/workouts/${run.workoutId}/garmin-details`)
        .expect(200)
    ).body,
    { details },
  );
  for (const fields of [
    { samples: details.samples },
    { garmin_details: details },
  ]) {
    await f.alice
      .put(`/api/workouts/${run.workoutId}/result`)
      .send({ fully_completed: true, ...fields })
      .expect(400);
  }
  const manual = f.store.createWorkout(f.aliceId, {
    date: "2026-12-20",
    type: "easy",
    title: "Manual run",
  });
  await f.alice
    .put(`/api/workouts/${manual}/result`)
    .send({
      fully_completed: true,
      garmin_activity_id: "90001",
      intervals: [interval],
    })
    .expect(200);
  const manualResult = (
    await f.alice.get(`/api/workouts/${manual}`).expect(200)
  ).body.workout.result;
  assert.equal(manualResult.garmin_activity_id, undefined);
  assert.equal(manualResult.intervals, undefined);
  assert.equal(manualResult.source, "manual");
  assert.equal(f.upstreamCalls, 0);
});

test("JSON export carries full cached details separately from editable result and planned targets", async (t) => {
  const f = await fixture(t),
    run = f.saved(f.aliceId);
  const manual = f.store.createWorkout(f.aliceId, {
    date: "2026-12-20",
    type: "easy",
    title: "Manual planned run",
  });
  const exported = (await f.alice.get("/api/export").expect(200)).body;
  assert.equal(checkExport(exported), true, JSON.stringify(checkExport.errors));
  const row = exported.workouts.find(
    (item: { id: string }) => item.id === run.workoutId,
  );
  assert.deepEqual(row.garmin_details, details);
  assert.deepEqual(row.actual.intervals, [interval]);
  assert.equal(row.planned.garmin_details, undefined);
  assert.equal(row.actual.samples, undefined);
  assert.equal(row.garmin_details.samples.length, 2);
  assert.equal(row.garmin_details.recorded_samples, 12);
  assert.ok(
    exported.workouts.find((item: { id: string }) => item.id === manual)
      .garmin_details == null,
  );
  assert.deepEqual(
    (await f.bob.get("/api/export").expect(200)).body.workouts,
    [],
  );
  await f.alice
    .delete(`/api/workouts/${run.workoutId}`)
    .send({ confirm: true })
    .expect(204);
  assert.equal(
    (await f.alice.get("/api/export").expect(200)).body.workouts.some(
      (item: { id: string }) => item.id === run.workoutId,
    ),
    false,
  );
  assert.equal(f.upstreamCalls, 0);
});
