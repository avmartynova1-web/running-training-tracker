import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import request from "supertest";
import { createApp, type AppOptions } from "../server/app.js";
import { hashPassword, verifyPassword } from "../server/auth.js";
import { setAccountPassword } from "../server/set-password.js";
import { seedDemo } from "../server/seed.js";

const password = "a-long-test-password-2026";
const invitation = "private-club-invitation-2026";
function fixture(t: test.TestContext, options: AppOptions = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "running-auth-test-"));
  let app = createApp({ dataDir, secureCookies: false, ...options });
  t.after(() => { app.locals.close(); rmSync(dataDir, { recursive: true, force: true }); });
  return { dataDir, get app() { return app; }, reopen() { app.locals.close(); app = createApp({ dataDir, secureCookies: false, ...options }); return app; } };
}
const cookie = (response: { headers: Record<string, unknown> }): string => String((response.headers["set-cookie"] as string[])[0]).split(";")[0];

test("Registration hashes salted passwords, normalizes usernames and never returns hashes", async t => {
  const f = fixture(t), client = request.agent(f.app);
  const registered = await client.post("/api/register").send({ username: " Анна ", password }).expect(201);
  assert.equal(registered.body.user.username, "Анна");
  assert.deepEqual(Object.keys(registered.body.user).sort(), ["id", "username"]);
  assert.equal((await client.get("/api/session").expect(200)).body.user.id, registered.body.user.id);
  const row = f.app.locals.store.db.prepare("SELECT password_hash FROM users WHERE id=?").get(registered.body.user.id) as { password_hash: string };
  assert.match(row.password_hash, /^scrypt\$32768\$8\$3\$/);
  assert.ok(!row.password_hash.includes(password));
  const otherHash = await hashPassword(password);
  assert.notEqual(row.password_hash, otherHash);
  assert.equal(await verifyPassword(password, row.password_hash), true);
  await request(f.app).post("/api/register").send({ username: "анна", password }).expect(409);
  await client.delete("/api/session").expect(204);
  await client.post("/api/session").send({ username: "АННА", password }).expect(200);
});

test("Login needs a correct password, never creates users, and failed auth issues no cookie", async t => {
  const f = fixture(t);
  await request(f.app).post("/api/register").send({ username: "runner", password }).expect(201);
  await request(f.app).post("/api/session").send({ username: "runner" }).expect(400);
  const wrong = await request(f.app).post("/api/session").send({ username: "runner", password: "wrong-password-2026" }).expect(401);
  const unknown = await request(f.app).post("/api/session").send({ username: "missing", password }).expect(401);
  assert.deepEqual(wrong.body, unknown.body);
  assert.equal(wrong.headers["set-cookie"], undefined);
  assert.equal(unknown.headers["set-cookie"], undefined);
  assert.equal(f.app.locals.store.db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 1);
  for (const bad of ["short", "a".repeat(129)]) await request(f.app).post("/api/register").send({ username: "invalid", password: bad }).expect(400);
  await request(f.app).post("/api/register").send({ username: "unicode", password: "🏃".repeat(12) }).expect(201);
});

test("Invitation protects signup, and production without invitation fails closed", async t => {
  const f = fixture(t, { inviteCode: invitation });
  await request(f.app).post("/api/register").send({ username: "member", password }).expect(403);
  await request(f.app).post("/api/register").send({ username: "member", password, inviteCode: "wrong" }).expect(403);
  await request(f.app).post("/api/register").send({ username: "member", password, inviteCode: invitation }).expect(201);
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  let closed;
  try { closed = fixture(t, { inviteCode: "", secureCookies: true }); } finally {
    if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous;
  }
  await request(closed.app).post("/api/register").send({ username: "outsider", password }).expect(403);
  assert.equal(closed.app.locals.store.db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 0);
});

test("Password sessions persist, rotate on login and are revoked by logout", async t => {
  const f = fixture(t);
  const signup = await request(f.app).post("/api/register").send({ username: "runner", password }).expect(201);
  const first = cookie(signup);
  assert.match(String(signup.headers["set-cookie"]), /HttpOnly/);
  assert.match(String(signup.headers["set-cookie"]), /SameSite=Lax/);
  assert.match(String(signup.headers["set-cookie"]), /Max-Age=2592000/);
  await request(f.reopen()).get("/api/session").set("Cookie", first).expect(200).then(res => assert.equal(res.body.user.id, signup.body.user.id));
  const login = await request(f.app).post("/api/session").set("Cookie", first).send({ username: "runner", password }).expect(200);
  const second = cookie(login);
  assert.notEqual(first, second);
  assert.equal((await request(f.app).get("/api/session").set("Cookie", first)).body.user, null);
  await request(f.app).delete("/api/session").set("Cookie", second).expect(204);
  assert.equal((await request(f.app).get("/api/session").set("Cookie", second)).body.user, null);
});

test("Secure cookies, same-origin signup and expiry are enforced", async t => {
  const f = fixture(t, { secureCookies: true, publicOrigin: "https://club.example" });
  await request(f.app).post("/api/register").set("Origin", "https://foreign.example").send({ username: "runner", password }).expect(403);
  const signup = await request(f.app).post("/api/register").set("Origin", "https://club.example").send({ username: "runner", password }).expect(201);
  assert.match(String(signup.headers["set-cookie"]), /; Secure/);
  f.app.locals.store.db.prepare("UPDATE sessions SET expires_at='2000-01-01T00:00:00.000Z'").run();
  const session = await request(f.app).get("/api/session").set("Cookie", cookie(signup)).expect(200);
  assert.equal(session.body.user, null);
});

test("Account and IP rate limits cover both auth routes and survive a restart", async t => {
  const f = fixture(t);
  for (let i = 0; i < 10; i++) await request(f.app).post("/api/session").send({ username: "blocked", password: "short" }).expect(400);
  await request(f.app).post("/api/register").send({ username: "BLOCKED", password }).expect(429).expect("Retry-After", /\d+/);
  await request(f.reopen()).post("/api/session").send({ username: "blocked", password }).expect(429);
  for (let i = 0; i < 20; i++) await request(f.app).post("/api/register").send({ username: `new-${i}`, password: "short" }).expect(400);
  await request(f.app).post("/api/session").send({ username: "another", password }).expect(429);
});

test("Password account isolation protects workouts, result, files, export and stats", async t => {
  const f = fixture(t), alice = request.agent(f.app), bob = request.agent(f.app);
  await alice.post("/api/register").send({ username: "Alice", password }).expect(201);
  await bob.post("/api/register").send({ username: "Bob", password: "bob-private-password-2026" }).expect(201);
  const workout = (await alice.post("/api/workouts").send({ date: "2026-10-06", type: "easy", title: "Private run" }).expect(201)).body.workout;
  const uploaded = (await alice.post(`/api/workouts/${workout.id}/attachments`).attach("files", Buffer.from("private bytes"), "result.txt").expect(201)).body.workout;
  const attachment = uploaded.attachments[0].id;
  await bob.get(`/api/workouts/${workout.id}`).expect(404);
  await bob.put(`/api/workouts/${workout.id}/result`).send({ fully_completed: true }).expect(404);
  await bob.post(`/api/workouts/${workout.id}/reschedule`).send({ date: "2026-10-07" }).expect(404);
  await bob.delete(`/api/workouts/${workout.id}`).send({ confirm: true }).expect(404);
  await bob.get(`/api/attachments/${attachment}`).expect(404);
  await bob.delete(`/api/attachments/${attachment}`).expect(404);
  assert.equal((await bob.get("/api/export").expect(200)).body.workouts.length, 0);
  assert.equal((await bob.get("/api/stats").expect(200)).body.total, 0);
  await alice.get(`/api/attachments/${attachment}`).expect(200);
  assert.equal((await alice.get("/api/workouts").expect(200)).body.workouts.length, 1);
});

test("Password migration revokes old username sessions; legacy accounts cannot be claimed and admin recovery preserves data", async t => {
  const f = fixture(t);
  const id = randomUUID(), token = "a".repeat(64);
  const db = f.app.locals.store.db as DatabaseSync;
  // Build the actual pre-password users table while keeping the real migration-1 schema.
  db.exec("PRAGMA foreign_keys=OFF; DROP TABLE auth_rate_limits; ALTER TABLE users DROP COLUMN password_hash; DELETE FROM schema_migrations WHERE version=2; PRAGMA foreign_keys=ON");
  db.prepare("INSERT INTO users(id,username,username_key,created_at) VALUES (?,?,?,?)").run(id, "Legacy", "legacy", new Date().toISOString());
  const workoutId = f.app.locals.store.createWorkout(id, { date: "2026-10-06", type: "easy", title: "Existing plan" });
  db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)").run(createHash("sha256").update(token).digest("hex"), id, "2099-01-01T00:00:00.000Z", new Date().toISOString());
  const app = f.reopen();
  assert.equal((await request(app).get("/api/session").set("Cookie", `running_session=${token}`)).body.user, null);
  await request(app).post("/api/session").send({ username: "legacy", password }).expect(409).then(res => assert.match(res.body.error, /восстановления/));
  await request(app).post("/api/register").send({ username: "LEGACY", password }).expect(409);
  assert.equal(app.locals.store.db.prepare("SELECT password_hash FROM users WHERE id=?").get(id).password_hash, null);
  app.locals.close();
  const restored = await setAccountPassword(f.dataDir, "legacy", password);
  assert.equal(restored.id, id);
  const client = request.agent(f.reopen());
  await client.post("/api/session").send({ username: "Legacy", password }).expect(200);
  assert.equal((await client.get("/api/workouts").expect(200)).body.workouts[0].id, workoutId);
});

test("Demo requires an explicit development seed and cannot be created in production", async t => {
  const f = fixture(t);
  f.app.locals.close();
  assert.equal((await seedDemo(f.dataDir)).created, true);
  assert.equal((await seedDemo(f.dataDir)).created, false);
  const client = request.agent(f.reopen());
  await client.post("/api/session").send({ username: "runner-demo", password: "runner-demo-2026" }).expect(200);
  assert.equal((await client.get("/api/workouts")).body.workouts.length, 15);
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try { await assert.rejects(() => seedDemo(f.dataDir), /disabled in production/); } finally {
    if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous;
  }
});
