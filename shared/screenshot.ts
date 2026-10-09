import type {
  ScreenshotEvidence,
  ScreenshotMetric,
  ScreenshotProposal,
} from "./providers.js";

export interface OcrBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
export interface OcrWord {
  text: string;
  confidence: number;
  bbox: OcrBox;
}
type Label = {
  field: ScreenshotMetric;
  text: string;
  unit: string;
  priority: number;
  moving: boolean;
};
type Span = { text: string; words: OcrWord[]; box: OcrBox };
type Candidate = {
  field: ScreenshotMetric;
  value: number | string;
  priority: number;
  moving: boolean;
  confidence: number;
  evidence: ScreenshotEvidence;
};
const names: Record<ScreenshotMetric, string> = {
  distance_km: "Дистанция",
  duration_sec: "Длительность",
  average_pace: "Средний темп",
  avg_hr: "Средний пульс",
  max_hr: "Максимальный пульс",
  cadence: "Каденс",
  calories: "Калории",
};
const definitions: [ScreenshotMetric, RegExp, number, boolean?][] = [
  [
    "avg_hr",
    /^(?:average\s+(?:heart\s*rate|hr)|avg\.?\s*(?:heart\s*rate|hr)|средн(?:ий|яя)\s+(?:пульс|чсс|частота\s+пульса)|ср(?:едн)?\.?\s*(?:пульс|чсс))/i,
    1,
  ],
  [
    "max_hr",
    /^(?:maximum\s+(?:heart\s*rate|hr)|max\.?\s*(?:heart\s*rate|hr)|максимальн(?:ый|ая)\s+(?:пульс|чсс|частота\s+пульса)|макс\.?\s*(?:пульс|чсс))/i,
    1,
  ],
  [
    "average_pace",
    /^(?:average\s+pace|avg\.?\s*pace|средний\s+темп|ср(?:едн)?\.?\s*темп)/i,
    1,
  ],
  [
    "cadence",
    /^(?:average\s+(?:run(?:ning)?\s+)?cadence|avg\.?\s*(?:run(?:ning)?\s+)?cadence|run(?:ning)?\s+cadence|cadence|средний\s+(?:беговой\s+)?каденс|каденс|средняя\s+частота\s+шагов|частота\s+шагов)/i,
    1,
  ],
  [
    "duration_sec",
    /^(?:elapsed\s+time|total\s+time|общее\s+время|прошедшее\s+время|затраченное\s+время)/i,
    3,
  ],
  [
    "duration_sec",
    /^(?:moving\s+time|время\s+в\s+движении|время\s+движения)/i,
    1,
    true,
  ],
  [
    "duration_sec",
    /^(?:duration|time|длительность|продолжительность|время\s+тренировки|время)/i,
    2,
  ],
  [
    "distance_km",
    /^(?:total\s+distance|distance|общая\s+дистанция|пройденное\s+расстояние|дистанция|расстояние)/i,
    1,
  ],
  [
    "calories",
    /^(?:total\s+calories|общие\s+калории|всего\s+калорий|общее\s+количество\s+калорий)/i,
    3,
  ],
  ["calories", /^(?:calories|калории|ккал)/i, 2],
];
const distanceUnits =
  /^(?:km|км|kilomet(?:er|re)s?|километр(?:а|ов)?|mi|miles?|миль|мили|миля|m|м|met(?:er|re)s?|метр(?:а|ов)?)$/i;
const paceUnits =
  /^(?:(?:min|мин)\s*)?(?:\/|per\s+)(?:km|км|mi|mile|miles|милю|миля)$/i;
const cadenceUnits =
  /^(?:spm|steps\s*\/\s*min|steps\s+per\s+minute|ш(?:аг(?:а|ов|и)?)?\.?\s*\/\s*мин)$/i;
const hrUnits = /^(?:bpm|beats\s*\/\s*min|уд\.?\s*\/\s*мин)$/i;
const calorieUnits = /^(?:kcal|cal|ккал|кал|calories|калории)$/i;
const anyUnit = (text: string) =>
  distanceUnits.test(text) ||
  paceUnits.test(text) ||
  cadenceUnits.test(text) ||
  hrUnits.test(text) ||
  calorieUnits.test(text);
const clean = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function extractLabel(text: string): { label: Label; rest: string } | null {
  const line = clean(text);
  for (const [field, regex, priority, moving] of definitions) {
    const match = line.match(regex);
    if (
      !match ||
      (line[match[0].length] && !/[\s:(=,–—-]/.test(line[match[0].length]))
    )
      continue;
    let rest = line.slice(match[0].length).trim(),
      unit = "";
    const parenthesis = rest.match(/^\(([^)]+)\)/);
    if (parenthesis && anyUnit(clean(parenthesis[1]))) {
      unit = clean(parenthesis[1]);
      rest = rest.slice(parenthesis[0].length).trim();
    }
    rest = rest.replace(/^[:=–—-]\s*/, "");
    return {
      label: { field, text: match[0], unit, priority, moving: !!moving },
      rest,
    };
  }
  return null;
}

function fullLabel(text: string): Label | null {
  const found = extractLabel(text);
  if (!found) return null;
  if (!found.rest) return found.label;
  if (anyUnit(found.rest)) return { ...found.label, unit: found.rest };
  return null;
}

function timeSeconds(text: string): number | null {
  const value = clean(text);
  const clock = value.match(/^(\d{1,4}):([0-5]\d)(?::([0-5]\d))?$/);
  if (clock)
    return clock[3]
      ? Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3])
      : Number(clock[1]) * 60 + Number(clock[2]);
  const parts = [
    ...value.matchAll(
      /(\d+(?:[.,]\d+)?)\s*(hours?|hrs?|h|час(?:а|ов)?|ч|min(?:utes?)?|mins|m|мин(?:ут(?:а|ы)?)?|seconds?|secs?|s|сек(?:унд(?:а|ы)?)?|с)\.?/gi,
    ),
  ];
  if (
    !parts.length ||
    clean(
      value.replace(
        /(\d+(?:[.,]\d+)?)\s*(hours?|hrs?|h|час(?:а|ов)?|ч|min(?:utes?)?|mins|m|мин(?:ут(?:а|ы)?)?|seconds?|secs?|s|сек(?:унд(?:а|ы)?)?|с)\.?/gi,
        "",
      ),
    )
  )
    return null;
  const seen = new Set<number>();
  let result = 0;
  for (const part of parts) {
    const unit = part[2].toLowerCase(),
      factor = /^(?:h|ч)/.test(unit) ? 3600 : /^(?:m|мин)/.test(unit) ? 60 : 1;
    if (seen.has(factor)) return null;
    seen.add(factor);
    result += Number(part[1].replace(",", ".")) * factor;
  }
  return Math.round(result);
}

function parseValue(
  label: Label,
  text: string,
): { value?: number | string; reason?: string } {
  const value = clean(text);
  if (label.field === "duration_sec") {
    const seconds = timeSeconds(value);
    return seconds !== null && seconds >= 0 && seconds <= 604800
      ? { value: seconds }
      : {
          reason:
            "время прочитано неоднозначно или выходит за допустимые пределы",
        };
  }
  if (label.field === "average_pace") {
    const units = value.match(
      /\s*((?:(?:min|мин)\s*)?(?:\/|per\s+)(?:km|км|mi|mile|miles|милю|миля))$/i,
    );
    const unit = units?.[1] || label.unit;
    if (!unit || !paceUnits.test(unit))
      return { reason: "не указаны единицы темпа (на км или на милю)" };
    const perMile = (u: string) =>
      /(?:\/|per\s+)(?:mi|miles?|мил(?:ю|я))$/i.test(u);
    if (units && label.unit && perMile(unit) !== perMile(label.unit))
      return { reason: "единицы темпа противоречат друг другу" };
    const seconds = timeSeconds(
      units ? value.slice(0, units.index).trim() : value,
    );
    const converted =
      seconds === null
        ? 0
        : Math.round(seconds / (perMile(unit) ? 1.609344 : 1));
    return converted > 0 && converted <= 59999
      ? {
          value: `${Math.floor(converted / 60)}:${String(converted % 60).padStart(2, "0")}`,
        }
      : {
          reason:
            "темп прочитан неоднозначно или выходит за допустимые пределы",
        };
  }
  const number = value.match(/^(\d+(?:[.,]\d+)?)\s*(.*)$/);
  if (!number) return { reason: "значение прочитано не полностью" };
  const amount = Number(number[1].replace(",", ".")),
    unit = number[2].trim() || label.unit;
  if (label.field === "distance_km") {
    if (!distanceUnits.test(unit))
      return { reason: "не указаны однозначные единицы дистанции" };
    const unitKind = (u: string) =>
      /^(?:mi|mile|мил)/i.test(u)
        ? "mi"
        : /^(?:km|км|kilo|кило)/i.test(u)
          ? "km"
          : "m";
    if (number[2] && label.unit && unitKind(number[2]) !== unitKind(label.unit))
      return { reason: "единицы дистанции противоречат друг другу" };
    const km =
      amount *
      (unitKind(unit) === "mi" ? 1.609344 : unitKind(unit) === "m" ? 0.001 : 1);
    const precision = unitKind(unit) === "km" ? 1e6 : 1e3;
    return km >= 0 && km <= 1000
      ? { value: Math.round(km * precision) / precision }
      : { reason: "дистанция выходит за допустимые пределы" };
  }
  if (!Number.isInteger(amount))
    return { reason: "целое значение прочитано неоднозначно" };
  if (label.field === "cadence" && !cadenceUnits.test(unit))
    return { reason: "единицы каденса не подтверждают шаги в минуту" };
  if (
    (label.field === "avg_hr" || label.field === "max_hr") &&
    unit &&
    !hrUnits.test(unit)
  )
    return { reason: "неясные единицы пульса" };
  if (label.field === "calories" && unit && !calorieUnits.test(unit))
    return { reason: "неясные единицы калорий" };
  const bounds =
    label.field === "cadence"
      ? [1, 300]
      : label.field === "calories"
        ? [0, 100000]
        : [20, 250];
  return amount >= bounds[0] && amount <= bounds[1]
    ? { value: amount }
    : { reason: "значение выходит за допустимые пределы" };
}

function union(words: OcrWord[]): OcrBox {
  return {
    x0: Math.min(...words.map((w) => w.bbox.x0)),
    y0: Math.min(...words.map((w) => w.bbox.y0)),
    x1: Math.max(...words.map((w) => w.bbox.x1)),
    y1: Math.max(...words.map((w) => w.bbox.y1)),
  };
}
const span = (words: OcrWord[]): Span => ({
  text: words.map((w) => w.text).join(" "),
  words,
  box: union(words),
});
const cx = (b: OcrBox) => (b.x0 + b.x1) / 2;
const cy = (b: OcrBox) => (b.y0 + b.y1) / 2;
const height = (b: OcrBox) => b.y1 - b.y0;
const overlapsX = (a: OcrBox, b: OcrBox) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) /
  Math.max(1, Math.min(a.x1 - a.x0, b.x1 - b.x0));

function layoutRows(words: OcrWord[]): OcrWord[][] {
  const rows: OcrWord[][] = [];
  for (const word of words.sort(
    (a, b) => cy(a.bbox) - cy(b.bbox) || a.bbox.x0 - b.bbox.x0,
  )) {
    let row = rows.find(
      (r) =>
        Math.abs(cy(union(r)) - cy(word.bbox)) <=
        Math.min(height(union(r)), height(word.bbox)) * 0.65,
    );
    if (!row) {
      row = [];
      rows.push(row);
    }
    row.push(word);
  }
  return rows
    .map((row) => row.sort((a, b) => a.bbox.x0 - b.bbox.x0))
    .sort((a, b) => cy(union(a)) - cy(union(b)));
}
const isLapHeading = (text: string) =>
  /^(?:laps?|splits?|круги|круг|отрезки)(?:$|\s+(?:distance|time|pace|дистанция|время|темп)\b)/i.test(
    clean(text),
  );
const isSection = (text: string) =>
  /^(?:overview|statistics|summary|details|обзор|статистика|сводка|подробности)$/i.test(
    clean(text),
  );

/** Conservative proposals only. This function performs no OCR, inference or writes. */
export function parseWorkoutScreenshot(
  text: string,
  words: OcrWord[] = [],
): ScreenshotProposal {
  const candidates: Candidate[] = [],
    warnings = new Set<string>();
  const safeWords = words
    .slice(0, 2000)
    .filter(
      (word) =>
        word &&
        typeof word.text === "string" &&
        word.text.trim() &&
        Number.isFinite(word.confidence) &&
        word.confidence >= 0 &&
        word.confidence <= 100 &&
        word.bbox &&
        Object.values(word.bbox).every(Number.isFinite) &&
        word.bbox.x1 > word.bbox.x0 &&
        word.bbox.y1 > word.bbox.y0,
    )
    .map((word) => ({ ...word, text: clean(word.text) }));
  const warn = (label: Label, reason: string) =>
    warnings.add(`${names[label.field]}: ${reason}.`);
  const add = (
    label: Label,
    raw: string,
    method: ScreenshotEvidence["method"],
    sourceWords: OcrWord[] = [],
  ) => {
    const parsed = parseValue(label, raw);
    if (parsed.value === undefined) {
      if (raw) warn(label, parsed.reason || "не удалось прочитать значение");
      return;
    }
    const strength =
      method === "inline" ? 0.82 : method === "geometry" ? 0.8 : 0.7;
    const confidenceWords = sourceWords.length ? sourceWords : safeWords;
    const confidence = confidenceWords.length
      ? (strength *
          confidenceWords.reduce(
            (sum, word) => sum + word.confidence / 100,
            0,
          )) /
        confidenceWords.length
      : strength;
    candidates.push({
      field: label.field,
      value: parsed.value,
      priority: label.priority,
      moving: label.moving,
      confidence: Math.min(0.95, Math.max(0, confidence)),
      evidence: {
        label: label.text + (label.unit ? ` (${label.unit})` : ""),
        text: raw,
        method,
        ...(sourceWords.length ? { bbox: union(sourceWords) } : {}),
      },
    });
  };
  const lines = String(text || "")
    .slice(0, 60000)
    .split(/\r?\n/)
    .map(clean)
    .filter(Boolean);
  let inLaps = false;
  for (let i = 0; i < lines.length; i++) {
    if (isSection(lines[i])) inLaps = false;
    if (isLapHeading(lines[i])) {
      inLaps = true;
      continue;
    }
    if (inLaps) continue;
    const found = extractLabel(lines[i]);
    if (!found) continue;
    if (found.rest && !anyUnit(found.rest) && /^\d/.test(found.rest))
      add(found.label, found.rest, "inline");
    else {
      const label = fullLabel(lines[i]);
      const next = lines[i + 1];
      if (label && next && /^\d/.test(next) && !/\d\s+\d/.test(next))
        add(label, next, "adjacent");
    }
  }

  if (safeWords.length) {
    const rows = layoutRows(safeWords),
      labels: { label: Label; span: Span }[] = [],
      values: Span[] = [];
    inLaps = false;
    for (const row of rows) {
      const rowText = row.map((w) => w.text).join(" ");
      if (isSection(rowText)) inLaps = false;
      if (isLapHeading(rowText)) {
        inLaps = true;
        continue;
      }
      if (inLaps) continue;
      for (let i = 0; i < row.length; i++) {
        for (let count = Math.min(7, row.length - i); count >= 1; count--) {
          const part = span(row.slice(i, i + count)),
            label = fullLabel(part.text);
          if (label && !/^(?:kcal|cal|ккал|кал)$/i.test(part.text)) {
            labels.push({ label, span: part });
            i += count - 1;
            break;
          }
        }
      }
      for (let i = 0; i < row.length; i++) {
        if (!/^\d/.test(row[i].text)) continue;
        const group = [row[i]];
        for (let j = i + 1; j < Math.min(row.length, i + 9); j++) {
          if (
            row[j].bbox.x0 - group[group.length - 1].bbox.x1 >
              Math.max(
                height(row[j].bbox),
                height(group[group.length - 1].bbox),
              ) *
                1.1 ||
            !/^(?:[\d.,:/]+|km|км|mi|miles?|миль|m|м|bpm|spm|kcal|cal|ккал|кал|мин|min|сек|s|ч|h|уд\.?|ш(?:аг(?:ов|и)?)?|(?:уд|ш(?:аг(?:а|ов|и)?)?)\.?\/мин|steps\/min|\/.*|per)$/i.test(
              row[j].text,
            )
          )
            break;
          group.push(row[j]);
        }
        values.push(span(group));
        i += group.length - 1;
      }
    }
    // A small unit may sit on its own line just under the large overview number.
    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      const units = safeWords.filter(
        (w) =>
          !value.words.includes(w) &&
          anyUnit(w.text) &&
          w.bbox.y0 >= value.box.y1 - 1 &&
          w.bbox.y0 - value.box.y1 <= height(value.box) * 0.8 &&
          overlapsX(w.bbox, value.box) > 0.4,
      );
      if (units.length === 1) values[i] = span([...value.words, units[0]]);
    }
    // Two-line labels occur on narrow Garmin overview cards.
    for (let r = 0; r < rows.length - 1; r++) {
      for (const first of rows[r]) {
        if (!/^(?:avg\.?|average|средний|максимальный)$/i.test(first.text))
          continue;
        const below = rows[r + 1].filter(
          (w) =>
            overlapsX(first.bbox, w.bbox) > 0.3 &&
            w.bbox.y0 - first.bbox.y1 < height(first.bbox) * 1.2,
        );
        if (below.length) {
          const part = span([first, ...below]),
            label = fullLabel(part.text);
          if (label) labels.push({ label, span: part });
        }
      }
    }
    for (const item of labels) {
      const box = item.span.box;
      const nearbyColumns = labels.filter(
        (other) =>
          other !== item &&
          Math.abs(cy(other.span.box) - cy(box)) <
            Math.max(height(box), height(other.span.box)) * 2.5 &&
          Math.abs(other.span.box.x0 - box.x0) >
            Math.max(height(box), height(other.span.box)) * 2,
      );
      const left = Math.max(
        -Infinity,
        ...nearbyColumns
          .filter((o) => cx(o.span.box) < cx(box))
          .map((o) => (cx(o.span.box) + cx(box)) / 2),
      );
      const right = Math.min(
        Infinity,
        ...nearbyColumns
          .filter((o) => cx(o.span.box) > cx(box))
          .map((o) => (cx(o.span.box) + cx(box)) / 2),
      );
      const linked = values
        .filter((value) => {
          if (cx(value.box) <= left || cx(value.box) >= right) return false;
          const sameRow =
            Math.abs(cy(value.box) - cy(box)) <=
            Math.min(height(value.box), height(box)) * 0.75;
          if (sameRow)
            return (
              value.box.x0 >= box.x1 - 3 &&
              value.box.x0 - box.x1 <=
                Math.max(
                  150,
                  height(box) * 15,
                  (Math.max(...safeWords.map((w) => w.bbox.x1)) -
                    Math.min(...safeWords.map((w) => w.bbox.x0))) *
                    0.75,
                )
            );
          const gap = Math.max(0, value.box.y0 - box.y1, box.y0 - value.box.y1);
          return (
            overlapsX(value.box, box) >= 0.45 &&
            gap <= Math.max(height(value.box), height(box)) * 1.8
          );
        })
        .sort(
          (a, b) =>
            Math.abs(cy(a.box) - cy(box)) +
            Math.abs(cx(a.box) - cx(box)) * 0.2 -
            (Math.abs(cy(b.box) - cy(box)) +
              Math.abs(cx(b.box) - cx(box)) * 0.2),
        );
      if (!linked.length) continue;
      const chosen = linked[0];
      // A second row of numbers below a multi-column heading may be a lap table.
      const under = linked.filter((v) => v.box.y0 >= box.y1);
      if (nearbyColumns.length && under.length > 1 && chosen.box.y0 >= box.y1) {
        warn(item.label, "похоже на таблицу кругов: значение не выбрано");
        continue;
      }
      const score = (value: Span) =>
        Math.abs(cy(value.box) - cy(box)) +
        Math.abs(cx(value.box) - cx(box)) * 0.2;
      const equallyNear = linked.filter(
        (value) =>
          score(value) - score(chosen) <=
          Math.max(height(box), height(chosen.box)) * 0.5,
      );
      for (const value of equallyNear)
        add(item.label, value.text, "geometry", [
          ...item.span.words,
          ...value.words,
        ]);
    }
  }

  const proposal: ScreenshotProposal = {
    values: {},
    confidence: {},
    evidence: {},
    warnings: [],
  };
  for (const field of Object.keys(names) as ScreenshotMetric[]) {
    const matches = candidates.filter((c) => c.field === field);
    // Geometry wins over OCR's flattened reading order when coordinates exist.
    const all = matches.some((c) => c.evidence.method === "geometry")
      ? matches.filter((c) => c.evidence.method === "geometry")
      : matches;
    if (!all.length) continue;
    const priority = Math.max(...all.map((c) => c.priority)),
      chosen = all.filter((c) => c.priority === priority);
    if (new Set(chosen.map((c) => String(c.value))).size > 1) {
      warnings.add(
        `${names[field]}: найдены противоречащие значения; поле не выбрано.`,
      );
      continue;
    }
    Object.assign(proposal.values, { [field]: chosen[0].value });
    proposal.confidence[field] = Math.max(...chosen.map((c) => c.confidence));
    proposal.evidence![field] = chosen.map((c) => c.evidence);
    if (chosen[0].moving)
      warnings.add(
        "Длительность: доступно только время в движении; паузы могут быть не включены.",
      );
    if (proposal.confidence[field]! < 0.65)
      warnings.add(
        `${names[field]}: OCR прочитал поле неуверенно; проверьте значение на скриншоте.`,
      );
  }
  if (
    proposal.values.avg_hr !== undefined &&
    proposal.values.max_hr !== undefined &&
    proposal.values.avg_hr > proposal.values.max_hr
  ) {
    delete proposal.values.avg_hr;
    delete proposal.values.max_hr;
    delete proposal.confidence.avg_hr;
    delete proposal.confidence.max_hr;
    delete proposal.evidence!.avg_hr;
    delete proposal.evidence!.max_hr;
    warnings.add("Пульс: средний выше максимального; оба поля не выбраны.");
  }
  if (!Object.keys(proposal.values).length)
    warnings.add(
      "Не удалось однозначно прочитать подписанные метрики. Заполните результат вручную.",
    );
  proposal.warnings = [...warnings];
  return proposal;
}
