import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { createApp } from "../server/app.js";
import { checkExport } from "../shared/validation.js";

const password = "garmin-local-fixture-password";
const fakeKey = "fixture-personal-key-no-real-account";
const fakeBearer = `fixture.${Buffer.from(JSON.stringify({ exp: Date.parse("2026-10-11T12:00:00Z") / 1000 })).toString("base64url")}.fixture`;
function fixture(t: test.TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "running-garmin-api-"));
  let time = Date.parse("2026-10-10T12:00:00Z"),
    limited = false,
    calls = 0;
  const fakeFetch: typeof fetch = async (input, init) => {
    calls++;
    const url = new URL(String(input));
    assert.equal(url.origin, "https://personal.connectapi.garmin.com");
    assert.equal(init?.redirect, "error");
    if (url.pathname.endsWith("/personal-api-key/token")) {
      assert.equal(new Headers(init?.headers).get("Accept"), "*/*");
      const key = new Headers(init?.headers).get("Authorization");
      if (key !== `ApiKey ${fakeKey}`)
        return new Response("invalid", { status: 401 });
      return new Response(fakeBearer);
    }
    if (limited)
      return new Response("slow down", {
        status: 429,
        headers: { "Retry-After": "3600" },
      });
    assert.equal(
      new Headers(init?.headers).get("Authorization"),
      `Bearer ${fakeBearer}`,
    );
    const json = (value: unknown) => Response.json(value);
    if (url.pathname.includes("/activities/search/activities"))
      return json([
        {
          activityId: 90001,
          activityName: "Вымышленная пробежка",
          startTimeLocal: "2026-10-10T09:00:00.000",
          startTimeGMT: "2026-10-10T06:00:00.000",
          activityType: { typeKey: "running" },
          distance: 5000,
          duration: 1500,
          averageHR: 145,
          maxHR: 169,
        },
      ]);
    if (url.pathname.includes("/download-service/"))
      return new Response(null, { status: 404 });
    if (url.pathname.includes("/steps/daily/"))
      return json([{ calendarDate: "2026-10-10", totalSteps: 8123 }]);
    if (url.pathname.includes("/dailySleepSummariesByDate"))
      return json([{ calendarDate: "2026-10-10", sleepTimeSeconds: 27000 }]);
    throw new Error("Unexpected mocked Garmin path");
  };
  const options = {
    dataDir,
    secureCookies: false,
    publicOrigin: "https://club.example",
    garmin: { fetch: fakeFetch, now: () => time },
  };
  let app = createApp(options);
  t.after(() => {
    app.locals.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return {
    dataDir,
    get app() {
      return app;
    },
    get calls() {
      return calls;
    },
    tick: () => {
      time += 6 * 60_000;
    },
    limit: () => {
      limited = true;
    },
    reopen: () => {
      app.locals.close();
      app = createApp(options);
      return app;
    },
  };
}

test("Garmin routes require an account, reject cross-site writes and validate connection input", async (t) => {
  const f = fixture(t);
  await request(f.app).get("/api/garmin").expect(401);
  await request(f.app)
    .put("/api/garmin/connection")
    .send({ api_key: fakeKey })
    .expect(401);
  await request(f.app).post("/api/garmin/sync").send({}).expect(401);
  const alice = request.agent(f.app);
  await alice
    .post("/api/register")
    .send({ username: "garmin-api-user", password })
    .expect(201);
  await alice
    .put("/api/garmin/connection")
    .set("Origin", "https://foreign.example")
    .send({ api_key: fakeKey })
    .expect(403);
  await alice.put("/api/garmin/connection").send({ api_key: 12 }).expect(400);
  await alice.post("/api/garmin/sync").send({ force: "yes" }).expect(400);
  assert.equal(f.calls, 0);
});

test("Official key connects, result attaches to plan, wellness persists and secrets never leave storage", async (t) => {
  const f = fixture(t),
    alice = request.agent(f.app),
    bob = request.agent(f.app);
  await alice
    .post("/api/register")
    .send({ username: "garmin-api-alice", password })
    .expect(201);
  await bob
    .post("/api/register")
    .send({ username: "garmin-api-bob", password })
    .expect(201);
  const workout = (
    await alice
      .post("/api/workouts")
      .send({
        date: "2026-10-10",
        type: "easy",
        title: "План на 5 км",
        distance_km: 5,
      })
      .expect(201)
  ).body.workout;
  const connected = await alice
    .put("/api/garmin/connection")
    .send({ api_key: fakeKey })
    .expect(200);
  assert.equal(connected.body.connection.connected, true);
  assert.equal(connected.body.connection.matched, 1);
  assert.equal(connected.body.wellness[0].steps, 8123);
  assert.equal(connected.body.wellness[0].sleep_seconds, 27000);
  assert.equal(JSON.stringify(connected.body).includes(fakeKey), false);
  assert.equal(JSON.stringify(connected.body).includes(fakeBearer), false);
  const saved = (await alice.get(`/api/workouts/${workout.id}`).expect(200))
    .body.workout;
  assert.equal(saved.distance_km, 5);
  assert.equal(saved.result.distance_km, 5);
  assert.equal(saved.result.duration_sec, 1500);
  assert.equal(saved.result.average_pace, "5:00");
  assert.equal(saved.result.source, "garmin");
  assert.equal(saved.result.garmin_activity_id, "90001");
  const exported = await alice.get("/api/export").expect(200);
  assert.equal(
    checkExport(exported.body),
    true,
    JSON.stringify(checkExport.errors),
  );
  assert.equal(JSON.stringify(exported.body).includes(fakeKey), false);
  assert.equal(
    (await bob.get("/api/garmin").expect(200)).body.activities.length,
    0,
  );
  await bob
    .post("/api/garmin/activities/90001/attach")
    .send({ workout_id: workout.id })
    .expect(404);
  await alice
    .put(`/api/workouts/${workout.id}/result`)
    .send({ fully_completed: false, distance_km: 4.8, comment: "Моя правка" })
    .expect(200);
  const edited = (await alice.get(`/api/workouts/${workout.id}`)).body.workout
    .result;
  assert.equal(edited.source, "garmin");
  assert.equal(edited.garmin_activity_id, "90001");
  assert.equal(edited.comment, "Моя правка");
  f.tick();
  await alice.post("/api/garmin/sync").send({}).expect(200);
  assert.equal(
    (await alice.get(`/api/workouts/${workout.id}`)).body.workout.result
      .distance_km,
    4.8,
  );
  const aliceId = (await alice.get("/api/session")).body.user.id;
  const stored = JSON.stringify(
    f.app.locals.store.db
      .prepare("SELECT * FROM garmin_connections WHERE user_id=?")
      .get(aliceId),
  );
  assert.equal(stored.includes(fakeKey), false);
  assert.equal(stored.includes(fakeBearer), false);
  assert.equal(
    readFileSync(join(f.dataDir, "garmin-encryption.key")).length,
    32,
  );
  const again = request.agent(f.reopen());
  await again
    .post("/api/session")
    .send({ username: "garmin-api-alice", password })
    .expect(200);
  const persisted = await again.get("/api/garmin").expect(200);
  assert.equal(persisted.body.connection.connected, true);
  await again.delete("/api/garmin/connection").expect(200);
  const disconnected = await again.get("/api/garmin").expect(200);
  assert.equal(disconnected.body.connection.connected, false);
  assert.equal(disconnected.body.activities.length, 1);
  assert.equal(
    (await again.get(`/api/workouts/${workout.id}`)).body.workout.result
      .comment,
    "Моя правка",
  );
});

test("Sync on authenticated login is throttled and Garmin backoff cannot be bypassed with force", async (t) => {
  const f = fixture(t),
    alice = request.agent(f.app);
  await alice
    .post("/api/register")
    .send({ username: "garmin-api-login", password })
    .expect(201);
  await alice
    .put("/api/garmin/connection")
    .send({ api_key: fakeKey })
    .expect(200);
  const afterConnect = f.calls;
  await alice
    .post("/api/session")
    .send({ username: "garmin-api-login", password })
    .expect(200);
  await alice.post("/api/garmin/sync").send({}).expect(200);
  assert.equal(f.calls, afterConnect);
  f.tick();
  f.limit();
  await alice
    .post("/api/garmin/sync")
    .send({})
    .expect(429)
    .expect("Retry-After", "3600");
  const limited = await alice.get("/api/garmin").expect(200);
  assert.equal(limited.body.connection.state, "rate_limited");
  const afterLimit = f.calls;
  await alice.post("/api/garmin/sync").send({ force: true }).expect(429);
  const repeated = await alice.get("/api/garmin").expect(200);
  assert.equal(repeated.body.connection.state, "rate_limited");
  assert.equal(f.calls, afterLimit);
});
