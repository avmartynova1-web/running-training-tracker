import test from "node:test";
import assert from "node:assert/strict";
import { validateGarminDetails, validateResult } from "../shared/validation.js";

const details = () => ({
  version: 1,
  recorded_samples: 3,
  intervals: [
    {
      index: 1,
      start_offset_sec: 0,
      end_offset_sec: 100,
      duration_sec: 80,
      elapsed_sec: 100,
      avg_cadence: 171.5,
      max_cadence: 184,
      avg_power_w: 240,
      max_power_w: 320,
      ascent_m: 0,
      descent_m: 12,
      avg_altitude_m: -2,
      min_altitude_m: -5,
      max_altitude_m: 2,
    },
  ],
  samples: [
    {
      elapsed_sec: 0,
      speed_mps: 3,
      heart_rate: 140,
      cadence: 172,
      power_w: 230,
      altitude_m: -5,
    },
    { elapsed_sec: 5, speed_mps: 0, cadence: 0, power_w: 0 },
    { elapsed_sec: 12, heart_rate: 148, altitude_m: -2 },
  ],
});

test("Detailed Garmin measurements preserve fractional cadence, pauses, zero values and altitude below sea level", () => {
  const input = details();
  assert.deepEqual(validateGarminDetails(input), input);
  assert.deepEqual(
    validateResult({
      fully_completed: true,
      source: "garmin",
      intervals: input.intervals,
    }).intervals,
    input.intervals,
  );
  assert.deepEqual(
    validateGarminDetails({
      version: 1,
      intervals: [],
      samples: [],
      recorded_samples: 0,
    }).samples,
    [],
  );
});

test("Detailed Garmin data rejects invented fields, unbounded arrays and invalid time ordering", () => {
  for (const change of [
    { samples: [{ elapsed_sec: 0, position_lat: 1 }] },
    { samples: [{ elapsed_sec: 0, altitude_m: -1001 }] },
    { samples: [{ elapsed_sec: 0, cadence: 401 }] },
    { samples: [{ elapsed_sec: 0, power_w: -1 }] },
    { samples: [{ elapsed_sec: 0, heart_rate: 999 }] },
    { samples: [{ elapsed_sec: 1 }, { elapsed_sec: 1 }] },
    { samples: [{ elapsed_sec: 5 }, { elapsed_sec: 1 }] },
    {
      samples: Array.from({ length: 5001 }, (_, elapsed_sec) => ({
        elapsed_sec,
      })),
      recorded_samples: 5001,
    },
    { recorded_samples: 1 },
    { intervals: [{ index: 1, start_offset_sec: 5, end_offset_sec: 4 }] },
  ])
    assert.throws(() => validateGarminDetails({ ...details(), ...change }));
});
