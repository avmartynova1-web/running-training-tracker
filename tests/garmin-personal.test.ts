import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Encoder, Profile, type Mesg } from "@garmin/fitsdk";
import { zipSync } from "fflate";
import {
  GarminError,
  GarminKeyVault,
  GarminPersonalClient,
  normalizeGarminActivity,
} from "../server/garmin-personal.js";

const now = Date.parse("2026-10-10T12:00:00Z");
const jwt = (expires = now / 1000 + 86400) =>
  `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ exp: expires })).toString("base64url")}.fixture-signature`;
const activity = (extra: Record<string, unknown> = {}) => ({
  activityId: 12345,
  activityName: "Пробежка",
  activityType: { typeKey: "trail_running" },
  startTimeLocal: "2026-10-10 01:00:00",
  startTimeGMT: "2026-10-09 22:00:00",
  distance: 5120,
  duration: 1800,
  averageHR: 145,
  maxHR: 168,
  averageRunningCadenceInStepsPerMinute: 171,
  calories: 300,
  ...extra,
});
const fetcher = (
  fn: (url: string, init: RequestInit) => Response | Promise<Response>,
) =>
  ((input: string | URL | Request, init?: RequestInit) =>
    Promise.resolve(fn(String(input), init || {}))) as typeof fetch;

test("Original-file download accepts Garmin x-zip media type and decodes actual FIT laps", async () => {
  const encoder = new Encoder();
  encoder.onMesg(Profile.MesgNum.LAP, {
    messageIndex: 0,
    intensity: "active",
    totalDistance: 400,
    totalTimerTime: 120,
  } as Mesg);
  const bytes = zipSync({ "synthetic.fit": encoder.close() });
  const client = new GarminPersonalClient(
    fetcher((url, init) => {
      assert.ok(url.endsWith("/download-service/files/activity/12345"));
      // The published API produces application/x-zip-compressed, not application/zip.
      // A broad binary Accept also supports an original file returned without ZIP.
      assert.equal(new Headers(init.headers).get("Accept"), "*/*");
      return new Response(bytes, {
        headers: { "Content-Type": "application/x-zip-compressed" },
      });
    }),
    () => now,
  );
  const intervals = await client.intervals(
    jwt(),
    "12345",
    new AbortController().signal,
  );
  assert.equal(intervals?.length, 1);
  assert.equal(intervals?.[0].distance_m, 400);
  assert.equal(intervals?.[0].duration_sec, 120);
});

test("Detailed original-file API returns only normalized real samples and retains the intervals compatibility adapter", async () => {
  const encoder = new Encoder(),
    start = new Date("2026-01-02T08:00:00Z");
  encoder.onMesg(Profile.MesgNum.SESSION, {
    startTime: start,
    sport: "running",
  } as Mesg);
  encoder.onMesg(Profile.MesgNum.RECORD, {
    timestamp: start,
    speed: 3,
    heartRate: 140,
    cadence: 85,
    fractionalCadence: 0.5,
    positionLat: 123456789,
  } as Mesg);
  encoder.onMesg(Profile.MesgNum.LAP, {
    messageIndex: 0,
    startTime: start,
    timestamp: new Date(start.getTime() + 120000),
    totalTimerTime: 120,
    totalDistance: 400,
  } as Mesg);
  const bytes = zipSync({ "activity.fit": encoder.close() });
  let requests = 0;
  const client = new GarminPersonalClient(
    fetcher((_url, init) => {
      requests++;
      assert.equal(
        new Headers(init.headers).get("Authorization"),
        `Bearer ${jwt()}`,
      );
      return new Response(bytes);
    }),
  );
  const details = await client.details(
    jwt(),
    "12345",
    new AbortController().signal,
  );
  assert.equal(details?.recorded_samples, 1);
  assert.deepEqual(details?.samples, [
    { elapsed_sec: 0, speed_mps: 3, heart_rate: 140, cadence: 171 },
  ]);
  assert.equal(details?.intervals[0].end_offset_sec, 120);
  assert.ok(!JSON.stringify(details).includes("positionLat"));
  assert.deepEqual(
    await client.intervals(jwt(), "12345", new AbortController().signal),
    details?.intervals,
  );
  assert.equal(requests, 2);
});

test("Garmin vault persists a private server key, randomizes ciphertext, authenticates ownership and rejects tampering", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "garmin-vault-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const previous = process.env.GARMIN_ENCRYPTION_KEY;
  delete process.env.GARMIN_ENCRYPTION_KEY;
  try {
    const vault = new GarminKeyVault(dir),
      first = vault.encrypt("alice", "fixture-personal-secret"),
      second = vault.encrypt("alice", "fixture-personal-secret");
    assert.notEqual(first, second);
    assert.ok(!first.includes("fixture-personal-secret"));
    assert.equal(readFileSync(join(dir, "garmin-encryption.key")).length, 32);
    if (process.platform !== "win32")
      assert.equal(
        statSync(join(dir, "garmin-encryption.key")).mode & 0o777,
        0o600,
      );
    assert.equal(
      new GarminKeyVault(dir).decrypt("alice", first),
      "fixture-personal-secret",
    );
    assert.throws(() => vault.decrypt("bob", first), GarminError);
    assert.throws(
      () => vault.decrypt("alice", first.slice(0, -4) + "AAAA"),
      GarminError,
    );
    vault.close();
  } finally {
    if (previous !== undefined) process.env.GARMIN_ENCRYPTION_KEY = previous;
  }
});

test("Garmin encryption accepts only a 32-byte injected/environment key and fails with a safe message", () => {
  assert.throws(
    () => new GarminKeyVault("unused", new Uint8Array(31)),
    GarminError,
  );
  const previous = process.env.GARMIN_ENCRYPTION_KEY;
  process.env.GARMIN_ENCRYPTION_KEY = "PRIVATE-INVALID-CONFIG";
  try {
    assert.throws(
      () => new GarminKeyVault("unused"),
      (error) =>
        error instanceof GarminError && !error.message.includes("PRIVATE"),
    );
  } finally {
    if (previous === undefined) delete process.env.GARMIN_ENCRYPTION_KEY;
    else process.env.GARMIN_ENCRYPTION_KEY = previous;
  }
});

test("Official exchange consumes plain JWT with ApiKey header, no request body and no credential redirects", async () => {
  let calls = 0;
  const client = new GarminPersonalClient(
    fetcher((url, init) => {
      calls++;
      assert.equal(
        url,
        "https://personal.connectapi.garmin.com/personalapitoken-service/personal-api/personal-api-key/token",
      );
      assert.equal(init.method, "POST");
      assert.equal(
        new Headers(init.headers).get("authorization"),
        "ApiKey fixture-personal-key",
      );
      assert.equal(new Headers(init.headers).get("accept"), "*/*");
      assert.equal(init.body, undefined);
      assert.equal(init.redirect, "error");
      assert.equal(init.cache, "no-store");
      return new Response("  " + jwt() + "\n", {
        headers: { "content-type": "text/plain" },
      });
    }),
    () => now,
  );
  assert.deepEqual(
    await client.exchange("fixture-personal-key", new AbortController().signal),
    { token: jwt(), expiresAt: now + 86400000 },
  );
  assert.equal(calls, 1);
});

test("Token response aliases work, expiry never exceeds 24h and past/malformed tokens fail safely", async () => {
  for (const field of ["access_token", "accessToken", "bearerToken", "token"]) {
    const client = new GarminPersonalClient(
      fetcher(() => Response.json({ [field]: jwt(), expiresIn: 3600 })),
      () => now,
    );
    assert.equal(
      (
        await client.exchange(
          "fixture-personal-key",
          new AbortController().signal,
        )
      ).expiresAt,
      now + 3600000,
    );
  }
  for (const body of [
    jwt(now / 1000 - 1),
    '{"access_token":"PRIVATE INVALID"}',
    "<html>PRIVATE upstream challenge</html>",
  ]) {
    const client = new GarminPersonalClient(
      fetcher(() => new Response(body)),
      () => now,
    );
    await assert.rejects(
      client.exchange("fixture-personal-key", new AbortController().signal),
      (error) =>
        error instanceof GarminError && !error.message.includes("PRIVATE"),
    );
  }
});

test("401/403 need a new key, 429 honors Retry-After, network failures redact upstream details, and caps reject oversized payloads", async () => {
  for (const status of [401, 403, 429]) {
    const client = new GarminPersonalClient(
      fetcher(
        () =>
          new Response("PRIVATE_KEY_OR_BODY", {
            status,
            headers: { "retry-after": "900" },
          }),
      ),
      () => now,
    );
    await assert.rejects(
      client.exchange("fixture-personal-key", new AbortController().signal),
      (error) =>
        error instanceof GarminError &&
        error.code === (status === 429 ? "rate_limited" : "authentication") &&
        (status !== 429 || error.retryAt === now + 900000) &&
        !error.message.includes("PRIVATE"),
    );
  }
  const broken = new GarminPersonalClient(
    fetcher(() => {
      throw new Error("PRIVATE_TOKEN");
    }),
  );
  await assert.rejects(
    broken.exchange("fixture-personal-key", new AbortController().signal),
    (error) =>
      error instanceof GarminError &&
      error.code === "connection" &&
      !error.message.includes("PRIVATE"),
  );
  const large = new GarminPersonalClient(
    fetcher(
      () =>
        new Response("", {
          headers: { "content-length": String(9 * 1024 * 1024) },
        }),
    ),
  );
  assert.equal(
    await large.intervals(
      "fixture-bearer",
      "123",
      new AbortController().signal,
    ),
    undefined,
  );
});

test("Activity normalization preserves Garmin local date/units while discarding GPS, account data and fabricated metrics", () => {
  const parsed = normalizeGarminActivity(
    activity({
      startLatitude: 55.123,
      ownerFullName: "PRIVATE_OWNER",
      averageBikingCadenceInRevPerMinute: 85,
    }),
  );
  assert.ok(parsed);
  assert.equal(parsed.local_date, "2026-10-10");
  assert.equal(parsed.started_at, "2026-10-09T22:00:00.000Z");
  assert.equal(parsed.sport, "running");
  assert.equal(parsed.result.distance_km, 5.12);
  assert.equal(parsed.result.duration_sec, 1800);
  assert.equal(parsed.result.cadence, 171);
  assert.ok(!JSON.stringify(parsed).includes("PRIVATE_OWNER"));
  assert.ok(!JSON.stringify(parsed).includes("55.123"));
  const missing = normalizeGarminActivity(
    activity({
      distance: null,
      duration: null,
      averageHR: null,
      maxHR: 999,
      averageRunningCadenceInStepsPerMinute: null,
      calories: null,
    }),
  );
  assert.equal(missing?.result.distance_km, undefined);
  assert.equal(missing?.result.duration_sec, undefined);
  assert.equal(missing?.result.max_hr, undefined);
  assert.equal(missing?.result.cadence, undefined);
  assert.equal(
    normalizeGarminActivity(activity({ startTimeLocal: "invalid" })),
    null,
  );
});

test("Activity pagination stops at 200, wellness is a two-request seven-day nullable summary", async () => {
  const calls: string[] = [];
  const client = new GarminPersonalClient(
    fetcher((url) => {
      calls.push(url);
      if (url.includes("activitylist")) {
        const start = Number(new URL(url).searchParams.get("start"));
        return Response.json(
          Array.from({ length: 50 }, (_, index) =>
            activity({ activityId: start + index + 1 }),
          ),
        );
      }
      if (url.includes("steps"))
        return Response.json([{ calendarDate: "2026-10-10", totalSteps: 0 }]);
      return Response.json([
        {
          calendarDate: "2026-10-10",
          sleepTimeSeconds: 24000,
          sleepScores: { overall: { value: 81 } },
        },
      ]);
    }),
  );
  assert.equal(
    (
      await client.activities(
        "fixture-bearer",
        "2026-09-11",
        "2026-10-10",
        new AbortController().signal,
      )
    ).length,
    200,
  );
  const wellness = await client.wellness(
    "fixture-bearer",
    "2026-10-04",
    "2026-10-10",
    new AbortController().signal,
  );
  assert.equal(calls.length, 6);
  assert.equal(wellness.length, 1);
  assert.equal(wellness[0].steps, 0);
  assert.equal(wellness[0].sleep_score, 81);
});
