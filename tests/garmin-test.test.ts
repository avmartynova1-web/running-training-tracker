import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { createGarminTestApp } from "../server/garmin-test.js";

const host = "127.0.0.1:3275";
const origin = `http://${host}`;
const credentials = {
  email: "fixture@example.com",
  password: "fixture-private-password",
};
function fixture(t: test.TestContext, scenario = "success", extra = {}) {
  const workers: ReturnType<typeof spawn>[] = [];
  const harness = createGarminTestApp({
    workerFactory() {
      const worker = spawn(
        process.execPath,
        [
          fileURLToPath(
            new URL("./fixtures/garmin-worker.mjs", import.meta.url),
          ),
          scenario,
        ],
        { stdio: "pipe", windowsHide: true },
      );
      workers.push(worker);
      return worker;
    },
    ...extra,
  });
  t.after(() => harness.close());
  const client = request.agent(harness.app);
  let csrf = "";
  return {
    harness,
    workers,
    client,
    async status() {
      const response = await client
        .get("/api/garmin-test/status")
        .set("Host", host)
        .expect(200);
      csrf = response.body.csrf;
      return response.body;
    },
    post(route: string, body = {}) {
      return client
        .post(`/api/garmin-test/${route}`)
        .set("Host", host)
        .set("Origin", origin)
        .set("X-Test-CSRF", csrf)
        .send(body);
    },
    async authorize() {
      await this.status();
      await this.post("connect", credentials).expect(202);
    },
  };
}
async function waitState(f: ReturnType<typeof fixture>, expected: string) {
  for (let n = 0; n < 100; n++) {
    const state = await f.status();
    if (state.state === expected) return state;
    await new Promise((done) => setTimeout(done, 20));
  }
  assert.fail(`State did not become ${expected}`);
}
function assertRedacted(body: unknown) {
  for (const secret of [
    credentials.email,
    credentials.password,
    "123456",
    "fixture-secret-token",
    "private-data",
  ])
    assert.ok(!JSON.stringify(body).includes(secret));
}

test("Local credentials require exact host, origin and CSRF", async (t) => {
  const f = fixture(t);
  await request(f.harness.app)
    .get("/api/garmin-test/status")
    .set("Host", "evil.example")
    .expect(403);
  const initial = await f.client
    .get("/api/garmin-test/status")
    .set("Host", host)
    .expect(200);
  assert.equal(initial.headers["cache-control"], "no-store");
  assert.match(initial.headers["set-cookie"][0], /HttpOnly/);
  assert.match(initial.headers["set-cookie"][0], /SameSite=Strict/);
  await f.client
    .post("/api/garmin-test/connect")
    .set("Host", host)
    .set("Origin", "http://evil.example")
    .send(credentials)
    .expect(403);
  await f.client
    .post("/api/garmin-test/connect")
    .set("Host", host)
    .set("Origin", origin)
    .send(credentials)
    .expect(403);
  await f.status();
  await f.client
    .post("/api/garmin-test/connect")
    .set("Host", host)
    .set("Origin", origin)
    .set("Sec-Fetch-Site", "cross-site")
    .send(credentials)
    .expect(403);
  assert.equal(f.workers.length, 0);
});

test("Invalid credentials start no worker; opening the page makes no connection", async (t) => {
  const f = fixture(t);
  await f.client.get("/").set("Host", host).expect(200);
  await f.status();
  for (const body of [
    {},
    { email: "broken", password: "secret" },
    { ...credentials, password: "" },
    { ...credentials, extra: true },
    { ...credentials, password: "x".repeat(1025) },
  ]) {
    const response = await f.post("connect", body).expect(400);
    assertRedacted(response.body);
  }
  await f.post("mfa", { code: "123456" }).expect(409);
  await f.post("activities").expect(409);
  assert.equal(f.workers.length, 0);
  await f.post("ticket", { service_ticket: "ST-fixture" }).expect(404);
});

test("MFA accepts one code in the current connection and does not expose secrets", async (t) => {
  const f = fixture(t, "mfa");
  await f.authorize();
  assertRedacted(await waitState(f, "mfa_required"));
  await f.post("connect", credentials).expect(409);
  for (const body of [
    { code: "abc" },
    { code: "1234567" },
    { code: "123456", extra: true },
  ])
    await f.post("mfa", body).expect(400);
  await f.post("mfa", { code: "123456" }).expect(202);
  await f.post("mfa", { code: "123456" }).expect(409);
  assertRedacted(await waitState(f, "connected"));
  assert.equal(f.workers.length, 1);
});

test("Read-only preview whitelists metrics and clears access on disconnect", async (t) => {
  const f = fixture(t);
  await f.authorize();
  assertRedacted(await waitState(f, "connected"));
  await f.post("activities").expect(202);
  const ready = await waitState(f, "ready");
  assert.equal(ready.activities.length, 1);
  assert.deepEqual(ready.activities[0].result, {
    source: "garmin",
    distance_km: 5,
    duration_sec: 1800,
    avg_hr: 140,
    average_pace: "6:00",
  });
  assertRedacted(ready);
  for (const secret of [
    "token",
    "latitude",
    "fully_completed",
    "raw",
    "must-never",
  ])
    assert.ok(!JSON.stringify(ready).includes(secret));
  await f.post("activities").expect(409);
  await f.post("disconnect").expect(200);
  const idle = await f.status();
  assert.equal(idle.state, "idle");
  assert.deepEqual(idle.activities, []);
  assert.equal(f.workers[0].killed, true);
});

test("Cancel during login or MFA kills the worker and rejects a late code", async (t) => {
  for (const scenario of ["slow", "mfa"]) {
    const f = fixture(t, scenario);
    await f.authorize();
    if (scenario === "mfa") await waitState(f, "mfa_required");
    await f.post("disconnect").expect(200);
    await f.post("mfa", { code: "123456" }).expect(409);
    assert.equal((await f.status()).state, "idle");
    assert.equal(f.workers[0].killed, true);
  }
});

test("Authentication errors stay redacted and reconnect stays cooled down after disconnect", async (t) => {
  const f = fixture(t, "error");
  await f.authorize();
  const error = await waitState(f, "error");
  assert.equal(error.error.code, "authentication");
  assertRedacted(error);
  assert.equal(f.workers[0].killed, true);
  await f.post("disconnect").expect(200);
  await f.post("connect", credentials).expect(429);
  assert.equal(f.workers.length, 1);
});

test("Garmin rate limit stops the worker and blocks retries across local browser sessions", async (t) => {
  const f = fixture(t, "rate_limited");
  await f.authorize();
  const error = await waitState(f, "error");
  assert.equal(error.error.code, "rate_limited");
  assertRedacted(error);
  assert.equal(f.workers[0].killed, true);
  await f.post("disconnect").expect(200);
  await f.post("connect", credentials).expect(429);
  const second = request.agent(f.harness.app);
  const initial = await second
    .get("/api/garmin-test/status")
    .set("Host", host)
    .expect(200);
  await second
    .post("/api/garmin-test/connect")
    .set("Host", host)
    .set("Origin", origin)
    .set("X-Test-CSRF", initial.body.csrf)
    .send(credentials)
    .expect(429);
  assert.equal(f.workers.length, 1);
});

test("Invalid worker output and stalled login terminate without disclosing output", async (t) => {
  for (const scenario of ["malformed", "null", "large"]) {
    const f = fixture(t, scenario);
    await f.authorize();
    const error = await waitState(f, "error");
    assert.equal(error.error.code, "protocol");
    assertRedacted(error);
    assert.equal(f.workers[0].killed, true);
  }
  const slow = fixture(t, "slow", { operationTimeoutMs: 75 });
  await slow.authorize();
  assert.equal((await waitState(slow, "error")).error.code, "connection");
  assert.equal(slow.workers[0].killed, true);
});

test("MFA times out and local polling cannot extend the absolute session lifetime", async (t) => {
  const waiting = fixture(t, "mfa", { mfaTimeoutMs: 60 });
  await waiting.authorize();
  await waitState(waiting, "mfa_required");
  assert.equal((await waitState(waiting, "error")).error.code, "connection");
  await waiting.post("mfa", { code: "123456" }).expect(409);
  assert.equal(waiting.workers[0].killed, true);
  const f = fixture(t, "success", { sessionTtlMs: 500 });
  await f.authorize();
  await waitState(f, "connected");
  await new Promise((done) => setTimeout(done, 150));
  await f.status();
  await new Promise((done) => setTimeout(done, 370));
  assert.equal((await f.status()).state, "idle");
  assert.equal(f.workers[0].killed, true);
});

test("A second browser cannot confirm, read or cancel the first browser connection", async (t) => {
  const f = fixture(t, "mfa");
  await f.authorize();
  await waitState(f, "mfa_required");
  const second = request.agent(f.harness.app);
  const initial = await second
    .get("/api/garmin-test/status")
    .set("Host", host)
    .expect(200);
  const post = (route: string, body = {}) =>
    second
      .post(`/api/garmin-test/${route}`)
      .set("Host", host)
      .set("Origin", origin)
      .set("X-Test-CSRF", initial.body.csrf)
      .send(body);
  await post("mfa", { code: "123456" }).expect(409);
  await post("activities").expect(409);
  await post("disconnect").expect(200);
  assert.equal((await f.status()).state, "mfa_required");
  await f.post("mfa", { code: "123456" }).expect(202);
  await waitState(f, "connected");
});

test("Local form forbids external frames and the old browser SSO routes are disabled", async (t) => {
  const f = fixture(t);
  const main = await f.client.get("/").set("Host", host).expect(200);
  assert.match(main.headers["content-security-policy"], /frame-src 'none';/);
  assert.match(main.headers["content-security-policy"], /connect-src 'self';/);
  for (const route of ["/garmin-auth", "/garmin-auth.html", "/garmin-auth.js"])
    await f.client.get(route).set("Host", host).expect(404);
  assert.equal(f.workers.length, 0);
});
