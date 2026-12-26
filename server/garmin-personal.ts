import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { resolve } from "node:path";
import type {
  GarminActivity,
  GarminActivityDetails,
  GarminWellnessDay,
} from "../shared/garmin.js";
import type { ResultInput, ResultInterval } from "../shared/model.js";
import { isDate } from "../shared/validation.js";
import { decodeGarminDetails, GarminFitError } from "./garmin-fit.js";

export type GarminErrorCode =
  | "cooldown"
  | "authentication"
  | "rate_limited"
  | "connection"
  | "invalid_response"
  | "configuration"
  | "cancelled"
  | "conflict"
  | "not_found";
const messages: Record<GarminErrorCode, string> = {
  cooldown: "Подождите 30 секунд перед следующей попыткой подключения Garmin.",
  authentication:
    "Garmin отклонил API-ключ. Создайте новый ключ и подключитесь снова.",
  rate_limited:
    "Garmin ограничил запросы. Синхронизация возобновится после паузы.",
  connection: "Не удалось связаться с Garmin. Повторите синхронизацию позже.",
  invalid_response: "Garmin вернул данные в неподдерживаемом формате.",
  configuration: "Не удалось открыть защищённое хранилище ключей Garmin.",
  cancelled: "Подключение Garmin отменено.",
  conflict: "Результат уже заполнен или активность уже привязана.",
  not_found: "Тренировка или активность не найдена.",
};
export class GarminError extends Error {
  constructor(
    readonly code: GarminErrorCode,
    readonly httpStatus: number,
    readonly retryAt?: number,
  ) {
    super(messages[code]);
    this.name = "GarminError";
  }
}

function parseServerKey(encoded: string): Buffer {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded))
    throw new GarminError("configuration", 503);
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32 || key.toString("base64") !== encoded)
    throw new GarminError("configuration", 503);
  return key;
}

/** AES-GCM is used through Node's established crypto implementation; AAD binds each key to its owner. */
export class GarminKeyVault {
  private readonly key: Buffer;
  constructor(dataDir: string, injected?: Uint8Array) {
    if (injected) {
      if (injected.byteLength !== 32)
        throw new GarminError("configuration", 503);
      this.key = Buffer.from(injected);
      return;
    }
    if (process.env.GARMIN_ENCRYPTION_KEY) {
      this.key = parseServerKey(process.env.GARMIN_ENCRYPTION_KEY);
      return;
    }
    const directory = resolve(dataDir),
      filename = resolve(directory, "garmin-encryption.key");
    try {
      mkdirSync(directory, { recursive: true });
      if (!existsSync(filename)) {
        const generated = randomBytes(32);
        let fd: number | undefined;
        try {
          fd = openSync(filename, "wx", 0o600);
          writeFileSync(fd, generated);
          fsyncSync(fd);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        } finally {
          if (fd !== undefined) closeSync(fd);
          generated.fill(0);
        }
      }
      const info = lstatSync(filename);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== 32)
        throw new Error();
      if (process.platform !== "win32") chmodSync(filename, 0o600);
      this.key = readFileSync(filename);
      if (this.key.length !== 32) throw new Error();
    } catch {
      throw new GarminError("configuration", 503);
    }
  }
  encrypt(userId: string, plaintext: string): string {
    const nonce = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", this.key, nonce);
    cipher.setAAD(Buffer.from(userId, "utf8"));
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    return [
      "v1",
      nonce.toString("base64url"),
      cipher.getAuthTag().toString("base64url"),
      ciphertext.toString("base64url"),
    ].join(".");
  }
  decrypt(userId: string, envelope: string): string {
    try {
      const [version, nonce, tag, encrypted, extra] = envelope.split(".");
      if (
        version !== "v1" ||
        !nonce ||
        !tag ||
        !encrypted ||
        extra !== undefined
      )
        throw new Error();
      const iv = Buffer.from(nonce, "base64url"),
        authTag = Buffer.from(tag, "base64url");
      if (iv.length !== 12 || authTag.length !== 16) throw new Error();
      const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
      decipher.setAAD(Buffer.from(userId, "utf8"));
      decipher.setAuthTag(authTag);
      return Buffer.concat([
        decipher.update(Buffer.from(encrypted, "base64url")),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      throw new GarminError("configuration", 503);
    }
  }
  close(): void {
    this.key.fill(0);
  }
}

const ORIGIN = "https://personal.connectapi.garmin.com";
const TOKEN_PATH =
  "/personalapitoken-service/personal-api/personal-api-key/token";
const DAY = 86400000;
type Json = Record<string, unknown>;
export const object = (value: unknown): Json =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
export function metric(
  value: unknown,
  min: number,
  max: number,
): number | undefined {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
    ? value
    : undefined;
}
const rounded = (value: unknown, min: number, max: number) => {
  const number = metric(value, min, max);
  return number === undefined ? undefined : Math.round(number);
};
function jwtExpiry(token: string): number | undefined {
  try {
    const parts = token.split(".");
    if (parts.length !== 3 || parts[1].length > 16000) return;
    return metric(
      object(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")))
        .exp,
      0,
      253402300799,
    );
  } catch {
    return;
  }
}
export function validateGarminApiKey(value: unknown): string {
  if (typeof value !== "string") throw new GarminError("authentication", 400);
  const key = value.trim();
  if (!/^[\x21-\x7e]{8,4096}$/.test(key))
    throw new GarminError("authentication", 400);
  return key;
}
export interface GarminBearer {
  token: string;
  expiresAt: number;
}
export function normalizeGarminActivity(raw: unknown): GarminActivity | null {
  const data = object(raw),
    summary = Object.keys(object(data.summaryDTO)).length
      ? object(data.summaryDTO)
      : data;
  const id =
    typeof data.activityId === "string"
      ? data.activityId
      : typeof data.activityId === "number" &&
          Number.isSafeInteger(data.activityId)
        ? String(data.activityId)
        : "";
  if (!/^[1-9]\d{0,19}$/.test(id)) return null;
  const local =
    typeof summary.startTimeLocal === "string" ? summary.startTimeLocal : "";
  const gmt =
    typeof summary.startTimeGMT === "string" ? summary.startTimeGMT : "";
  const localDate = local.slice(0, 10);
  // Never invent an activity's LOCAL date from the server/UTC calendar.
  if (
    !isDate(localDate) ||
    !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/.test(local)
  )
    return null;
  const stamp = gmt.replace(" ", "T");
  const parsed = Date.parse(
    stamp && !/(?:Z|[+-]\d{2}:\d{2})$/i.test(stamp) ? stamp + "Z" : stamp,
  );
  const started = Number.isFinite(parsed)
    ? new Date(parsed).toISOString()
    : local.replace(" ", "T");
  const type = object(data.activityType ?? data.activityTypeDTO).typeKey;
  const sport =
    typeof type === "string" &&
    /^(?:running|street_running|trail_running|treadmill_running|indoor_running|track_running|ultra_run|ultra_running|virtual_run|virtual_running|obstacle_run|obstacle_running)$/.test(
      type,
    )
      ? "running"
      : "other";
  const result: ResultInput = {
    fully_completed: true,
    source: "garmin",
    garmin_activity_id: id,
    garmin_started_at: started,
  };
  const distance = metric(summary.distance, 0, 1000000),
    duration =
      metric(summary.duration, 0, 604800) ??
      metric(summary.elapsedDuration, 0, 604800);
  if (distance !== undefined) result.distance_km = Math.round(distance) / 1000;
  if (duration !== undefined) result.duration_sec = Math.round(duration);
  if (distance && duration) {
    const seconds = Math.round((duration * 1000) / distance);
    if (seconds > 0 && seconds <= 59999)
      result.average_pace = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }
  const avg = rounded(summary.averageHR, 20, 250),
    max = rounded(summary.maxHR, 20, 250);
  if (avg !== undefined) result.avg_hr = avg;
  if (max !== undefined && (avg === undefined || max >= avg))
    result.max_hr = max;
  const cadence = rounded(
      summary.averageRunningCadenceInStepsPerMinute ??
        summary.averageRunCadence,
      1,
      300,
    ),
    calories = rounded(summary.calories, 0, 100000);
  if (sport === "running" && cadence !== undefined) result.cadence = cadence;
  if (calories !== undefined) result.calories = calories;
  return {
    id,
    name:
      typeof data.activityName === "string"
        ? data.activityName.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 160) ||
          "Активность Garmin"
        : "Активность Garmin",
    started_at: started,
    local_date: localDate,
    sport,
    result,
    matched_workout_id: null,
    match_reason: null,
  };
}

export class GarminPersonalClient {
  constructor(
    private readonly request: typeof fetch = globalThis.fetch,
    private readonly now: () => number = Date.now,
  ) {}
  private async raw(
    path: string,
    authorization: string,
    signal: AbortSignal,
    options: { token?: boolean; binary?: boolean; optional?: boolean } = {},
  ): Promise<Uint8Array | null> {
    if (signal.aborted) throw new GarminError("cancelled", 409);
    const timer = AbortSignal.timeout(20000),
      combined = AbortSignal.any([signal, timer]);
    const cap = options.binary
      ? 8 * 1024 * 1024
      : options.token
        ? 32768
        : 4 * 1024 * 1024;
    try {
      const response = await this.request(ORIGIN + path, {
        method: options.token ? "POST" : "GET",
        headers: {
          Accept: options.token
            ? "*/*"
            : options.binary
              ? "*/*"
              : "application/json",
          Authorization: authorization,
        },
        redirect: "error",
        cache: "no-store",
        signal: combined,
      });
      const release = () => {
        void response.body?.cancel().catch(() => undefined);
      };
      if (combined.aborted) {
        release();
        throw new GarminError(
          signal.aborted ? "cancelled" : "connection",
          signal.aborted ? 409 : 502,
        );
      }
      if (response.status === 401 || response.status === 403) {
        release();
        throw new GarminError("authentication", 401);
      }
      if (response.status === 429) {
        release();
        const header = (response.headers.get("retry-after") || "").slice(
          0,
          128,
        );
        const delay = /^\d+$/.test(header)
          ? Number(header) * 1000
          : Date.parse(header) - this.now();
        throw new GarminError(
          "rate_limited",
          429,
          this.now() +
            Math.max(
              300000,
              Number.isFinite(delay) ? Math.min(delay, DAY * 7) : 300000,
            ),
        );
      }
      if (
        options.optional &&
        (response.status === 404 || response.status === 204)
      ) {
        release();
        return null;
      }
      if (!response.ok || response.redirected) {
        release();
        throw new GarminError("connection", 502);
      }
      const length = Number(response.headers.get("content-length"));
      if (Number.isFinite(length) && length > cap) {
        release();
        throw new GarminError("invalid_response", 502);
      }
      if (!response.body) return new Uint8Array();
      const reader = response.body.getReader(),
        chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (combined.aborted)
            throw new GarminError(
              signal.aborted ? "cancelled" : "connection",
              502,
            );
          if (part.done) break;
          size += part.value.length;
          if (size > cap) {
            await reader.cancel();
            throw new GarminError("invalid_response", 502);
          }
          chunks.push(part.value);
        }
      } finally {
        reader.releaseLock();
      }
      return Buffer.concat(chunks, size);
    } catch (error) {
      if (error instanceof GarminError) throw error;
      throw new GarminError(
        signal.aborted ? "cancelled" : "connection",
        signal.aborted ? 409 : 502,
      );
    }
  }
  private async json(
    path: string,
    token: string,
    signal: AbortSignal,
    optional = false,
  ): Promise<unknown> {
    const bytes = await this.raw(path, `Bearer ${token}`, signal, { optional });
    if (bytes === null) return null;
    try {
      return JSON.parse(Buffer.from(bytes).toString("utf8"));
    } catch {
      throw new GarminError("invalid_response", 502);
    }
  }
  async exchange(apiKey: string, signal: AbortSignal): Promise<GarminBearer> {
    const bytes = await this.raw(
      TOKEN_PATH,
      `ApiKey ${validateGarminApiKey(apiKey)}`,
      signal,
      { token: true },
    );
    const text = Buffer.from(bytes!).toString("utf8").trim();
    let token = text,
      reportedExpiry: number | undefined,
      plain = true;
    if (text.startsWith("{") || text.startsWith('"')) {
      plain = false;
      try {
        const parsed = JSON.parse(text),
          data = object(parsed);
        token =
          typeof parsed === "string"
            ? parsed
            : String(
                data.access_token ??
                  data.accessToken ??
                  data.bearerToken ??
                  data.token ??
                  "",
              );
        reportedExpiry = metric(data.expires_in ?? data.expiresIn, 1, 86400);
      } catch {
        throw new GarminError("invalid_response", 502);
      }
    }
    if (!/^[A-Za-z0-9._~+\/-]{8,16384}=*$/.test(token))
      throw new GarminError("invalid_response", 502);
    if (
      plain &&
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)
    )
      throw new GarminError("invalid_response", 502);
    const exp = jwtExpiry(token),
      expiresAt = Math.min(
        this.now() + DAY,
        reportedExpiry === undefined
          ? Infinity
          : this.now() + reportedExpiry * 1000,
        exp === undefined ? Infinity : exp * 1000,
      );
    if (expiresAt <= this.now()) throw new GarminError("authentication", 401);
    return { token, expiresAt };
  }
  async activities(
    token: string,
    from: string,
    to: string,
    signal: AbortSignal,
  ): Promise<GarminActivity[]> {
    const found = new Map<string, GarminActivity>();
    for (let offset = 0; offset < 200; offset += 50) {
      const query = new URLSearchParams({
        start: String(offset),
        limit: "50",
        startDate: from,
        endDate: to,
        sortOrder: "desc",
        excludeChildren: "true",
      });
      const page = await this.json(
        `/activitylist-service/activities/search/activities?${query}`,
        token,
        signal,
      );
      if (!Array.isArray(page) || page.length > 200)
        throw new GarminError("invalid_response", 502);
      for (const raw of page.slice(0, 50)) {
        const activity = normalizeGarminActivity(raw);
        if (
          activity &&
          activity.local_date >= from &&
          activity.local_date <= to
        )
          found.set(activity.id, activity);
      }
      if (page.length < 50) break;
    }
    return [...found.values()];
  }
  async details(
    token: string,
    id: string,
    signal: AbortSignal,
  ): Promise<GarminActivityDetails | undefined> {
    let bytes: Uint8Array | null;
    try {
      bytes = await this.raw(
        `/download-service/files/activity/${encodeURIComponent(id)}`,
        `Bearer ${token}`,
        signal,
        { binary: true, optional: true },
      );
    } catch (error) {
      if (error instanceof GarminError && error.code === "invalid_response")
        return;
      throw error;
    }
    if (bytes === null) return;
    if (signal.aborted) throw new GarminError("cancelled", 409);
    let abortDecode: (() => void) | undefined;
    try {
      const cancelled = new Promise<never>((_resolve, reject) => {
        abortDecode = () => reject(new GarminError("cancelled", 409));
        signal.addEventListener("abort", abortDecode, { once: true });
        if (signal.aborted) abortDecode();
      });
      // The decoder has its own CPU timeout; abandoning optional enrichment must not wait for it.
      return await Promise.race([decodeGarminDetails(bytes), cancelled]);
    } catch (error) {
      if (error instanceof GarminError) throw error;
      if (
        error instanceof GarminFitError &&
        ["invalid_fit", "too_large"].includes(error.code)
      )
        return;
      throw new GarminError("connection", 502);
    } finally {
      if (abortDecode) signal.removeEventListener("abort", abortDecode);
    }
  }
  async intervals(
    token: string,
    id: string,
    signal: AbortSignal,
  ): Promise<ResultInterval[] | undefined> {
    const details = await this.details(token, id, signal);
    return details?.intervals.length ? details.intervals : undefined;
  }
  async wellness(
    token: string,
    from: string,
    to: string,
    signal: AbortSignal,
  ): Promise<GarminWellnessDay[]> {
    const steps = await this.json(
      `/usersummary-service/stats/steps/daily/${from}/${to}`,
      token,
      signal,
      true,
    );
    const sleep = await this.json(
      `/sleep-service/sleep/dailySleepSummariesByDate?${new URLSearchParams({ startDate: from, endDate: to })}`,
      token,
      signal,
      true,
    );
    if (
      (steps !== null && !Array.isArray(steps)) ||
      (sleep !== null && !Array.isArray(sleep))
    )
      throw new GarminError("invalid_response", 502);
    const days = new Map<string, GarminWellnessDay>();
    const day = (date: string) => {
      if (!days.has(date))
        days.set(date, {
          date,
          steps: null,
          sleep_seconds: null,
          sleep_score: null,
        });
      return days.get(date)!;
    };
    for (const raw of (steps || []) as unknown[]) {
      const data = object(raw),
        date = String(data.calendarDate || "");
      if (isDate(date) && date >= from && date <= to)
        day(date).steps = rounded(data.totalSteps, 0, 1000000) ?? null;
    }
    for (const raw of (sleep || []) as unknown[]) {
      const data = object(raw),
        date = String(data.calendarDate || "");
      if (isDate(date) && date >= from && date <= to) {
        const item = day(date);
        item.sleep_seconds = rounded(data.sleepTimeSeconds, 0, 86400) ?? null;
        item.sleep_score =
          rounded(object(object(data.sleepScores).overall).value, 0, 100) ??
          null;
      }
    }
    return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  }
}

export { createGarminPersonalService } from "./garmin-sync.js";
export type { GarminServiceOptions } from "./garmin-sync.js";
