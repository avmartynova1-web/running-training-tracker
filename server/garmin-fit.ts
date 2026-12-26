import { Worker } from "node:worker_threads";
import type { ResultInterval } from "../shared/model.js";
import type { GarminActivityDetails } from "../shared/garmin.js";
import { validateGarminDetails } from "../shared/validation.js";

const MAX_ZIP_BYTES = 8 * 1024 * 1024;
const MAX_FIT_BYTES = 12 * 1024 * 1024;
const TIMEOUT_MS = 5_000;
let activeWorkers = 0;

export type GarminFitErrorCode =
  | "invalid_fit"
  | "too_large"
  | "timeout"
  | "busy"
  | "decoder_failed";

/** Safe to display: decoder exceptions, filenames and original FIT data are never exposed. */
export class GarminFitError extends Error {
  constructor(readonly code: GarminFitErrorCode) {
    super("Не удалось прочитать исходный файл активности Garmin.");
    this.name = "GarminFitError";
  }
}

// Fixed application code, not code supplied by the file. The SDK and inflater run
// outside the HTTP event loop; only whitelisted measurements cross back.
const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require("node:worker_threads");
const { crc32 } = require("node:zlib");
const MAX_FIT = 12 * 1024 * 1024;
const fail = (code = "invalid_fit") => { const error = new Error(code); error.code = code; throw error; };
let fit;
const input = workerData.bytes;

async function extractFit(bytes) {
  if (bytes.length >= 12 && bytes[8] === 46 && bytes[9] === 70 && bytes[10] === 73 && bytes[11] === 84) return bytes;
  if (bytes.length < 22 || bytes[0] !== 80 || bytes[1] !== 75) fail();
  if (bytes.length > 8 * 1024 * 1024) fail("too_large");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65_557); at--) {
    if (view.getUint32(at, true) === 0x06054b50 && at + 22 + view.getUint16(at + 20, true) === bytes.length) { end = at; break; }
  }
  if (end < 0 || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) fail();
  const count = view.getUint16(end + 10, true);
  if (count !== view.getUint16(end + 8, true)) fail();
  if (count > 64) fail("too_large");
  const directorySize = view.getUint32(end + 12, true);
  const directory = view.getUint32(end + 16, true);
  if (directory + directorySize !== end) fail(); // ZIP64 and multipart archives are unsupported.
  let at = directory, selected;
  for (let index = 0; index < count; index++) {
    if (at + 46 > end || view.getUint32(at, true) !== 0x02014b50) fail();
    const nameLength = view.getUint16(at + 28, true);
    const next = at + 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (next > end) fail();
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (/\.fit$/i.test(name)) {
      if (selected || name.length > 512 || name.includes("\0")) fail();
      const originalSize = view.getUint32(at + 24, true);
      if (!originalSize) fail();
      if (originalSize > MAX_FIT) fail("too_large");
      selected = { originalSize, compressedSize: view.getUint32(at + 20, true),
        crc: view.getUint32(at + 16, true), method: view.getUint16(at + 10, true),
        flags: view.getUint16(at + 8, true), offset: view.getUint32(at + 42, true) };
    }
    at = next;
  }
  if (at !== end) fail();
  if (!selected) return null;
  const entry = selected;
  if ((entry.flags & 1) || ![0, 8].includes(entry.method) || entry.offset + 30 > directory) fail();
  const offset = entry.offset;
  if (view.getUint32(offset, true) !== 0x04034b50 || view.getUint16(offset + 8, true) !== entry.method || (view.getUint16(offset + 6, true) & 1)) fail();
  const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
  if (start + entry.compressedSize > directory) fail();
  const compressed = bytes.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) {
    if (entry.compressedSize !== entry.originalSize) fail();
    fit = Uint8Array.from(compressed);
  } else {
    const { inflateSync } = await import(workerData.zipUrl);
    // A fixed output buffer prevents a false ZIP size from causing unbounded allocation.
    fit = inflateSync(compressed, { out: new Uint8Array(entry.originalSize) });
  }
  if (fit.length !== entry.originalSize || crc32(fit) !== entry.crc) fail();
  return fit;
}

const number = (value, min, max) => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : undefined;
const preferred = (enhanced, legacy, min, max) => number(enhanced, min, max) ?? number(legacy, min, max);
const emptyDetails = () => ({ version: 1, intervals: [], samples: [], recorded_samples: 0 });
const timestamp = value => number(value, 0, 0xfffffffe);
function cadence(base, fraction) {
  const whole = number(base, 0, 200);
  if (whole === undefined) return;
  const part = fraction === undefined ? 0 : number(fraction, 0, 0.999999999);
  if (part === undefined) return;
  return number(2 * (whole + part), 0, 400);
}
function normalizeLap(lap, index, origin, running) {
  const kind = { warmup: "warmup", active: "work", rest: "recovery", recovery: "recovery", cooldown: "cooldown" }[lap.intensity] || "lap";
  const result = { index, kind };
  const distance = number(lap.totalDistance, 0, 1_000_000);
  const duration = number(lap.totalTimerTime, 0, 604_800);
  if (distance !== undefined) result.distance_m = distance;
  if (duration !== undefined) result.duration_sec = duration;
  const elapsed = number(lap.totalElapsedTime, 0, 604_800);
  if (elapsed !== undefined) result.elapsed_sec = elapsed;
  const start = timestamp(lap.startTime), end = timestamp(lap.timestamp);
  if (origin !== undefined) {
    const offset = start === undefined ? undefined : number(start - origin, 0, 604_800);
    if (offset !== undefined) result.start_offset_sec = offset;
    const finish = end === undefined ? undefined : number(end - origin, 0, 604_800);
    if (finish !== undefined && (offset === undefined || finish >= offset)) result.end_offset_sec = finish;
  }
  const avg = number(lap.avgHeartRate, 20, 250), max = number(lap.maxHeartRate, 20, 250);
  if (avg !== undefined) result.avg_hr = Math.round(avg);
  if (max !== undefined && (avg === undefined || max >= avg)) result.max_hr = Math.round(max);
  const speed = number(lap.enhancedAvgSpeed, 0.0001, 100) ?? number(lap.avgSpeed, 0.0001, 100);
  const secondsPerKm = distance > 0 && duration > 0 ? Math.round(duration * 1000 / distance) : speed ? Math.round(1000 / speed) : 0;
  if (secondsPerKm > 0 && secondsPerKm <= 59_999) result.average_pace = Math.floor(secondsPerKm / 60) + ":" + String(secondsPerKm % 60).padStart(2, "0");
  if (lap.sport === "running" || (lap.sport === undefined && running)) {
    const avg = cadence(lap.avgCadence ?? lap.avgRunningCadence, lap.avgFractionalCadence), max = cadence(lap.maxCadence ?? lap.maxRunningCadence, lap.maxFractionalCadence);
    if (avg !== undefined) result.avg_cadence = avg;
    if (max !== undefined && (avg === undefined || max >= avg)) result.max_cadence = max;
  }
  const extras = [
    ["avg_power_w", lap.avgPower, 0, 5000], ["max_power_w", lap.maxPower, 0, 5000],
    ["ascent_m", lap.totalAscent, 0, 100000], ["descent_m", lap.totalDescent, 0, 100000],
    ["avg_altitude_m", preferred(lap.enhancedAvgAltitude, lap.avgAltitude, -1000, 15000), -1000, 15000],
    ["min_altitude_m", preferred(lap.enhancedMinAltitude, lap.minAltitude, -1000, 15000), -1000, 15000],
    ["max_altitude_m", preferred(lap.enhancedMaxAltitude, lap.maxAltitude, -1000, 15000), -1000, 15000],
  ];
  for (const [key, raw, min, max] of extras) { const value = number(raw, min, max); if (value !== undefined) result[key] = value; }
  return result;
}

function sample(raw, origin, running) {
  const elapsed = origin === undefined ? undefined : number(raw.timestamp - origin, 0, 604_800);
  if (elapsed === undefined) return;
  const result = { elapsed_sec: elapsed };
  const fields = [
    ["distance_m", raw.distance, 0, 1000000], ["heart_rate", raw.heartRate, 20, 250],
    ["speed_mps", preferred(raw.enhancedSpeed, raw.speed, 0, 100), 0, 100], ["power_w", raw.power, 0, 5000],
    ["altitude_m", preferred(raw.enhancedAltitude, raw.altitude, -1000, 15000), -1000, 15000],
  ];
  for (const [key, rawValue, min, max] of fields) { const value = number(rawValue, min, max); if (value !== undefined) result[key] = value; }
  if (running) { const value = cadence(raw.cadence, raw.fractionalCadence); if (value !== undefined) result.cadence = value; }
  return result;
}

(async () => {
  try {
    fit = await extractFit(input);
    if (!fit) { parentPort.postMessage({ ok: true, details: emptyDetails() }); return; }
    if (fit.length < 14) fail();
    if (fit.length > MAX_FIT) fail("too_large");
    const headerSize = fit[0];
    const view = new DataView(fit.buffer, fit.byteOffset, fit.byteLength);
    if (![12, 14].includes(headerSize) || view.getUint32(4, true) + headerSize + 2 !== fit.length) fail();
    const { Decoder, Stream, Profile } = await import(workerData.sdkUrl);
    const decoder = new Decoder(Stream.fromByteArray(fit));
    if (!decoder.isFIT() || !decoder.checkIntegrity()) fail();
    const laps = [], sessionStarts = [], sports = new Set(), boundaryRecords = [];
    let records = [], stride = 1, recorded = 0, earliest, latest, messageCount = 0, overLimit = false;
    const { errors } = decoder.read({ applyScaleAndOffset: true, convertTypesToStrings: true,
      convertDateTimesToDates: false, includeUnknownData: false, expandSubFields: false,
      expandComponents: false, mergeHeartRates: false, decodeMemoGlobs: false,
      mesgListener(num, message) {
        if (++messageCount > 100_000 || (num === Profile.MesgNum.LAP && laps.length >= 500)) { overLimit = true; fail("too_large"); }
        if (num === Profile.MesgNum.LAP) {
          const lap = {};
          for (const key of ["messageIndex", "startTime", "timestamp", "sport", "intensity", "totalDistance", "totalTimerTime", "totalElapsedTime", "avgHeartRate", "maxHeartRate", "enhancedAvgSpeed", "avgSpeed", "avgCadence", "avgRunningCadence", "maxCadence", "maxRunningCadence", "avgFractionalCadence", "maxFractionalCadence", "avgPower", "maxPower", "totalAscent", "totalDescent", "avgAltitude", "minAltitude", "maxAltitude", "enhancedAvgAltitude", "enhancedMinAltitude", "enhancedMaxAltitude"]) if (Object.hasOwn(message, key)) lap[key] = message[key];
          laps.push(lap);
          if (latest && timestamp(lap.startTime) !== undefined && timestamp(lap.timestamp) !== undefined && latest.timestamp >= lap.startTime && latest.timestamp <= lap.timestamp) boundaryRecords.push(latest);
          if (typeof message.sport === "string") sports.add(message.sport);
        }
        if (num === Profile.MesgNum.SESSION) {
          const started = timestamp(message.startTime);
          if (started !== undefined) sessionStarts.push(started);
          if (typeof message.sport === "string") sports.add(message.sport);
        }
        if (num === Profile.MesgNum.RECORD) {
          const ordinal = recorded++;
          const time = timestamp(message.timestamp);
          if (time !== undefined) {
            const record = { timestamp: time, ordinal };
            for (const key of ["distance", "heartRate", "speed", "enhancedSpeed", "cadence", "fractionalCadence", "power", "altitude", "enhancedAltitude"]) if (Object.hasOwn(message, key)) record[key] = message[key];
            if (!earliest || time < earliest.timestamp) earliest = record;
            if (!latest || time >= latest.timestamp) latest = record;
            if (ordinal % stride === 0) records.push(record);
            if (records.length > 10000) { stride *= 2; records = records.filter(record => record.ordinal % stride === 0); }
          }
        }
        // The SDK retains mutable messages. Keep its developer-field definitions,
        // but discard all activity/record/GPS fields immediately after reading.
        if (![Profile.MesgNum.DEVELOPER_DATA_ID, Profile.MesgNum.FIELD_DESCRIPTION].includes(num)) for (const key of Object.keys(message)) delete message[key];
      }
    });
    if (overLimit) fail("too_large");
    if (errors.length) fail();
    if (laps.every(lap => number(lap.messageIndex, 0, 4095) !== undefined) && new Set(laps.map(lap => lap.messageIndex)).size === laps.length) laps.sort((a, b) => a.messageIndex - b.messageIndex);
    else if (laps.every(lap => number(lap.startTime, 0, 0xffffffff) !== undefined)) laps.sort((a, b) => a.startTime - b.startTime);
    const knownTimes = laps.map(lap => timestamp(lap.startTime)).filter(value => value !== undefined);
    if (earliest) knownTimes.push(earliest.timestamp);
    const origin = sessionStarts.length ? Math.min(...sessionStarts) : knownTimes.length ? Math.min(...knownTimes) : undefined;
    const running = sports.size > 0 && [...sports].every(sport => sport === "running");
    if (earliest) records.push(earliest);
    if (latest) records.push(latest);
    records.push(...boundaryRecords);
    const unique = new Map();
    for (const record of records.sort((a, b) => a.timestamp - b.timestamp || a.ordinal - b.ordinal)) {
      const point = sample(record, origin, running);
      if (point) unique.set(point.elapsed_sec, { ...unique.get(point.elapsed_sec), ...point });
    }
    let samples = [...unique.values()];
    if (samples.length > 5000) {
      const all = samples, keep = new Set([0, all.length - 1]);
      // Prioritize actual observed points nearest lap boundaries; never interpolate a synthetic point.
      for (const lap of laps) for (const time of [lap.startTime, lap.timestamp]) {
        if (timestamp(time) === undefined || origin === undefined) continue;
        const target = time - origin; let low = 0, high = all.length;
        while (low < high) { const mid = (low + high) >>> 1; if (all[mid].elapsed_sec < target) low = mid + 1; else high = mid; }
        const after = Math.min(low, all.length - 1), before = Math.max(0, low - 1);
        keep.add(Math.abs(all[before].elapsed_sec - target) <= Math.abs(all[after].elapsed_sec - target) ? before : after);
      }
      const remaining = 5000 - keep.size;
      for (let index = 0; index < remaining; index++) keep.add(Math.round(index * (all.length - 1) / Math.max(1, remaining - 1)));
      for (let index = 0; index < all.length && keep.size < 5000; index++) keep.add(index);
      samples = [...keep].sort((a, b) => a - b).map(index => all[index]);
    }
    parentPort.postMessage({ ok: true, details: { version: 1, intervals: laps.map((lap, index) => normalizeLap(lap, index + 1, origin, running)), samples, recorded_samples: recorded } });
  } catch (error) {
    parentPort.postMessage({ ok: false, code: error && error.code === "too_large" ? "too_large" : "invalid_fit" });
  } finally { if (fit) fit.fill(0); input.fill(0); }
})();
`;

/**
 * Read-only, memory-only FIT/ZIP reader. Invalid, oversized or corrupt input throws
 * GarminFitError. A busy decoder throws code "busy" so callers can retry later.
 * Valid ZIPs without a FIT and FITs without laps return []. No archive entry is written to disk.
 */
export async function decodeGarminDetails(
  input: Uint8Array,
): Promise<GarminActivityDetails> {
  if (!(input instanceof Uint8Array) || input.length === 0)
    throw new GarminFitError("invalid_fit");
  const zip = input[0] === 80 && input[1] === 75;
  if (input.length > (zip ? MAX_ZIP_BYTES : MAX_FIT_BYTES))
    throw new GarminFitError("too_large");
  if (activeWorkers >= 2) throw new GarminFitError("busy");
  let sdkUrl: string, zipUrl: string;
  try {
    sdkUrl = import.meta.resolve("@garmin/fitsdk");
    zipUrl = import.meta.resolve("fflate");
  } catch {
    throw new GarminFitError("decoder_failed");
  }
  const bytes = Uint8Array.from(input);
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(WORKER_SOURCE, {
        eval: true,
        workerData: { bytes, sdkUrl, zipUrl },
        transferList: [bytes.buffer],
        resourceLimits: {
          maxOldGenerationSizeMb: 64,
          maxYoungGenerationSizeMb: 16,
          stackSizeMb: 4,
        },
        stdout: true,
        stderr: true,
      });
    } catch {
      reject(new GarminFitError("decoder_failed"));
      return;
    }
    activeWorkers++;
    worker.stdout?.resume();
    worker.stderr?.resume();
    let settled = false;
    const finish = (
      error?: GarminFitError,
      details?: GarminActivityDetails,
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const complete = () => {
        if (error) reject(error);
        else
          resolve(
            details ?? {
              version: 1,
              intervals: [],
              samples: [],
              recorded_samples: 0,
            },
          );
      };
      void worker.terminate().then(complete, complete);
    };
    const timer = setTimeout(
      () => finish(new GarminFitError("timeout")),
      TIMEOUT_MS,
    );
    worker.once("message", (value: unknown) => {
      const message = value as {
        ok?: boolean;
        details?: GarminActivityDetails;
        code?: string;
      } | null;
      if (message?.ok === true && message.details) {
        try {
          finish(undefined, validateGarminDetails(message.details));
        } catch {
          finish(new GarminFitError("invalid_fit"));
        }
      } else
        finish(
          new GarminFitError(
            message?.code === "too_large" ? "too_large" : "invalid_fit",
          ),
        );
    });
    worker.once("error", () => finish(new GarminFitError("decoder_failed")));
    worker.once("exit", () => {
      activeWorkers--;
      finish(new GarminFitError("decoder_failed"));
    });
  });
}

/** Compatibility adapter; all measurements are decoded once by the same bounded worker. */
export async function decodeGarminFit(
  input: Uint8Array,
): Promise<ResultInterval[]> {
  return (await decodeGarminDetails(input)).intervals;
}
