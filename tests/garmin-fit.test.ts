import test from "node:test";
import assert from "node:assert/strict";
import { Encoder, Profile, type Mesg } from "@garmin/fitsdk";
import { zipSync } from "fflate";
import {
  decodeGarminFit,
  decodeGarminDetails,
  GarminFitError,
} from "../server/garmin-fit.js";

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

function detailedFixture(
  records: TestLap[] = [],
  laps: TestLap[] = [],
  session: TestLap | false = { sport: "running", startAt: 0 },
): Uint8Array {
  const encoder = new Encoder(),
    epoch = Date.parse("2026-01-02T08:00:00Z");
  const write = (type: number, fields: TestLap) =>
    encoder.onMesg(type, fields as Mesg);
  write(Profile.MesgNum.FILE_ID, {
    type: "activity",
    manufacturer: "development",
    product: 1,
    timeCreated: new Date(epoch),
  });
  for (const { at, ...record } of records)
    write(Profile.MesgNum.RECORD, {
      ...(typeof at === "number"
        ? { timestamp: new Date(epoch + at * 1000) }
        : {}),
      ...record,
    });
  laps.forEach(({ startAt, endAt, ...lap }, index) =>
    write(Profile.MesgNum.LAP, {
      messageIndex: index,
      ...(typeof startAt === "number"
        ? { startTime: new Date(epoch + startAt * 1000) }
        : {}),
      ...(typeof endAt === "number"
        ? { timestamp: new Date(epoch + endAt * 1000) }
        : {}),
      ...lap,
    }),
  );
  // Sessions normally occur after records in an activity file.
  if (session !== false) {
    const { startAt = 0, ...fields } = session;
    write(Profile.MesgNum.SESSION, {
      startTime: new Date(epoch + Number(startAt) * 1000),
      ...fields,
    });
  }
  write(Profile.MesgNum.COURSE, { name: "PRIVATE_ROUTE_NAME" });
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
          "start_offset_sec",
          "end_offset_sec",
          "elapsed_sec",
          "avg_cadence",
          "max_cadence",
          "avg_power_w",
          "max_power_w",
          "ascent_m",
          "descent_m",
          "avg_altitude_m",
          "min_altitude_m",
          "max_altitude_m",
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
  assert.deepEqual(result, [
    { index: 1, kind: "lap", start_offset_sec: 0, end_offset_sec: 600 },
  ]);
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

test("Detailed FIT metrics use running cycles plus fractional cadence and prefer enhanced altitude/speed", async () => {
  const details = await decodeGarminDetails(
    detailedFixture(
      [
        {
          at: 0,
          cadence: 85,
          fractionalCadence: 0.5,
          enhancedSpeed: 4,
          speed: 2,
          enhancedAltitude: 315.4,
          altitude: 100,
          power: 250,
          heartRate: 150,
          distance: 0,
          positionLat: 123456789,
          positionLong: 234567890,
        },
        {
          at: 10,
          cadence: 90,
          fractionalCadence: 0.25,
          power: 300,
          heartRate: 160,
          distance: 40,
        },
      ],
      [
        {
          startAt: 0,
          endAt: 10,
          intensity: "active",
          totalDistance: 40,
          totalTimerTime: 10,
          totalElapsedTime: 10,
          avgCadence: 85,
          avgFractionalCadence: 0.5,
          maxCadence: 90,
          maxFractionalCadence: 0.25,
          avgPower: 250,
          maxPower: 300,
          totalAscent: 30,
          totalDescent: 20,
          enhancedAvgAltitude: 315.4,
          avgAltitude: 100,
          enhancedMinAltitude: 300,
          enhancedMaxAltitude: 330,
        },
      ],
    ),
  );
  assert.equal(details.version, 1);
  assert.equal(details.recorded_samples, 2);
  assert.equal(details.samples[0].cadence, 171);
  assert.equal(details.samples[1].cadence, 180.5);
  assert.equal(details.samples[0].speed_mps, 4);
  assert.ok(Math.abs(details.samples[0].altitude_m! - 315.4) < 1e-6);
  assert.equal(details.intervals[0].avg_cadence, 171);
  assert.equal(details.intervals[0].max_cadence, 180.5);
  assert.equal(details.intervals[0].avg_power_w, 250);
  assert.equal(details.intervals[0].max_power_w, 300);
  assert.equal(details.intervals[0].ascent_m, 30);
  assert.equal(details.intervals[0].descent_m, 20);
  assert.equal(details.intervals[0].min_altitude_m, 300);
  assert.equal(details.intervals[0].max_altitude_m, 330);
  const serialized = JSON.stringify(details);
  for (const forbidden of [
    "position",
    "123456789",
    "234567890",
    "PRIVATE_ROUTE_NAME",
    "latitude",
    "longitude",
  ])
    assert.ok(!serialized.includes(forbidden));
});

test("Elapsed windows follow recorded timestamps and paused time, never cumulative timer duration", async () => {
  const details = await decodeGarminDetails(
    detailedFixture(
      [
        { at: 120, heartRate: 160 },
        { at: 0, heartRate: 130 },
        { at: 30, heartRate: 140 },
        { at: 30, power: 200 },
        { at: 90, speed: 0 },
        { at: 200, heartRate: 150 },
      ],
      [
        { startAt: 0, endAt: 90, totalTimerTime: 60, totalElapsedTime: 90 },
        { startAt: 120, endAt: 200, totalTimerTime: 80, totalElapsedTime: 80 },
      ],
    ),
  );
  assert.equal(details.intervals[0].duration_sec, 60);
  assert.equal(details.intervals[0].elapsed_sec, 90);
  assert.equal(details.intervals[0].start_offset_sec, 0);
  assert.equal(details.intervals[0].end_offset_sec, 90);
  assert.equal(details.intervals[1].start_offset_sec, 120);
  assert.equal(details.intervals[1].end_offset_sec, 200);
  assert.deepEqual(
    details.samples.map((point) => point.elapsed_sec),
    [0, 30, 90, 120, 200],
  );
  assert.equal(details.samples[1].heart_rate, 140);
  assert.equal(details.samples[1].power_w, 200);
  assert.equal(details.recorded_samples, 6);
});

test("Zero measurements survive while missing timestamps/HR and unknown cadence units are not fabricated", async () => {
  const details = await decodeGarminDetails(
    detailedFixture(
      [
        {
          at: 0,
          speed: 0,
          power: 0,
          altitude: 0,
          cadence: 0,
          heartRate: 255,
          distance: 0,
        },
        { heartRate: 150 },
      ],
      [
        {
          totalTimerTime: 0,
          totalElapsedTime: 0,
          avgCadence: 0,
          avgFractionalCadence: 0,
          maxCadence: 0,
          avgPower: 0,
          maxPower: 0,
          totalAscent: 0,
          totalDescent: 0,
          avgAltitude: 0,
        },
      ],
    ),
  );
  assert.equal(details.samples.length, 1);
  assert.equal(details.recorded_samples, 2);
  assert.deepEqual(details.samples[0], {
    elapsed_sec: 0,
    distance_m: 0,
    speed_mps: 0,
    power_w: 0,
    altitude_m: 0,
    cadence: 0,
  });
  assert.equal(details.intervals[0].avg_cadence, 0);
  assert.equal(details.intervals[0].avg_power_w, 0);
  assert.equal(details.intervals[0].start_offset_sec, undefined);
  assert.equal(details.intervals[0].end_offset_sec, undefined);
  const cycling = await decodeGarminDetails(
    detailedFixture([{ at: 0, cadence: 85 }], [{ avgCadence: 85 }], {
      sport: "cycling",
      startAt: 0,
    }),
  );
  assert.equal(cycling.samples[0].cadence, undefined);
  assert.equal(cycling.intervals[0].avg_cadence, undefined);
});

test("Valid legacy values are used when enhanced fields exceed bounds, and absent clocks never become timer-based windows", async () => {
  const details = await decodeGarminDetails(
    detailedFixture(
      [
        {
          at: 10,
          enhancedSpeed: 150,
          speed: 3,
          enhancedAltitude: 20000,
          altitude: 25,
        },
      ],
      [
        {
          enhancedAvgAltitude: 20000,
          avgAltitude: 30,
          avgPower: 6000,
          totalTimerTime: 60,
        },
      ],
      false,
    ),
  );
  assert.equal(details.samples[0].elapsed_sec, 0);
  assert.equal(details.samples[0].speed_mps, 3);
  assert.equal(details.samples[0].altitude_m, 25);
  assert.equal(details.intervals[0].avg_altitude_m, 30);
  assert.equal(details.intervals[0].avg_power_w, undefined);
  assert.equal(details.intervals[0].start_offset_sec, undefined);
  assert.equal(details.intervals[0].end_offset_sec, undefined);
  const withoutClocks = await decodeGarminDetails(
    detailedFixture(
      [],
      [{ totalTimerTime: 60 }, { totalTimerTime: 120 }],
      false,
    ),
  );
  assert.ok(
    withoutClocks.intervals.every(
      (interval) =>
        interval.start_offset_sec === undefined &&
        interval.end_offset_sec === undefined,
    ),
  );
});

test("A bounded time series preserves real points, endpoints, lap boundary points and gaps without 1Hz interpolation", async () => {
  const records = Array.from({ length: 7005 }, (_, index) => ({
    at: index * 2,
    distance: index * 3,
    heartRate: 120 + (index % 20),
  }));
  const details = await decodeGarminDetails(
    detailedFixture(records, [{ startAt: 246, endAt: 248, totalTimerTime: 2 }]),
  );
  assert.equal(details.recorded_samples, 7005);
  assert.equal(details.samples.length, 5000);
  assert.equal(details.samples[0].elapsed_sec, 0);
  assert.equal(details.samples.at(-1)?.elapsed_sec, 14008);
  assert.ok(details.samples.some((point) => point.elapsed_sec === 246));
  assert.ok(details.samples.some((point) => point.elapsed_sec === 248));
  assert.ok(
    details.samples.every(
      (point, index) =>
        point.elapsed_sec % 2 === 0 &&
        point.distance_m === (point.elapsed_sec / 2) * 3 &&
        (!index || point.elapsed_sec > details.samples[index - 1].elapsed_sec),
    ),
  );
});
