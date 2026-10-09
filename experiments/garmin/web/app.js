const byId = (id) => document.getElementById(id);
const transientStates = new Set(["connecting", "mfa_required", "loading"]);
const knownStates = new Set([
  "idle",
  "connecting",
  "mfa_required",
  "connected",
  "loading",
  "ready",
  "error",
]);
const labels = {
  idle: "Не подключено",
  connecting: "Выполняется вход",
  mfa_required: "Нужен код",
  connected: "Подключено",
  loading: "Читаем пробежки",
  ready: "Готово",
  error: "Нужна проверка",
};
const messages = {
  idle: "Войдите в Garmin Connect, чтобы начать проверку.",
  connecting: "Подключаемся к Garmin. Это может занять немного времени.",
  mfa_required: "Подтвердите вход кодом Garmin.",
  connected: "Вход подтверждён. Загрузить пробежки можно кнопкой ниже.",
  loading: "Читаем до 20 последних пробежек. Это может занять немного времени.",
  ready: "Пробежки загружены. В тренировочный план ничего не записано.",
  error:
    "Проверка остановилась. Нажмите «Отключить», чтобы очистить локальный доступ.",
};
let snapshot = { state: "idle", csrf: "", activities: [] };
let initialized = false;
let pollTimer;
let epoch = 0;
let pendingAction = null;
let accessWasConnected = false;
let activitiesRequested = false;
let errorMessage = "";
let connectionLost = false;
let renderedActivities = "";
class MutationError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function stopPolling() {
  clearTimeout(pollTimer);
  pollTimer = undefined;
}
function clearFields() {
  for (const id of ["garmin-email", "garmin-password", "garmin-mfa"]) {
    const input = byId(id);
    if (input) input.value = "";
  }
}
function schedulePolling() {
  stopPolling();
  if (
    initialized &&
    transientStates.has(snapshot.state) &&
    !pendingAction &&
    !connectionLost
  )
    pollTimer = setTimeout(() => void refreshStatus(), 1000);
}
async function refreshStatus() {
  const requestEpoch = epoch;
  try {
    const response = await fetch("/api/garmin-test/status", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok) throw new Error("status_unavailable");
    const data = await response.json();
    if (requestEpoch !== epoch) return;
    if (
      !knownStates.has(data.state) ||
      typeof data.csrf !== "string" ||
      !data.csrf
    )
      throw new Error("invalid_status");
    initialized = true;
    connectionLost = false;
    snapshot = {
      state: data.state,
      csrf: data.csrf,
      activities: Array.isArray(data.activities) ? data.activities : [],
      error: data.error,
    };
    if (["connected", "loading", "ready"].includes(data.state))
      accessWasConnected = true;
    if (data.state === "idle") {
      accessWasConnected = false;
      activitiesRequested = false;
    }
    errorMessage =
      data.state === "error"
        ? safeMessage(
            data.error?.message,
            "Garmin не завершил проверку. Нажмите «Отключить», чтобы очистить доступ.",
          )
        : "";
    render();
    schedulePolling();
  } catch {
    if (requestEpoch !== epoch) return;
    connectionLost = true;
    errorMessage =
      "Локальный тест не отвечает. Убедитесь, что его сервер запущен на этом компьютере, и повторите проверку.";
    stopPolling();
    render();
  }
}
function safeMessage(value, fallback) {
  return typeof value === "string" && value.trim()
    ? value.slice(0, 500)
    : fallback;
}
async function mutation(action, payload) {
  let body = JSON.stringify(payload);
  const request = fetch(`/api/garmin-test/${action}`, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      "X-Test-CSRF": snapshot.csrf,
    },
    body,
  });
  body = null;
  if (action === "connect" || action === "mfa") {
    delete payload.email;
    delete payload.password;
    delete payload.code;
  }
  const response = await request;
  if (!response.ok) {
    let message =
      "Запрос не выполнен. Проверьте подключение и попробуйте снова.";
    try {
      const data = await response.json();
      message = safeMessage(data.error?.message ?? data.message, message);
    } catch {
      /* Never render raw response data. */
    }
    throw new MutationError(message, response.status);
  }
}
async function perform(action, payload, nextState) {
  if (pendingAction || !initialized || !snapshot.csrf || connectionLost) return;
  epoch += 1;
  stopPolling();
  pendingAction = action;
  errorMessage = "";
  const previousState = snapshot.state;
  if (nextState) snapshot.state = nextState;
  const request = mutation(action, payload);
  clearFields();
  render();
  try {
    await request;
    if (action === "activities") activitiesRequested = true;
    if (action === "disconnect") {
      accessWasConnected = false;
      activitiesRequested = false;
      snapshot.activities = [];
      renderedActivities = "";
    }
    pendingAction = null;
    await refreshStatus();
  } catch (error) {
    pendingAction = null;
    snapshot.state = previousState;
    connectionLost = !(error instanceof MutationError);
    errorMessage =
      error instanceof MutationError
        ? error.message
        : "Локальный запрос не выполнен. Убедитесь, что сервер теста запущен, и повторите проверку соединения.";
    if (
      error instanceof MutationError &&
      [401, 403, 409].includes(error.status)
    ) {
      // A stale CSRF or operation state can follow the 30-minute access expiry.
      await refreshStatus();
      if (!connectionLost && snapshot.state !== "error")
        errorMessage = error.message;
    }
    render();
    schedulePolling();
  }
}
function ensureCredentialsForm(show) {
  const mount = byId("credentials-mount");
  if (!show) {
    if (mount.childNodes.length) {
      clearFields();
      mount.replaceChildren();
    }
    return;
  }
  if (!mount.childNodes.length) {
    mount.append(byId("credentials-template").content.cloneNode(true));
    byId("credentials-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const payload = {
        email: byId("garmin-email").value.trim(),
        password: byId("garmin-password").value,
      };
      clearFields();
      void perform("connect", payload, "connecting");
    });
  }
  for (const element of byId("credentials-form").elements)
    element.disabled = !!pendingAction || !initialized || connectionLost;
}
function ensureMfaForm(show) {
  const mount = byId("mfa-mount");
  if (!show) {
    if (mount.childNodes.length) {
      clearFields();
      mount.replaceChildren();
    }
    return;
  }
  if (!mount.childNodes.length) {
    mount.append(byId("mfa-template").content.cloneNode(true));
    byId("mfa-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const payload = { code: byId("garmin-mfa").value.trim() };
      clearFields();
      void perform("mfa", payload, "connecting");
    });
    byId("garmin-mfa").focus();
  }
  for (const element of byId("mfa-form").elements)
    element.disabled = !!pendingAction || connectionLost;
}
function render() {
  const state = snapshot.state;
  const isTransient = transientStates.has(state);
  const connected =
    ["connected", "loading", "ready"].includes(state) || accessWasConnected;
  byId("connection-state").textContent = initialized
    ? labels[state]
    : "Проверяем тест…";
  byId("connection-state").className =
    `state-label${connected ? " is-connected" : ""}${errorMessage ? " is-error" : ""}`;
  byId("status-message").textContent =
    initialized && !connectionLost ? messages[state] : "";
  byId("status-message").className =
    `status-message${isTransient && state !== "mfa_required" ? " is-pending" : ""}`;
  byId("error-message").textContent = errorMessage;
  byId("error-message").hidden = !errorMessage;
  ensureCredentialsForm(!connected && state === "idle");
  ensureMfaForm(state === "mfa_required");
  const canDisconnect = initialized && state !== "idle";
  byId("connection-actions").hidden = !canDisconnect;
  byId("disconnect-button").disabled = !!pendingAction || connectionLost;
  byId("disconnect-button").textContent =
    pendingAction === "disconnect" ? "Отключаем…" : "Отключить";
  byId("activities-button").hidden =
    state !== "connected" || activitiesRequested;
  byId("activities-button").disabled = !!pendingAction || connectionLost;
  byId("retry-status-button").hidden = !connectionLost;
  byId("retry-status-button").disabled = !!pendingAction;
  byId("disconnect-note").hidden = !canDisconnect;
  renderActivities();
}
function formatNumber(value) {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString("ru-RU", { maximumFractionDigits: 2 })
    : null;
}
function formatDuration(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0)
    return null;
  const rounded = Math.round(seconds),
    hours = Math.floor(rounded / 3600),
    mins = Math.floor(rounded / 60) % 60,
    secs = rounded % 60;
  return `${hours ? `${hours}:` : ""}${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}
function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function addMetric(container, label, value, unit = "") {
  if (value === null || value === undefined) return;
  const metric = make("div", "activity-metric");
  metric.append(make("dt", "", label));
  const body = make("dd", "", value);
  if (unit) body.append(make("span", "", unit));
  metric.append(body);
  container.append(metric);
}
function renderActivities() {
  const show = snapshot.state === "ready" && !connectionLost;
  byId("results-section").hidden = !show;
  if (!show) {
    if (snapshot.state === "idle") {
      byId("activities-list").replaceChildren();
      renderedActivities = "";
    }
    return;
  }
  const activities = snapshot.activities.filter(
    (item) =>
      item &&
      item.sport === "running" &&
      item.result &&
      typeof item.result === "object",
  );
  const fingerprint = JSON.stringify(activities);
  if (renderedActivities === fingerprint) return;
  renderedActivities = fingerprint;
  byId("activities-empty").hidden = activities.length > 0;
  byId("results-description").textContent = activities.length
    ? `Пробежек: ${activities.length}. Загружены последние доступные пробежки, до 20.`
    : "Проверка завершена. Ничего не записано в тренировочный план.";
  const list = byId("activities-list");
  list.replaceChildren();
  for (const activity of activities) {
    const row = make("article", "activity");
    const heading = make("div", "activity-heading");
    let date = "Дата не указана";
    if (
      typeof activity.date === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(activity.date)
    ) {
      const parsed = new Date(`${activity.date}T12:00:00`);
      if (!Number.isNaN(parsed.getTime()))
        date = parsed.toLocaleDateString("ru-RU", {
          day: "numeric",
          month: "long",
          year: "numeric",
        });
    }
    heading.append(make("time", "activity-date", date));
    heading.append(
      make(
        "h3",
        "activity-title",
        typeof activity.title === "string"
          ? activity.title.slice(0, 200)
          : "Пробежка",
      ),
    );
    heading.append(make("span", "activity-source", "Бег · Garmin Connect"));
    row.append(heading);
    const result = activity.result;
    const metrics = make("dl", "activity-metrics");
    addMetric(metrics, "Дистанция", formatNumber(result.distance_km), "км");
    addMetric(metrics, "Время", formatDuration(result.duration_sec));
    addMetric(
      metrics,
      "Средний темп",
      typeof result.average_pace === "string"
        ? result.average_pace.slice(0, 24)
        : null,
      "/км",
    );
    addMetric(metrics, "Средний пульс", formatNumber(result.avg_hr), "уд/мин");
    addMetric(
      metrics,
      "Максимальный пульс",
      formatNumber(result.max_hr),
      "уд/мин",
    );
    addMetric(metrics, "Каденс", formatNumber(result.cadence), "шаг/мин");
    addMetric(metrics, "Калории", formatNumber(result.calories), "ккал");
    row.append(metrics);
    if (Array.isArray(activity.warnings) && activity.warnings.length) {
      const warnings = make("ul", "activity-warnings");
      for (const warning of activity.warnings)
        if (typeof warning === "string")
          warnings.append(make("li", "", warning.slice(0, 500)));
      row.append(warnings);
    }
    list.append(row);
  }
}
byId("activities-button").addEventListener("click", () => {
  if (!activitiesRequested && snapshot.state === "connected")
    void perform("activities", {}, "loading");
});
byId("disconnect-button").addEventListener(
  "click",
  () => void perform("disconnect", {}),
);
byId("retry-status-button").addEventListener("click", () => {
  epoch += 1;
  void refreshStatus();
});
window.addEventListener("pagehide", () => {
  stopPolling();
  clearFields();
  if (
    ["connecting", "mfa_required", "connected", "loading", "ready"].includes(
      snapshot.state,
    ) &&
    snapshot.csrf
  )
    void fetch("/api/garmin-test/disconnect", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      keepalive: true,
      headers: {
        "Content-Type": "application/json",
        "X-Test-CSRF": snapshot.csrf,
      },
      body: "{}",
    }).catch(() => {});
});
render();
void refreshStatus();
