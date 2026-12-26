import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  Activity,
  Check,
  Clock3,
  Footprints,
  KeyRound,
  Link2,
  LoaderCircle,
  Moon,
  RefreshCw,
  Unplug,
} from "lucide-react";
import type { Workout, WorkoutResult } from "../shared/model";
import type { GarminActivity, GarminOverview } from "../shared/garmin";
import { GarminActivityDetails } from "./GarminActivityDetails";

type Operation =
  | "loading"
  | "sync"
  | "connect"
  | "disconnect"
  | "attach"
  | "save-unplanned"
  | null;

async function requestOverview(
  path = "",
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<GarminOverview> {
  let response: Response;
  try {
    response = await fetch(`/api/garmin${path}`, {
      method,
      credentials: "same-origin",
      signal,
      headers:
        body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(
      "Не удалось связаться с сервером. Проверьте подключение и попробуйте снова.",
    );
  }
  if (!response.ok) {
    let message = "Не удалось связаться с Garmin. Попробуйте позже.";
    try {
      const data = await response.json();
      if (typeof data.error === "string") message = data.error;
    } catch {
      /* Keep the recovery message when the server is unavailable. */
    }
    throw new Error(message);
  }
  return response.json();
}

export function useGarminIntegration(
  userId: string | undefined,
  onWorkoutsChanged: () => Promise<void>,
) {
  const [overview, setOverview] = useState<GarminOverview | null>(null);
  const [operation, setOperation] = useState<Operation>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const generation = useRef(0);
  const activeRequest = useRef<AbortController | null>(null);
  const operationRef = useRef<Operation>(null);
  const onChanged = useRef(onWorkoutsChanged);
  onChanged.current = onWorkoutsChanged;

  async function refreshAfterFailure(
    current: number,
    controller: AbortController,
  ) {
    if (generation.current !== current || controller.signal.aborted) return;
    try {
      const latest = await requestOverview(
        "",
        "GET",
        undefined,
        controller.signal,
      );
      if (generation.current === current && !controller.signal.aborted)
        setOverview(latest);
    } catch {
      /* The original error remains visible; never retry a mutation here. */
    }
  }

  useEffect(() => {
    const current = ++generation.current;
    activeRequest.current?.abort();
    setOverview(null);
    setError("");
    setMessage("");
    if (!userId) {
      operationRef.current = null;
      setOperation(null);
      return;
    }
    const controller = new AbortController();
    activeRequest.current = controller;
    operationRef.current = "loading";
    setOperation("loading");
    const isCurrent = () =>
      generation.current === current && !controller.signal.aborted;
    void (async () => {
      try {
        let next = await requestOverview(
          "",
          "GET",
          undefined,
          controller.signal,
        );
        if (!isCurrent()) return;
        setOverview(next);
        // This effect belongs to the authenticated session, never to workout refreshes.
        if (next.connection.connected) {
          operationRef.current = "sync";
          setOperation("sync");
          next = await requestOverview("/sync", "POST", {}, controller.signal);
          if (!isCurrent()) return;
          setOverview(next);
          await onChanged.current();
        }
      } catch (err) {
        if (isCurrent()) {
          setError(
            err instanceof Error
              ? err.message
              : "Синхронизация недоступна. Попробуйте позже.",
          );
          await refreshAfterFailure(current, controller);
        }
      } finally {
        if (isCurrent()) {
          operationRef.current = null;
          setOperation(null);
          activeRequest.current = null;
        }
      }
    })();
    return () => {
      controller.abort();
      activeRequest.current?.abort();
      generation.current += 1;
    };
  }, [userId]);

  async function perform(
    kind: Exclude<Operation, "loading" | null>,
    path: string,
    method: string,
    body?: unknown,
  ) {
    if (!userId || operationRef.current) return false;
    const current = generation.current;
    const controller = new AbortController();
    activeRequest.current = controller;
    operationRef.current = kind;
    setOperation(kind);
    setError("");
    setMessage("");
    try {
      const next = await requestOverview(path, method, body, controller.signal);
      if (generation.current !== current || controller.signal.aborted)
        return false;
      setOverview(next);
      setMessage(
        kind === "disconnect"
          ? "Garmin отключён."
          : kind === "attach"
            ? "Активность записана в результат тренировки."
            : kind === "save-unplanned"
              ? "Пробежка сохранена без плана и добавлена в календарь на дату активности."
              : kind === "connect"
                ? "Ключ сохранён."
                : "Состояние Garmin обновлено.",
      );
      if (kind !== "disconnect") await onChanged.current();
      return true;
    } catch (err) {
      if (generation.current === current && !controller.signal.aborted) {
        setError(
          err instanceof Error
            ? err.message
            : "Не удалось выполнить действие. Попробуйте позже.",
        );
        await refreshAfterFailure(current, controller);
        if (
          (kind === "save-unplanned" || kind === "attach") &&
          generation.current === current &&
          !controller.signal.aborted
        )
          await onChanged.current();
      }
      return false;
    } finally {
      if (generation.current === current) {
        operationRef.current = null;
        setOperation(null);
        activeRequest.current = null;
      }
    }
  }

  async function reload() {
    if (!userId || operationRef.current) return;
    const current = generation.current;
    const controller = new AbortController();
    activeRequest.current = controller;
    operationRef.current = "loading";
    setOperation("loading");
    setError("");
    try {
      const next = await requestOverview(
        "",
        "GET",
        undefined,
        controller.signal,
      );
      if (generation.current === current && !controller.signal.aborted)
        setOverview(next);
    } catch (err) {
      if (generation.current === current && !controller.signal.aborted)
        setError(
          err instanceof Error
            ? err.message
            : "Не удалось загрузить состояние Garmin.",
        );
    } finally {
      if (generation.current === current) {
        operationRef.current = null;
        setOperation(null);
        activeRequest.current = null;
      }
    }
  }

  return {
    overview,
    operation,
    error,
    message,
    connect: (apiKey: string) =>
      perform("connect", "/connection", "PUT", { api_key: apiKey }),
    sync: () => perform("sync", "/sync", "POST", { force: true }),
    disconnect: () => perform("disconnect", "/connection", "DELETE"),
    attach: (activityId: string, workoutId: string) =>
      perform(
        "attach",
        `/activities/${encodeURIComponent(activityId)}/attach`,
        "POST",
        { workout_id: workoutId },
      ),
    saveUnplanned: (activityId: string) =>
      perform(
        "save-unplanned",
        `/activities/${encodeURIComponent(activityId)}/save-unplanned`,
        "POST",
        {},
      ),
    reload,
  };
}

type GarminModel = ReturnType<typeof useGarminIntegration>;
const number = (value: number) =>
  new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(value);
function dateLabel(value: string) {
  const date = new Date(`${value}T12:00:00`);
  return Number.isNaN(date.getTime())
    ? "Дата не указана"
    : new Intl.DateTimeFormat("ru-RU", {
        day: "numeric",
        month: "long",
      }).format(date);
}
function timestamp(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat("ru-RU", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      }).format(date);
}
function duration(seconds: number) {
  const rounded = Math.round(seconds);
  const minutes = Math.floor(rounded / 60);
  return `${Math.floor(minutes / 60) ? `${Math.floor(minutes / 60)}:` : ""}${String(minutes % 60).padStart(2, "0")}:${String(rounded % 60).padStart(2, "0")}`;
}
const states = {
  disconnected: "Не подключён",
  connected: "Подключён",
  syncing: "Синхронизация",
  error: "Ошибка синхронизации",
  reauth_required: "Обновите ключ",
  rate_limited: "Пауза Garmin",
};

export function GarminIntegration({
  model,
  workouts,
}: {
  model: GarminModel;
  workouts: Workout[];
}) {
  const [apiKey, setApiKey] = useState("");
  const [editingKey, setEditingKey] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const keyId = useId();
  const dialogId = useId();
  const connection = model.overview?.connection;
  const hasConnection = connection && connection.state !== "disconnected";
  const busy = model.operation !== null;
  const syncing = model.operation === "sync" || connection?.syncing;
  const pending = (model.overview?.activities ?? []).filter(
    (activity) => activity.sport === "running" && !activity.matched_workout_id,
  );
  useEffect(() => {
    if (confirmDisconnect) dialogRef.current?.showModal();
    else dialogRef.current?.close();
  }, [confirmDisconnect]);

  async function connect(event: FormEvent) {
    event.preventDefault();
    if (!apiKey.trim() || busy) return;
    const submittedKey = apiKey.trim();
    setApiKey("");
    if (await model.connect(submittedKey)) {
      setEditingKey(false);
    }
  }

  return (
    <section
      className="panel garmin-integration"
      aria-labelledby="garmin-title"
    >
      <div className="garmin-heading">
        <div className="panel-icon">
          <Activity size={23} />
        </div>
        <div>
          <h2 id="garmin-title">Garmin Connect</h2>
          <p className="muted">
            Пробежки под вашим планом, сон и шаги — в одном месте.
          </p>
        </div>
        {connection && (
          <span
            className={`garmin-state garmin-state-${connection.state}`}
            role="status"
          >
            {syncing ? (
              <LoaderCircle className="spin" size={14} />
            ) : connection.connected ? (
              <Check size={14} />
            ) : null}
            {syncing ? "Синхронизация" : states[connection.state]}
          </span>
        )}
      </div>
      {(!connection?.connected || editingKey) && (
        <form
          className="garmin-key-form"
          onSubmit={(event) => void connect(event)}
        >
          <label className="field" htmlFor={keyId}>
            <span>Garmin Personal API Key</span>
            <input
              id={keyId}
              name="garmin-personal-api-key"
              type="password"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              disabled={busy}
              placeholder="Вставьте личный API-ключ"
              aria-describedby={`${keyId}-hint`}
            />
          </label>
          <p className="garmin-helper" id={`${keyId}-hint`}>
            Ключ используется сервером приложения для синхронизации и не
            показывается после сохранения. Пароль от Garmin не нужен. Если
            сохранение не удалось, вставьте ключ снова.
          </p>
          <div className="garmin-actions">
            <button
              className="button button-primary"
              disabled={busy || !apiKey.trim()}
            >
              {model.operation === "connect" ? (
                <LoaderCircle className="spin" size={17} />
              ) : (
                <KeyRound size={17} />
              )}
              {connection?.connected
                ? "Сохранить новый ключ"
                : "Подключить Garmin"}
            </button>
            {connection?.connected && (
              <button
                className="button button-ghost"
                type="button"
                disabled={busy}
                onClick={() => {
                  setEditingKey(false);
                  setApiKey("");
                }}
              >
                Отмена
              </button>
            )}
          </div>
          <p className="garmin-helper">
            Личный ключ — для некоммерческого использования. Получите его в
            настройках Personal API в Garmin Connect.
          </p>
          <a
            className="text-link garmin-key-help"
            href="https://connect.garmin.com/app/settings/personalApiToken"
            target="_blank"
            rel="noopener noreferrer"
          >
            Создать ключ в Garmin <KeyRound size={14} />
          </a>
        </form>
      )}
      {hasConnection && (
        <>
          <div className="garmin-sync-meta">
            <span>
              <Clock3 size={15} />
              {connection.last_sync_at
                ? `Обновлено: ${timestamp(connection.last_sync_at)}`
                : "Первая синхронизация ещё не завершена"}
            </span>
            {connection.next_sync_at && connection.state === "rate_limited" && (
              <span>
                Следующая попытка — не раньше{" "}
                {timestamp(connection.next_sync_at)}
              </span>
            )}
          </div>
          <div className="garmin-actions">
            <button
              className="button button-secondary"
              type="button"
              disabled={busy || !!connection.syncing}
              onClick={() => void model.sync()}
            >
              <RefreshCw size={17} className={syncing ? "spin" : undefined} />
              {syncing ? "Синхронизируем…" : "Синхронизировать сейчас"}
            </button>
            {!editingKey && (
              <button
                className="button button-ghost"
                type="button"
                disabled={busy}
                onClick={() => setEditingKey(true)}
              >
                Обновить ключ
              </button>
            )}
            <button
              className="button button-ghost garmin-disconnect"
              type="button"
              disabled={busy}
              onClick={() => setConfirmDisconnect(true)}
            >
              <Unplug size={16} />
              Отключить Garmin
            </button>
          </div>
          <p className="garmin-helper">
            При входе проверяем новые активности. Существующие результаты не
            перезаписываются. Если пробежке подходят несколько тренировок,
            выберите нужную ниже.
          </p>
          <p className="garmin-helper">
            При подключении загружаем активности за последние 30 дней, сон и
            шаги — за 7 дней.
          </p>
        </>
      )}
      {model.operation === "loading" && (
        <p className="garmin-feedback" role="status">
          <LoaderCircle className="spin" size={16} />
          Загружаем состояние Garmin…
        </p>
      )}
      {model.operation === "save-unplanned" && (
        <p className="garmin-feedback" role="status">
          <LoaderCircle className="spin" size={16} />
          Сохраняем пробежку в календарь…
        </p>
      )}
      {(model.error || connection?.error) && (
        <p className="garmin-error" role="alert">
          {model.error || connection?.error}
        </p>
      )}
      {!model.overview && model.error && (
        <button
          className="button button-secondary"
          type="button"
          disabled={busy}
          onClick={() => void model.reload()}
        >
          Повторить загрузку Garmin
        </button>
      )}
      {model.message && (
        <p className="garmin-feedback" role="status">
          <Check size={16} />
          {model.message}
        </p>
      )}
      {model.overview && (
        <div className="garmin-pending">
          <h3>
            Активности без тренировки <span>{pending.length}</span>
          </h3>
          <p className="garmin-helper">
            Сохраните пробежку в календарь без плана или привяжите к
            существующей тренировке без результата.
          </p>
          {pending.length ? (
            <div className="garmin-activity-list">
              {pending.map((activity) => (
                <PendingActivity
                  key={activity.id}
                  activity={activity}
                  workouts={workouts}
                  busy={busy}
                  onAttach={model.attach}
                  onSaveUnplanned={model.saveUnplanned}
                />
              ))}
            </div>
          ) : (
            <p className="garmin-empty">
              {connection?.connected
                ? "Нет пробежек, ожидающих сохранения."
                : "После подключения здесь появятся активности без однозначного совпадения с планом."}
            </p>
          )}
        </div>
      )}
      <dialog
        ref={dialogRef}
        className="garmin-confirm-dialog"
        aria-labelledby={dialogId}
        onCancel={() => setConfirmDisconnect(false)}
        onClose={() => setConfirmDisconnect(false)}
      >
        <h3 id={dialogId}>Отключить Garmin?</h3>
        <p>
          Удалим сохранённый ключ из приложения. Новые активности перестанут
          синхронизироваться.
        </p>
        <p>Уже импортированные тренировки, сон и шаги сохранятся.</p>
        {model.operation === "disconnect" && (
          <p role="status">Отключаем Garmin…</p>
        )}
        {model.error && (
          <p className="garmin-error" role="alert">
            {model.error}
          </p>
        )}
        <div className="garmin-actions">
          <button
            className="button button-secondary"
            type="button"
            autoFocus
            disabled={busy}
            onClick={() => setConfirmDisconnect(false)}
          >
            Оставить подключение
          </button>
          <button
            className="button button-danger"
            type="button"
            disabled={busy}
            onClick={() =>
              void model.disconnect().then((ok) => {
                if (ok) {
                  setApiKey("");
                  setConfirmDisconnect(false);
                }
              })
            }
          >
            Отключить
          </button>
        </div>
      </dialog>
    </section>
  );
}

function PendingActivity({
  activity,
  workouts,
  busy,
  onAttach,
  onSaveUnplanned,
}: {
  activity: GarminActivity;
  workouts: Workout[];
  busy: boolean;
  onAttach(activityId: string, workoutId: string): Promise<boolean>;
  onSaveUnplanned(activityId: string): Promise<boolean>;
}) {
  const [workoutId, setWorkoutId] = useState("");
  const id = useId();
  const eligible = workouts
    .filter(
      (workout) =>
        !workout.is_unplanned &&
        !workout.result &&
        (workout.status === "planned" || workout.status === "rescheduled"),
    )
    .sort(
      (a, b) =>
        Number(b.date === activity.local_date) -
          Number(a.date === activity.local_date) ||
        b.date.localeCompare(a.date),
    );
  const values = [
    typeof activity.result.distance_km === "number"
      ? `${number(activity.result.distance_km)} км`
      : "",
    typeof activity.result.duration_sec === "number"
      ? duration(activity.result.duration_sec)
      : "",
    activity.result.average_pace ? `${activity.result.average_pace} /км` : "",
    typeof activity.result.avg_hr === "number"
      ? `${number(activity.result.avg_hr)} уд/мин`
      : "",
  ].filter(Boolean);
  return (
    <article className="garmin-activity">
      <div className="garmin-activity-summary">
        <h4>{activity.name}</h4>
        <p>
          {dateLabel(activity.local_date)} ·{" "}
          {activity.sport === "running" ? "Пробежка" : "Другая активность"}
        </p>
        {values.length > 0 && <span>{values.join(" · ")}</span>}
        {activity.match_reason && (
          <p className="garmin-match-reason">{activity.match_reason}</p>
        )}
      </div>
      <div className="garmin-pending-actions">
        <button
          className="button button-primary garmin-save-unplanned"
          type="button"
          disabled={busy}
          onClick={() => void onSaveUnplanned(activity.id)}
        >
          <Check size={16} />
          Сохранить без плана
        </button>
        {eligible.length > 0 && (
          <div className="garmin-attach">
            <label htmlFor={id}>Или привяжите к плановой тренировке</label>
            <select
              id={id}
              value={workoutId}
              disabled={busy}
              onChange={(event) => setWorkoutId(event.target.value)}
            >
              <option value="">Выберите тренировку</option>
              {eligible.map((workout) => (
                <option key={workout.id} value={workout.id}>
                  {dateLabel(workout.date)} · {workout.title}
                </option>
              ))}
            </select>
            <button
              className="button button-secondary"
              type="button"
              disabled={
                busy || !eligible.some((workout) => workout.id === workoutId)
              }
              onClick={() => void onAttach(activity.id, workoutId)}
            >
              <Link2 size={16} />
              Привязать к тренировке
            </button>
          </div>
        )}
      </div>
    </article>
  );
}

export function GarminWellnessSummary({
  model,
  openSettings,
}: {
  model: GarminModel;
  openSettings(): void;
}) {
  const days = model.overview?.wellness ?? [];
  const day = [...days].sort((a, b) => b.date.localeCompare(a.date))[0];
  if (!day) return null;
  const sleepMinutes =
    day.sleep_seconds === null ? null : Math.floor(day.sleep_seconds / 60);
  return (
    <section className="garmin-wellness" aria-label="Сон и шаги из Garmin">
      <div className="garmin-wellness-date">
        <strong>Garmin Connect</strong>
        <span>{dateLabel(day.date)}</span>
      </div>
      <div className="garmin-wellness-value">
        <Moon size={18} />
        <div>
          <span>Сон</span>
          <strong>
            {sleepMinutes === null
              ? "—"
              : `${Math.floor(sleepMinutes / 60)} ч ${sleepMinutes % 60} мин`}
          </strong>
        </div>
      </div>
      <div className="garmin-wellness-value">
        <Footprints size={18} />
        <div>
          <span>Шаги</span>
          <strong>{day.steps === null ? "—" : number(day.steps)}</strong>
        </div>
      </div>
      {day.sleep_score !== null && (
        <div className="garmin-wellness-score">
          <span>Оценка сна Garmin</span>
          <strong>{number(day.sleep_score)} / 100</strong>
        </div>
      )}
      <button className="text-link" type="button" onClick={openSettings}>
        Синхронизация
        {model.operation === "sync" && (
          <LoaderCircle className="spin" size={14} />
        )}
      </button>
    </section>
  );
}

export function GarminResultDetails({
  result,
  workoutId,
  syncVersion,
}: {
  result: WorkoutResult | null | undefined;
  workoutId?: string;
  syncVersion?: string;
}) {
  if (result?.source !== "garmin") return null;
  const intervals = result.intervals ?? [];
  const kinds = {
    warmup: "Разминка",
    work: "Работа",
    recovery: "Восстановление",
    cooldown: "Заминка",
    lap: "Круг",
  };
  return (
    <section
      className="garmin-result-details"
      aria-label="Данные результата Garmin"
    >
      <p className="garmin-result-source">
        <Activity size={16} />
        <strong>Результат из Garmin Connect</strong>
        {result.garmin_started_at && (
          <span>{timestamp(result.garmin_started_at)}</span>
        )}
      </p>
      {intervals.length > 0 && (
        <details>
          <summary>Интервалы и круги Garmin · {intervals.length}</summary>
          <p className="garmin-helper">
            Этапы сохранены из активности Garmin. Их можно просмотреть;
            показатели результата ниже доступны для редактирования.
          </p>
          <p className="garmin-interval-hint">
            Прокрутите таблицу вбок, чтобы увидеть все показатели.
          </p>
          <div
            className="garmin-interval-scroll"
            role="region"
            aria-label="Таблица интервалов Garmin"
            tabIndex={0}
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">Этап</th>
                  <th scope="col">Дистанция</th>
                  <th scope="col">Время</th>
                  <th scope="col">Темп /км</th>
                  <th scope="col">Пульс</th>
                </tr>
              </thead>
              <tbody>
                {intervals.map((interval, index) => (
                  <tr key={`${interval.index}-${index}`}>
                    <th scope="row">
                      {interval.index}.{" "}
                      {interval.kind ? kinds[interval.kind] : "Круг"}
                    </th>
                    <td>
                      {interval.distance_m === undefined
                        ? "—"
                        : `${number(interval.distance_m / 1000)} км`}
                    </td>
                    <td>
                      {interval.duration_sec === undefined
                        ? "—"
                        : duration(interval.duration_sec)}
                    </td>
                    <td>{interval.average_pace ?? "—"}</td>
                    <td>
                      {interval.avg_hr === undefined
                        ? "—"
                        : number(interval.avg_hr)}
                      {interval.max_hr === undefined
                        ? ""
                        : ` / ${number(interval.max_hr)} макс.`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {workoutId && (
        <GarminActivityDetails
          workoutId={workoutId}
          detailsUpdatedAt={result.updated_at}
          syncVersion={syncVersion}
        />
      )}
    </section>
  );
}
