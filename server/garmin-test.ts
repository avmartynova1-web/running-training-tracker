import express from "express";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type State =
  | "idle"
  | "connecting"
  | "mfa_required"
  | "connected"
  | "loading"
  | "ready"
  | "error";
type ErrorCode =
  | "authentication"
  | "rate_limited"
  | "connection"
  | "internal"
  | "protocol";
type Activity = {
  activity_id: string;
  title: string;
  date: string;
  started_at: string;
  sport: "running";
  result: Record<string, number | string>;
  warnings: string[];
};
const messages: Record<ErrorCode, string> = {
  authentication:
    "Garmin не подтвердил вход. Проверь данные и состояние доступа к аккаунту.",
  rate_limited:
    "Garmin временно ограничил запросы. Попробуй подключиться позже.",
  connection:
    "Не удалось связаться с Garmin. Попробуй ещё раз через некоторое время.",
  internal: "Тест подключения не завершился. Попробуй начать заново.",
  protocol: "Тест подключения не завершился. Попробуй начать заново.",
};
const cookieName = "garmin_test_session";
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const testRoot = join(projectRoot, "experiments", "garmin");

interface Session {
  csrf: string;
  state: State;
  activities: Activity[];
  error?: { code: ErrorCode; message: string };
  worker?: ChildProcessWithoutNullStreams;
  deadline?: NodeJS.Timeout;
  expiresAt: number;
  expiryTimer?: NodeJS.Timeout;
  retryAfter?: number;
  mfaRequested?: boolean;
}
export interface GarminTestOptions {
  port?: number;
  workerFactory?: () => ChildProcessWithoutNullStreams;
  operationTimeoutMs?: number;
  mfaTimeoutMs?: number;
  sessionTtlMs?: number;
}

function equal(a: unknown, b: string): boolean {
  if (typeof a !== "string") return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

// Only fields needed for this read-only preview can cross the local bridge.
function sanitizeActivities(value: unknown): Activity[] | undefined {
  if (!Array.isArray(value) || value.length > 20) return;
  const result: Activity[] = [];
  const metrics = [
    "distance_km",
    "duration_sec",
    "avg_hr",
    "max_hr",
    "cadence",
    "calories",
  ];
  for (const item of value) {
    if (!item || typeof item !== "object" || item.sport !== "running") return;
    if (typeof item.activity_id !== "string" || item.activity_id.length > 80)
      return;
    if (typeof item.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(item.date))
      return;
    if (typeof item.started_at !== "string" || item.started_at.length > 40)
      return;
    if (typeof item.title !== "string" || item.title.length > 200) return;
    const clean: Activity["result"] = { source: "garmin" };
    for (const metric of metrics) {
      const val = item.result?.[metric];
      if (typeof val === "number" && Number.isFinite(val) && val >= 0)
        clean[metric] = val;
    }
    const pace = item.result?.average_pace;
    if (typeof pace === "string" && /^\d{1,3}:\d{2}$/.test(pace))
      clean.average_pace = pace;
    result.push({
      activity_id: item.activity_id,
      title: item.title,
      date: item.date,
      started_at: item.started_at,
      sport: "running",
      result: clean,
      warnings: Array.isArray(item.warnings)
        ? item.warnings
            .filter((x: unknown) => typeof x === "string")
            .slice(0, 5)
            .map((x: string) => x.slice(0, 200))
        : [],
    });
  }
  return result;
}

function defaultWorker(): ChildProcessWithoutNullStreams {
  const python =
    process.env.GARMIN_TEST_PYTHON ||
    join(
      testRoot,
      ".venv",
      process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
    );
  // Do not pass application secrets, Garmin token-store settings or Python startup settings.
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH",
    "Path",
    "SystemRoot",
    "WINDIR",
    "TEMP",
    "TMP",
    "LANG",
    "LC_ALL",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return spawn(python, ["-I", "-u", join(testRoot, "worker.py")], {
    cwd: testRoot,
    env,
    windowsHide: true,
    stdio: "pipe",
  });
}

export function createGarminTestApp(options: GarminTestOptions = {}) {
  const port = options.port ?? 3275;
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const operationTimeoutMs = options.operationTimeoutMs ?? 120_000;
  const mfaTimeoutMs = options.mfaTimeoutMs ?? 300_000;
  const sessionTtlMs = options.sessionTtlMs ?? 1_800_000;
  const workerFactory = options.workerFactory ?? defaultWorker;
  const sessions = new Map<string, Session>();
  let loginAttempts: number[] = [];
  let rateLimitedUntil = 0;
  const app = express();
  app.disable("x-powered-by");

  function stop(session: Session) {
    clearTimeout(session.deadline);
    session.deadline = undefined;
    session.mfaRequested = false;
    const worker = session.worker;
    session.worker = undefined;
    if (worker) {
      worker.stdin.destroy();
      worker.kill();
    }
  }
  function fail(session: Session, code: ErrorCode) {
    stop(session);
    session.activities = [];
    session.state = "error";
    session.error = { code, message: messages[code] };
    session.retryAfter = Date.now() + 30_000;
    if (code === "rate_limited") rateLimitedUntil = Date.now() + 1_800_000;
  }
  function deadline(session: Session, milliseconds: number) {
    clearTimeout(session.deadline);
    session.deadline = setTimeout(
      () => fail(session, "connection"),
      milliseconds,
    );
    session.deadline.unref();
  }
  function send(session: Session, payload: object): boolean {
    if (!session.worker?.stdin.writable) {
      fail(session, "internal");
      return false;
    }
    try {
      session.worker.stdin.write(JSON.stringify(payload) + "\n");
      return true;
    } catch {
      fail(session, "internal");
      return false;
    }
  }
  function start(session: Session) {
    let worker: ChildProcessWithoutNullStreams;
    try {
      worker = workerFactory();
    } catch {
      fail(session, "internal");
      return;
    }
    session.worker = worker;
    let pending = "";
    worker.stderr.resume(); // Never expose library logs, traces or account data.
    worker.stdout.setEncoding("utf8");
    worker.stdin.on("error", () => {
      if (session.worker === worker) fail(session, "internal");
    });
    worker.on("error", () => {
      if (session.worker === worker) fail(session, "internal");
    });
    worker.on("exit", () => {
      if (session.worker === worker) fail(session, "internal");
    });
    worker.stdout.on("data", (chunk: string) => {
      if (session.worker !== worker) return;
      pending += chunk;
      if (pending.length > 131_072) {
        fail(session, "protocol");
        return;
      }
      let newline: number;
      while ((newline = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        let event: any;
        try {
          event = JSON.parse(line);
        } catch {
          fail(session, "protocol");
          return;
        }
        if (!event || typeof event !== "object" || Array.isArray(event)) {
          fail(session, "protocol");
          return;
        }
        if (
          event.event === "mfa_required" &&
          session.state === "connecting" &&
          !session.mfaRequested
        ) {
          session.mfaRequested = true;
          session.state = "mfa_required";
          deadline(session, mfaTimeoutMs);
        } else if (
          event.event === "connected" &&
          session.state === "connecting"
        ) {
          clearTimeout(session.deadline);
          session.deadline = undefined;
          session.state = "connected";
        } else if (
          event.event === "activities" &&
          session.state === "loading"
        ) {
          const activities = sanitizeActivities(event.activities);
          if (!activities) {
            fail(session, "protocol");
            return;
          }
          clearTimeout(session.deadline);
          session.deadline = undefined;
          session.activities = activities;
          session.state = "ready";
        } else if (event.event === "error") {
          const code = Object.hasOwn(messages, event.code)
            ? (event.code as ErrorCode)
            : "internal";
          fail(session, code);
          return;
        } else {
          fail(session, "protocol");
          return;
        }
      }
    });
  }

  app.use((req, res, next) => {
    const host = req.headers.host;
    if (!host || !allowedHosts.has(host)) {
      res
        .status(403)
        .json({ message: "Эта страница доступна только на этом компьютере." });
      return;
    }
    if (req.method !== "GET" && req.headers.origin !== `http://${host}`) {
      res
        .status(403)
        .json({ message: "Обнови страницу теста и попробуй снова." });
      return;
    }
    if (req.headers["sec-fetch-site"] === "cross-site") {
      res.status(403).end();
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    next();
  });
  app.use(express.json({ limit: "8kb" }));
  app.use("/api/garmin-test", (req, res, next) => {
    const cookie = (req.headers.cookie || "")
      .split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith(`${cookieName}=`));
    let id = cookie?.slice(cookieName.length + 1) || "";
    let session = /^[a-f0-9]{64}$/.test(id) ? sessions.get(id) : undefined;
    if (session && Date.now() >= session.expiresAt) {
      stop(session);
      clearTimeout(session.expiryTimer);
      sessions.delete(id);
      session = undefined;
    }
    if (!session) {
      if (req.method !== "GET") {
        res
          .status(403)
          .json({ message: "Обнови страницу теста и попробуй снова." });
        return;
      }
      if (sessions.size >= 3) {
        res
          .status(429)
          .json({ message: "Закрой лишние страницы теста и попробуй позже." });
        return;
      }
      id = randomBytes(32).toString("hex");
      session = {
        csrf: randomBytes(32).toString("hex"),
        state: "idle",
        activities: [],
        expiresAt: Date.now() + sessionTtlMs,
      };
      sessions.set(id, session);
      const createdSession = session;
      session.expiryTimer = setTimeout(() => {
        stop(createdSession);
        sessions.delete(id);
      }, sessionTtlMs);
      session.expiryTimer.unref();
      res.cookie(cookieName, id, {
        httpOnly: true,
        sameSite: "strict",
        path: "/api/garmin-test",
      });
    }
    if (
      req.method !== "GET" &&
      !equal(req.headers["x-test-csrf"], session.csrf)
    ) {
      res
        .status(403)
        .json({ message: "Обнови страницу теста и попробуй снова." });
      return;
    }
    res.locals.garminSession = session;
    next();
  });
  app.get("/api/garmin-test/status", (_req, res) => {
    const session: Session = res.locals.garminSession;
    res.json({
      state: session.state,
      csrf: session.csrf,
      activities: session.activities,
      ...(session.error ? { error: session.error } : {}),
    });
  });
  app.post("/api/garmin-test/connect", (req, res) => {
    const session: Session = res.locals.garminSession;
    const email = req.body?.email;
    const password = req.body?.password;
    const keys =
      req.body && typeof req.body === "object" ? Object.keys(req.body) : [];
    if (req.body && typeof req.body === "object") {
      delete req.body.email;
      delete req.body.password;
    }
    if (
      !req.body ||
      typeof req.body !== "object" ||
      Array.isArray(req.body) ||
      keys.some((key) => !["email", "password"].includes(key)) ||
      typeof email !== "string" ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== "string" ||
      password.length < 1 ||
      password.length > 1024
    ) {
      res.status(400).json({
        message: "Укажи почту и пароль Garmin Connect в локальной форме.",
      });
      return;
    }
    if (!["idle", "error"].includes(session.state)) {
      res.status(409).json({ message: "Сначала заверши текущее подключение." });
      return;
    }
    loginAttempts = loginAttempts.filter((time) => Date.now() - time < 900_000);
    if (
      rateLimitedUntil > Date.now() ||
      (session.retryAfter ?? 0) > Date.now() ||
      loginAttempts.length >= 5
    ) {
      res.status(429).json({
        message: "Подожди немного перед новой попыткой входа в Garmin.",
      });
      return;
    }
    loginAttempts.push(Date.now());
    stop(session);
    session.activities = [];
    session.error = undefined;
    session.state = "connecting";
    start(session);
    if (session.worker) {
      deadline(session, operationTimeoutMs);
      send(session, { command: "connect", email, password });
    }
    res.status(202).json({ state: session.state });
  });
  app.post("/api/garmin-test/mfa", (req, res) => {
    const session: Session = res.locals.garminSession;
    const code = req.body?.code;
    const keys =
      req.body && typeof req.body === "object" ? Object.keys(req.body) : [];
    if (req.body && typeof req.body === "object") delete req.body.code;
    if (session.state !== "mfa_required") {
      res.status(409).json({
        message: "Сейчас подтверждение кодом не ожидается.",
      });
      return;
    }
    if (
      !req.body ||
      Array.isArray(req.body) ||
      keys.length !== 1 ||
      keys[0] !== "code" ||
      typeof code !== "string" ||
      !/^\d{6}$/.test(code)
    ) {
      res
        .status(400)
        .json({ message: "Введи шестизначный код подтверждения Garmin." });
      return;
    }
    session.state = "connecting";
    deadline(session, operationTimeoutMs);
    send(session, { command: "mfa", code });
    res.status(202).json({ state: session.state });
  });
  app.post("/api/garmin-test/activities", (_req, res) => {
    const session: Session = res.locals.garminSession;
    if (session.state !== "connected") {
      res.status(409).json({ message: "Сначала подключись к Garmin." });
      return;
    }
    session.state = "loading";
    deadline(session, operationTimeoutMs);
    send(session, { command: "activities" });
    res.status(202).json({ state: session.state });
  });
  app.post("/api/garmin-test/disconnect", (_req, res) => {
    const session: Session = res.locals.garminSession;
    stop(session);
    session.state = "idle";
    session.activities = [];
    session.error = undefined;
    res.json({ state: "idle" });
  });
  app.use("/api", (_req, res) => {
    res.status(404).json({ message: "Страница не найдена." });
  });
  app.use(
    ["/garmin-auth", "/garmin-auth.html", "/garmin-auth.js"],
    (_req, res) => res.status(404).end(),
  );
  app.use(
    express.static(join(testRoot, "web"), { etag: false, lastModified: false }),
  );
  app.use(
    (
      _err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      res.status(400).json({
        message: "Запрос не принят. Обнови страницу и попробуй снова.",
      });
    },
  );
  return {
    app,
    close() {
      for (const session of sessions.values()) {
        clearTimeout(session.expiryTimer);
        stop(session);
      }
      sessions.clear();
    },
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (!existsSync(join(testRoot, "worker.py")))
    throw new Error("Garmin test worker is missing.");
  const test = createGarminTestApp();
  const server = test.app.listen(3275, "127.0.0.1", () =>
    console.log("Тест Garmin: http://127.0.0.1:3275/"),
  );
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      test.close();
      server.close();
    });
}
