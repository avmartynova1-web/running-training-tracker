import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import {
  Activity,
  ArrowDownToLine,
  ArrowRight,
  BarChart3,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Download,
  FileJson,
  Flag,
  Footprints,
  Heart,
  Info,
  LoaderCircle,
  LogOut,
  MoveRight,
  Paperclip,
  Plus,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Target,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type {
  ImportPreview,
  ResultInput,
  Stats,
  User,
  Workout,
  WorkoutInput,
  WorkoutStatus,
  WorkoutType,
} from "../shared/model";
import { statuses, workoutTypes } from "../shared/model";
import { calculateStats, monday } from "../shared/stats";
import { RunnerScene, StadiumProgress } from "./Visuals";
import { ScreenshotImport } from "./ScreenshotImport";
import {
  GarminIntegration,
  GarminResultDetails,
  GarminWellnessSummary,
  useGarminIntegration,
} from "./GarminIntegration";

const types: Record<WorkoutType, string> = {
  recovery: "Восстановительный",
  easy: "Лёгкий бег",
  long_run: "Длительный бег",
  tempo: "Темповый бег",
  intervals: "Интервалы",
  race: "Соревнование",
  test: "Тест",
  other: "Другое",
};
const statusNames: Record<WorkoutStatus, string> = {
  planned: "Запланировано",
  completed: "Выполнено",
  partially_completed: "Частично",
  skipped: "Пропущено",
  rescheduled: "Перенесено",
};
const pages = [
  { id: "calendar", label: "Календарь", icon: CalendarDays },
  { id: "stats", label: "Статистика", icon: BarChart3 },
  { id: "exchange", label: "Импорт / экспорт", icon: ArrowDownToLine },
  { id: "settings", label: "Настройки", icon: Settings2 },
] as const;
type Page = (typeof pages)[number]["id"];
type EditTab = "plan" | "result" | "files";
type Editing = { workout: Workout | null; date: string; tab: EditTab };
type Period = "week" | "month" | "four_weeks" | "custom" | "all";
type InstallPrompt = Event & {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: string }>;
};

const iso = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const today = () => iso(new Date());
const dateValue = (value: string) => new Date(`${value}T12:00:00`);
const shiftDate = (value: string, days: number) => {
  const date = dateValue(value);
  date.setDate(date.getDate() + days);
  return iso(date);
};
const dateLabel = (value: string, options?: Intl.DateTimeFormatOptions) =>
  dateValue(value).toLocaleDateString(
    "ru-RU",
    options || { day: "numeric", month: "long" },
  );
const monthStart = (value: string) => value.slice(0, 7) + "-01";
const monthEnd = (value: string) => {
  const date = dateValue(monthStart(value));
  date.setMonth(date.getMonth() + 1);
  date.setDate(0);
  return iso(date);
};
const monthShift = (value: string, amount: number) => {
  const date = dateValue(monthStart(value));
  date.setMonth(date.getMonth() + amount);
  return iso(date);
};
const number = (value: number, digits = 1) =>
  value.toLocaleString("ru-RU", { maximumFractionDigits: digits });
const pace = (seconds: number | null) => {
  if (seconds === null) return "—";
  const rounded = Math.round(seconds);
  return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, "0")}`;
};
const duration = (seconds: number) => {
  const hours = Math.floor(seconds / 3600);
  const mins = Math.round((seconds % 3600) / 60);
  return hours ? `${hours} ч ${mins} мин` : `${mins} мин`;
};
const timeInput = (seconds?: number) =>
  seconds === undefined
    ? ""
    : `${Math.floor(seconds / 3600) ? `${Math.floor(seconds / 3600)}:` : ""}${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
const rangeFor = (
  period: Period,
  customFrom: string,
  customTo: string,
): { from?: string; to?: string } => {
  const now = today();
  if (period === "all") return {};
  if (period === "week") {
    const start = monday(now);
    return { from: start, to: shiftDate(start, 6) };
  }
  if (period === "four_weeks") return { from: shiftDate(now, -27), to: now };
  if (period === "custom") return { from: customFrom, to: customTo };
  return { from: monthStart(now), to: monthEnd(now) };
};

async function api<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const response = await fetch(url, {
    method,
    credentials: "same-origin",
    headers:
      body !== undefined && !isForm
        ? { "Content-Type": "application/json" }
        : undefined,
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  if (!response.ok) {
    let message = `Не удалось выполнить запрос (${response.status}). Попробуйте ещё раз.`;
    try {
      const data = await response.json();
      message = data.error || data.message || message;
      if (data.details?.length)
        message +=
          "\n" +
          data.details
            .map((item: unknown) =>
              typeof item === "string" ? item : JSON.stringify(item),
            )
            .join("\n");
    } catch {
      /* retain HTTP error */
    }
    throw new Error(message);
  }
  return response.status === 204 ? (undefined as T) : response.json();
}
function Track({ className = "" }: { className?: string }) {
  return (
    <svg
      className={`track ${className}`}
      viewBox="0 0 290 180"
      fill="none"
      aria-hidden="true"
    >
      <rect x="8" y="8" width="274" height="164" rx="82" />
      <rect x="21" y="21" width="248" height="138" rx="69" />
      <rect x="34" y="34" width="222" height="112" rx="56" />
      <rect x="47" y="47" width="196" height="86" rx="43" />
      <path d="M145 8v39M176 8v39M207 14v40" />
      <circle cx="109" cy="47" r="5" className="runner-dot" />
    </svg>
  );
}
function ErrorBox({ message }: { message: string }) {
  return (
    <div className="error-message" role="alert">
      <ShieldAlert size={18} />
      <span>{message}</span>
    </div>
  );
}
function Empty({
  icon: Icon = Footprints,
  title,
  children,
  action,
}: {
  icon?: typeof Footprints;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-icon">
        <Icon size={27} strokeWidth={1.5} />
      </span>
      <h3>{title}</h3>
      <p>{children}</p>
      {action}
    </div>
  );
}
function Status({ status }: { status: WorkoutStatus }) {
  return (
    <span className={`status status-${status}`}>
      <span />
      {statusNames[status]}
    </span>
  );
}
function UnplannedBadge({ workout }: { workout: Workout }) {
  return workout.is_unplanned ? (
    <span className="unplanned-badge">Без плана</span>
  ) : null;
}
function actualSummary(workout: Workout) {
  const result = workout.result;
  return [
    result?.distance_km !== undefined ? `${number(result.distance_km)} км` : "",
    result?.duration_sec !== undefined ? duration(result.duration_sec) : "",
    result?.average_pace ? `${result.average_pace} /км` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
function Metric({
  label,
  value,
  unit,
  icon: Icon = Activity,
  detail,
}: {
  label: string;
  value: string;
  unit?: string;
  icon?: typeof Activity;
  detail?: string;
}) {
  return (
    <article className="metric">
      <span className="metric-label">
        {label}
        <Icon size={17} />
      </span>
      <div className="metric-value">
        {value}
        <small>{unit}</small>
      </div>
      {detail && <span className="metric-detail">{detail}</span>}
    </article>
  );
}
function Field({
  label,
  children,
  wide = false,
  hint,
}: {
  label: string;
  children: ReactNode;
  wide?: boolean;
  hint?: string;
}) {
  return (
    <label className={`field${wide ? " field-wide" : ""}`}>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [booting, setBooting] = useState(true);
  const [page, setPage] = useState<Page>("calendar");
  const [workouts, setWorkouts] = useState<Workout[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [month, setMonth] = useState(monthStart(today()));
  const [selectedDay, setSelectedDay] = useState(today());
  const [filter, setFilter] = useState("all");
  const [editing, setEditing] = useState<Editing | null>(null);
  const [install, setInstall] = useState<InstallPrompt | null>(null);
  const activeUserId = useRef(user?.id);
  activeUserId.current = user?.id;
  const garmin = useGarminIntegration(user?.id, loadWorkouts);

  async function loadWorkouts() {
    const requestedUserId = activeUserId.current;
    setLoading(true);
    setError("");
    try {
      const data = await api<{ workouts: Workout[] }>("/api/workouts");
      if (requestedUserId !== activeUserId.current) return;
      setWorkouts(data.workouts);
    } catch (err) {
      if (requestedUserId === activeUserId.current)
        setError((err as Error).message);
    } finally {
      if (requestedUserId === activeUserId.current) setLoading(false);
    }
  }
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const data = await api<{ user: User | null }>("/api/session");
        if (active) setUser(data.user);
      } catch (err) {
        if (active) setError((err as Error).message);
      } finally {
        if (active) setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (user) void loadWorkouts();
  }, [user?.id]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const listener = (event: Event) => {
      event.preventDefault();
      setInstall(event as InstallPrompt);
    };
    window.addEventListener("beforeinstallprompt", listener);
    return () => window.removeEventListener("beforeinstallprompt", listener);
  }, []);
  async function logout() {
    try {
      await api("/api/session", "DELETE");
      try {
        localStorage.removeItem("running-tracker-username");
      } catch {
        /* The server session is still revoked when local storage is unavailable. */
      }
      setUser(null);
      setWorkouts([]);
      setPage("calendar");
      setError("");
    } catch (err) {
      setError((err as Error).message);
    }
  }
  function saved(workout: Workout, message: string) {
    setWorkouts((prev) =>
      [...prev.filter((w) => w.id !== workout.id), workout].sort((a, b) =>
        a.date.localeCompare(b.date),
      ),
    );
    setNotice(message);
  }
  async function reschedule(workout: Workout, date: string) {
    if (date === workout.date) return;
    try {
      const data = await api<{ workout: Workout }>(
        `/api/workouts/${workout.id}/reschedule`,
        "POST",
        { date },
      );
      saved(data.workout, `Тренировка перенесена на ${dateLabel(date)}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  function openWorkout(workout: Workout, tab: EditTab = "plan") {
    setEditing({
      workout,
      date: workout.date,
      tab: workout.is_unplanned && tab === "plan" ? "result" : tab,
    });
  }

  if (booting)
    return (
      <div className="boot-screen">
        <Track />
        <LoaderCircle className="spin" size={25} />
        <p>Открываем ваш календарь…</p>
      </div>
    );
  if (!user)
    return (
      <Login
        onLogin={(value) => {
          setUser(value);
          setError("");
        }}
        initialError={error}
      />
    );

  const monthWorkouts = workouts.filter(
    (w) => w.date >= month && w.date <= monthEnd(month),
  );
  const monthStats = calculateStats(monthWorkouts);
  const todays = workouts.filter((w) => w.date === today());
  const nextToday =
    todays.find((w) => w.status === "planned" || w.status === "rescheduled") ||
    todays[0];
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a
          href="#calendar"
          className="brand"
          onClick={(event) => {
            event.preventDefault();
            setPage("calendar");
          }}
        >
          <span className="brand-icon">
            <Footprints size={23} />
          </span>
          <span>
            Running<span>Training Tracker</span>
          </span>
        </a>
        <nav aria-label="Основная навигация">
          {pages.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              className={`nav-link ${page === id ? "active" : ""}`}
              onClick={() => setPage(id)}
              aria-current={page === id ? "page" : undefined}
            >
              <Icon size={21} />
              <span>{label}</span>
              {page === id && <span className="nav-dot" />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <StadiumProgress stats={monthStats} />
          <div className="profile">
            <span className="avatar">
              {user.username.slice(0, 1).toUpperCase()}
            </span>
            <span className="profile-name">
              <strong>{user.username}</strong>
              <small>Личный календарь</small>
            </span>
            <button
              className="icon-button"
              onClick={() => void logout()}
              title="Сменить пользователя"
              aria-label="Сменить пользователя"
            >
              <LogOut size={18} />
            </button>
          </div>
        </div>
      </aside>
      <main className="main-content">
        <header className="topbar">
          <div className="mobile-brand">
            <Footprints size={23} />
            <strong>Running Tracker</strong>
          </div>
          <div className="breadcrumb">
            Личный кабинет <ChevronRight size={13} />
            <span>{pages.find((p) => p.id === page)?.label}</span>
          </div>
          <span className="topbar-date">
            <CalendarDays size={15} />
            {dateLabel(today(), {
              day: "numeric",
              month: "long",
              year: "numeric",
            })}
          </span>
          <button
            className="mobile-user avatar"
            title="Настройки пользователя"
            aria-label="Настройки пользователя"
            onClick={() => setPage("settings")}
          >
            {user.username.slice(0, 1).toUpperCase()}
          </button>
        </header>
        <div className="page-content">
          {error && (
            <div className="page-error">
              <ErrorBox message={error} />
              <button
                className="button button-small button-secondary"
                onClick={() => void loadWorkouts()}
              >
                Повторить загрузку
              </button>
            </div>
          )}
          {page === "calendar" && (
            <>
              <div className="page-heading">
                <div>
                  <h1>Каждый бег имеет значение.</h1>
                  <p>Ваш план тренировок и всё, что получилось на дистанции.</p>
                </div>
                <button
                  className="button button-primary heading-action"
                  onClick={() =>
                    setEditing({
                      workout: null,
                      date: selectedDay,
                      tab: "plan",
                    })
                  }
                >
                  <Plus size={18} />
                  Добавить тренировку
                </button>
              </div>
              <section
                className="today-card"
                aria-label="Тренировки на сегодня"
              >
                <div className="today-mark">
                  <Footprints size={27} />
                </div>
                <div className="today-copy">
                  <span className="today-date">
                    СЕГОДНЯ · {dateLabel(today()).toUpperCase()}
                  </span>
                  <h2>
                    {nextToday
                      ? nextToday.title
                      : "Сегодня — ваш собственный ритм"}
                  </h2>
                  {nextToday && <UnplannedBadge workout={nextToday} />}
                  <p>
                    {nextToday
                      ? nextToday.is_unplanned
                        ? actualSummary(nextToday)
                        : [
                            nextToday.distance_km
                              ? `${number(nextToday.distance_km)} км`
                              : "",
                            nextToday.duration_min
                              ? `${number(nextToday.duration_min)} мин`
                              : "",
                            nextToday.heart_rate_zone
                              ? `Зона ${nextToday.heart_rate_zone}`
                              : "",
                            nextToday.target_pace
                              ? `${nextToday.target_pace} /км`
                              : "",
                            todays.length > 1
                              ? `Всего тренировок: ${todays.length}`
                              : "",
                          ]
                            .filter(Boolean)
                            .join(" · ") || types[nextToday.type]
                      : "Тренировок в плане нет. Отдохните или добавьте пробежку."}
                  </p>
                </div>
                <RunnerScene className="today-illustration" />
                {nextToday ? (
                  <button
                    className="button button-primary today-action"
                    onClick={() => openWorkout(nextToday, "result")}
                  >
                    {nextToday.result ? (
                      <CheckCircle2 size={17} />
                    ) : (
                      <Plus size={17} />
                    )}
                    {nextToday.result
                      ? "Посмотреть результат"
                      : "Записать результат"}
                  </button>
                ) : (
                  <button
                    className="button button-secondary today-action"
                    onClick={() =>
                      setEditing({ workout: null, date: today(), tab: "plan" })
                    }
                  >
                    <Plus size={17} />
                    На сегодня
                  </button>
                )}
              </section>
              <GarminWellnessSummary
                model={garmin}
                openSettings={() => setPage("settings")}
              />
              <div className="month-summary">
                <Metric
                  label="Километры за месяц"
                  value={number(monthStats.distance_km)}
                  unit="км"
                  icon={Footprints}
                  detail={
                    monthStats.planned_total
                      ? `План: ${number(monthStats.planned_distance_km)} км`
                      : "План не задан"
                  }
                />
                <Metric
                  label="Тренировки"
                  value={`${monthStats.completed}`}
                  unit={`/ ${monthStats.total}`}
                  icon={CheckCircle2}
                  detail={`Выполнено / всего${monthStats.unplanned ? ` · Без плана: ${monthStats.unplanned}` : ""}`}
                />
                <Metric
                  label="Время бега"
                  value={duration(monthStats.duration_sec)}
                  icon={Clock3}
                  detail="По фактическим результатам"
                />
                <Metric
                  label="Выполнение плана"
                  value={
                    monthStats.planned_total
                      ? number(monthStats.completion_percent, 0)
                      : "Нет плана"
                  }
                  unit={monthStats.planned_total ? "%" : undefined}
                  icon={Target}
                  detail={
                    monthStats.planned_total
                      ? `${monthStats.planned_completed} из ${monthStats.planned_total} по плану`
                      : "Пробежки без плана учитываются в общем объёме"
                  }
                />
              </div>
              <Calendar
                month={month}
                setMonth={setMonth}
                selectedDay={selectedDay}
                selectDay={setSelectedDay}
                workouts={workouts}
                filter={filter}
                setFilter={setFilter}
                open={openWorkout}
                create={(date) =>
                  setEditing({ workout: null, date, tab: "plan" })
                }
                move={reschedule}
                loading={loading}
              />
            </>
          )}
          {page === "stats" && (
            <Statistics workouts={workouts} loading={loading} />
          )}
          {page === "exchange" && (
            <Exchange
              onImported={async (preview) => {
                await loadWorkouts();
                setMonth(monthStart(preview.start));
                setSelectedDay(preview.start);
                setPage("calendar");
                setNotice(`Добавлено тренировок: ${preview.count}`);
              }}
              onNotice={setNotice}
            />
          )}
          {page === "settings" && (
            <Settings
              user={user}
              garmin={garmin}
              workouts={workouts}
              logout={logout}
              install={install}
              onInstall={async () => {
                if (!install) return;
                await install.prompt();
                await install.userChoice;
                setInstall(null);
              }}
            />
          )}
        </div>
        <footer className="page-footer">
          <span>Running Training Tracker</span>
          <span>Ваш план. Ваш темп. Ваш прогресс.</span>
        </footer>
      </main>
      <nav className="bottom-nav" aria-label="Мобильная навигация">
        {pages.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            className={page === id ? "active" : ""}
            onClick={() => setPage(id)}
            aria-current={page === id ? "page" : undefined}
          >
            <Icon size={21} />
            <span>{id === "exchange" ? "Импорт / экспорт" : label}</span>
          </button>
        ))}
      </nav>
      {notice && (
        <div className="toast" role="status">
          <CheckCircle2 size={20} />
          {notice}
          <button
            aria-label="Закрыть уведомление"
            onClick={() => setNotice("")}
          >
            <X size={17} />
          </button>
        </div>
      )}
      {editing && (
        <WorkoutEditor
          key={editing.workout?.id || editing.date}
          editing={editing}
          garminSyncVersion={garmin.overview?.connection.last_sync_at ?? undefined}
          close={() => setEditing(null)}
          onSaved={(workout, message) => {
            saved(workout, message);
          }}
          onDeleted={(id) => {
            setWorkouts((prev) => prev.filter((w) => w.id !== id));
            setNotice("Тренировка удалена");
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function Login({
  onLogin,
  initialError,
}: {
  onLogin(user: User): void;
  initialError: string;
}) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState(() => {
    try {
      return localStorage.getItem("running-tracker-username") || "";
    } catch {
      return "";
    }
  });
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);
  const registering = mode === "register";
  const passwordsDiffer =
    registering && !!confirmation && password !== confirmation;
  function changeMode(next: "login" | "register") {
    setMode(next);
    setPassword("");
    setConfirmation("");
    setError("");
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const passwordLength = Array.from(password).length;
    if (
      passwordLength < 12 ||
      passwordLength > 128 ||
      new TextEncoder().encode(password).length > 512
    ) {
      setError("Пароль должен содержать от 12 до 128 символов.");
      return;
    }
    if (registering && password !== confirmation) {
      setError("Пароли не совпадают. Повторите пароль ещё раз.");
      return;
    }
    setBusy(true);
    try {
      const data = await api<{ user: User }>(
        registering ? "/api/register" : "/api/session",
        "POST",
        {
          username: username.trim(),
          password,
          ...(registering && inviteCode.trim()
            ? { inviteCode: inviteCode.trim() }
            : {}),
        },
      );
      try {
        localStorage.setItem("running-tracker-username", data.user.username);
      } catch {
        /* Authentication also works when local storage is unavailable. */
      }
      onLogin(data.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login-page">
      <section className="login-story">
        <a className="login-brand" href="#">
          <Footprints size={28} />
          Running Training Tracker
        </a>
        <div className="login-thesis">
          <h1>
            Следующая дистанция
            <br />
            начинается здесь.
          </h1>
          <p>
            Календарь тренировок, результаты и прогресс —
            <br className="desktop-only" /> в одном месте. В вашем темпе.
          </p>
          <div className="login-illustration">
            <RunnerScene className="login-runner" />
          </div>
          <div className="login-cycle">
            <span>Ваш план</span>
            <ArrowRight size={18} />
            <span>Ваша пробежка</span>
            <ArrowRight size={18} />
            <span>Ваш прогресс</span>
          </div>
        </div>
        <small>Для длинных целей и ежедневных маленьких шагов.</small>
      </section>
      <section className="login-panel">
        <div className="login-form">
          <span className="login-icon">
            <Footprints size={28} />
          </span>
          <h2>
            {registering ? "Ваш новый календарь" : "Ваш беговой календарь"}
          </h2>
          <p>
            {registering
              ? "Создайте личный аккаунт, чтобы планировать пробежки и сохранять результаты."
              : "Войдите с логином и паролем, чтобы открыть свои тренировки."}
          </p>
          <div
            className="auth-tabs"
            role="tablist"
            aria-label="Вход или регистрация"
          >
            {(["login", "register"] as const).map((value) => (
              <button
                type="button"
                id={`auth-tab-${value}`}
                key={value}
                role="tab"
                aria-selected={mode === value}
                aria-controls="auth-panel"
                tabIndex={mode === value ? 0 : -1}
                disabled={busy}
                onClick={() => changeMode(value)}
                onKeyDown={(event) => {
                  if (
                    ["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                      event.key,
                    )
                  ) {
                    event.preventDefault();
                    const next =
                      event.key === "Home"
                        ? "login"
                        : event.key === "End"
                          ? "register"
                          : value === "login"
                            ? "register"
                            : "login";
                    changeMode(next);
                    document.getElementById(`auth-tab-${next}`)?.focus();
                  }
                }}
              >
                {value === "login" ? "Вход" : "Регистрация"}
              </button>
            ))}
          </div>
          <form
            id="auth-panel"
            role="tabpanel"
            aria-labelledby={`auth-tab-${mode}`}
            onSubmit={submit}
          >
            <Field label="Введите имя / логин">
              <input
                name="username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="Например, anna_runner"
                minLength={2}
                maxLength={64}
                required
                autoFocus
              />
            </Field>
            <Field label="Пароль">
              <input
                aria-label="Пароль"
                name="password"
                type="password"
                autoComplete={registering ? "new-password" : "current-password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
                aria-describedby={registering ? "password-guidance" : undefined}
              />
            </Field>
            {registering && (
              <>
                <p id="password-guidance" className="auth-field-hint">
                  От 12 до 128 символов. Можно использовать длинную фразу.
                </p>
                <Field label="Повторите пароль">
                  <input
                    aria-label="Повторите пароль"
                    name="passwordConfirmation"
                    type="password"
                    autoComplete="new-password"
                    value={confirmation}
                    onChange={(event) => setConfirmation(event.target.value)}
                    required
                    aria-invalid={passwordsDiffer || undefined}
                    aria-describedby={
                      passwordsDiffer ? "password-match-hint" : undefined
                    }
                  />
                </Field>
                {passwordsDiffer && (
                  <p
                    id="password-match-hint"
                    className="auth-field-hint auth-field-error"
                  >
                    Пароли пока не совпадают.
                  </p>
                )}
                <Field label="Код приглашения">
                  <input
                    name="inviteCode"
                    aria-label="Код приглашения"
                    autoComplete="off"
                    value={inviteCode}
                    onChange={(event) => setInviteCode(event.target.value)}
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-describedby="invite-guidance"
                  />
                </Field>
                <p id="invite-guidance" className="auth-field-hint">
                  Получите код у организатора клуба.
                </p>
              </>
            )}
            {error && <ErrorBox message={error} />}
            <button
              className="button button-primary login-submit"
              disabled={
                busy ||
                username.trim().length < 2 ||
                !password ||
                (registering && !confirmation)
              }
            >
              {busy ? (
                <LoaderCircle className="spin" size={18} />
              ) : (
                <ArrowRight size={18} />
              )}
              {busy
                ? registering
                  ? "Создаём аккаунт…"
                  : "Входим…"
                : registering
                  ? "Создать аккаунт"
                  : "Открыть календарь"}
            </button>
          </form>
          <div className="auth-notice auth-security">
            <ShieldCheck size={19} />
            <p>
              <strong>Личный аккаунт для ваших тренировок.</strong> У каждого
              участника свой пароль, календарь и результаты.
            </p>
          </div>
          <p className="login-remember">
            <Check size={15} />
            Вход сохранится на этом устройстве
          </p>
        </div>
        <footer>Running Training Tracker · Бег в вашем ритме</footer>
      </section>
    </main>
  );
}

function Calendar({
  month,
  setMonth,
  selectedDay,
  selectDay,
  workouts,
  filter,
  setFilter,
  open,
  create,
  move,
  loading,
}: {
  month: string;
  setMonth(value: string): void;
  selectedDay: string;
  selectDay(date: string): void;
  workouts: Workout[];
  filter: string;
  setFilter(value: string): void;
  open(workout: Workout, tab?: EditTab): void;
  create(date: string): void;
  move(workout: Workout, date: string): Promise<void>;
  loading: boolean;
}) {
  const [agendaMode, setAgendaMode] = useState<"day" | "week">("day");
  const [dropDate, setDropDate] = useState("");
  const start = monday(month);
  const count = Math.max(
    35,
    Math.ceil(
      (Math.round(
        (dateValue(monthEnd(month)).getTime() - dateValue(start).getTime()) /
          86400000,
      ) +
        1) /
        7,
    ) * 7,
  );
  const days = Array.from({ length: count }, (_, index) =>
    shiftDate(start, index),
  );
  const monthItems = workouts.filter(
    (w) => w.date >= month && w.date <= monthEnd(month),
  );
  const visible = workouts.filter((w) => filter === "all" || w.type === filter);
  const selected =
    selectedDay.slice(0, 7) === month.slice(0, 7) ? selectedDay : month;
  const agendaItems = visible.filter((w) =>
    agendaMode === "day"
      ? w.date === selected
      : w.date >= monday(selected) && w.date <= shiftDate(monday(selected), 6),
  );
  function changeMonth(amount: number) {
    const date = monthShift(month, amount);
    setMonth(date);
    selectDay(date);
  }
  return (
    <section className="calendar-section">
      <div className="calendar-toolbar">
        <div className="month-controls">
          <h2>
            {dateLabel(month, { month: "long", year: "numeric" }).replace(
              " г.",
              "",
            )}
          </h2>
          <div className="month-buttons">
            <button
              className="icon-button"
              aria-label="Предыдущий месяц"
              onClick={() => changeMonth(-1)}
            >
              <ChevronLeft size={19} />
            </button>
            <button
              className="icon-button"
              aria-label="Следующий месяц"
              onClick={() => changeMonth(1)}
            >
              <ChevronRight size={19} />
            </button>
          </div>
          <button
            className="button button-small button-secondary"
            onClick={() => {
              setMonth(monthStart(today()));
              selectDay(today());
            }}
          >
            Сегодня
          </button>
        </div>
        <div className="calendar-filter">
          <label className="sr-only" htmlFor="workout-filter">
            Фильтр по типу тренировки
          </label>
          <select
            id="workout-filter"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          >
            <option value="all">Все тренировки</option>
            {workoutTypes.map((type) => (
              <option key={type} value={type}>
                {types[type]}
              </option>
            ))}
          </select>
          <span className="view-label">
            <CalendarDays size={15} />
            Месяц
          </span>
        </div>
      </div>
      <div className="calendar-legend">
        {statuses.map((status) => (
          <Status key={status} status={status} />
        ))}
      </div>
      {loading && (
        <div className="inline-loading" role="status">
          <LoaderCircle className="spin" size={17} />
          Загружаем тренировки…
        </div>
      )}
      <div className="calendar-grid">
        <div className="weekday-row">
          {["ПН", "ВТ", "СР", "ЧТ", "ПТ", "СБ", "ВС"].map((day) => (
            <span key={day}>{day}</span>
          ))}
        </div>
        <div className="calendar-days">
          {days.map((date) => {
            const items = visible.filter((w) => w.date === date);
            const offMonth = date.slice(0, 7) !== month.slice(0, 7);
            return (
              <div
                key={date}
                className={`calendar-day ${offMonth ? "off-month" : ""} ${date === today() ? "is-today" : ""} ${date === selected ? "is-selected" : ""} ${dropDate === date ? "is-drop" : ""}`}
                onDragOver={(event) => {
                  event.preventDefault();
                  setDropDate(date);
                }}
                onDragLeave={() => setDropDate("")}
                onDrop={(event) => {
                  event.preventDefault();
                  setDropDate("");
                  const id = event.dataTransfer.getData("text/plain");
                  const item = workouts.find((w) => w.id === id);
                  if (item) void move(item, date);
                }}
              >
                <div className="day-heading">
                  <button
                    className="day-number"
                    onClick={() => {
                      if (offMonth) setMonth(monthStart(date));
                      selectDay(date);
                    }}
                    aria-label={`Выбрать ${dateLabel(date)}`}
                    aria-pressed={date === selected}
                  >
                    {dateValue(date).getDate()}
                  </button>
                  <button
                    className="day-add"
                    aria-label={`Добавить тренировку ${dateLabel(date)}`}
                    onClick={() => create(date)}
                  >
                    <Plus size={13} />
                  </button>
                </div>
                <div className="day-workouts">
                  {items.map((workout) => (
                    <button
                      draggable
                      key={workout.id}
                      className={`calendar-workout workout-${workout.type} workout-status-${workout.status}`}
                      onDragStart={(event) => {
                        event.dataTransfer.setData("text/plain", workout.id);
                        event.dataTransfer.effectAllowed = "move";
                      }}
                      onDragEnd={() => setDropDate("")}
                      onClick={() => open(workout)}
                    >
                      <span className="workout-title">
                        {workout.status === "completed" ? (
                          <CheckCircle2 size={12} />
                        ) : workout.type === "intervals" ? (
                          <Activity size={12} />
                        ) : (
                          <Footprints size={12} />
                        )}
                        {workout.title}
                      </span>
                      <span className="workout-description">
                        {workout.is_unplanned
                          ? actualSummary(workout)
                          : [
                              workout.distance_km
                                ? `${number(workout.distance_km)} км`
                                : "",
                              workout.duration_min
                                ? `${number(workout.duration_min)} мин`
                                : "",
                              workout.heart_rate_zone
                                ? `Z${workout.heart_rate_zone}`
                                : "",
                            ]
                              .filter(Boolean)
                              .join(" · ") || types[workout.type]}
                      </span>
                      <span className="workout-mini-status">
                        {statusNames[workout.status]}
                      </span>
                      <UnplannedBadge workout={workout} />
                    </button>
                  ))}
                </div>
                <div
                  className="mobile-dots"
                  aria-label={`${items.length} тренировок`}
                >
                  {items.slice(0, 4).map((item) => (
                    <span key={item.id} className={`dot-${item.status}`} />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {monthItems.length === 0 && !loading && (
        <div className="calendar-empty-hint">
          <Footprints size={18} />
          <p>
            Здесь начнётся ваш тренировочный план.
            <br />
            <span>Добавьте тренировку кнопкой + или импортируйте JSON.</span>
          </p>
          <button
            className="button button-secondary button-small"
            onClick={() => create(selected)}
          >
            Добавить первую
          </button>
        </div>
      )}
      <div className="mobile-agenda">
        <div className="agenda-heading">
          <h3>
            {agendaMode === "day"
              ? dateLabel(selected, {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                })
              : `${dateLabel(monday(selected))} — ${dateLabel(shiftDate(monday(selected), 6))}`}
          </h3>
          <div className="segmented">
            <button
              className={agendaMode === "day" ? "active" : ""}
              onClick={() => setAgendaMode("day")}
            >
              День
            </button>
            <button
              className={agendaMode === "week" ? "active" : ""}
              onClick={() => setAgendaMode("week")}
            >
              Неделя
            </button>
          </div>
        </div>
        {agendaItems.length ? (
          agendaItems.map((workout) => (
            <button
              className={`agenda-workout workout-${workout.type}`}
              key={workout.id}
              onClick={() => open(workout)}
            >
              <span className="agenda-icon">
                <Footprints size={22} />
              </span>
              <span>
                <small>
                  {workout.is_unplanned ? "Пробежка" : types[workout.type]}
                  {agendaMode === "week" ? ` · ${dateLabel(workout.date)}` : ""}
                </small>
                <strong>{workout.title}</strong>
                <UnplannedBadge workout={workout} />
                <span className="agenda-details">
                  {workout.is_unplanned
                    ? actualSummary(workout)
                    : [
                        workout.distance_km
                          ? `${number(workout.distance_km)} км`
                          : "",
                        workout.duration_min
                          ? `${number(workout.duration_min)} мин`
                          : "",
                        workout.heart_rate_zone
                          ? `Z${workout.heart_rate_zone}`
                          : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                </span>
                <Status status={workout.status} />
              </span>
              <ChevronRight size={18} />
            </button>
          ))
        ) : (
          <div className="agenda-empty">
            <Footprints size={22} />
            <p>
              На {agendaMode === "day" ? "этот день" : "эту неделю"} тренировок
              пока нет.
            </p>
          </div>
        )}
        <button
          className="button button-primary agenda-add"
          onClick={() => create(selected)}
        >
          <Plus size={17} />
          Добавить тренировку
        </button>
      </div>
      <div className="calendar-bottom">
        <span>
          <MoveRight size={15} />
          Перетащите тренировку, чтобы перенести её на другой день
        </span>
        <span>{monthItems.length} тренировок в этом месяце</span>
      </div>
    </section>
  );
}

function PeriodPicker({
  period,
  setPeriod,
  from,
  setFrom,
  to,
  setTo,
  includeFourWeeks = false,
}: {
  period: Period;
  setPeriod(value: Period): void;
  from: string;
  setFrom(value: string): void;
  to: string;
  setTo(value: string): void;
  includeFourWeeks?: boolean;
}) {
  return (
    <div className="period-picker">
      <Field label="Период">
        <select
          value={period}
          onChange={(event) => setPeriod(event.target.value as Period)}
        >
          <option value="week">Текущая неделя</option>
          <option value="month">Текущий месяц</option>
          {includeFourWeeks && (
            <option value="four_weeks">Последние 4 недели</option>
          )}
          <option value="custom">Свой диапазон</option>
          <option value="all">Все данные</option>
        </select>
      </Field>
      {period === "custom" && (
        <>
          <Field label="С даты">
            <input
              type="date"
              value={from}
              required
              onChange={(event) => setFrom(event.target.value)}
            />
          </Field>
          <Field label="По дату">
            <input
              type="date"
              value={to}
              min={from}
              required
              onChange={(event) => setTo(event.target.value)}
            />
          </Field>
        </>
      )}
    </div>
  );
}

function Statistics({
  workouts,
  loading,
}: {
  workouts: Workout[];
  loading: boolean;
}) {
  const [period, setPeriod] = useState<Period>("month");
  const [from, setFrom] = useState(monthStart(today()));
  const [to, setTo] = useState(monthEnd(today()));
  const range = rangeFor(period, from, to);
  const invalid = !!range.from && !!range.to && range.from > range.to;
  const filtered = workouts.filter(
    (w) =>
      (!range.from || w.date >= range.from) &&
      (!range.to || w.date <= range.to),
  );
  const stats = calculateStats(filtered);
  const plannedOnly = filtered.filter((workout) => !workout.is_unplanned);
  const plannedWeeks = new Set(
    plannedOnly.map((workout) => monday(workout.date)),
  );
  const plannedPartial = plannedOnly.filter(
    (workout) => workout.status === "partially_completed",
  ).length;
  const plannedSkipped = plannedOnly.filter(
    (workout) => workout.status === "skipped",
  ).length;
  const max = Math.max(
    1,
    ...stats.weeks.flatMap((week) => [week.planned_km, week.actual_km]),
  );
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Дистанция складывается.</h1>
          <p>План и реальные результаты за выбранный период.</p>
        </div>
      </div>
      <section className="panel stats-period">
        <PeriodPicker
          period={period}
          setPeriod={setPeriod}
          from={from}
          setFrom={setFrom}
          to={to}
          setTo={setTo}
          includeFourWeeks
        />
        {invalid && (
          <ErrorBox message="Дата окончания должна быть не раньше даты начала." />
        )}
        <span className="period-description">
          {range.from
            ? `${dateLabel(range.from)} — ${dateLabel(range.to || today())}`
            : "Вся история тренировок"}
        </span>
      </section>
      {loading && (
        <div className="inline-loading">
          <LoaderCircle className="spin" size={17} />
          Загружаем результаты…
        </div>
      )}
      <div className="stats-metrics">
        <Metric
          label="Тренировки"
          value={String(stats.total)}
          icon={CalendarDays}
          detail={`${stats.completed} выполнено · ${stats.unplanned} без плана`}
        />
        <Metric
          label="Километраж"
          value={number(stats.distance_km)}
          unit="км"
          icon={Footprints}
          detail={
            stats.planned_total
              ? `План: ${number(stats.planned_distance_km)} км`
              : "План не задан"
          }
        />
        <Metric
          label="Время бега"
          value={duration(stats.duration_sec)}
          icon={Clock3}
        />
        <Metric
          label="Выполнение плана"
          value={
            stats.planned_total
              ? number(stats.completion_percent, 0)
              : "Нет плана"
          }
          unit={stats.planned_total ? "%" : undefined}
          icon={Target}
          detail={
            stats.planned_total
              ? `${stats.planned_completed} из ${stats.planned_total} по плану`
              : "Внеплановые пробежки учитываются в общем объёме"
          }
        />
        <Metric
          label="Средний темп"
          value={pace(stats.average_pace_sec)}
          unit="/км"
          icon={Activity}
          detail="По времени и дистанции; если их нет — по записанному темпу"
        />
        <Metric
          label="Средний пульс"
          value={stats.average_hr === null ? "—" : number(stats.average_hr, 0)}
          unit={stats.average_hr === null ? "" : "уд/мин"}
          icon={Heart}
        />
        <Metric
          label="Средний RPE"
          value={stats.average_rpe === null ? "—" : number(stats.average_rpe)}
          unit={stats.average_rpe === null ? "" : "/ 10"}
          icon={Flag}
          detail="Субъективная сложность"
        />
        <Metric
          label="Выполнено / всего"
          value={String(stats.completed)}
          unit={`/ ${stats.total}`}
          icon={CheckCircle2}
        />
      </div>
      <div className="stats-charts">
        <section className="panel mileage-panel">
          <div className="panel-heading">
            <div>
              <h2>Километры по неделям</h2>
              <p>План и факт — рядом, чтобы видеть разницу.</p>
            </div>
            <div className="chart-legend">
              <span className="planned">План</span>
              <span className="actual">Факт</span>
            </div>
          </div>
          {stats.weeks.length ? (
            <div
              className="mileage-chart"
              role="img"
              aria-label="Сравнение запланированного и фактического километража по неделям"
            >
              {stats.weeks.map((week) => (
                <div className="chart-week" key={week.week}>
                  <div className="chart-bar-row">
                    <span>
                      {dateLabel(week.week, { day: "numeric", month: "short" })}
                    </span>
                    <div className="bar-pair">
                      <div
                        className="bar planned"
                        style={{ width: `${(week.planned_km / max) * 100}%` }}
                      />
                      <div
                        className="bar actual"
                        style={{ width: `${(week.actual_km / max) * 100}%` }}
                      />
                    </div>
                    <strong>
                      {number(week.actual_km)}
                      <small>
                        {plannedWeeks.has(week.week)
                          ? ` / ${number(week.planned_km)} км`
                          : " км · без плана"}
                      </small>
                    </strong>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <Empty title="Первые километры впереди">
              Сохраните пробежку или добавьте план — здесь появится ваш
              прогресс.
            </Empty>
          )}
        </section>
        <section className="panel completion-panel">
          <h2>Как идёт план</h2>
          <StadiumProgress stats={stats} variant="large" showHeading={false} />
          <div className="completion-list">
            {[
              ["Выполнено", stats.planned_completed, "completed"],
              ["Частично", plannedPartial, "partially_completed"],
              ["В плане", stats.planned, "planned"],
              ["Пропущено", plannedSkipped, "skipped"],
            ].map(([label, value, status]) => (
              <div key={String(label)}>
                <span className={`status status-${status}`}>
                  <span />
                  {label}
                </span>
                <strong>{value}</strong>
              </div>
            ))}
          </div>
        </section>
      </div>
      <section className="panel weekly-table">
        <div className="panel-heading">
          <div>
            <h2>Ритм недели</h2>
            <p>Тренировки и средние показатели по фактическим результатам.</p>
          </div>
        </div>
        {stats.weeks.length ? (
          <>
            <TrendCharts stats={stats} />
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Неделя с</th>
                    <th>Тренировки</th>
                    <th>Средний темп</th>
                    <th>Средний пульс</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.weeks.map((week) => (
                    <tr key={week.week}>
                      <td>{dateLabel(week.week)}</td>
                      <td>{week.workouts}</td>
                      <td>
                        {pace(week.average_pace_sec)}
                        {week.average_pace_sec === null ? "" : " /км"}
                      </td>
                      <td>
                        {week.average_hr === null
                          ? "—"
                          : `${number(week.average_hr, 0)} уд/мин`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="muted">В выбранном периоде пока нет тренировок.</p>
        )}
      </section>
    </>
  );
}
function TrendCharts({ stats }: { stats: Stats }) {
  return (
    <div className="trend-charts">
      {[
        { key: "workouts" as const, name: "Тренировки по неделям", unit: "" },
        { key: "average_pace_sec" as const, name: "Средний темп", unit: "/км" },
        { key: "average_hr" as const, name: "Средний пульс", unit: "уд/мин" },
      ].map((chart) => {
        const values = stats.weeks.map((week) => week[chart.key]);
        const points = values.flatMap((value, index) =>
          value === null ? [] : [{ value, index }],
        );
        const min = Math.min(...points.map((point) => point.value));
        const max = Math.max(...points.map((point) => point.value));
        const y = (value: number) =>
          74 - ((value - min) / Math.max(1, max - min)) * 52;
        const x = (index: number) =>
          14 + (index / Math.max(1, stats.weeks.length - 1)) * 252;
        return (
          <div className="trend-chart" key={chart.key}>
            <h3>{chart.name}</h3>
            {points.length ? (
              <>
                <svg viewBox="0 0 280 90" role="img" aria-label={chart.name}>
                  <path
                    d="M14 75H266M14 45H266M14 15H266"
                    className="chart-guide"
                  />
                  {points.slice(1).map((point, index) => (
                    <path
                      key={point.index}
                      d={`M${x(points[index].index)} ${y(points[index].value)}L${x(point.index)} ${y(point.value)}`}
                      className="chart-trend"
                    />
                  ))}
                  {points.map((point) => (
                    <circle
                      key={point.index}
                      cx={x(point.index)}
                      cy={y(point.value)}
                      r="3.5"
                      className="chart-point"
                    >
                      <title>
                        {dateLabel(stats.weeks[point.index].week)}:{" "}
                        {chart.key === "average_pace_sec"
                          ? pace(point.value)
                          : number(point.value)}{" "}
                        {chart.unit}
                      </title>
                    </circle>
                  ))}
                </svg>
                <small>
                  {dateLabel(stats.weeks[0].week)} —{" "}
                  {dateLabel(stats.weeks[stats.weeks.length - 1].week)}
                </small>
              </>
            ) : (
              <p className="muted">Нет фактических данных</p>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Exchange({
  onImported,
  onNotice,
}: {
  onImported(preview: ImportPreview): Promise<void>;
  onNotice(message: string): void;
}) {
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [filename, setFilename] = useState("");
  const [importError, setImportError] = useState("");
  const [exportError, setExportError] = useState("");
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [period, setPeriod] = useState<Period>("month");
  const [from, setFrom] = useState(monthStart(today()));
  const [to, setTo] = useState(monthEnd(today()));
  const fileRef = useRef<HTMLInputElement>(null);
  async function read(file?: File) {
    if (!file) return;
    setPreview(null);
    setFilename(file.name);
    setImportError("");
    setBusy(true);
    try {
      if (file.size > 2 * 1024 * 1024)
        throw new Error("План слишком большой. Выберите JSON-файл до 2 МБ.");
      let plan: unknown;
      try {
        plan = JSON.parse(await file.text());
      } catch {
        throw new Error(
          "Файл содержит некорректный JSON. Проверьте скобки, запятые и кавычки.",
        );
      }
      const data = await api<ImportPreview>(
        "/api/import/preview",
        "POST",
        plan,
      );
      setPreview(data);
    } catch (err) {
      setImportError((err as Error).message);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }
  async function confirm() {
    if (!preview) return;
    setBusy(true);
    setImportError("");
    try {
      await api("/api/import", "POST", { plan: preview.plan, confirmed: true });
      await onImported(preview);
    } catch (err) {
      setImportError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function exportData(event: FormEvent) {
    event.preventDefault();
    const range = rangeFor(period, from, to);
    setExportError("");
    if (range.from && range.to && range.from > range.to) {
      setExportError("Дата окончания должна быть не раньше даты начала.");
      return;
    }
    setExporting(true);
    try {
      const params = new URLSearchParams(range as Record<string, string>);
      const data = await api(`/api/export?${params}`);
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `running-training-${range.from || "all"}-${range.to || today()}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotice("Экспорт тренировок сохранён в JSON");
    } catch (err) {
      setExportError((err as Error).message);
    } finally {
      setExporting(false);
    }
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>От нового плана к новому старту.</h1>
          <p>Загрузите тренировки или заберите историю для анализа.</p>
        </div>
      </div>
      <div className="exchange-grid">
        <section className="panel import-panel">
          <div className="panel-icon">
            <Upload size={23} />
          </div>
          <h2>Импорт плана тренировок</h2>
          <p className="muted">
            Загрузите JSON-план. Сначала покажем тренировки, затем добавим их
            после вашего подтверждения.
          </p>
          <input
            className="sr-only"
            id="plan-file"
            type="file"
            accept=".json,application/json"
            ref={fileRef}
            onChange={(event) => void read(event.target.files?.[0])}
          />
          <div
            className="upload-zone"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              void read(event.dataTransfer.files[0]);
            }}
          >
            <FileJson size={34} strokeWidth={1.5} />
            <strong>{filename || "Ваш следующий тренировочный блок"}</strong>
            <span>Перетащите JSON сюда или выберите файл · до 2 МБ</span>
            <button
              className="button button-primary"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
            >
              {busy ? (
                <LoaderCircle className="spin" size={17} />
              ) : (
                <Upload size={17} />
              )}
              {busy ? "Проверяем…" : "Выбрать JSON-файл"}
            </button>
          </div>
          {importError && <ErrorBox message={importError} />}
          <div className="template-links">
            <a
              className="button button-secondary"
              href="/examples/training-plan.json"
              download
            >
              <Download size={17} />
              Скачать шаблон
            </a>
            <a
              className="text-link"
              href="/schemas/training-plan.schema.json"
              target="_blank"
              rel="noreferrer"
            >
              JSON Schema <ArrowRight size={14} />
            </a>
          </div>
          {preview && (
            <div className="import-preview">
              <div className="preview-title">
                <CheckCircle2 size={22} />
                <div>
                  <h3>{preview.plan.plan_name}</h3>
                  <p>
                    {preview.count} тренировок · {dateLabel(preview.start)} —{" "}
                    {dateLabel(preview.end)}
                  </p>
                </div>
              </div>
              {preview.warnings.map((warning, index) => (
                <div className="warning-message" key={index}>
                  <Info size={17} />
                  {warning}
                </div>
              ))}
              <div className="preview-workouts">
                {preview.plan.workouts.slice(0, 12).map((workout, index) => (
                  <div key={index}>
                    <time>{dateLabel(workout.date)}</time>
                    <strong>{workout.title}</strong>
                    <small>
                      {types[workout.type]}
                      {workout.distance_km
                        ? ` · ${number(workout.distance_km)} км`
                        : ""}
                    </small>
                  </div>
                ))}
                {preview.count > 12 && (
                  <p className="muted">И ещё {preview.count - 12} тренировок</p>
                )}
              </div>
              <p className="muted">
                Подтвердите добавление. Существующие тренировки сохранятся.
              </p>
              <button
                className="button button-primary"
                disabled={busy}
                onClick={() => void confirm()}
              >
                {busy ? (
                  <LoaderCircle className="spin" size={17} />
                ) : (
                  <Check size={17} />
                )}
                Подтвердить импорт ({preview.count})
              </button>
              <button
                className="button button-ghost"
                disabled={busy}
                onClick={() => {
                  setPreview(null);
                  setFilename("");
                }}
              >
                Отменить
              </button>
            </div>
          )}
        </section>
        <section className="panel export-panel">
          <div className="panel-icon mint">
            <Download size={23} />
          </div>
          <h2>Экспорт тренировочных данных</h2>
          <p className="muted">
            План, результаты, статусы, RPE, комментарии и история переносов в
            одном JSON-файле.
          </p>
          <form onSubmit={(event) => void exportData(event)}>
            <PeriodPicker
              period={period}
              setPeriod={setPeriod}
              from={from}
              setFrom={setFrom}
              to={to}
              setTo={setTo}
            />
            <div className="export-includes">
              <span>
                <CheckCircle2 size={17} />
                Запланированные тренировки
              </span>
              <span>
                <CheckCircle2 size={17} />
                Фактические результаты
              </span>
              <span>
                <CheckCircle2 size={17} />
                Ощущения и комментарии
              </span>
              <span>
                <CheckCircle2 size={17} />
                История изменения дат
              </span>
            </div>
            {exportError && <ErrorBox message={exportError} />}
            <button className="button button-primary" disabled={exporting}>
              {exporting ? (
                <LoaderCircle className="spin" size={17} />
              ) : (
                <Download size={17} />
              )}
              Скачать данные JSON
            </button>
          </form>
          <a
            className="text-link export-schema"
            href="/schemas/training-export.schema.json"
            target="_blank"
            rel="noreferrer"
          >
            Схема экспорта <ArrowRight size={14} />
          </a>
          <div className="ai-tip">
            <span className="ai-tip-title">ЧТО ДЕЛАТЬ С ЭКСПОРТОМ</span>
            <p>
              Передайте файл вашему AI-помощнику: «Проанализируй выполнение
              плана за последние 4 недели и предложи следующий тренировочный
              блок».
            </p>
            <small>Изменения в календаре всегда подтверждаете вы.</small>
          </div>
        </section>
      </div>
    </>
  );
}

function Settings({
  user,
  garmin,
  workouts,
  logout,
  install,
  onInstall,
}: {
  user: User;
  garmin: ReturnType<typeof useGarminIntegration>;
  workouts: Workout[];
  logout(): Promise<void>;
  install: InstallPrompt | null;
  onInstall(): Promise<void>;
}) {
  const standalone = window.matchMedia("(display-mode: standalone)").matches;
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>В вашем ритме.</h1>
          <p>Аккаунт, подключение Garmin и установка приложения.</p>
        </div>
      </div>
      <div className="settings-grid">
        <section className="panel">
          <h2>Пользователь</h2>
          <div className="settings-user">
            <span className="avatar">{user.username[0].toUpperCase()}</span>
            <div>
              <strong>{user.username}</strong>
              <p>Личный аккаунт с паролем.</p>
            </div>
          </div>
          <button
            className="button button-secondary"
            onClick={() => void logout()}
          >
            <LogOut size={17} />
            Сменить пользователя
          </button>
          <div className="auth-notice auth-security">
            <ShieldCheck size={20} />
            <p>
              <strong>Ваши тренировки доступны по логину и паролю.</strong>
              Кнопка «Сменить пользователя» завершает текущий сеанс. Для
              следующего входа понадобится пароль вашего аккаунта.
            </p>
          </div>
        </section>
        <section className="panel">
          <div className="panel-icon">
            <Footprints size={23} />
          </div>
          <h2>Приложение на телефоне</h2>
          <p className="muted">
            Добавьте календарь на главный экран и открывайте его как обычное
            приложение.
          </p>
          {standalone ? (
            <div className="installed-note">
              <CheckCircle2 size={20} />
              Приложение уже установлено
            </div>
          ) : install ? (
            <button
              className="button button-primary"
              onClick={() => void onInstall()}
            >
              <Download size={17} />
              Установить приложение
            </button>
          ) : (
            <div className="install-instructions">
              <p>
                <strong>iPhone · Safari</strong>
                <span>Откройте меню «Поделиться» → «На экран Домой».</span>
              </p>
              <p>
                <strong>Android · Chrome</strong>
                <span>
                  Откройте меню браузера → «Установить приложение» или «Добавить
                  на главный экран».
                </span>
              </p>
              <p>
                <strong>Компьютер</strong>
                <span>
                  Нажмите значок установки в адресной строке браузера, если он
                  доступен.
                </span>
              </p>
            </div>
          )}
          <div className="info-note">
            <Info size={17} />
            <span>
              Оболочка приложения доступна без сети. Загрузка и сохранение
              тренировок требуют подключения к серверу. Для установки PWA нужен
              HTTPS или localhost.
            </span>
          </div>
        </section>
        <GarminIntegration model={garmin} workouts={workouts} />
        <section className="panel roadmap-panel">
          <h2>Следующие дистанции</h2>
          <p className="muted">
            Ручное планирование и запись результатов уже доступны. Эти
            интеграции появятся позже.
          </p>
          {[
            {
              title: "Файлы активности",
              phase: "Phase 2",
              text: "Импорт FIT / GPX / TCX появится позже. Пока файлы можно прикреплять к тренировке, а пробежки — получать через подключение Garmin выше.",
            },
            {
              title: "AI Coach",
              phase: "Phase 3",
              text: "Анализ тренировочного блока и предложения по плану. Все изменения применяете вы.",
            },
          ].map((item) => (
            <article className="roadmap-item" key={item.title}>
              <h3>{item.title}</h3>
              <span className="coming-later">Coming later · {item.phase}</span>
              <p>{item.text}</p>
            </article>
          ))}
        </section>
      </div>
    </>
  );
}

function WorkoutEditor({
  editing,
  garminSyncVersion,
  close,
  onSaved,
  onDeleted,
}: {
  editing: Editing;
  garminSyncVersion?: string;
  close(): void;
  onSaved(workout: Workout, message: string): void;
  onDeleted(id: string): void;
}) {
  const [workout, setWorkout] = useState(editing.workout);
  const [tab, setTab] = useState<EditTab>(
    editing.workout?.is_unplanned && editing.tab === "plan"
      ? "result"
      : editing.tab,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState(false);
  const [moving, setMoving] = useState(false);
  const [newDate, setNewDate] = useState(editing.date);
  const [reason, setReason] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const [plan, setPlan] = useState<Record<string, string>>(() => {
    const record: Record<string, string> = {};
    const input = editing.workout;
    if (input)
      Object.entries(input).forEach(([key, value]) => {
        if (typeof value === "string" || typeof value === "number")
          record[key] = String(value);
      });
    record.date = editing.date;
    record.type ||= "easy";
    record.title ||= "";
    record.status ||= "planned";
    if (input?.intervals)
      Object.entries(input.intervals).forEach(
        ([key, value]) => (record[`interval_${key}`] = String(value)),
      );
    return record;
  });
  const [result, setResult] = useState<Record<string, string>>(() => {
    const record: Record<string, string> = {};
    if (editing.workout?.result)
      Object.entries(editing.workout.result).forEach(([key, value]) => {
        if (typeof value === "string" || typeof value === "number")
          record[key] = String(value);
      });
    record.time = timeInput(editing.workout?.result?.duration_sec);
    return record;
  });
  const [fullyCompleted, setFullyCompleted] = useState(
    editing.workout?.result?.fully_completed ?? true,
  );
  const change = (key: string, value: string) =>
    setPlan((prev) => ({ ...prev, [key]: value }));
  const changeResult = (key: string, value: string) =>
    setResult((prev) => ({ ...prev, [key]: value }));
  const applyScreenshot = (values: Partial<ResultInput>) => {
    setResult((previous) => {
      const next = { ...previous };
      for (const key of [
        "distance_km",
        "average_pace",
        "avg_hr",
        "max_hr",
        "cadence",
        "calories",
      ] as const)
        if (values[key] !== undefined) next[key] = String(values[key]);
      if (values.duration_sec !== undefined)
        next.time = timeInput(values.duration_sec);
      return next;
    });
    setError("");
  };
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current
      ?.querySelector<HTMLElement>("button, input, select, textarea")
      ?.focus();
    function keydown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (!busy) close();
      }
      if (event.key === "Tab") {
        const nodes = Array.from(
          dialogRef.current?.querySelectorAll<HTMLElement>(
            "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]",
          ) || [],
        );
        if (
          nodes.length &&
          event.shiftKey &&
          document.activeElement === nodes[0]
        ) {
          event.preventDefault();
          nodes[nodes.length - 1].focus();
        } else if (
          nodes.length &&
          !event.shiftKey &&
          document.activeElement === nodes[nodes.length - 1]
        ) {
          event.preventDefault();
          nodes[0].focus();
        }
      }
    }
    document.addEventListener("keydown", keydown);
    return () => {
      document.body.style.overflow = originalOverflow;
      document.removeEventListener("keydown", keydown);
      previous?.focus();
    };
  }, [busy]);
  async function savePlan(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const input: Record<string, unknown> = {
        date: plan.date,
        type: plan.type,
        title: plan.title.trim(),
        status: plan.status,
      };
      [
        "description",
        "goal",
        "target_pace",
        "warmup",
        "cooldown",
        "notes",
      ].forEach((key) => {
        if (plan[key]?.trim()) input[key] = plan[key].trim();
      });
      [
        "distance_km",
        "duration_min",
        "target_hr_min",
        "target_hr_max",
        "heart_rate_zone",
        "repetitions",
        "recovery_min",
        "recovery_distance_m",
        "warmup_min",
        "cooldown_min",
      ].forEach((key) => {
        if (plan[key] !== undefined && plan[key] !== "")
          input[key] = Number(plan[key]);
      });
      const interval: Record<string, unknown> = {};
      [
        "repetitions",
        "distance_m",
        "duration_min",
        "recovery_min",
        "recovery_distance_m",
      ].forEach((key) => {
        if (plan[`interval_${key}`])
          interval[key] = Number(plan[`interval_${key}`]);
      });
      ["target_pace", "description"].forEach((key) => {
        if (plan[`interval_${key}`]?.trim())
          interval[key] = plan[`interval_${key}`].trim();
      });
      if (Object.keys(interval).length) input.intervals = interval;
      if (
        input.target_hr_min &&
        input.target_hr_max &&
        Number(input.target_hr_min) > Number(input.target_hr_max)
      )
        throw new Error("Минимальный пульс не должен превышать максимальный.");
      const data = await api<{ workout: Workout }>(
        workout ? `/api/workouts/${workout.id}` : "/api/workouts",
        workout ? "PUT" : "POST",
        input as unknown as WorkoutInput,
      );
      onSaved(
        data.workout,
        workout ? "Тренировка сохранена" : "Тренировка добавлена",
      );
      close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function saveResult(event: FormEvent) {
    event.preventDefault();
    if (!workout) return;
    setBusy(true);
    setError("");
    try {
      const input: Record<string, unknown> = {
        fully_completed: fullyCompleted,
        source: "manual",
      };
      ["distance_km", "avg_hr", "max_hr", "cadence", "calories", "rpe"].forEach(
        (key) => {
          if (result[key] !== undefined && result[key] !== "")
            input[key] = Number(result[key]);
        },
      );
      ["average_pace", "comment", "notes"].forEach((key) => {
        if (result[key]?.trim()) input[key] = result[key].trim();
      });
      if (result.time?.trim()) {
        const parts = result.time.split(":").map(Number);
        if (
          parts.length < 2 ||
          parts.length > 3 ||
          parts.some(
            (value) =>
              !Number.isFinite(value) || value < 0 || !Number.isInteger(value),
          ) ||
          parts[parts.length - 1] > 59 ||
          (parts.length === 3 && parts[1] > 59)
        )
          throw new Error(
            "Укажите время в формате мм:сс или чч:мм:сс, например 42:01.",
          );
        input.duration_sec =
          parts.length === 3
            ? parts[0] * 3600 + parts[1] * 60 + parts[2]
            : parts[0] * 60 + parts[1];
      }
      if (
        input.avg_hr &&
        input.max_hr &&
        Number(input.avg_hr) > Number(input.max_hr)
      )
        throw new Error("Средний пульс не должен превышать максимальный.");
      const data = await api<{ workout: Workout }>(
        `/api/workouts/${workout.id}/result`,
        "PUT",
        input as unknown as ResultInput,
      );
      onSaved(data.workout, "Результат сохранён. Статистика обновлена.");
      close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function move() {
    if (!workout) return;
    setBusy(true);
    setError("");
    try {
      const data = await api<{ workout: Workout }>(
        `/api/workouts/${workout.id}/reschedule`,
        "POST",
        { date: newDate, reason: reason.trim() || undefined },
      );
      onSaved(data.workout, `Тренировка перенесена на ${dateLabel(newDate)}`);
      close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function deleteWorkout() {
    if (!workout) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/workouts/${workout.id}`, "DELETE", { confirm: true });
      onDeleted(workout.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function upload(files: FileList | null) {
    if (!workout || !files?.length) return;
    setBusy(true);
    setError("");
    try {
      if (files.length > 5)
        throw new Error("Выберите не более 5 файлов за один раз.");
      const body = new FormData();
      Array.from(files).forEach((file) => {
        if (file.size > 10 * 1024 * 1024)
          throw new Error(`Файл «${file.name}» больше 10 МБ.`);
        body.append("files", file);
      });
      const data = await api<{ workout: Workout }>(
        `/api/workouts/${workout.id}/attachments`,
        "POST",
        body,
      );
      setWorkout(data.workout);
      onSaved(data.workout, "Файлы прикреплены");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      if (uploadRef.current) uploadRef.current.value = "";
    }
  }
  async function deleteFile(id: string) {
    if (!workout) return;
    const file = workout.attachments.find((item) => item.id === id);
    if (!window.confirm(`Удалить файл «${file?.original_name || ""}»?`)) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/attachments/${id}`, "DELETE");
      const next = {
        ...workout,
        attachments: workout.attachments.filter((file) => file.id !== id),
      };
      setWorkout(next);
      onSaved(next, "Файл удалён");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const numericField = (
    key: string,
    label: string,
    options: {
      min?: number;
      max?: number;
      step?: string;
      placeholder?: string;
    } = {},
  ) => (
    <Field key={key} label={label}>
      <input
        type="number"
        value={plan[key] || ""}
        onChange={(event) => change(key, event.target.value)}
        min={options.min ?? 0}
        max={options.max}
        step={options.step || "any"}
        placeholder={options.placeholder}
      />
    </Field>
  );
  const textField = (key: string, label: string, placeholder = "") => (
    <Field key={key} label={label}>
      <input
        value={plan[key] || ""}
        onChange={(event) => change(key, event.target.value)}
        placeholder={placeholder}
      />
    </Field>
  );
  const resultNumber = (
    key: string,
    label: string,
    min = 0,
    max?: number,
    step = "any",
  ) => (
    <Field label={label} key={key}>
      <input
        type="number"
        value={result[key] || ""}
        min={min}
        max={max}
        step={step}
        onChange={(event) => changeResult(key, event.target.value)}
      />
    </Field>
  );
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) close();
      }}
    >
      <div
        className="workout-dialog"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="workout-dialog-title"
      >
        <header className="dialog-header">
          <div>
            <h2 id="workout-dialog-title">
              {workout ? workout.title : "Новая тренировка"}
            </h2>
            {workout && (
              <span className="dialog-date">{dateLabel(workout.date)}</span>
            )}
            {workout && <Status status={workout.status} />}
            {workout && <UnplannedBadge workout={workout} />}
          </div>
          <button
            className="icon-button"
            aria-label="Закрыть тренировку"
            onClick={close}
            disabled={busy}
          >
            <X size={22} />
          </button>
        </header>
        <div
          className="editor-tabs"
          role="tablist"
          aria-label="Данные тренировки"
        >
          {[
            { id: "plan" as const, label: "План", icon: CalendarDays },
            { id: "result" as const, label: "Результат", icon: CheckCircle2 },
            { id: "files" as const, label: "Файлы и история", icon: Paperclip },
          ]
            .filter(({ id }) => !workout?.is_unplanned || id !== "plan")
            .map(({ id, label, icon: Icon }) => (
              <button
                role="tab"
                aria-selected={tab === id}
                key={id}
                className={tab === id ? "active" : ""}
                disabled={!workout && id !== "plan"}
                onClick={() => {
                  setTab(id);
                  setError("");
                }}
              >
                <Icon size={16} />
                {label}
              </button>
            ))}
        </div>
        <div className="dialog-body">
          {error && <ErrorBox message={error} />}
          {remove ? (
            <div className="confirmation">
              <span className="delete-icon">
                <Trash2 size={28} />
              </span>
              <h3>Удалить тренировку?</h3>
              <p>
                «{workout?.title}» исчезнет из календаря и статистики вместе с
                результатом и прикреплёнными файлами. Действие требует вашего
                подтверждения.
              </p>
              <div className="action-row">
                <button
                  className="button button-danger"
                  disabled={busy}
                  onClick={() => void deleteWorkout()}
                >
                  {busy && <LoaderCircle className="spin" size={17} />}Да,
                  удалить тренировку
                </button>
                <button
                  className="button button-secondary"
                  onClick={() => setRemove(false)}
                  disabled={busy}
                >
                  Отмена
                </button>
              </div>
            </div>
          ) : moving ? (
            <div className="reschedule-form">
              <h3>Перенести тренировку</h3>
              <p className="muted">
                Текущая дата: {dateLabel(workout!.date)}. Изменение сохранится в
                истории.
              </p>
              <Field label="Новая дата">
                <input
                  type="date"
                  value={newDate}
                  required
                  onChange={(event) => setNewDate(event.target.value)}
                />
              </Field>
              <Field label="Причина переноса (необязательно)">
                <textarea
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  rows={3}
                  placeholder="Например, нужен дополнительный день отдыха"
                />
              </Field>
              <div className="action-row">
                <button
                  className="button button-primary"
                  disabled={busy || !newDate || newDate === workout!.date}
                  onClick={() => void move()}
                >
                  {busy ? (
                    <LoaderCircle className="spin" size={17} />
                  ) : (
                    <MoveRight size={17} />
                  )}
                  Перенести
                </button>
                <button
                  className="button button-secondary"
                  onClick={() => setMoving(false)}
                  disabled={busy}
                >
                  Отмена
                </button>
              </div>
            </div>
          ) : (
            <>
              {tab === "plan" && (
                <form id="plan-form" onSubmit={(event) => void savePlan(event)}>
                  <div className="form-grid">
                    <Field label="Название тренировки" wide>
                      <input
                        value={plan.title}
                        onChange={(event) =>
                          change("title", event.target.value)
                        }
                        required
                        maxLength={160}
                        placeholder="Например, лёгкий бег 5 км"
                      />
                    </Field>
                    <Field label="Тип тренировки">
                      <select
                        value={plan.type}
                        onChange={(event) => change("type", event.target.value)}
                      >
                        {workoutTypes.map((type) => (
                          <option key={type} value={type}>
                            {types[type]}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Дата">
                      <input
                        type="date"
                        value={plan.date}
                        required
                        onChange={(event) => change("date", event.target.value)}
                      />
                    </Field>
                    <Field
                      label="Статус"
                      wide
                      hint={
                        workout?.result
                          ? "Статус определяется результатом"
                          : "Чтобы отметить выполнение, сохраните фактический результат."
                      }
                    >
                      <select
                        value={plan.status}
                        disabled={!!workout?.result}
                        onChange={(event) =>
                          change("status", event.target.value)
                        }
                      >
                        {statuses.map((status) => (
                          <option
                            key={status}
                            value={status}
                            disabled={
                              !workout?.result &&
                              (status === "completed" ||
                                status === "partially_completed")
                            }
                          >
                            {statusNames[status]}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Описание" wide>
                      <textarea
                        value={plan.description || ""}
                        onChange={(event) =>
                          change("description", event.target.value)
                        }
                        rows={2}
                        placeholder="Как должна пройти тренировка"
                      />
                    </Field>
                    <Field label="Цель тренировки" wide>
                      <input
                        value={plan.goal || ""}
                        onChange={(event) => change("goal", event.target.value)}
                        placeholder="Например, работа над скоростью"
                      />
                    </Field>
                    {numericField("distance_km", "Дистанция, км")}
                    {numericField("duration_min", "Длительность, мин")}
                    {textField(
                      "target_pace",
                      "Целевой темп, мин/км",
                      "6:30–6:45",
                    )}
                    {numericField("heart_rate_zone", "Пульсовая зона", {
                      min: 1,
                      max: 5,
                      step: "1",
                      placeholder: "1–5",
                    })}
                    {numericField("target_hr_min", "Целевой пульс от, уд/мин", {
                      max: 250,
                      step: "1",
                    })}
                    {numericField("target_hr_max", "Целевой пульс до, уд/мин", {
                      max: 250,
                      step: "1",
                    })}
                  </div>
                  <details
                    className="form-details"
                    open={plan.type === "intervals" || !!workout?.intervals}
                  >
                    <summary>
                      <Activity size={17} />
                      Интервалы и восстановление
                    </summary>
                    <div className="form-grid">
                      {numericField("repetitions", "Количество повторов", {
                        min: 1,
                        step: "1",
                      })}
                      {numericField(
                        "interval_repetitions",
                        "Повторы в интервале",
                        { min: 1, step: "1" },
                      )}
                      {numericField(
                        "interval_distance_m",
                        "Дистанция интервала, м",
                      )}
                      {numericField(
                        "interval_duration_min",
                        "Время интервала, мин",
                      )}
                      {textField(
                        "interval_target_pace",
                        "Темп интервала, мин/км",
                        "6:30–6:45",
                      )}
                      {textField("interval_description", "Описание интервалов")}
                      {numericField(
                        "interval_recovery_min",
                        "Восстановление в интервале, мин",
                      )}
                      {numericField(
                        "interval_recovery_distance_m",
                        "Восстановление в интервале, м",
                      )}
                      {numericField(
                        "recovery_min",
                        "Общее восстановление, мин",
                      )}
                      {numericField(
                        "recovery_distance_m",
                        "Общее восстановление, м",
                      )}
                    </div>
                  </details>
                  <details
                    className="form-details"
                    open={
                      !!plan.warmup ||
                      !!plan.warmup_min ||
                      !!plan.cooldown ||
                      !!plan.cooldown_min
                    }
                  >
                    <summary>
                      <Footprints size={17} />
                      Разминка и заминка
                    </summary>
                    <div className="form-grid">
                      {numericField("warmup_min", "Разминка, мин")}
                      {textField(
                        "warmup",
                        "Описание разминки",
                        "Лёгкий бег и упражнения",
                      )}
                      {numericField("cooldown_min", "Заминка, мин")}
                      {textField(
                        "cooldown",
                        "Описание заминки",
                        "Лёгкий бег и растяжка",
                      )}
                    </div>
                  </details>
                  <Field label="Заметки к плану">
                    <textarea
                      value={plan.notes || ""}
                      onChange={(event) => change("notes", event.target.value)}
                      rows={3}
                      placeholder="Что важно учесть перед пробежкой"
                    />
                  </Field>
                  {!workout && (
                    <div className="info-note">
                      <Info size={17} />
                      <span>
                        Сначала сохраните тренировку. После этого можно записать
                        результат и прикрепить файлы.
                      </span>
                    </div>
                  )}
                </form>
              )}
              {tab === "result" && workout && (
                <form
                  id="result-form"
                  onSubmit={(event) => void saveResult(event)}
                >
                  {!workout.is_unplanned && (
                    <div className="result-plan-note">
                      <Flag size={19} />
                      <span>
                        <strong>В плане:</strong>{" "}
                        {[
                          workout.distance_km
                            ? `${number(workout.distance_km)} км`
                            : "",
                          workout.duration_min
                            ? `${number(workout.duration_min)} мин`
                            : "",
                          workout.target_pace
                            ? `${workout.target_pace} /км`
                            : "",
                        ]
                          .filter(Boolean)
                          .join(" · ") || workout.title}
                      </span>
                    </div>
                  )}
                  <GarminResultDetails
                    result={workout.result}
                    workoutId={workout.id}
                    syncVersion={garminSyncVersion}
                  />
                  <ScreenshotImport
                    onApply={applyScreenshot}
                    disabled={busy}
                    existingValues={{
                      distance_km: result.distance_km,
                      duration_sec: result.time,
                      average_pace: result.average_pace,
                      avg_hr: result.avg_hr,
                      max_hr: result.max_hr,
                      cadence: result.cadence,
                      calories: result.calories,
                    }}
                  />
                  <div className="form-grid">
                    {resultNumber("distance_km", "Фактическая дистанция, км")}
                    <Field label="Фактическое время" hint="ММ:СС или ЧЧ:ММ:СС">
                      <input
                        value={result.time || ""}
                        placeholder="42:01"
                        onChange={(event) =>
                          changeResult("time", event.target.value)
                        }
                        inputMode="text"
                      />
                    </Field>
                    <Field label="Средний темп, мин/км">
                      <input
                        value={result.average_pace || ""}
                        placeholder="8:22"
                        onChange={(event) =>
                          changeResult("average_pace", event.target.value)
                        }
                      />
                    </Field>
                    {resultNumber(
                      "avg_hr",
                      "Средний пульс, уд/мин",
                      1,
                      250,
                      "1",
                    )}
                    {resultNumber(
                      "max_hr",
                      "Максимальный пульс, уд/мин",
                      1,
                      250,
                      "1",
                    )}
                    {resultNumber("cadence", "Каденс, шагов/мин", 1, 300, "1")}
                    {resultNumber(
                      "calories",
                      "Калории, ккал",
                      0,
                      undefined,
                      "1",
                    )}
                    <Field label="Сложность RPE, 1–10">
                      <select
                        value={result.rpe || ""}
                        onChange={(event) =>
                          changeResult("rpe", event.target.value)
                        }
                      >
                        <option value="">Не указано</option>
                        {Array.from(
                          { length: 10 },
                          (_, index) => index + 1,
                        ).map((value) => (
                          <option value={value} key={value}>
                            {value} ·{" "}
                            {value <= 2
                              ? "очень легко"
                              : value <= 4
                                ? "легко"
                                : value <= 6
                                  ? "умеренно"
                                  : value <= 8
                                    ? "тяжело"
                                    : "максимально"}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Комментарий после пробежки" wide>
                      <textarea
                        value={result.comment || ""}
                        onChange={(event) =>
                          changeResult("comment", event.target.value)
                        }
                        rows={3}
                        placeholder="Как прошла тренировка?"
                      />
                    </Field>
                    <Field label="Дополнительные заметки" wide>
                      <textarea
                        value={result.notes || ""}
                        onChange={(event) =>
                          changeResult("notes", event.target.value)
                        }
                        rows={2}
                      />
                    </Field>
                  </div>
                  <label className="checkbox-field">
                    <input
                      type="checkbox"
                      checked={fullyCompleted}
                      onChange={(event) =>
                        setFullyCompleted(event.target.checked)
                      }
                    />
                    <span>
                      <strong>Тренировка выполнена полностью</strong>
                      <small>
                        {fullyCompleted
                          ? "После сохранения статус будет «Выполнено»."
                          : "После сохранения статус будет «Частично»."}
                      </small>
                    </span>
                  </label>
                  <div className="info-note">
                    <Info size={17} />
                    <span>
                      Результат хранится отдельно от плана. Километраж, время и
                      другие показатели обновят статистику.
                    </span>
                  </div>
                </form>
              )}
              {tab === "files" && workout && (
                <>
                  <section className="attachments-section">
                    <h3>Файлы тренировки</h3>
                    <p className="muted">
                      Скриншоты, изображения, JSON, GPX, FIT, TCX и другие
                      небольшие файлы. До 10 МБ каждый, до 5 за одну загрузку.
                    </p>
                    <input
                      className="sr-only"
                      type="file"
                      multiple
                      ref={uploadRef}
                      onChange={(event) => void upload(event.target.files)}
                    />
                    <button
                      className="button button-secondary"
                      disabled={busy}
                      onClick={() => uploadRef.current?.click()}
                    >
                      {busy ? (
                        <LoaderCircle className="spin" size={17} />
                      ) : (
                        <Paperclip size={17} />
                      )}
                      Прикрепить файлы
                    </button>
                    <div className="file-list">
                      {workout.attachments.length ? (
                        workout.attachments.map((file) => (
                          <div className="file-item" key={file.id}>
                            <span className="file-icon">
                              <Paperclip size={18} />
                            </span>
                            <span>
                              <strong>{file.original_name}</strong>
                              <small>
                                {file.size_bytes < 1024 * 1024
                                  ? `${number(file.size_bytes / 1024, 0)} КБ`
                                  : `${number(file.size_bytes / (1024 * 1024))} МБ`}
                              </small>
                            </span>
                            <a
                              href={`/api/attachments/${file.id}`}
                              className="icon-button"
                              download
                              aria-label={`Скачать ${file.original_name}`}
                            >
                              <Download size={17} />
                            </a>
                            <button
                              className="icon-button danger-text"
                              disabled={busy}
                              onClick={() => void deleteFile(file.id)}
                              aria-label={`Удалить файл ${file.original_name}`}
                            >
                              <Trash2 size={17} />
                            </button>
                          </div>
                        ))
                      ) : (
                        <p className="muted file-empty">
                          Прикреплённых файлов пока нет.
                        </p>
                      )}
                    </div>
                    <div className="info-note">
                      <Info size={17} />
                      <span>
                        Файлы сохраняются как вложения. Скриншот можно
                        распознать отдельно во вкладке «Результат». Импорт
                        файлов активности появится позже.
                      </span>
                    </div>
                  </section>
                  <section className="history-section">
                    <h3>История изменений</h3>
                    {workout.history.length ? (
                      <ol>
                        {workout.history.map((item) => (
                          <li key={item.id}>
                            <span className="history-dot" />
                            <div>
                              <strong>
                                {item.from_date && item.to_date
                                  ? `${dateLabel(item.from_date)} → ${dateLabel(item.to_date)}`
                                  : item.kind === "created"
                                    ? "Тренировка создана"
                                    : item.kind === "result_updated"
                                      ? "Результат обновлён"
                                      : item.kind === "rescheduled"
                                        ? "Тренировка перенесена"
                                        : "Тренировка обновлена"}
                              </strong>
                              {item.reason && <p>{item.reason}</p>}
                              <small>
                                {new Date(item.created_at).toLocaleString(
                                  "ru-RU",
                                )}
                              </small>
                            </div>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p className="muted">Изменений пока нет.</p>
                    )}
                  </section>
                </>
              )}
            </>
          )}
        </div>
        {!remove && !moving && (
          <footer className="dialog-footer">
            {workout ? (
              <div className="editor-secondary">
                <button
                  className="button button-ghost"
                  onClick={() => {
                    setMoving(true);
                    setNewDate(workout.date);
                    setError("");
                  }}
                  disabled={busy}
                >
                  <MoveRight size={17} />
                  Перенести
                </button>
                <button
                  className="icon-button danger-text"
                  aria-label="Удалить тренировку"
                  title="Удалить тренировку"
                  disabled={busy}
                  onClick={() => {
                    setRemove(true);
                    setError("");
                  }}
                >
                  <Trash2 size={18} />
                </button>
              </div>
            ) : (
              <span className="muted">Поля можно заполнить позже</span>
            )}
            {tab !== "files" ? (
              <button
                className="button button-primary"
                type="submit"
                form={tab === "plan" ? "plan-form" : "result-form"}
                disabled={busy}
              >
                {busy ? (
                  <LoaderCircle className="spin" size={17} />
                ) : (
                  <Check size={17} />
                )}
                {tab === "plan"
                  ? "Сохранить тренировку"
                  : "Сохранить результат"}
              </button>
            ) : (
              <button
                className="button button-secondary"
                onClick={close}
                disabled={busy}
              >
                Готово
              </button>
            )}
          </footer>
        )}
      </div>
    </div>
  );
}
