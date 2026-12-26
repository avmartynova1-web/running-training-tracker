import express, {
  type ErrorRequestHandler,
  type Request,
  type Response,
} from "express";
import multer from "multer";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  ExportData,
  TrainingPlanInput,
  User,
  Workout,
  WorkoutInput,
  WorkoutStatus,
} from "../shared/model.js";
import {
  validatePlan,
  validateResult,
  validateWorkout,
} from "../shared/validation.js";
import { calculateStats } from "../shared/stats.js";
import { Store } from "./database.js";
import {
  createGarminPersonalService,
  type GarminServiceOptions,
} from "./garmin-sync.js";
import { GarminError } from "./garmin-personal.js";
import {
  dummyPasswordHash,
  equalSecret,
  hashPassword,
  normalizeUsername,
  validatePassword,
  verifyPassword,
} from "./auth.js";

declare global {
  namespace Express {
    interface Request {
      currentUser?: User;
    }
  }
}

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const cookieName = "running_session";
const sessionDays = 30;
const tokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const owner = (req: Request): User => {
  if (!req.currentUser) throw new ApiError(401, "Войдите в аккаунт.");
  return req.currentUser;
};
const validation = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (error) {
    throw new ApiError(
      400,
      error instanceof Error ? error.message : "Некорректные данные.",
    );
  }
};
const objectBody = (body: unknown): Record<string, unknown> => {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new ApiError(400, "Ожидается JSON-объект.");
  return body as Record<string, unknown>;
};

function readCookie(req: Request): string | null {
  const raw = req.headers.cookie
    ?.split(";")
    .map((value) => value.trim())
    .find((value) => value.startsWith(cookieName + "="));
  if (!raw) return null;
  const token = raw.slice(cookieName.length + 1);
  return /^[a-f0-9]{64}$/.test(token) ? token : null;
}

function plannedFrom(workout: Workout): WorkoutInput {
  const {
    id: _id,
    user_id: _user,
    plan_id: _plan,
    is_unplanned: _unplanned,
    created_at: _created,
    updated_at: _updated,
    result: _result,
    attachments: _attachments,
    history: _history,
    status: _status,
    ...planned
  } = workout;
  return planned;
}

function range(req: Request): { from?: string; to?: string } {
  const dates: { from?: string; to?: string } = {};
  for (const key of ["from", "to"] as const) {
    const value = req.query[key];
    if (value === undefined || value === "") continue;
    if (typeof value !== "string")
      throw new ApiError(400, "Период должен содержать даты YYYY-MM-DD.");
    dates[key] = validation(
      () =>
        validateWorkout({ date: value, type: "other", title: "Период" }).date,
    );
  }
  if (dates.from && dates.to && dates.from > dates.to)
    throw new ApiError(400, "Начало периода позже окончания.");
  return dates;
}

function assertPlanStatus(input: WorkoutInput): void {
  if (input.status === "completed" || input.status === "partially_completed") {
    throw new ApiError(
      400,
      "Для выполненной тренировки сначала сохраните фактический результат.",
    );
  }
}

function validateImportedPlan(input: unknown): TrainingPlanInput {
  const plan = validation(() => validatePlan(input));
  plan.workouts.forEach(assertPlanStatus);
  return plan;
}

export interface AppOptions {
  dataDir?: string;
  publicOrigin?: string;
  secureCookies?: boolean;
  inviteCode?: string;
  /** Test-only dependency injection; credentials are never supplied through application options. */
  garmin?: Omit<GarminServiceOptions, "store" | "dataDir">;
}

export function createApp(options: AppOptions = {}) {
  const publicOriginRaw = options.publicOrigin ?? process.env.PUBLIC_ORIGIN;
  const publicOrigin = publicOriginRaw ? new URL(publicOriginRaw).origin : null;
  const dataDir = options.dataDir ?? process.env.DATA_DIR ?? "./data";
  const store = new Store(dataDir);
  const inviteCode =
    options.inviteCode ?? process.env.REGISTRATION_INVITE_CODE ?? "";
  const production = process.env.NODE_ENV === "production";
  const secureCookies =
    options.secureCookies ??
    (process.env.COOKIE_SECURE === "true" ||
      (process.env.NODE_ENV === "production" &&
        process.env.COOKIE_SECURE !== "false"));
  const quotaMb = Number(process.env.MAX_USER_STORAGE_MB ?? 100);
  if (!Number.isFinite(quotaMb) || quotaMb <= 0) {
    store.close();
    throw new Error("MAX_USER_STORAGE_MB must be a positive number");
  }
  const quotaBytes = quotaMb * 1024 * 1024;
  const garmin = createGarminPersonalService({
    ...options.garmin,
    store,
    dataDir,
  });
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.locals.close = () => {
    garmin.close();
    store.close();
  };
  app.locals.store = store;
  app.locals.garmin = garmin;
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    next();
  });
  app.use("/api", (req, _res, next) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      const origin = req.get("Origin");
      const expectedOrigin =
        publicOrigin ?? `${req.protocol}://${req.get("Host")}`;
      if (
        (origin && origin !== expectedOrigin) ||
        req.get("Sec-Fetch-Site") === "cross-site"
      ) {
        return next(new ApiError(403, "Запрос с другого сайта запрещён."));
      }
    }
    next();
  });
  app.use(express.json({ limit: "2mb" }));
  app.use("/api", (req, _res, next) => {
    const token = readCookie(req);
    if (token) {
      const row = store.db
        .prepare(
          "SELECT u.id,u.username FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.password_hash IS NOT NULL",
        )
        .get(tokenHash(token), new Date().toISOString()) as unknown as
        | User
        | undefined;
      if (row) req.currentUser = { id: row.id, username: row.username };
    }
    next();
  });

  app.get("/api/health", (_req, res) => {
    store.db.prepare("SELECT 1").get();
    res.json({ ok: true });
  });

  app.get("/api/session", (req, res) => {
    res.json({ user: req.currentUser ?? null });
  });

  const authLimit = (req: Request, res: Response): void => {
    const now = Date.now();
    const body = req.body as { username?: unknown } | undefined;
    const username =
      typeof body?.username === "string" && body.username.length <= 256
        ? body.username.normalize("NFKC").trim().toLowerCase()
        : null;
    const keys = [{ key: `ip:${tokenHash(req.ip ?? "unknown")}`, limit: 30 }];
    if (username)
      keys.push({ key: `username:${tokenHash(username)}`, limit: 10 });
    store.db
      .prepare("DELETE FROM auth_rate_limits WHERE resets_at<=?")
      .run(now);
    const attempts = keys.map((item) => ({
      ...item,
      row: store.db
        .prepare("SELECT attempts,resets_at FROM auth_rate_limits WHERE key=?")
        .get(item.key) as { attempts: number; resets_at: number } | undefined,
    }));
    const blocked = attempts.find(
      (item) => item.row && item.row.attempts >= item.limit,
    );
    if (blocked) {
      res.setHeader(
        "Retry-After",
        String(Math.max(1, Math.ceil((blocked.row!.resets_at - now) / 1000))),
      );
      throw new ApiError(
        429,
        "Слишком много попыток входа или регистрации. Попробуйте через 15 минут.",
      );
    }
    store.transaction(() => {
      for (const item of attempts)
        store.db
          .prepare(
            "INSERT INTO auth_rate_limits(key,attempts,resets_at) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET attempts=attempts+1",
          )
          .run(item.key, now + 900_000);
    });
  };
  const legacyError = () =>
    new ApiError(
      409,
      "Этот профиль создан до появления паролей. Обратитесь к владельцу сервиса для восстановления доступа; занять существующее имя через регистрацию нельзя.",
    );
  const openSession = (req: Request, res: Response, user: User): void => {
    const nowMs = Date.now();
    const now = new Date().toISOString();
    const previousToken = readCookie(req);
    if (previousToken)
      store.db
        .prepare("DELETE FROM sessions WHERE token_hash=?")
        .run(tokenHash(previousToken));
    const token = randomBytes(32).toString("hex");
    const expires = new Date(nowMs + sessionDays * 24 * 3600 * 1000);
    store.db.prepare("DELETE FROM sessions WHERE expires_at<=?").run(now);
    store.db
      .prepare(
        "INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)",
      )
      .run(tokenHash(token), user.id, expires.toISOString(), now);
    res.cookie(cookieName, token, {
      httpOnly: true,
      secure: secureCookies,
      sameSite: "lax",
      path: "/",
      maxAge: sessionDays * 24 * 3600 * 1000,
    });
  };
  interface AccountRow extends User {
    password_hash: string | null;
  }
  app.post("/api/session", async (req, res) => {
    authLimit(req, res);
    const body = objectBody(req.body);
    const { key } = validation(() => normalizeUsername(body.username));
    const password = validation(() => validatePassword(body.password));
    const account = store.db
      .prepare(
        "SELECT id,username,password_hash FROM users WHERE username_key=?",
      )
      .get(key) as unknown as AccountRow | undefined;
    if (account && !account.password_hash) throw legacyError();
    const valid = await verifyPassword(
      password,
      account?.password_hash ?? dummyPasswordHash,
    );
    if (!account || !valid)
      throw new ApiError(401, "Неверное имя пользователя или пароль.");
    const current = store.db
      .prepare("SELECT password_hash FROM users WHERE id=?")
      .get(account.id) as { password_hash: string | null } | undefined;
    if (current?.password_hash !== account.password_hash)
      throw new ApiError(401, "Пароль изменён. Войдите снова.");
    const user = { id: account.id, username: account.username };
    store.transaction(() => openSession(req, res, user));
    res.json({ user });
    // Login is independent of Garmin availability. Session restoration also triggers
    // a client request; the service coalesces it with this job and enforces a cooldown.
    void garmin.sync(user.id).catch(() => {
      /* The owner-scoped status contains the safe error. */
    });
  });
  app.post("/api/register", async (req, res) => {
    authLimit(req, res);
    const body = objectBody(req.body);
    const { username, key } = validation(() =>
      normalizeUsername(body.username),
    );
    const password = validation(() => validatePassword(body.password));
    if (production && !inviteCode)
      throw new ApiError(
        403,
        "Регистрация закрыта. Обратитесь к владельцу сервиса.",
      );
    if (
      inviteCode &&
      (typeof body.inviteCode !== "string" ||
        body.inviteCode.length > 256 ||
        !equalSecret(body.inviteCode, inviteCode))
    ) {
      throw new ApiError(403, "Неверный код приглашения.");
    }
    const existing = store.db
      .prepare("SELECT password_hash FROM users WHERE username_key=?")
      .get(key) as { password_hash: string | null } | undefined;
    if (existing)
      throw existing.password_hash
        ? new ApiError(409, "Это имя пользователя уже занято.")
        : legacyError();
    const hash = await hashPassword(password);
    const user = { id: randomUUID(), username };
    store.transaction(() => {
      const collision = store.db
        .prepare("SELECT password_hash FROM users WHERE username_key=?")
        .get(key) as { password_hash: string | null } | undefined;
      if (collision)
        throw collision.password_hash
          ? new ApiError(409, "Это имя пользователя уже занято.")
          : legacyError();
      store.db
        .prepare(
          "INSERT INTO users(id,username,username_key,password_hash,created_at) VALUES (?,?,?,?,?)",
        )
        .run(user.id, username, key, hash, new Date().toISOString());
      openSession(req, res, user);
    });
    res.status(201).json({ user });
  });

  app.delete("/api/session", (req, res) => {
    const token = readCookie(req);
    if (token)
      store.db
        .prepare("DELETE FROM sessions WHERE token_hash=?")
        .run(tokenHash(token));
    res.clearCookie(cookieName, {
      httpOnly: true,
      secure: secureCookies,
      sameSite: "lax",
      path: "/",
    });
    res.status(204).end();
  });

  const requiredWorkout = (req: Request): Workout => {
    const workout = store.workout(owner(req).id, String(req.params.id));
    if (!workout) throw new ApiError(404, "Тренировка не найдена.");
    return workout;
  };

  app.get("/api/garmin", (req, res) => {
    res.json(garmin.overview(owner(req).id));
  });
  app.put("/api/garmin/connection", async (req, res) => {
    const user = owner(req);
    const body = objectBody(req.body);
    if (typeof body.api_key !== "string")
      throw new ApiError(400, "Вставьте личный API-ключ Garmin.");
    await garmin.connect(user.id, body.api_key);
    try {
      res.json(await garmin.sync(user.id, { force: true }));
    } catch (error) {
      // The key was accepted and stored. A separate data-fetch failure must not
      // ask the user to enter that accepted credential again.
      if (
        error instanceof GarminError &&
        !["cancelled", "configuration"].includes(error.code)
      )
        res.json(garmin.overview(user.id));
      else throw error;
    }
  });
  app.delete("/api/garmin/connection", (req, res) => {
    const user = owner(req);
    garmin.disconnect(user.id);
    res.json(garmin.overview(user.id));
  });
  app.post("/api/garmin/sync", async (req, res) => {
    const user = owner(req);
    const body = req.body === undefined ? {} : objectBody(req.body);
    if (body.force !== undefined && typeof body.force !== "boolean")
      throw new ApiError(400, "force должен быть логическим значением.");
    res.json(await garmin.sync(user.id, { force: body.force === true }));
  });
  app.post("/api/garmin/activities/:id/attach", (req, res) => {
    const user = owner(req);
    const body = objectBody(req.body);
    if (
      typeof body.workout_id !== "string" ||
      !body.workout_id ||
      body.workout_id.length > 100
    )
      throw new ApiError(400, "Выберите тренировку для этой активности.");
    res.json(garmin.attach(user.id, String(req.params.id), body.workout_id));
  });
  app.post("/api/garmin/activities/:id/save-unplanned", (req, res) => {
    res.json(garmin.saveUnplanned(owner(req).id, String(req.params.id)));
  });

  app.get("/api/workouts", (req, res) => {
    const { from, to } = range(req);
    res.json({ workouts: store.workouts(owner(req).id, from, to) });
  });

  app.get("/api/workouts/:id", (req, res) => {
    res.json({ workout: requiredWorkout(req) });
  });

  app.get("/api/workouts/:id/garmin-details", (req, res) => {
    const workout = requiredWorkout(req);
    res.json({ details: garmin.details(workout.user_id, workout.id) });
  });

  app.post("/api/workouts", (req, res) => {
    const user = owner(req);
    const input = validation(() => validateWorkout(req.body));
    assertPlanStatus(input);
    const id = store.transaction(() => {
      const id = store.createWorkout(user.id, input);
      store.history(id, "created");
      return id;
    });
    res.status(201).json({ workout: store.workout(user.id, id) });
  });

  const updatePlannedWorkout = (
    req: Request,
    res: Response,
    replace: boolean,
  ) => {
    const workout = requiredWorkout(req);
    if (workout.is_unplanned)
      throw new ApiError(
        400,
        "У пробежки без плана редактируется фактический результат, а не плановые цели.",
      );
    const body = objectBody(req.body);
    const input = validation(() =>
      validateWorkout({
        ...(replace ? {} : plannedFrom(workout)),
        status: workout.status,
        ...body,
      }),
    );
    let status: WorkoutStatus = input.status ?? workout.status;
    if (workout.result) {
      const expected = workout.result.fully_completed
        ? "completed"
        : "partially_completed";
      if (body.status !== undefined && body.status !== expected)
        throw new ApiError(
          400,
          "Статус определяется фактическим результатом. Измените результат тренировки.",
        );
      status = expected;
    } else assertPlanStatus(input);
    if (
      input.date !== workout.date &&
      (status === "planned" || status === "rescheduled")
    )
      status = "rescheduled";
    store.transaction(() => {
      store.updateWorkout(workout.user_id, workout.id, input, status);
      if (input.date !== workout.date)
        store.history(workout.id, "rescheduled", workout.date, input.date);
      else store.history(workout.id, "edited");
    });
    res.json({ workout: store.workout(workout.user_id, workout.id) });
  };
  app.patch("/api/workouts/:id", (req, res) => {
    updatePlannedWorkout(req, res, false);
  });
  app.put("/api/workouts/:id", (req, res) => {
    updatePlannedWorkout(req, res, true);
  });

  app.post("/api/workouts/:id/reschedule", (req, res) => {
    const workout = requiredWorkout(req);
    const body = objectBody(req.body);
    const input = validation(() =>
      validateWorkout({ ...plannedFrom(workout), date: body.date }),
    );
    if (
      body.reason !== undefined &&
      (typeof body.reason !== "string" || body.reason.length > 2000)
    )
      throw new ApiError(
        400,
        "Причина переноса должна содержать до 2000 символов.",
      );
    if (input.date !== workout.date) {
      const status =
        workout.status === "planned" || workout.status === "rescheduled"
          ? "rescheduled"
          : workout.status;
      store.transaction(() => {
        store.updateWorkout(workout.user_id, workout.id, input, status);
        store.history(
          workout.id,
          "rescheduled",
          workout.date,
          input.date,
          typeof body.reason === "string" ? body.reason.trim() || null : null,
        );
      });
    }
    res.json({ workout: store.workout(workout.user_id, workout.id) });
  });

  app.delete("/api/workouts/:id", (req, res) => {
    const workout = requiredWorkout(req);
    if (objectBody(req.body).confirm !== true)
      throw new ApiError(
        400,
        "Подтвердите удаление: confirm должен быть true.",
      );
    store.transaction(() => {
      store.db
        .prepare(
          "UPDATE workouts SET deleted_at=?,updated_at=? WHERE id=? AND user_id=?",
        )
        .run(
          new Date().toISOString(),
          new Date().toISOString(),
          workout.id,
          workout.user_id,
        );
      store.history(workout.id, "deleted");
    });
    res.status(204).end();
  });

  app.put("/api/workouts/:id/result", (req, res) => {
    const workout = requiredWorkout(req);
    const submitted = validation(() => validateResult(req.body));
    // Imported provenance belongs to the saved association. Editing a result must
    // neither forge a Garmin link nor silently lose its recorded laps and origin.
    const {
      garmin_activity_id: _activityId,
      garmin_started_at: _startedAt,
      intervals: _intervals,
      source: _source,
      ...editable
    } = submitted;
    const previous = workout.result;
    const provenance =
      previous?.source === "garmin" && previous.garmin_activity_id
        ? {
            source: "garmin" as const,
            garmin_activity_id: previous.garmin_activity_id,
            garmin_started_at: previous.garmin_started_at,
            ...(previous.intervals ? { intervals: previous.intervals } : {}),
          }
        : {
            source:
              submitted.source === "file"
                ? ("file" as const)
                : ("manual" as const),
          };
    const input = validation(() =>
      validateResult({ ...editable, ...provenance }),
    );
    const now = new Date().toISOString();
    store.transaction(() => {
      store.db
        .prepare(
          "INSERT INTO workout_results(id,workout_id,result_json,updated_at) VALUES (?,?,?,?) ON CONFLICT(workout_id) DO UPDATE SET result_json=excluded.result_json,updated_at=excluded.updated_at",
        )
        .run(randomUUID(), workout.id, JSON.stringify(input), now);
      store.db
        .prepare(
          "UPDATE workouts SET status=?,updated_at=? WHERE id=? AND user_id=?",
        )
        .run(
          input.fully_completed ? "completed" : "partially_completed",
          now,
          workout.id,
          workout.user_id,
        );
      store.history(
        workout.id,
        workout.result ? "result_updated" : "result_added",
      );
    });
    res.json({ workout: store.workout(workout.user_id, workout.id) });
  });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { files: 5, fileSize: 10 * 1024 * 1024, fields: 0 },
  });
  app.post(
    "/api/workouts/:id/attachments",
    (req, _res, next) => {
      requiredWorkout(req);
      next();
    },
    upload.array("files", 5),
    (req, res) => {
      const workout = requiredWorkout(req);
      const files = req.files as Express.Multer.File[] | undefined;
      if (!files?.length)
        throw new ApiError(400, "Выберите хотя бы один файл.");
      const used = store.db
        .prepare(
          "SELECT COALESCE(SUM(a.size_bytes),0) AS bytes FROM attachments a JOIN workouts w ON w.id=a.workout_id WHERE w.user_id=?",
        )
        .get(workout.user_id) as { bytes: number };
      if (
        used.bytes + files.reduce((sum, file) => sum + file.size, 0) >
        quotaBytes
      )
        throw new ApiError(
          413,
          `Превышен лимит файлов: ${quotaMb} МБ на пользователя.`,
        );
      const written: string[] = [];
      try {
        store.transaction(() => {
          for (const file of files) {
            const id = randomUUID();
            const storedName = id + ".bin";
            const filePath = resolve(store.uploadsDir, storedName);
            writeFileSync(filePath, file.buffer, { flag: "wx", mode: 0o600 });
            written.push(filePath);
            // Browser multipart filenames are commonly UTF-8 while Busboy's
            // fallback header decoder is Latin-1. Preserve true Latin-1 filenames.
            const decoded = Buffer.from(file.originalname, "latin1").toString(
              "utf8",
            );
            const originalName =
              /^[\u0000-\u00ff]*$/.test(file.originalname) &&
              !decoded.includes("\ufffd")
                ? decoded
                : file.originalname;
            const filename =
              originalName
                .split(/[\\/]/)
                .at(-1)
                ?.replace(/[\u0000-\u001f\u007f]/g, "")
                .slice(0, 255) || "attachment";
            const mime =
              file.mimetype
                .replace(/[\u0000-\u001f\u007f]/g, "")
                .slice(0, 128) || "application/octet-stream";
            store.db
              .prepare(
                "INSERT INTO attachments(id,workout_id,original_name,mime_type,size_bytes,stored_name,created_at) VALUES (?,?,?,?,?,?,?)",
              )
              .run(
                id,
                workout.id,
                filename,
                mime,
                file.size,
                storedName,
                new Date().toISOString(),
              );
          }
          store.db
            .prepare("UPDATE workouts SET updated_at=? WHERE id=?")
            .run(new Date().toISOString(), workout.id);
        });
      } catch (error) {
        for (const path of written) if (existsSync(path)) unlinkSync(path);
        throw error;
      }
      res
        .status(201)
        .json({ workout: store.workout(workout.user_id, workout.id) });
    },
  );

  interface AttachmentRow {
    id: string;
    original_name: string;
    stored_name: string;
    workout_id: string;
  }
  const requiredAttachment = (req: Request): AttachmentRow => {
    const attachment = store.db
      .prepare(
        "SELECT a.id,a.original_name,a.stored_name,a.workout_id FROM attachments a JOIN workouts w ON w.id=a.workout_id WHERE a.id=? AND w.user_id=? AND w.deleted_at IS NULL",
      )
      .get(String(req.params.id), owner(req).id) as unknown as
      | AttachmentRow
      | undefined;
    if (!attachment) throw new ApiError(404, "Файл не найден.");
    return attachment;
  };
  app.get("/api/attachments/:id", (req, res, next) => {
    const attachment = requiredAttachment(req);
    const filePath = resolve(store.uploadsDir, attachment.stored_name);
    if (!existsSync(filePath))
      throw new ApiError(404, "Файл отсутствует в хранилище.");
    res.attachment(attachment.original_name);
    res.type("application/octet-stream");
    res.sendFile(filePath, (error) => {
      if (error) next(error);
    });
  });
  app.delete("/api/attachments/:id", (req, res) => {
    const attachment = requiredAttachment(req);
    const path = resolve(store.uploadsDir, attachment.stored_name);
    // Remove bytes first: an I/O failure leaves the metadata available for retry.
    if (existsSync(path)) unlinkSync(path);
    store.transaction(() => {
      store.db.prepare("DELETE FROM attachments WHERE id=?").run(attachment.id);
      store.db
        .prepare("UPDATE workouts SET updated_at=? WHERE id=?")
        .run(new Date().toISOString(), attachment.workout_id);
    });
    res.status(204).end();
  });

  app.post("/api/import/preview", (req, res) => {
    owner(req);
    const plan = validateImportedPlan(req.body);
    const dates = plan.workouts.map((workout) => workout.date).sort();
    const warnings: string[] = [];
    const existing = store.workouts(owner(req).id);
    if (
      plan.workouts.some((workout) =>
        existing.some(
          (current) =>
            current.date === workout.date && current.title === workout.title,
        ),
      )
    )
      warnings.push(
        "В календаре уже есть тренировки с такими датами и названиями. Импорт добавит новые записи.",
      );
    const signatures = plan.workouts.map(
      (workout) => `${workout.date}\0${workout.title}`,
    );
    if (new Set(signatures).size < signatures.length)
      warnings.push(
        "В файле повторяются даты и названия тренировок. Все записи будут импортированы.",
      );
    res.json({
      plan,
      count: plan.workouts.length,
      start: dates[0],
      end: dates.at(-1),
      warnings,
    });
  });
  app.post("/api/import", (req, res) => {
    const user = owner(req);
    const body = objectBody(req.body);
    if (body.confirmed !== true)
      throw new ApiError(
        400,
        "Подтвердите импорт после просмотра: confirmed должен быть true.",
      );
    const plan = validateImportedPlan(body.plan);
    const planId = randomUUID();
    store.transaction(() => {
      store.db
        .prepare(
          "INSERT INTO training_plans(id,user_id,plan_name,athlete,created_at) VALUES (?,?,?,?,?)",
        )
        .run(
          planId,
          user.id,
          plan.plan_name,
          plan.athlete ?? null,
          new Date().toISOString(),
        );
      for (const input of plan.workouts) {
        const id = store.createWorkout(user.id, input, planId);
        store.history(id, "imported", null, input.date, plan.plan_name);
      }
    });
    res.status(201).json({ count: plan.workouts.length, plan_id: planId });
  });
  app.get("/api/export", (req, res) => {
    const user = owner(req);
    const { from, to } = range(req);
    const workouts = store.workouts(user.id, from, to);
    const planIds = new Set(
      workouts.flatMap((workout) => (workout.plan_id ? [workout.plan_id] : [])),
    );
    const plans = (
      store.db
        .prepare(
          "SELECT id,plan_name FROM training_plans WHERE user_id=? ORDER BY created_at",
        )
        .all(user.id) as unknown as { id: string; plan_name: string }[]
    ).filter((plan) => planIds.has(plan.id));
    const result: ExportData = {
      schema_version: "1.0",
      exported_at: new Date().toISOString(),
      athlete: user.username,
      period: { from: from ?? null, to: to ?? null },
      plans,
      workouts: workouts.map((workout) => {
        const details = garmin.details(user.id, workout.id);
        return {
          id: workout.id,
          plan_id: workout.plan_id,
          is_unplanned: workout.is_unplanned ?? false,
          status: workout.status,
          planned: plannedFrom(workout),
          actual: workout.result,
          ...(details ? { garmin_details: details } : {}),
          attachments: workout.attachments,
          history: workout.history,
        };
      }),
    };
    res.json(result);
  });
  app.get("/api/stats", (req, res) => {
    const { from, to } = range(req);
    res.json(calculateStats(store.workouts(owner(req).id, from, to)));
  });

  app.use("/api", (_req, _res, next) => {
    next(new ApiError(404, "API endpoint не найден."));
  });
  const errors: ErrorRequestHandler = (
    error: unknown,
    _req: Request,
    res: Response,
    next,
  ) => {
    if (res.headersSent) return next(error);
    if (error instanceof ApiError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    if (error instanceof GarminError) {
      if (error.retryAt)
        res.setHeader(
          "Retry-After",
          String(
            Math.max(
              1,
              Math.ceil(
                (error.retryAt - (options.garmin?.now?.() ?? Date.now())) /
                  1000,
              ),
            ),
          ),
        );
      res.status(error.httpStatus).json({ error: error.message });
      return;
    }
    if (error instanceof multer.MulterError) {
      res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
        error:
          error.code === "LIMIT_FILE_SIZE"
            ? "Максимальный размер файла — 10 МБ."
            : "Загрузите не более 5 файлов, используя поле files.",
      });
      return;
    }
    if (
      error &&
      typeof error === "object" &&
      "type" in error &&
      ["entity.parse.failed", "entity.too.large"].includes(String(error.type))
    ) {
      res.status(error.type === "entity.too.large" ? 413 : 400).json({
        error:
          error.type === "entity.too.large"
            ? "JSON-файл слишком большой (максимум 2 МБ)."
            : "Некорректный JSON.",
      });
      return;
    }
    // Never log request bodies or parser/crypto error objects that might contain credentials.
    console.error(
      "Request failed:",
      error instanceof Error ? error.name : "UnknownError",
    );
    res
      .status(500)
      .json({ error: "Не удалось выполнить запрос. Попробуйте снова." });
  };
  app.use(errors);
  return app;
}
