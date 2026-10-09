import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { createApp } from "../server/app.js";
import { checkExport } from "../shared/validation.js";

function fixture(t: test.TestContext, options: Record<string, unknown> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "running-tracker-test-"));
  let app = createApp({ dataDir, secureCookies: false, ...options });
  t.after(() => {
    app.locals.close?.();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return {
    get app() {
      return app;
    },
    reopen() {
      app.locals.close?.();
      app = createApp({ dataDir, secureCookies: false, ...options });
      return app;
    },
  };
}
const planned = {
  date: "2026-10-06",
  title: "Лёгкий бег",
  type: "easy",
  distance_km: 5,
  duration_min: 40,
  heart_rate_zone: 2,
};
const password = "runner-test-password-2026";
test("User creates workout, reloads/reopens DB, moves it and another device sees persisted history", async (t) => {
  const f = fixture(t);
  let client = request.agent(f.app);
  const login = await client
    .post("/api/register")
    .send({ username: "Анна", password })
    .expect(201);
  assert.equal(login.body.user.username, "Анна");
  const empty = await client.get("/api/workouts").expect(200);
  assert.deepEqual(empty.body.workouts, []);
  const created = await client.post("/api/workouts").send(planned).expect(201);
  const id = created.body.workout.id;
  await client
    .post(`/api/workouts/${id}/reschedule`)
    .send({ date: "2026-10-07", reason: "Дождь" })
    .expect(200);
  client = request.agent(f.reopen());
  await client.post("/api/session").send({ username: "анна", password }).expect(200);
  const list = await client.get("/api/workouts").expect(200);
  assert.equal(list.body.workouts.length, 1);
  assert.equal(list.body.workouts[0].date, "2026-10-07");
  assert.equal(list.body.workouts[0].status, "rescheduled");
  assert.ok(
    list.body.workouts[0].history.some(
      (h: { from_date: string; to_date: string }) =>
        h.from_date === "2026-10-06" && h.to_date === "2026-10-07",
    ),
  );
});
test("Actual result changes status/statistics and month export includes both plan and actual", async (t) => {
  const f = fixture(t),
    client = request.agent(f.app);
  await client.post("/api/register").send({ username: "runner", password }).expect(201);
  const created = await client.post("/api/workouts").send(planned).expect(201),
    id = created.body.workout.id;
  const result = {
    distance_km: 5.1,
    duration_sec: 2400,
    avg_hr: 146,
    max_hr: 165,
    rpe: 4,
    fully_completed: true,
    comment: "Нормально",
  };
  const saved = await client
    .put(`/api/workouts/${id}/result`)
    .send(result)
    .expect(200);
  assert.equal(saved.body.workout.status, "completed");
  assert.equal(saved.body.workout.distance_km, 5);
  assert.equal(saved.body.workout.result.distance_km, 5.1);
  const stats = await client
    .get("/api/stats?from=2026-10-01&to=2026-10-31")
    .expect(200);
  assert.equal(stats.body.completed, 1);
  assert.equal(stats.body.distance_km, 5.1);
  assert.equal(stats.body.average_hr, 146);
  assert.equal(stats.body.completion_percent, 100);
  const exported = await client
    .get("/api/export?from=2026-10-01&to=2026-10-31")
    .expect(200);
  assert.equal(
    checkExport(exported.body),
    true,
    JSON.stringify(checkExport.errors),
  );
  assert.equal(exported.body.workouts[0].planned.distance_km, 5);
  assert.equal(exported.body.workouts[0].actual.rpe, 4);
  await client
    .put(`/api/workouts/${id}/result`)
    .send({ ...result, fully_completed: false })
    .expect(200);
  assert.equal((await client.get("/api/stats")).body.partial, 1);
});
test("Four week import previews without writes, requires confirmation, imports transactionally on correct dates", async (t) => {
  const f = fixture(t),
    client = request.agent(f.app);
  await client.post("/api/register").send({ username: "importer", password }).expect(201);
  const plan = JSON.parse(
    readFileSync("public/examples/training-plan.json", "utf8"),
  );
  const preview = await client
    .post("/api/import/preview")
    .send(plan)
    .expect(200);
  assert.equal(preview.body.count, 12);
  assert.equal((await client.get("/api/workouts")).body.workouts.length, 0);
  await client.post("/api/import").send({ plan, confirmed: false }).expect(400);
  const bad = structuredClone(plan);
  bad.workouts[5].date = "2026-02-30";
  await client
    .post("/api/import")
    .send({ plan: bad, confirmed: true })
    .expect(400);
  assert.equal((await client.get("/api/workouts")).body.workouts.length, 0);
  await client.post("/api/import").send({ plan, confirmed: true }).expect(201);
  const workouts = (await client.get("/api/workouts")).body.workouts;
  assert.equal(workouts.length, 12);
  assert.deepEqual(
    workouts.map((w: { date: string }) => w.date).sort(),
    plan.workouts.map((w: { date: string }) => w.date).sort(),
  );
  const ex = (await client.get("/api/export")).body;
  assert.equal(ex.plans.length, 1);
  assert.equal(checkExport(ex), true, JSON.stringify(checkExport.errors));
});
test("Attachments persist, use authenticated downloads, cannot cross users; deletion requires confirmation", async (t) => {
  const f = fixture(t),
    anna = request.agent(f.app),
    bob = request.agent(f.app);
  await anna.post("/api/register").send({ username: "Anna", password }).expect(201);
  await bob.post("/api/register").send({ username: "Bob", password }).expect(201);
  const created = await anna.post("/api/workouts").send(planned).expect(201),
    id = created.body.workout.id;
  const uploaded = await anna
    .post(`/api/workouts/${id}/attachments`)
    .attach("files", Buffer.from('{"distance_km":5}'), "activity.json")
    .expect(201);
  const workout = (await anna.get("/api/workouts")).body.workouts[0];
  assert.equal(workout.attachments.length, 1);
  const attachment = workout.attachments[0];
  assert.ok(uploaded.body);
  await anna
    .get(`/api/attachments/${attachment.id}`)
    .expect(200)
    .expect("Content-Disposition", /attachment/);
  await bob.get(`/api/attachments/${attachment.id}`).expect(404);
  await bob
    .patch(`/api/workouts/${id}`)
    .send({ title: "Hijacked" })
    .expect(404);
  await anna.delete(`/api/workouts/${id}`).send({ confirm: false }).expect(400);
  assert.equal((await anna.get("/api/workouts")).body.workouts.length, 1);
  await anna.delete(`/api/workouts/${id}`).send({ confirm: true }).expect(204);
  assert.equal((await anna.get("/api/workouts")).body.workouts.length, 0);
});
test("API validation, session isolation and cross-origin write rejection", async (t) => {
  const f = fixture(t, { publicOrigin: "http://localhost:3000" }),
    client = request.agent(f.app);
  await request(f.app).get("/api/workouts").expect(401);
  await client.post("/api/session").send({ username: "  " }).expect(400);
  await client
    .post("/api/session")
    .set("Origin", "https://foreign.example")
    .send({ username: "runner" })
    .expect(403);
  await client
    .post("/api/register")
    .set("Origin", "http://localhost:3000")
    .send({ username: "runner", password })
    .expect(201);
  await client
    .post("/api/workouts")
    .send({ ...planned, date: "2026-02-30" })
    .expect(400);
  await client.get("/api/export?from=2026-11-01&to=2026-10-01").expect(400);
  await client.get("/api/unknown").expect(404).expect("Content-Type", /json/);
  await client.delete("/api/session").expect(204);
  assert.equal((await client.get("/api/session")).body.user, null);
});
test("Editing can clear optional plan fields while preserving actual result; completed reschedule preserves status", async (t) => {
  const f = fixture(t),
    client = request.agent(f.app);
  await client.post("/api/register").send({ username: "editor", password }).expect(201);
  const w = (
    await client
      .post("/api/workouts")
      .send({ ...planned, goal: "Old goal", notes: "Old notes" })
      .expect(201)
  ).body.workout;
  await client
    .put(`/api/workouts/${w.id}/result`)
    .send({ distance_km: 5, duration_sec: 2400, fully_completed: true })
    .expect(200);
  const saved = (
    await client
      .put(`/api/workouts/${w.id}`)
      .send({ date: w.date, type: "easy", title: "New title" })
      .expect(200)
  ).body.workout;
  assert.equal(saved.goal, undefined);
  assert.equal(saved.distance_km, undefined);
  assert.equal(saved.status, "completed");
  assert.equal(saved.result.distance_km, 5);
  const moved = (
    await client
      .post(`/api/workouts/${w.id}/reschedule`)
      .send({ date: "2026-10-08" })
      .expect(200)
  ).body.workout;
  assert.equal(moved.status, "completed");
  assert.equal(moved.result.duration_sec, 2400);
});
