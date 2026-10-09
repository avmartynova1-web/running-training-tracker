import test from "node:test";
import assert from "node:assert/strict";
import { parseWorkoutScreenshot, type OcrWord } from "../shared/screenshot.js";
import { validateResult } from "../shared/validation.js";

const word = (
  text: string,
  x: number,
  y: number,
  width = 70,
  size = 20,
  confidence = 95,
): OcrWord => ({
  text,
  confidence,
  bbox: { x0: x, y0: y, x1: x + width, y1: y + size },
});

test("Russian Garmin labels import exactly seven metrics with evidence and no completion guesses", () => {
  const proposal = parseWorkoutScreenshot(
    `Garmin Connect\nБег\nДистанция: 6,04 км\nОбщее время: 32:10\nСредний темп: 5:20 /км\nСредний пульс: 142 уд/мин\nМакс. пульс: 166 уд/мин\nСредний беговой каденс: 168 ш/мин\nВсего калорий: 371 ккал`,
  );
  assert.deepEqual(proposal.values, {
    distance_km: 6.04,
    duration_sec: 1930,
    average_pace: "5:20",
    avg_hr: 142,
    max_hr: 166,
    cadence: 168,
    calories: 371,
  });
  validateResult({ ...proposal.values, fully_completed: false });
  assert.equal(proposal.evidence?.distance_km?.[0].label, "Дистанция");
  assert.equal(proposal.evidence?.distance_km?.[0].text, "6,04 км");
  assert.equal(proposal.warnings.length, 0);
  assert.ok(Object.values(proposal.confidence).every((n) => n >= 0 && n <= 1));
});

test("English units support miles/meters, pace per mile conversion and explicit H:MM:SS", () => {
  const proposal = parseWorkoutScreenshot(
    `Distance: 3.1 mi\nElapsed Time 1:02:03\nAvg Pace: 10:00 min/mi\nAvg HR: 145 bpm\nMax HR: 173 bpm\nAvg Run Cadence: 170 spm\nCalories: 520 Cal`,
  );
  assert.deepEqual(proposal.values, {
    distance_km: 4.989,
    duration_sec: 3723,
    average_pace: "6:13",
    avg_hr: 145,
    max_hr: 173,
    cadence: 170,
    calories: 520,
  });
  assert.equal(
    parseWorkoutScreenshot("Distance (m): 5120").values.distance_km,
    5.12,
  );
  assert.equal(
    parseWorkoutScreenshot("Average Pace (min/km): 6:20").values.average_pace,
    "6:20",
  );
});

test("Elapsed/total time wins over moving time; only-moving result warns about pauses", () => {
  const both = parseWorkoutScreenshot(
    "Moving Time: 40:00\nTime: 42:00\nElapsed Time: 45:00",
  );
  assert.equal(both.values.duration_sec, 2700);
  assert.equal(both.evidence?.duration_sec?.[0].label, "Elapsed Time");
  const moving = parseWorkoutScreenshot("Время в движении: 40:00");
  assert.equal(moving.values.duration_sec, 2400);
  assert.ok(moving.warnings.some((w) => w.includes("паузы")));
  assert.equal(
    parseWorkoutScreenshot("Длительность: 1 ч 2 мин 3 сек").values.duration_sec,
    3723,
  );
});

test("Missing metrics stay absent; map scales, header clock, bare HR, lap tables and goals are ignored", () => {
  const proposal = parseWorkoutScreenshot(
    `Garmin Connect\n14:30\nПробежка\n5,12 км\n30:00\n6:00 /км\nПульс 145\nМаксимальный темп 4:00 /км\nЦель: 10 км\n200 m\nКруги\nDistance (km)\n1.00\nTime\n5:00\n1 1.00 5:00 5:00 /km`,
  );
  assert.deepEqual(proposal.values, {});
  assert.ok(proposal.warnings.length > 0);
  assert.deepEqual(parseWorkoutScreenshot("").values, {});
});

test("Ambiguous units, truncated values, malformed times and outside-schema metrics are omitted", () => {
  const proposal = parseWorkoutScreenshot(
    "Distance: 5.12\nAvg Pace: 6:20\nTime: 12:3\nAvg HR: 999 bpm\nCadence: 168 rpm\nCalories: 300 kJ",
  );
  assert.deepEqual(proposal.values, {});
  assert.ok(proposal.warnings.some((w) => w.includes("единицы")));
  for (const text of [
    "Distance: 5, km",
    "Time: 00:61",
    "Avg Pace: 5:60 /km",
    "Cadence: 0 spm",
    "Distance: 1001 km",
    "Time: 200:00:00",
  ]) {
    assert.deepEqual(parseWorkoutScreenshot(text).values, {});
  }
});

test("Conflicting explicit readings are omitted; agreeing duplicates are preserved", () => {
  const conflict = parseWorkoutScreenshot(
    "Distance: 5.12 km\nDistance: 5.20 km\nAvg HR: 142 bpm\nMax HR: 166 bpm",
  );
  assert.equal(conflict.values.distance_km, undefined);
  assert.equal(conflict.values.avg_hr, 142);
  assert.ok(conflict.warnings.some((w) => w.includes("противоречащие")));
  const same = parseWorkoutScreenshot("Дистанция: 5,12 км\nDistance: 5120 m");
  assert.equal(same.values.distance_km, 5.12);
  assert.equal(same.evidence?.distance_km?.length, 2);
  const hr = parseWorkoutScreenshot("Avg HR: 170 bpm\nMax HR: 160 bpm");
  assert.deepEqual(hr.values, {});
  assert.ok(hr.warnings.some((w) => w.includes("выше максимального")));
});

test("Geometry reads three Garmin summary cards with values above labels without crossing columns", () => {
  const words = [
    word("5,12", 10, 40, 70, 32),
    word("км", 84, 48, 25, 20),
    word("32:48", 170, 40, 90, 32),
    word("6:24", 325, 40, 75, 32),
    word("/км", 402, 48, 35, 20),
    word("Дистанция", 16, 90, 90),
    word("Время", 188, 90, 60),
    word("Средний", 328, 90, 78),
    word("темп", 328, 112, 48),
  ];
  const result = parseWorkoutScreenshot(
    "5,12 км 32:48 6:24 /км\nДистанция Время Средний темп",
    words,
  );
  assert.deepEqual(result.values, {
    distance_km: 5.12,
    duration_sec: 1968,
    average_pace: "6:24",
  });
  assert.equal(result.evidence?.distance_km?.[0].method, "geometry");
  assert.ok(result.evidence?.duration_sec?.[0].bbox);
  assert.ok((result.confidence.average_pace || 0) > 0.65);
});

test("Garmin Statistics geometry links labels at left to values at right, not another row", () => {
  const result = parseWorkoutScreenshot("", [
    word("Avg", 10, 20, 35),
    word("HR", 50, 20, 35),
    word("145", 280, 20, 40),
    word("bpm", 325, 20, 35),
    word("Max", 10, 60, 35),
    word("HR", 50, 60, 35),
    word("178", 280, 60, 40),
    word("bpm", 325, 60, 35),
    word("Calories", 10, 100, 90),
    word("450", 280, 100, 40),
    word("kcal", 325, 100, 40),
  ]);
  assert.deepEqual(result.values, { avg_hr: 145, max_hr: 178, calories: 450 });
});

test("Separated cards do not donate a distance unit or pace value to another column", () => {
  const result = parseWorkoutScreenshot("", [
    word("5.12", 10, 30, 70, 28),
    word("6:20", 220, 30, 70, 28),
    word("/km", 295, 30, 30),
    word("Distance", 10, 90, 80),
    word("Avg", 220, 90, 35),
    word("Pace", 260, 90, 45),
  ]);
  assert.equal(result.values.distance_km, undefined);
  assert.equal(result.values.average_pace, "6:20");
  assert.ok(result.warnings.some((w) => w.includes("дистанции")));
});

test("Low OCR confidence is heuristic and warned; invalid word boxes cannot produce a field", () => {
  const poorWords = [
    word("Distance", 10, 80, 90, 20, 35),
    word("5.12", 10, 30, 65, 28, 35),
    word("km", 78, 34, 25, 20, 35),
  ];
  const low = parseWorkoutScreenshot("", poorWords);
  assert.equal(low.values.distance_km, 5.12);
  assert.ok((low.confidence.distance_km || 0) < 0.65);
  assert.ok(low.warnings.some((w) => w.includes("неуверенно")));
  const fullText = parseWorkoutScreenshot("Distance: 5.12 km", poorWords);
  assert.equal(fullText.values.distance_km, 5.12);
  assert.equal(fullText.confidence.distance_km, low.confidence.distance_km);
  assert.ok(fullText.warnings.some((w) => w.includes("неуверенно")));
  const invalid = word("Distance", 10, 80);
  invalid.bbox.x1 = Number.NaN;
  assert.deepEqual(
    parseWorkoutScreenshot("", [invalid, word("5.12km", 10, 30)]).values,
    {},
  );
});

test("Wide Garmin Statistics rows share a left edge even when labels have different widths", () => {
  const rows = [
    ["Расстояние", "5,23", "км"],
    ["Общее время", "31:24", ""],
    ["Средний темп", "6:00", "/км"],
    ["Средний пульс", "142", "уд/мин"],
    ["Максимальный пульс", "169", "уд/мин"],
    ["Средний каденс", "174", "шаг/мин"],
    ["Калории", "325", "ккал"],
  ];
  const words = rows.flatMap(([label, value, unit], row) => {
    const y = 40 + row * 80;
    return [
      word(label, 64, y, label.length * 24, 44),
      word(value, 790, y, value.length * 24, 44),
      ...(unit ? [word(unit, 800 + value.length * 24, y + 6, 130, 32)] : []),
    ];
  });
  const proposal = parseWorkoutScreenshot("", words);
  assert.deepEqual(proposal.values, {
    distance_km: 5.23,
    duration_sec: 1884,
    average_pace: "6:00",
    avg_hr: 142,
    max_hr: 169,
    cadence: 174,
    calories: 325,
  });
  assert.ok(
    Object.values(proposal.evidence || {}).every(
      (evidence) => evidence?.[0].method === "geometry",
    ),
  );
});

test("Equally close disagreeing card values are omitted; a unit immediately below its number is read", () => {
  const conflict = parseWorkoutScreenshot("", [
    word("Distance", 20, 80, 90),
    word("5.12km", 20, 40, 90),
    word("5.20km", 20, 120, 90),
  ]);
  assert.equal(conflict.values.distance_km, undefined);
  assert.ok(conflict.warnings.some((w) => w.includes("противоречащие")));
  const result = parseWorkoutScreenshot("", [
    word("6:20", 20, 30, 80, 30),
    word("/km", 35, 62, 40, 16),
    word("Avg", 10, 94, 40),
    word("Pace", 55, 94, 50),
  ]);
  assert.equal(result.values.average_pace, "6:20");
});
