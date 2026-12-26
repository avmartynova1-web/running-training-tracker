import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { Store } from "./database.js";
import type {
  GarminActivity,
  GarminOverview,
  GarminConnectionStatus,
  GarminWellnessDay,
  GarminActivityDetails,
} from "../shared/garmin.js";
import type { ResultInput, ResultInterval, Workout } from "../shared/model.js";
import { validateResult, validateGarminDetails } from "../shared/validation.js";
import {
  GarminError,
  GarminKeyVault,
  GarminPersonalClient,
  validateGarminApiKey,
  type GarminBearer,
} from "./garmin-personal.js";

export interface GarminServiceOptions {
  store: Store;
  dataDir: string;
  fetch?: typeof fetch;
  now?: () => number;
  encryptionKey?: Uint8Array;
  /** Server-side limit for optional FIT enrichment, independent of the injected calendar clock. */
  fitBudgetMs?: number;
}
interface ConnectionRow {
  user_id: string;
  encrypted_api_key: string;
  generation: string;
  state: Exclude<GarminConnectionStatus["state"], "disconnected" | "syncing">;
  last_attempt_at: string | null;
  last_sync_at: string | null;
  next_sync_at: string | null;
  error: string | null;
}
interface ActivityRow {
  id: string;
  name: string;
  started_at: string;
  local_date: string;
  sport: "running" | "other";
  result_json: string;
  matched_workout_id: string | null;
  match_reason: string | null;
  fit_checked_at: string | null;
  fit_details_version: number;
  details_json?: string | null;
}
type Flight = {
  generation: string;
  controller: AbortController;
  promise: Promise<GarminOverview>;
};
const DAY = 86400000;
// Overview/inbox reads deliberately avoid the potentially large time-series JSON column.
const ACTIVITY_COLUMNS =
  "id,name,started_at,local_date,sport,result_json,matched_workout_id,match_reason,fit_checked_at,fit_details_version";
function enrichIntervals(
  existing: ResultInterval[] = [],
  incoming: ResultInterval[] = [],
): ResultInterval[] {
  const merged = new Map(
    existing.map((interval) => [interval.index, { ...interval }]),
  );
  for (const interval of incoming) {
    if (!merged.has(interval.index) && merged.size >= 500) continue;
    merged.set(interval.index, { ...interval, ...merged.get(interval.index) });
  }
  return [...merged.values()].sort((a, b) => a.index - b.index);
}

export function createGarminPersonalService(options: GarminServiceOptions) {
  const { store } = options,
    db = store.db,
    now = options.now ?? Date.now;
  const vault = new GarminKeyVault(options.dataDir, options.encryptionKey),
    client = new GarminPersonalClient(options.fetch, now);
  const tokens = new Map<string, GarminBearer & { generation: string }>(),
    flights = new Map<string, Flight>();
  const connects = new Map<string, AbortController>(),
    epochs = new Map<string, number>();
  let closed = false;
  const iso = () => new Date(now()).toISOString();
  const connection = (userId: string) =>
    db
      .prepare("SELECT * FROM garmin_connections WHERE user_id=?")
      .get(userId) as unknown as ConnectionRow | undefined;
  const backoff = (userId: string): number => {
    const row = db
      .prepare("SELECT retry_at FROM garmin_backoff WHERE user_id=?")
      .get(userId) as { retry_at: string } | undefined;
    return row ? Date.parse(row.retry_at) : 0;
  };
  const assertActive = (
    userId: string,
    generation: string,
    signal: AbortSignal,
  ) => {
    if (
      closed ||
      signal.aborted ||
      connection(userId)?.generation !== generation
    )
      throw new GarminError("cancelled", 409);
  };
  const activityRows = (userId: string, limit = 200) =>
    db
      .prepare(
        `SELECT ${ACTIVITY_COLUMNS} FROM garmin_activities WHERE user_id=? ORDER BY local_date DESC,started_at DESC,id LIMIT ?`,
      )
      .all(userId, limit) as unknown as ActivityRow[];
  const hydrated = (row: ActivityRow): GarminActivity => ({
    id: row.id,
    name: row.name,
    started_at: row.started_at,
    local_date: row.local_date,
    sport: row.sport,
    result: JSON.parse(row.result_json) as ResultInput,
    matched_workout_id: row.matched_workout_id,
    match_reason:
      row.sport === "running" && row.fit_details_version < 1
        ? `${row.match_reason ? row.match_reason + " " : ""}Подробные данные FIT будут загружены при следующей синхронизации.`
        : row.match_reason,
  });

  function overview(userId: string): GarminOverview {
    const row = connection(userId),
      flight = flights.get(userId),
      syncing = !!row && flight?.generation === row.generation;
    const counts = db
      .prepare(
        "SELECT COUNT(*) AS imported,COUNT(matched_workout_id) AS matched,SUM(CASE WHEN sport='running' AND matched_workout_id IS NULL THEN 1 ELSE 0 END) AS pending FROM garmin_activities WHERE user_id=?",
      )
      .get(userId) as {
      imported: number;
      matched: number;
      pending: number | null;
    };
    const until = backoff(userId);
    return {
      connection: {
        connected: !!row,
        syncing,
        state: syncing ? "syncing" : (row?.state ?? "disconnected"),
        last_attempt_at: row?.last_attempt_at ?? null,
        last_sync_at: row?.last_sync_at ?? null,
        next_sync_at:
          until > now()
            ? new Date(until).toISOString()
            : (row?.next_sync_at ?? null),
        error: row?.error ?? null,
        imported: counts.imported,
        matched: counts.matched,
        pending_count: counts.pending ?? 0,
      },
      activities: activityRows(userId).map(hydrated),
      wellness: db
        .prepare(
          "SELECT date,steps,sleep_seconds,sleep_score FROM garmin_wellness WHERE user_id=? ORDER BY date DESC LIMIT 7",
        )
        .all(userId) as unknown as GarminWellnessDay[],
    };
  }
  function persistBackoff(userId: string, retryAt: number): void {
    const until = new Date(Math.max(backoff(userId), retryAt)).toISOString();
    db.prepare(
      "INSERT INTO garmin_backoff(user_id,retry_at) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET retry_at=excluded.retry_at",
    ).run(userId, until);
  }
  async function connect(
    userId: string,
    supplied: string,
  ): Promise<GarminOverview> {
    if (closed) throw new GarminError("cancelled", 409);
    if (backoff(userId) > now())
      throw new GarminError("rate_limited", 429, backoff(userId));
    let key = validateGarminApiKey(supplied);
    const previousAttempt = db
      .prepare(
        "SELECT last_attempt_at FROM garmin_connect_attempts WHERE user_id=?",
      )
      .get(userId) as { last_attempt_at: string } | undefined;
    if (
      previousAttempt &&
      now() - Date.parse(previousAttempt.last_attempt_at) < 30000
    )
      throw new GarminError(
        "cooldown",
        429,
        Date.parse(previousAttempt.last_attempt_at) + 30000,
      );
    db.prepare(
      "INSERT INTO garmin_connect_attempts(user_id,last_attempt_at) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET last_attempt_at=excluded.last_attempt_at",
    ).run(userId, iso());
    connects.get(userId)?.abort();
    const epoch = (epochs.get(userId) ?? 0) + 1;
    epochs.set(userId, epoch);
    const controller = new AbortController();
    connects.set(userId, controller);
    try {
      const bearer = await client.exchange(key, controller.signal);
      if (closed || controller.signal.aborted || epochs.get(userId) !== epoch)
        throw new GarminError("cancelled", 409);
      const encrypted = vault.encrypt(userId, key),
        generation = randomUUID();
      store.transaction(() => {
        db.prepare(
          "INSERT INTO garmin_connections(user_id,encrypted_api_key,generation,state) VALUES (?,?,?,'connected') ON CONFLICT(user_id) DO UPDATE SET encrypted_api_key=excluded.encrypted_api_key,generation=excluded.generation,state='connected',last_attempt_at=NULL,last_sync_at=NULL,next_sync_at=NULL,error=NULL",
        ).run(userId, encrypted, generation);
      });
      flights.get(userId)?.controller.abort();
      tokens.set(userId, { ...bearer, generation });
      return overview(userId);
    } catch (error) {
      const safe =
        error instanceof GarminError
          ? error
          : new GarminError("connection", 502);
      if (
        !closed &&
        !controller.signal.aborted &&
        epochs.get(userId) === epoch &&
        safe.code === "rate_limited"
      )
        persistBackoff(userId, safe.retryAt ?? now() + 300000);
      throw safe;
    } finally {
      key = "";
      if (connects.get(userId) === controller) connects.delete(userId);
    }
  }
  function disconnect(userId: string): void {
    epochs.set(userId, (epochs.get(userId) ?? 0) + 1);
    connects.get(userId)?.abort();
    connects.delete(userId);
    flights.get(userId)?.controller.abort();
    flights.delete(userId);
    tokens.delete(userId);
    db.prepare("DELETE FROM garmin_connections WHERE user_id=?").run(userId);
  }
  function eligible(workout: Workout): boolean {
    return (
      !workout.is_unplanned &&
      !workout.result &&
      (workout.status === "planned" || workout.status === "rescheduled")
    );
  }
  function compatible(activity: GarminActivity, workout: Workout): boolean {
    if (
      activity.sport !== "running" ||
      workout.type === "other" ||
      ((activity.result.duration_sec ?? 0) <= 0 &&
        (activity.result.distance_km ?? 0) <= 0) ||
      activity.local_date !== workout.date ||
      !eligible(workout)
    )
      return false;
    return (
      workout.distance_km === undefined ||
      workout.distance_km === 0 ||
      (activity.result.distance_km !== undefined &&
        Math.abs(activity.result.distance_km - workout.distance_km) /
          workout.distance_km <=
          0.3)
    );
  }
  function link(
    userId: string,
    activity: GarminActivity,
    workout: Workout,
    reason: string,
    allowUnplanned = false,
  ): void {
    const newUnplanned =
      allowUnplanned &&
      workout.is_unplanned &&
      !workout.result &&
      workout.status === "planned";
    if (
      activity.matched_workout_id ||
      (!eligible(workout) && !newUnplanned) ||
      activity.sport !== "running"
    )
      throw new GarminError("conflict", 409);
    const result = validateResult({
      ...activity.result,
      source: "garmin",
      fully_completed: true,
      garmin_activity_id: activity.id,
      garmin_started_at: activity.started_at,
    });
    const timestamp = iso();
    db.prepare(
      "INSERT INTO workout_results(id,workout_id,result_json,updated_at) VALUES (?,?,?,?)",
    ).run(randomUUID(), workout.id, JSON.stringify(result), timestamp);
    db.prepare(
      "UPDATE workouts SET status='completed',updated_at=? WHERE user_id=? AND id=? AND deleted_at IS NULL",
    ).run(timestamp, userId, workout.id);
    db.prepare(
      "UPDATE garmin_activities SET matched_workout_id=?,match_reason=?,updated_at=? WHERE user_id=? AND id=? AND matched_workout_id IS NULL",
    ).run(workout.id, reason, timestamp, userId, activity.id);
    store.history(workout.id, "garmin_result_added", null, null, reason);
  }
  function autoMatch(userId: string): void {
    const activities = (
      db
        .prepare(
          `SELECT ${ACTIVITY_COLUMNS} FROM garmin_activities WHERE user_id=? AND sport='running' AND matched_workout_id IS NULL ORDER BY local_date,id`,
        )
        .all(userId) as unknown as ActivityRow[]
    ).map(hydrated);
    const workouts = store.workouts(userId).filter(eligible);
    const matches = activities.map((activity) => ({
      activity,
      workouts: workouts.filter((workout) => compatible(activity, workout)),
    }));
    for (const pair of matches) {
      const target = pair.workouts[0];
      if (
        pair.workouts.length === 1 &&
        matches.filter((other) =>
          other.workouts.some((w) => w.id === target.id),
        ).length === 1
      ) {
        // Re-read within this same transaction, including any earlier links.
        const fresh = store.workout(userId, target.id);
        if (fresh && eligible(fresh))
          link(
            userId,
            pair.activity,
            fresh,
            "Автоматически: единственная подходящая пробежка и тренировка за локальную дату Garmin.",
          );
      } else {
        const reason = pair.workouts.length
          ? "Найдено несколько подходящих тренировок или пробежек; выберите связь вручную."
          : "Нет подходящей незаполненной тренировки за локальную дату Garmin.";
        db.prepare(
          "UPDATE garmin_activities SET match_reason=? WHERE user_id=? AND id=?",
        ).run(reason, userId, pair.activity.id);
      }
    }
  }
  function attach(
    userId: string,
    id: string,
    workoutId: string,
  ): GarminOverview {
    store.transaction(() => {
      const row = db
        .prepare(
          `SELECT ${ACTIVITY_COLUMNS} FROM garmin_activities WHERE user_id=? AND id=?`,
        )
        .get(userId, id) as unknown as ActivityRow | undefined;
      const workout = store.workout(userId, workoutId);
      if (!row || !workout) throw new GarminError("not_found", 404);
      if (
        db
          .prepare(
            "SELECT 1 FROM garmin_activities WHERE user_id=? AND matched_workout_id=?",
          )
          .get(userId, workoutId)
      )
        throw new GarminError("conflict", 409);
      link(
        userId,
        hydrated(row),
        workout,
        "Связь с пробежкой Garmin подтверждена пользователем.",
      );
    });
    return overview(userId);
  }

  function saveUnplanned(userId: string, activityId: string): GarminOverview {
    if (closed) throw new GarminError("cancelled", 409);
    store.transaction(() => {
      const row = db
        .prepare(
          `SELECT ${ACTIVITY_COLUMNS} FROM garmin_activities WHERE user_id=? AND id=?`,
        )
        .get(userId, activityId) as unknown as ActivityRow | undefined;
      if (!row) throw new GarminError("not_found", 404);
      if (row.sport !== "running") throw new GarminError("conflict", 409);
      if (row.matched_workout_id) {
        const existing = store.workout(userId, row.matched_workout_id);
        // A retry is a no-op; deleted or planned targets must never be recreated/replaced.
        if (existing?.is_unplanned) return;
        throw new GarminError("conflict", 409);
      }
      const activity = hydrated(row);
      const id = store.createWorkout(
        userId,
        { date: activity.local_date, title: activity.name, type: "other" },
        null,
        true,
      );
      const workout = store.workout(userId, id);
      if (!workout) throw new GarminError("not_found", 404);
      link(userId, activity, workout, "Сохранено без плана", true);
    });
    return overview(userId);
  }

  async function runSync(
    userId: string,
    row: ConnectionRow,
    controller: AbortController,
  ): Promise<GarminOverview> {
    const startedAt = performance.now();
    const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(60000),
      ]),
      generation = row.generation;
    try {
      assertActive(userId, generation, signal);
      let bearer = tokens.get(userId);
      if (
        !bearer ||
        bearer.generation !== generation ||
        bearer.expiresAt <= now() + 60000
      ) {
        let key = vault.decrypt(userId, row.encrypted_api_key);
        try {
          bearer = { ...(await client.exchange(key, signal)), generation };
        } finally {
          key = "";
        }
        assertActive(userId, generation, signal);
        tokens.set(userId, bearer);
      }
      const to = new Date(now() + DAY).toISOString().slice(0, 10),
        from = new Date(now() - (row.last_sync_at ? 7 : 30) * DAY)
          .toISOString()
          .slice(0, 10),
        wellnessFrom = new Date(now() - 7 * DAY).toISOString().slice(0, 10);
      const fetched = await client.activities(bearer.token, from, to, signal);
      assertActive(userId, generation, signal);
      const wellness = await client.wellness(
        bearer.token,
        wellnessFrom,
        to,
        signal,
      );
      assertActive(userId, generation, signal);
      const recentFrom = new Date(now() - 7 * DAY).toISOString().slice(0, 10);
      const retryBefore = new Date(now() - DAY).toISOString();
      const pending = db
        .prepare(
          `SELECT ${ACTIVITY_COLUMNS} FROM garmin_activities WHERE user_id=? AND sport='running' AND (fit_details_version<1 OR (details_json IS NULL AND local_date>=? AND (fit_checked_at IS NULL OR fit_checked_at<=?))) ORDER BY local_date DESC,started_at DESC LIMIT 20`,
        )
        .all(userId, recentFrom, retryBefore) as unknown as ActivityRow[];
      const details = new Map<string, GarminActivity>();
      for (const activity of fetched) {
        const old = db
          .prepare(
            "SELECT fit_details_version,fit_checked_at,details_json IS NOT NULL AS has_details FROM garmin_activities WHERE user_id=? AND id=?",
          )
          .get(userId, activity.id) as
          | {
              fit_details_version: number;
              fit_checked_at: string | null;
              has_details: number;
            }
          | undefined;
        const retryMissing =
          old &&
          !old.has_details &&
          activity.local_date >= recentFrom &&
          (!old.fit_checked_at || old.fit_checked_at <= retryBefore);
        if (
          activity.sport === "running" &&
          ((old?.fit_details_version ?? 0) < 1 || retryMissing)
        )
          details.set(activity.id, activity);
      }
      for (const activity of pending)
        if (!details.has(activity.id))
          details.set(activity.id, hydrated(activity));
      const fit = new Map<string, GarminActivityDetails | undefined>();
      const configuredBudget = options.fitBudgetMs ?? 10000;
      const fitBudget = Math.floor(
        Math.max(
          0,
          Math.min(
            Number.isFinite(configuredBudget) ? configuredBudget : 10000,
            10000,
            60000 - (performance.now() - startedAt) - 1000,
          ),
        ),
      );
      const fitSignal = AbortSignal.any([
        signal,
        AbortSignal.timeout(fitBudget),
      ]);
      for (const activity of [...details.values()].slice(0, 20)) {
        if (fitBudget === 0 || fitSignal.aborted) break;
        try {
          fit.set(
            activity.id,
            await client.details(bearer.token, activity.id, fitSignal),
          );
        } catch (error) {
          // An upstream auth/rate rejection remains fatal, even during optional enrichment.
          if (
            error instanceof GarminError &&
            (error.code === "authentication" || error.code === "rate_limited")
          )
            throw error;
          // Disconnect/close/job deadline abort the whole pass; the FIT-only budget does not.
          assertActive(userId, generation, signal);
          if (fitSignal.aborted) break;
          if (
            !(error instanceof GarminError) ||
            (error.code !== "connection" && error.code !== "invalid_response")
          )
            throw error;
        }
        assertActive(userId, generation, signal);
      }
      assertActive(userId, generation, signal);
      store.transaction(() => {
        assertActive(userId, generation, signal);
        const timestamp = iso();
        for (const activity of fetched) {
          const previous = db
            .prepare(
              `SELECT ${ACTIVITY_COLUMNS} FROM garmin_activities WHERE user_id=? AND id=?`,
            )
            .get(userId, activity.id) as unknown as ActivityRow | undefined;
          const intervals = enrichIntervals(
            previous
              ? (JSON.parse(previous.result_json) as ResultInput).intervals
              : undefined,
            fit.get(activity.id)?.intervals,
          );
          if (intervals?.length) activity.result.intervals = intervals;
          validateResult(activity.result);
          db.prepare(
            "INSERT INTO garmin_activities(user_id,id,name,started_at,local_date,sport,result_json,fit_checked_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,id) DO UPDATE SET name=excluded.name,started_at=excluded.started_at,local_date=excluded.local_date,sport=excluded.sport,result_json=excluded.result_json,fit_checked_at=COALESCE(excluded.fit_checked_at,garmin_activities.fit_checked_at),updated_at=excluded.updated_at",
          ).run(
            userId,
            activity.id,
            activity.name,
            activity.started_at,
            activity.local_date,
            activity.sport,
            JSON.stringify(activity.result),
            fit.has(activity.id) ? timestamp : null,
            timestamp,
            timestamp,
          );
        }
        for (const [id, details] of fit) {
          const record = db
            .prepare(
              `SELECT ${ACTIVITY_COLUMNS} FROM garmin_activities WHERE user_id=? AND id=?`,
            )
            .get(userId, id) as unknown as ActivityRow | undefined;
          if (!record) continue;
          const result = JSON.parse(record.result_json) as ResultInput;
          const intervals = enrichIntervals(
            result.intervals,
            details?.intervals,
          );
          if (intervals.length) result.intervals = intervals;
          const cache =
            details === undefined
              ? null
              : JSON.stringify(validateGarminDetails(details));
          db.prepare(
            "UPDATE garmin_activities SET result_json=?,fit_checked_at=?,fit_details_version=1,details_json=COALESCE(?,details_json) WHERE user_id=? AND id=?",
          ).run(JSON.stringify(result), timestamp, cache, userId, id);
          if (details?.intervals.length && record.matched_workout_id) {
            const workout = store.workout(userId, record.matched_workout_id);
            if (
              workout?.result?.source === "garmin" &&
              workout.result.garmin_activity_id === id
            ) {
              const enriched = enrichIntervals(
                workout.result.intervals,
                details.intervals,
              );
              if (
                JSON.stringify(enriched) ===
                JSON.stringify(workout.result.intervals)
              )
                continue;
              const {
                id: _id,
                updated_at: _updated,
                ...existing
              } = workout.result;
              db.prepare(
                "UPDATE workout_results SET result_json=?,updated_at=? WHERE workout_id=?",
              ).run(
                JSON.stringify(
                  validateResult({ ...existing, intervals: enriched }),
                ),
                timestamp,
                workout.id,
              );
              db.prepare(
                "UPDATE workouts SET updated_at=? WHERE id=? AND user_id=?",
              ).run(timestamp, workout.id, userId);
            }
          }
        }
        for (const day of wellness)
          db.prepare(
            "INSERT INTO garmin_wellness(user_id,date,steps,sleep_seconds,sleep_score,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(user_id,date) DO UPDATE SET steps=COALESCE(excluded.steps,garmin_wellness.steps),sleep_seconds=COALESCE(excluded.sleep_seconds,garmin_wellness.sleep_seconds),sleep_score=COALESCE(excluded.sleep_score,garmin_wellness.sleep_score),updated_at=excluded.updated_at",
          ).run(
            userId,
            day.date,
            day.steps,
            day.sleep_seconds,
            day.sleep_score,
            timestamp,
          );
        autoMatch(userId);
        db.prepare(
          "UPDATE garmin_connections SET state='connected',last_sync_at=?,next_sync_at=?,error=NULL WHERE user_id=? AND generation=?",
        ).run(
          timestamp,
          new Date(now() + 300000).toISOString(),
          userId,
          generation,
        );
      });
    } catch (error) {
      const safe =
        error instanceof GarminError
          ? error
          : new GarminError("connection", 502);
      if (
        !closed &&
        !controller.signal.aborted &&
        connection(userId)?.generation === generation
      ) {
        if (safe.code === "authentication") tokens.delete(userId);
        if (safe.code === "rate_limited")
          persistBackoff(userId, safe.retryAt ?? now() + 300000);
        db.prepare(
          "UPDATE garmin_connections SET state=?,next_sync_at=?,error=? WHERE user_id=? AND generation=?",
        ).run(
          safe.code === "authentication"
            ? "reauth_required"
            : safe.code === "rate_limited"
              ? "rate_limited"
              : "error",
          new Date(safe.retryAt ?? now() + 300000).toISOString(),
          safe.message,
          userId,
          generation,
        );
      }
      if (safe.code !== "cancelled") throw safe;
    }
    if (closed) throw new GarminError("cancelled", 409);
    return overview(userId);
  }
  function sync(
    userId: string,
    syncOptions: { force?: boolean } = {},
  ): Promise<GarminOverview> {
    if (closed) return Promise.reject(new GarminError("cancelled", 409));
    const row = connection(userId);
    if (!row) return Promise.resolve(overview(userId));
    const current = flights.get(userId);
    if (current?.generation === row.generation) return current.promise;
    if (backoff(userId) > now())
      return Promise.reject(
        new GarminError("rate_limited", 429, backoff(userId)),
      );
    if (row.state === "reauth_required")
      return Promise.reject(new GarminError("authentication", 401));
    if (
      row.last_attempt_at &&
      now() - Date.parse(row.last_attempt_at) <
        (syncOptions.force ? 30000 : 300000)
    )
      return Promise.resolve(overview(userId));
    db.prepare(
      "UPDATE garmin_connections SET last_attempt_at=? WHERE user_id=? AND generation=?",
    ).run(iso(), userId, row.generation);
    const controller = new AbortController();
    // Schedule after recording singleflight, so callers also observe syncing on immediate mocked responses.
    const flight = {
      generation: row.generation,
      controller,
      promise: undefined!,
    } as Flight;
    flight.promise = Promise.resolve()
      .then(() => runSync(userId, row, controller))
      .finally(() => {
        if (flights.get(userId) === flight) flights.delete(userId);
      })
      .then(() => overview(userId));
    flights.set(userId, flight);
    return flight.promise;
  }
  function close(): void {
    if (closed) return;
    closed = true;
    for (const controller of connects.values()) controller.abort();
    for (const flight of flights.values()) flight.controller.abort();
    connects.clear();
    flights.clear();
    tokens.clear();
    vault.close();
  }
  function details(
    userId: string,
    workoutId: string,
  ): GarminActivityDetails | null {
    const workout = store.workout(userId, workoutId);
    if (
      !workout?.result ||
      workout.result.source !== "garmin" ||
      !workout.result.garmin_activity_id
    )
      return null;
    const row = db
      .prepare(
        "SELECT details_json FROM garmin_activities WHERE user_id=? AND matched_workout_id=? AND id=?",
      )
      .get(userId, workoutId, workout.result.garmin_activity_id) as
      | { details_json: string | null }
      | undefined;
    if (!row?.details_json) return null;
    try {
      return validateGarminDetails(JSON.parse(row.details_json));
    } catch {
      return null;
    }
  }
  return {
    overview,
    connect,
    disconnect,
    sync,
    attach,
    saveUnplanned,
    details,
    close,
  };
}
