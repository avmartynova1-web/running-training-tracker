import { useEffect, useId, useRef, useState } from "react";
import {
  Check,
  ImagePlus,
  LoaderCircle,
  ScanText,
  X,
  ZoomIn,
} from "lucide-react";
import type { ResultInput } from "../shared/model";
import type { ScreenshotMetric, ScreenshotProposal } from "../shared/providers";
import {
  recognizeWorkoutScreenshot,
  validateScreenshotFile,
} from "./screenshot-recognizer";

type CurrentValues = Partial<Record<ScreenshotMetric, string | number>>;
type Draft = Partial<Record<ScreenshotMetric, string>>;
type Phase =
  | "idle"
  | "validating"
  | "recognizing"
  | "review"
  | "applied"
  | "cancelled";
const metrics: { key: ScreenshotMetric; label: string; unit: string }[] = [
  { key: "distance_km", label: "Дистанция", unit: "км" },
  { key: "duration_sec", label: "Время", unit: "ММ:СС или ЧЧ:ММ:СС" },
  { key: "average_pace", label: "Средний темп", unit: "мин/км" },
  { key: "avg_hr", label: "Средний пульс", unit: "уд/мин" },
  { key: "max_hr", label: "Максимальный пульс", unit: "уд/мин" },
  { key: "cadence", label: "Каденс", unit: "шагов/мин" },
  { key: "calories", label: "Калории", unit: "ккал" },
];

function durationInput(value: number) {
  const seconds = Math.round(value);
  const hours = Math.floor(seconds / 3600);
  return `${hours ? `${hours}:` : ""}${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
function parseTime(text: string, allowHours = true): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,5}:\d{2}(?::\d{2})?$/.test(trimmed)) return null;
  const parts = trimmed.split(":").map(Number);
  if (
    parts.at(-1)! > 59 ||
    (parts.length === 3 && (!allowHours || parts[1] > 59))
  )
    return null;
  return parts.length === 3
    ? parts[0] * 3600 + parts[1] * 60 + parts[2]
    : parts[0] * 60 + parts[1];
}
function metricValue(
  key: ScreenshotMetric,
  text: string,
): number | string | null {
  if (!text.trim()) return null;
  if (key === "duration_sec") {
    const seconds = parseTime(text);
    return seconds !== null && seconds > 0 && seconds <= 604800
      ? seconds
      : null;
  }
  if (key === "average_pace") {
    const seconds = parseTime(text, false);
    return seconds !== null && seconds > 0 && Math.floor(seconds / 60) <= 999
      ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
      : null;
  }
  const normalized = text.trim().replace(",", ".");
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0) return null;
  if (key === "distance_km") return value <= 1000 ? value : null;
  if (!Number.isInteger(value)) return null;
  if (key === "avg_hr" || key === "max_hr")
    return value >= 20 && value <= 250 ? value : null;
  if (key === "cadence") return value >= 1 && value <= 300 ? value : null;
  return value <= 100000 ? value : null;
}
function isReplacement(
  key: ScreenshotMetric,
  existing: string | number | undefined,
  draft: string | undefined,
) {
  if (
    existing === undefined ||
    String(existing).trim() === "" ||
    draft === undefined
  )
    return false;
  const before =
    typeof existing === "number" ? existing : metricValue(key, existing);
  const after = metricValue(key, draft);
  return before !== after;
}
function lowConfidence(proposal: ScreenshotProposal, key: ScreenshotMetric) {
  const confidence = proposal.confidence[key];
  return (
    typeof confidence !== "number" ||
    !Number.isFinite(confidence) ||
    confidence < 0.65
  );
}

export function ScreenshotImport({
  onApply,
  existingValues = {},
  disabled = false,
}: {
  onApply(values: Partial<ResultInput>): void;
  existingValues?: CurrentValues;
  disabled?: boolean;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef("");
  const controllerRef = useRef<AbortController | null>(null);
  const runRef = useRef(0);
  const mountedRef = useRef(false);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [proposal, setProposal] = useState<ScreenshotProposal | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [included, setIncluded] = useState<
    Partial<Record<ScreenshotMetric, boolean>>
  >({});
  const [progress, setProgress] = useState<number | undefined>();
  const [error, setError] = useState("");
  const recognizing = phase === "recognizing";
  const validating = phase === "validating";

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runRef.current += 1;
      controllerRef.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    previewRef.current = url;
    setPreview(url);
    return () => {
      if (previewRef.current === url) previewRef.current = "";
      URL.revokeObjectURL(url);
    };
  }, [file]);

  function reset() {
    runRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setFile(null);
    previewRef.current = "";
    setPreview("");
    setProposal(null);
    setDraft({});
    setIncluded({});
    setProgress(undefined);
    setError("");
    setPhase("idle");
  }
  async function choose(next: File | undefined) {
    if (!next) return;
    const run = ++runRef.current;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setError("");
    setPhase("validating");
    try {
      await validateScreenshotFile(next);
      if (!mountedRef.current || runRef.current !== run) return;
      reset();
      setFile(next);
    } catch (err) {
      if (!mountedRef.current || runRef.current !== run) return;
      setError(
        err instanceof Error && err.message
          ? err.message.slice(0, 300)
          : "Изображение не открылось. Выберите исходный скриншот PNG, JPEG или WebP.",
      );
      setPhase(proposal ? "review" : "idle");
    }
  }
  function cancel() {
    runRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setProgress(undefined);
    setPhase("cancelled");
  }
  async function recognize() {
    if (!file || recognizing || phase === "validating" || disabled) return;
    const currentFile = file;
    const run = ++runRef.current;
    const controller = new AbortController();
    controllerRef.current?.abort();
    controllerRef.current = controller;
    setPhase("recognizing");
    setError("");
    setProgress(undefined);
    try {
      const next = await recognizeWorkoutScreenshot(currentFile, {
        signal: controller.signal,
        onProgress: ({ progress: value }) => {
          if (
            mountedRef.current &&
            runRef.current === run &&
            !controller.signal.aborted
          )
            setProgress(
              Number.isFinite(value)
                ? Math.max(0, Math.min(1, value))
                : undefined,
            );
        },
      });
      if (
        !mountedRef.current ||
        runRef.current !== run ||
        controller.signal.aborted
      )
        return;
      const nextDraft: Draft = {};
      const selected: Partial<Record<ScreenshotMetric, boolean>> = {};
      for (const { key } of metrics) {
        const value = next.values[key];
        if (
          value === undefined ||
          value === null ||
          (typeof value === "number" && !Number.isFinite(value))
        )
          continue;
        nextDraft[key] =
          key === "duration_sec" && typeof value === "number"
            ? durationInput(value)
            : String(value);
        selected[key] = !lowConfidence(next, key);
      }
      setProposal(next);
      setDraft(nextDraft);
      setIncluded(selected);
      setPhase("review");
    } catch (err) {
      if (
        !mountedRef.current ||
        runRef.current !== run ||
        controller.signal.aborted
      )
        return;
      setError(
        err instanceof Error && err.message
          ? err.message.slice(0, 300)
          : "Не удалось прочитать скриншот. Выберите другое изображение и попробуйте снова.",
      );
      setPhase("idle");
    } finally {
      if (runRef.current === run) controllerRef.current = null;
    }
  }
  function apply() {
    if (disabled || recognizing || phase === "validating" || !proposal) return;
    const values: Partial<ResultInput> = {};
    for (const { key, label } of metrics) {
      if (!included[key] || draft[key] === undefined) continue;
      const value = metricValue(key, draft[key]);
      if (value === null) {
        setError(
          `Проверьте поле «${label}». Время и темп вводятся через двоеточие, остальные показатели — числами.`,
        );
        return;
      }
      if (key === "average_pace") values.average_pace = String(value);
      else values[key] = Number(value);
    }
    if (!Object.keys(values).length) {
      setError("Выберите хотя бы один показатель для подстановки.");
      return;
    }
    const averageHeartRate =
      values.avg_hr ??
      metricValue("avg_hr", String(existingValues.avg_hr ?? ""));
    const maximumHeartRate =
      values.max_hr ??
      metricValue("max_hr", String(existingValues.max_hr ?? ""));
    if (
      (values.avg_hr !== undefined || values.max_hr !== undefined) &&
      typeof averageHeartRate === "number" &&
      typeof maximumHeartRate === "number" &&
      averageHeartRate > maximumHeartRate
    ) {
      setError(
        "Средний пульс не должен превышать максимальный. Проверьте показатели со скриншота и уже заполненные поля результата.",
      );
      return;
    }
    onApply(values);
    setError("");
    setPhase("applied");
  }
  const found = metrics.filter(({ key }) => draft[key] !== undefined);
  const replacements = found.filter(
    ({ key }) =>
      included[key] && isReplacement(key, existingValues[key], draft[key]),
  );
  const anyIncluded = found.some(({ key }) => included[key]);

  return (
    <section className="screenshot-import" aria-labelledby={`${id}-title`}>
      <div className="screenshot-import-heading">
        <span className="screenshot-import-icon">
          <ScanText size={20} />
        </span>
        <div>
          <h3 id={`${id}-title`}>Результат со скриншота</h3>
          <p>Garmin Connect на русском или английском</p>
        </div>
      </div>
      <p className="screenshot-import-privacy">
        Скриншот обрабатывается на вашем устройстве и не отправляется на сервер.
        Файл не прикрепится к тренировке автоматически.
      </p>
      <input
        ref={inputRef}
        className="sr-only"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        aria-label="Выбрать скриншот тренировки"
        disabled={disabled}
        onChange={(event) => {
          void choose(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      {file && preview && (
        <div className="screenshot-source">
          <a
            href={preview}
            target="_blank"
            rel="noopener noreferrer"
            className="screenshot-preview"
            aria-label="Открыть скриншот в полном размере"
          >
            <img
              src={preview}
              alt="Выбранный скриншот тренировки"
              onError={(event) => {
                if (previewRef.current !== event.currentTarget.src) return;
                reset();
                setError(
                  "Изображение не открылось. Выберите другой скриншот PNG, JPEG или WebP.",
                );
              }}
            />
            <span>
              <ZoomIn size={14} />
              Открыть
            </span>
          </a>
          <div className="screenshot-file">
            <strong>{file.name}</strong>
            <span>PNG, JPEG или WebP · до 10 МБ</span>
            <button
              type="button"
              className="button button-ghost"
              onClick={reset}
              disabled={disabled}
            >
              <X size={15} />
              Убрать скриншот
            </button>
          </div>
        </div>
      )}
      <div className="screenshot-import-actions">
        <button
          type="button"
          className="button button-secondary"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
        >
          <ImagePlus size={17} />
          {file ? "Заменить скриншот" : "Выбрать скриншот"}
        </button>
        {file && !recognizing && (
          <button
            type="button"
            className="button button-secondary"
            disabled={disabled || validating}
            onClick={() => void recognize()}
          >
            <ScanText size={17} />
            {proposal ? "Распознать ещё раз" : "Распознать скриншот"}
          </button>
        )}
      </div>
      {!file && (
        <p className="screenshot-file-hint">PNG, JPEG или WebP · до 10 МБ</p>
      )}
      {phase === "validating" && (
        <p className="screenshot-import-note" role="status">
          Проверяем изображение…
        </p>
      )}
      {recognizing && (
        <div className="screenshot-progress" role="status" aria-live="polite">
          <div>
            <LoaderCircle size={16} className="spin" />
            <span>Распознаём скриншот…</span>
            <button
              type="button"
              className="button button-ghost"
              onClick={cancel}
            >
              Отменить
            </button>
          </div>
          <progress
            max={1}
            value={progress}
            aria-label="Ход распознавания скриншота"
          />
        </div>
      )}
      {phase === "cancelled" && (
        <p className="screenshot-import-note" role="status">
          Распознавание отменено.
        </p>
      )}
      {proposal && (
        <div className="screenshot-review">
          <h4>Проверьте найденные показатели</h4>
          <p>
            Исправьте значения и выберите, что подставить. Остальные поля
            результата останутся без изменений.
          </p>
          {found.length ? (
            <div className="screenshot-metrics">
              {found.map(({ key, label, unit }) => (
                <div className="screenshot-metric" key={key}>
                  <label
                    className="screenshot-metric-toggle"
                    htmlFor={`${id}-${key}-include`}
                  >
                    <input
                      id={`${id}-${key}-include`}
                      type="checkbox"
                      checked={!!included[key]}
                      disabled={disabled || recognizing || validating}
                      aria-label={`Использовать показатель «${label}»`}
                      onChange={(event) => {
                        setIncluded((previous) => ({
                          ...previous,
                          [key]: event.target.checked,
                        }));
                        setPhase("review");
                      }}
                    />
                    <span>{label}</span>
                    {lowConfidence(proposal, key) && <small>Проверьте</small>}
                  </label>
                  <input
                    className="screenshot-metric-value"
                    aria-label={`Со скриншота: ${label}`}
                    value={draft[key] ?? ""}
                    inputMode={
                      key === "duration_sec" || key === "average_pace"
                        ? "text"
                        : "decimal"
                    }
                    disabled={
                      disabled || recognizing || validating || !included[key]
                    }
                    onChange={(event) => {
                      setDraft((previous) => ({
                        ...previous,
                        [key]: event.target.value,
                      }));
                      setPhase("review");
                      setError("");
                    }}
                  />
                  <span className="screenshot-metric-unit">{unit}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="screenshot-empty">
              Показатели не найдены. Выберите более чёткий скриншот или
              заполните результат вручную ниже.
            </p>
          )}
          {!!proposal.warnings.length && (
            <ul className="screenshot-warnings">
              {proposal.warnings.map((warning, index) => (
                <li key={index}>{warning}</li>
              ))}
            </ul>
          )}
          {!!replacements.length && (
            <p className="screenshot-replacements">
              Будут заменены заполненные поля:{" "}
              {replacements.map(({ label }) => label.toLowerCase()).join(", ")}.
            </p>
          )}
          {found.length > 0 && (
            <button
              type="button"
              className="button button-primary"
              disabled={disabled || recognizing || validating || !anyIncluded}
              onClick={apply}
            >
              <Check size={17} />
              Подставить в результат
            </button>
          )}
        </div>
      )}
      {phase === "applied" && (
        <p className="screenshot-applied" role="status">
          <Check size={16} />
          Показатели подставлены. Нажмите «Сохранить результат», чтобы записать
          их.
        </p>
      )}
      {error && (
        <p className="screenshot-import-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
