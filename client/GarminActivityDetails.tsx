import { useEffect, useId, useMemo, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import type {
  GarminActivityDetails as ActivityDetails,
  GarminSample,
} from "../shared/garmin";
import type { ResultInterval } from "../shared/model";

const kinds = {
  warmup: "Разминка",
  work: "Работа",
  recovery: "Восстановление",
  cooldown: "Заминка",
  lap: "Круг",
};
const number = (value: number) =>
  new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 }).format(value);
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
function clock(value: number) {
  const seconds = Math.max(0, Math.round(value));
  const hours = Math.floor(seconds / 3600);
  return `${hours ? `${hours}:` : ""}${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
function pace(value: number) {
  const seconds = Math.round(value);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
function metric(value: number | undefined, unit = "") {
  return finite(value) ? `${number(value)}${unit ? ` ${unit}` : ""}` : "—";
}
function pair(
  first: number | undefined,
  second: number | undefined,
  unit: string,
) {
  return `${metric(first)} / ${metric(second)} ${unit}`;
}
function lapName(interval: ResultInterval) {
  return `${interval.index}. ${interval.kind ? kinds[interval.kind] : "Круг"}`;
}

export function GarminActivityDetails({
  workoutId,
  detailsUpdatedAt,
  syncVersion,
}: {
  workoutId: string;
  detailsUpdatedAt?: string;
  syncVersion?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="garmin-activity-details"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Графики и подробности Garmin</summary>
      {open && (
        <DetailsBody
          key={`${workoutId}:${detailsUpdatedAt ?? ""}:${syncVersion ?? ""}`}
          workoutId={workoutId}
        />
      )}
    </details>
  );
}

function DetailsBody({ workoutId }: { workoutId: string }) {
  const [data, setData] = useState<ActivityDetails | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setState("loading");
    setData(null);
    void (async () => {
      try {
        const response = await fetch(
          `/api/workouts/${encodeURIComponent(workoutId)}/garmin-details`,
          { credentials: "same-origin", signal: controller.signal },
        );
        if (!response.ok) throw new Error("request");
        const body = await response.json();
        if (
          body.details !== null &&
          (!body.details ||
            body.details.version !== 1 ||
            !Array.isArray(body.details.samples) ||
            !Array.isArray(body.details.intervals))
        )
          throw new Error("format");
        if (active && !controller.signal.aborted) {
          setData(body.details);
          setState("ready");
        }
      } catch {
        if (active && !controller.signal.aborted) setState("error");
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [workoutId, retry]);
  if (state === "loading")
    return (
      <div className="garmin-details-loading" role="status">
        Загружаем сохранённые подробности…
        <div />
        <div />
      </div>
    );
  if (state === "error")
    return (
      <div className="garmin-details-error">
        <p role="alert">
          Не удалось загрузить сохранённые подробности Garmin. Попробуйте ещё
          раз.
        </p>
        <button
          className="button button-secondary"
          type="button"
          onClick={() => setRetry((value) => value + 1)}
        >
          <RefreshCw size={16} />
          Повторить загрузку подробностей
        </button>
      </div>
    );
  if (!data)
    return (
      <p className="garmin-helper">
        Подробные точки для этой активности не сохранены. Доступные интервалы
        остаются в таблице выше.
      </p>
    );
  return <DetailsContent data={data} />;
}

function DetailsContent({ data }: { data: ActivityDetails }) {
  const [selected, setSelected] = useState("all");
  const [cursor, setCursor] = useState(0);
  const id = useId();
  const samples = useMemo(
    () =>
      data.samples
        .filter(
          (sample) => finite(sample.elapsed_sec) && sample.elapsed_sec >= 0,
        )
        .slice(0, 5000)
        .sort((a, b) => a.elapsed_sec - b.elapsed_sec),
    [data],
  );
  const interval =
    selected === "all" ? undefined : data.intervals[Number(selected)];
  const hasWindow =
    !interval ||
    (finite(interval.start_offset_sec) &&
      finite(interval.end_offset_sec) &&
      interval.end_offset_sec >= interval.start_offset_sec);
  const start = interval
    ? (interval.start_offset_sec ?? 0)
    : (samples[0]?.elapsed_sec ?? 0);
  const end = interval
    ? (interval.end_offset_sec ?? 0)
    : (samples.at(-1)?.elapsed_sec ?? 0);
  const visible = useMemo(
    () =>
      hasWindow
        ? samples.filter(
            (sample) =>
              sample.elapsed_sec >= start && sample.elapsed_sec <= end,
          )
        : [],
    [samples, start, end, hasWindow],
  );
  const pointIndex = Math.min(cursor, Math.max(0, visible.length - 1));
  const point = visible[pointIndex];
  const gaps = useMemo(
    () =>
      samples
        .slice(1)
        .map((sample, index) => sample.elapsed_sec - samples[index].elapsed_sec)
        .filter((value) => value > 0)
        .sort((a, b) => a - b),
    [samples],
  );
  const gapLimit = Math.min(
    30,
    Math.max(5, (gaps[Math.floor(gaps.length / 2)] ?? 1) * 3),
  );
  function chooseTime(time: number) {
    let best = 0;
    for (let index = 1; index < visible.length; index++)
      if (
        Math.abs(visible[index].elapsed_sec - time) <
        Math.abs(visible[best].elapsed_sec - time)
      )
        best = index;
    setCursor(best);
  }
  return (
    <div className="garmin-details-content">
      <label className="field garmin-interval-picker" htmlFor={id}>
        <span>Интервал Garmin</span>
        <select
          id={id}
          aria-label="Интервал Garmin"
          value={selected}
          onChange={(event) => {
            setSelected(event.target.value);
            setCursor(0);
          }}
        >
          <option value="all">Вся тренировка</option>
          {data.intervals.map((lap, index) => (
            <option key={`${lap.index}-${index}`} value={String(index)}>
              {lapName(lap)}
            </option>
          ))}
        </select>
      </label>
      {interval ? (
        <LapMetrics interval={interval} />
      ) : (
        <p className="garmin-helper">
          Выберите круг, чтобы увидеть его каденс, мощность и высоту. Графики
          ниже показывают записанные точки всей тренировки.
        </p>
      )}
      <p className="garmin-details-count">
        {data.recorded_samples > samples.length
          ? `Доступно ${number(samples.length)} из ${number(data.recorded_samples)} записанных точек.`
          : `Доступно ${number(samples.length)} записанных точек.`}{" "}
        {hasWindow && interval
          ? `В выбранном интервале: ${number(visible.length)}.`
          : ""}
      </p>
      {!hasWindow ? (
        <p className="garmin-chart-empty">
          У этого круга нет сохранённых временных границ. Выберите «Вся
          тренировка», чтобы посмотреть графики.
        </p>
      ) : (
        <>
          <p className="garmin-chart-window">
            {interval ? lapName(interval) : "Вся тренировка"} · {clock(start)}–
            {clock(end)} от начала
          </p>
          <RecordedChart
            title="Темп Garmin"
            unit="мин/км"
            samples={visible}
            start={start}
            end={end}
            gapLimit={gapLimit}
            series="pace"
            selectedTime={point?.elapsed_sec}
            onSelect={chooseTime}
          />
          <RecordedChart
            title="Пульс Garmin"
            unit="уд/мин"
            samples={visible}
            start={start}
            end={end}
            gapLimit={gapLimit}
            series="heart"
            selectedTime={point?.elapsed_sec}
            onSelect={chooseTime}
          />
          {visible.length > 0 && (
            <div className="garmin-point-inspector">
              <label htmlFor={`${id}-point`}>
                Точка активности Garmin · {clock(point.elapsed_sec)} от начала
              </label>
              <input
                id={`${id}-point`}
                aria-label="Точка активности Garmin"
                type="range"
                min={0}
                max={Math.max(0, visible.length - 1)}
                step={1}
                value={pointIndex}
                disabled={visible.length < 2}
                onChange={(event) => setCursor(Number(event.target.value))}
              />
              <p className="garmin-helper">
                Нажмите на график или переместите ползунок. Стрелки на
                клавиатуре выбирают соседнюю записанную точку.
              </p>
              <PointReadout point={point} />
            </div>
          )}
          <p className="garmin-helper">
            Линия прерывается, если показатель не записан или между точками
            большой промежуток. Пропуски не заменяются нулями.
          </p>
        </>
      )}
    </div>
  );
}

function LapMetrics({ interval }: { interval: ResultInterval }) {
  const entries = [
    [
      "Время по таймеру",
      finite(interval.duration_sec) ? clock(interval.duration_sec) : "—",
    ],
    [
      "Полное время",
      finite(interval.elapsed_sec) ? clock(interval.elapsed_sec) : "—",
    ],
    ["Дистанция", metric(interval.distance_m, "м")],
    [
      "Средний темп",
      interval.average_pace ? `${interval.average_pace} мин/км` : "—",
    ],
    ["Пульс, сред. / макс.", pair(interval.avg_hr, interval.max_hr, "уд/мин")],
    [
      "Каденс, сред. / макс.",
      pair(interval.avg_cadence, interval.max_cadence, "шаг/мин"),
    ],
    [
      "Мощность, сред. / макс.",
      pair(interval.avg_power_w, interval.max_power_w, "Вт"),
    ],
    ["Подъём / спуск", pair(interval.ascent_m, interval.descent_m, "м")],
    ["Средняя высота", metric(interval.avg_altitude_m, "м")],
    [
      "Высота, мин. / макс.",
      pair(interval.min_altitude_m, interval.max_altitude_m, "м"),
    ],
  ];
  return (
    <dl
      className="garmin-lap-metrics"
      aria-label="Показатели выбранного интервала"
    >
      {entries.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function paceValue(sample: GarminSample) {
  return finite(sample.speed_mps) && sample.speed_mps > 0
    ? 1000 / sample.speed_mps
    : undefined;
}
function heartValue(sample: GarminSample) {
  return finite(sample.heart_rate) && sample.heart_rate > 0
    ? sample.heart_rate
    : undefined;
}
function PointReadout({ point }: { point: GarminSample }) {
  const speed = paceValue(point);
  const entries = [
    ["Темп", speed === undefined ? "—" : `${pace(speed)} мин/км`],
    ["Пульс", metric(heartValue(point), "уд/мин")],
    ["Каденс", metric(point.cadence, "шаг/мин")],
    ["Мощность", metric(point.power_w, "Вт")],
    ["Высота", metric(point.altitude_m, "м")],
    ["Дистанция", metric(point.distance_m, "м")],
  ];
  return (
    <dl
      className="garmin-point-readout"
      aria-label="Выбранная точка Garmin"
      aria-live="polite"
    >
      {entries.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function RecordedChart({
  title,
  unit,
  samples,
  start,
  end,
  gapLimit,
  series,
  selectedTime,
  onSelect,
}: {
  title: string;
  unit: string;
  samples: GarminSample[];
  start: number;
  end: number;
  gapLimit: number;
  series: "pace" | "heart";
  selectedTime?: number;
  onSelect(time: number): void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  const id = useId();
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setWidth(Math.max(240, element.clientWidth)),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const readValue = series === "pace" ? paceValue : heartValue;
  const points = samples.map((sample) => ({
    time: sample.elapsed_sec,
    value: readValue(sample),
  }));
  const values = points.flatMap((point) =>
    finite(point.value) ? [point.value] : [],
  );
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 0;
  const padding =
    min === max ? (series === "pace" ? 15 : 5) : (max - min) * 0.08;
  const low = Math.max(0, min - padding),
    high = max + padding;
  const left = 54,
    right = width - 15,
    top = 14,
    bottom = 154;
  const x = (time: number) =>
    end === start
      ? (left + right) / 2
      : left + ((time - start) / (end - start)) * (right - left);
  const y = (value: number) =>
    series === "pace"
      ? top + ((value - low) / (high - low || 1)) * (bottom - top)
      : bottom - ((value - low) / (high - low || 1)) * (bottom - top);
  const segments: { time: number; value: number }[][] = [];
  let segment: { time: number; value: number }[] = [];
  for (const point of points) {
    if (!finite(point.value)) {
      if (segment.length) segments.push(segment);
      segment = [];
      continue;
    }
    if (segment.length && point.time - segment.at(-1)!.time > gapLimit) {
      segments.push(segment);
      segment = [];
    }
    segment.push({ time: point.time, value: point.value });
  }
  if (segment.length) segments.push(segment);
  const format =
    series === "pace" ? pace : (value: number) => number(Math.round(value));
  const selected = points.find((point) => point.time === selectedTime);
  return (
    <section
      className={`garmin-recorded-chart garmin-recorded-chart-${series}`}
      aria-label={title}
    >
      <div className="garmin-chart-heading">
        <h4>{title}</h4>
        <span>{unit}</span>
      </div>
      <div ref={container} className="garmin-chart-frame">
        {!values.length ? (
          <p className="garmin-chart-empty">
            {series === "pace"
              ? "Нет записанных данных темпа в выбранном интервале."
              : "Нет записанных данных пульса в выбранном интервале."}
          </p>
        ) : (
          <>
            <p className="garmin-chart-description">
              Записано {values.length} значений · диапазон {format(min)}–
              {format(max)} {unit}
            </p>
            <svg
              width="100%"
              height="190"
              viewBox={`0 0 ${width} 190`}
              role="img"
              aria-labelledby={`${id}-title ${id}-description`}
              onPointerDown={(event) => {
                const bounds = event.currentTarget.getBoundingClientRect();
                const position =
                  ((event.clientX - bounds.left) * width) / bounds.width;
                const ratio = Math.max(
                  0,
                  Math.min(1, (position - left) / (right - left)),
                );
                onSelect(start + ratio * (end - start));
              }}
            >
              <title id={`${id}-title`}>{title}</title>
              <desc id={`${id}-description`}>
                Записанные точки от {clock(start)} до {clock(end)}. Диапазон от{" "}
                {format(min)} до {format(max)} {unit}. Пропуски разделены.
              </desc>
              {[0, 0.5, 1].map((fraction) => {
                const value = low + (high - low) * fraction;
                return (
                  <g key={fraction}>
                    <line
                      className="garmin-chart-grid"
                      x1={left}
                      x2={right}
                      y1={y(value)}
                      y2={y(value)}
                    />
                    <text x={left - 8} y={y(value) + 4} textAnchor="end">
                      {format(value)}
                    </text>
                  </g>
                );
              })}
              {(end === start ? [0.5] : [0, 0.5, 1]).map((fraction) => (
                <text
                  key={fraction}
                  x={left + fraction * (right - left)}
                  y={178}
                  textAnchor={
                    fraction === 0 ? "start" : fraction === 1 ? "end" : "middle"
                  }
                >
                  {clock(start + fraction * (end - start))}
                </text>
              ))}
              {segments.map((part, index) =>
                part.length === 1 ? (
                  <circle
                    className="garmin-series-point"
                    key={index}
                    cx={x(part[0].time)}
                    cy={y(part[0].value)}
                    r={2.5}
                  />
                ) : (
                  <path
                    className="garmin-series-line"
                    key={index}
                    data-series-segment="true"
                    d={part
                      .map(
                        (point, pointIndex) =>
                          `${pointIndex ? "L" : "M"}${x(point.time).toFixed(2)},${y(point.value).toFixed(2)}`,
                      )
                      .join(" ")}
                  />
                ),
              )}
              {selectedTime !== undefined && (
                <line
                  className="garmin-chart-cursor"
                  x1={x(selectedTime)}
                  x2={x(selectedTime)}
                  y1={top}
                  y2={bottom}
                />
              )}
              {selected && finite(selected.value) && (
                <circle
                  className="garmin-series-selection"
                  cx={x(selected.time)}
                  cy={y(selected.value)}
                  r={4}
                />
              )}
            </svg>
            <p className="garmin-chart-axis">Время от начала активности</p>
          </>
        )}
      </div>
    </section>
  );
}
