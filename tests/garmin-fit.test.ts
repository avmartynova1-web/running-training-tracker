import test from "node:test";
import assert from "node:assert/strict";
import { Encoder, Profile, type Mesg } from "@garmin/fitsdk";
import { zipSync } from "fflate";
import { decodeGarminFit, GarminFitError } from "../server/garmin-fit.js";

type TestLap = Record<string, unknown>;

function fixture(laps: TestLap[] = []): Uint8Array {
  const encoder = new Encoder();
  // SDK onMesg is typed as the common base; its encoder accepts these documented fields.
  const write = (number: number, fields: TestLap) =>
    encoder.onMesg(number, fields as Mesg);
  const started = new Date("2026-01-02T08:00:00Z");
  write(Profile.MesgNum.FILE_ID, {
    type: "activity",
    manufacturer: "development",
    product: 1,
    timeCreated: started,
  });
  write(Profile.MesgNum.RECORD, {
    timestamp: started,
    positionLat: 123456789,
    positionLong: 234567890,
    heartRate: 140,
    distance: 100,
  });
  laps.forEach((lap, index) =>
    write(Profile.MesgNum.LAP, {
      messageIndex: index,
      startTime: new Date(started.getTime() + index * 600_000),
      timestamp: new Date(started.getTime() + (index + 1) * 600_000),
      sport: "running",
      startPositionLat: 123456789,
      startPositionLong: 234567890,
      ...lap,
    }),
  );
  return encoder.close();
}

const training = [
  {
    intensity: "warmup",
    totalDistance: 1000,
    totalTimerTime: 360.125,
    avgHeartRate: 125,
    maxHeartRate: 140,
  },
  {
    intensity: "active",
    totalDistance: 500,
    totalTimerTime: 120,
    avgHeartRate: 160,
    maxHeartRate: 175,
  },
  {
    intensity: "recovery",
    totalDistance: 100,
    totalTimerTime: 60,
    avgHeartRate: 135,
    maxHeartRate: 150,
  },
  {
    intensity: "active",
    totalDistance: 500,
    totalTimerTime: 125.5,
    avgHeartRate: 165,
    maxHeartRate: 180,
  },
  {
    intensity: "cooldown",
    totalDistance: 800,
    totalTimerTime: 360,
    avgHeartRate: 120,
    maxHeartRate: 135,
  },
];

test("Official SDK round-trip returns five actual ordered laps with seconds and meters", async () => {
  const bytes = fixture(training);
  const original = Uint8Array.from(bytes);
  const result = await decodeGarminFit(bytes);
  assert.deepEqual(
    result.map((lap) => lap.kind),
    ["warmup", "work", "recovery", "work", "cooldown"],
  );
  assert.deepEqual(
    result.map((lap) => lap.index),
    [1, 2, 3, 4, 5],
  );
  assert.equal(result[0].duration_sec, 360.125);
  assert.equal(result[1].distance_m, 500);
  assert.equal(result[1].average_pace, "4:00");
  assert.equal(result[3].duration_sec, 125.5);
  assert.equal(result[3].average_pace, "4:11");
  assert.equal(result[3].avg_hr, 165);
  assert.equal(result[3].max_hr, 180);
  assert.deepEqual(
    bytes,
    original,
    "caller-owned source bytes must not be modified",
  );
  for (const lap of result)
    assert.ok(
      Object.keys(lap).every((key) =>
        [
          "index",
          "kind",
          "distance_m",
          "duration_sec",
          "average_pace",
          "avg_hr",
          "max_hr",
        ].includes(key),
      ),
    );
});

test("The single FIT in an original-file ZIP has identical measurements; other files are ignored", async () => {
  const fit = fixture(training);
  const zip = zipSync({
    "activity/123456789.FIT": fit,
    "readme.txt": new TextEncoder().encode("Synthetic test fixture"),
  });
  assert.deepEqual(await decodeGarminFit(zip), await decodeGarminFit(fit));
});

test("Ordinary automatic laps remain laps; an actual rest intensity maps to recovery", async () => {
  const result = await decodeGarminFit(
    fixture([
      { totalDistance: 1000, totalTimerTime: 300 },
      { intensity: "rest", totalTimerTime: 90 },
    ]),
  );
  assert.equal(result[0].kind, "lap");
  assert.equal(result[1].kind, "recovery");
  assert.equal(result[1].duration_sec, 90);
  assert.equal(result[1].distance_m, undefined);
});

test("Lap order follows recorded message indices rather than planned workout instructions", async () => {
  const result = await decodeGarminFit(
    fixture([
      { messageIndex: 2, intensity: "cooldown", totalDistance: 800 },
      { messageIndex: 0, intensity: "warmup", totalDistance: 1000 },
      { messageIndex: 1, intensity: "active", totalDistance: 500 },
    ]),
  );
  assert.deepEqual(
    result.map((lap) => lap.kind),
    ["warmup", "work", "cooldown"],
  );
  assert.deepEqual(
    result.map((lap) => lap.distance_m),
    [1000, 500, 800],
  );
});

test("Speed-only laps use scaled m/s, preferring enhanced speed, without fabricating durations", async () => {
  const result = await decodeGarminFit(
    fixture([{ enhancedAvgSpeed: 4, avgSpeed: 2 }, { avgSpeed: 2 }]),
  );
  assert.equal(result[0].average_pace, "4:10");
  assert.equal(result[1].average_pace, "8:20");
  assert.equal(result[0].duration_sec, undefined);
});

test("Missing or FIT-invalid measurement fields stay missing instead of becoming zero", async () => {
  const result = await decodeGarminFit(
    fixture([{ avgHeartRate: 255, maxHeartRate: 255 }]),
  );
  assert.deepEqual(result, [{ index: 1, kind: "lap" }]);
});

test("Valid files without recorded laps or archives without FIT return unsupported empty results", async () => {
  assert.deepEqual(await decodeGarminFit(fixture()), []);
  assert.deepEqual(
    await decodeGarminFit(
      zipSync({
        "activity.tcx": new TextEncoder().encode("synthetic unsupported data"),
      }),
    ),
    [],
  );
});

test("Workout instructions in a FIT file never become recorded interval results", async () => {
  const encoder = new Encoder();
  const instruction = {
    messageIndex: 0,
    intensity: "active",
    durationType: "time",
    durationValue: 300_000,
  };
  encoder.onMesg(Profile.MesgNum.WORKOUT_STEP, instruction as Mesg);
  assert.deepEqual(await decodeGarminFit(encoder.close()), []);
});

test("Corrupt FIT CRCs, empty files, arbitrary bytes and multiple FIT entries are rejected safely", async () => {
  const damaged = fixture(training);
  damaged[damaged.length - 1] ^= 0xff;
  for (const input of [
    new Uint8Array(),
    new Uint8Array([1, 2, 3]),
    damaged,
    zipSync({ "a.fit": fixture(), "b.fit": fixture() }),
  ]) {
    await assert.rejects(
      decodeGarminFit(input),
      (error: unknown) =>
        error instanceof GarminFitError &&
        error.code === "invalid_fit" &&
        !error.message.includes("a.fit"),
    );
  }
});

test("A corrupt ZIP CRC and trailing bytes after a valid FIT are rejected", async () => {
  const fit = fixture(training);
  const trailing = new Uint8Array(fit.length + 1);
  trailing.set(fit);
  await assert.rejects(decodeGarminFit(trailing), GarminFitError);
  const zip = zipSync({ "test.fit": fit });
  for (let index = 0; index + 46 < zip.length; index++) {
    if (
      zip[index] === 80 &&
      zip[index + 1] === 75 &&
      zip[index + 2] === 1 &&
      zip[index + 3] === 2
    ) {
      zip[index + 16] ^= 1;
      break;
    }
  }
  await assert.rejects(decodeGarminFit(zip), GarminFitError);
});

test("Oversized compressed input, ZIP expansion bombs and more than 500 laps are rejected", async () => {
  const largeZip = new Uint8Array(8 * 1024 * 1024 + 1);
  largeZip.set([80, 75]);
  const bomb = zipSync(
    { "oversized.fit": new Uint8Array(12 * 1024 * 1024 + 1) },
    { level: 9 },
  );
  for (const input of [
    largeZip,
    bomb,
    fixture(Array.from({ length: 501 }, () => ({ totalTimerTime: 1 }))),
  ]) {
    await assert.rejects(
      decodeGarminFit(input),
      (error: unknown) =>
        error instanceof GarminFitError && error.code === "too_large",
    );
  }
});

test("Only two workers are admitted concurrently; excess requests fail transiently and slots are released", async () => {
  const fit = fixture(training);
  const first = decodeGarminFit(fit),
    second = decodeGarminFit(fit),
    busy = decodeGarminFit(fit);
  await assert.rejects(
    busy,
    (error: unknown) =>
      error instanceof GarminFitError && error.code === "busy",
  );
  assert.equal((await first).length, 5);
  assert.equal((await second).length, 5);
  assert.equal(
    (await decodeGarminFit(fit)).length,
    5,
    "worker slots are released after completion",
  );
});
