import { statuses, workoutTypes } from "./model.js";
const text = { type: "string", maxLength: 5000 };
const number = (maximum: number, minimum = 0) => ({
  type: "number",
  minimum,
  maximum,
});
const integer = (maximum: number, minimum = 0) => ({
  type: "integer",
  minimum,
  maximum,
});
const date = {
  type: "string",
  format: "date",
  pattern: "^\\d{4}-\\d{2}-\\d{2}$",
};
const pace = {
  type: "string",
  pattern: "^\\d{1,3}:[0-5]\\d(?:\\s?[-–]\\s?\\d{1,3}:[0-5]\\d)?$",
  maxLength: 24,
};
const id = { type: "string", minLength: 1 };
const timestamp = { type: "string", format: "date-time" };
export const workoutSchema = {
  type: "object",
  additionalProperties: false,
  required: ["date", "type", "title"],
  properties: {
    date,
    type: { type: "string", enum: workoutTypes },
    title: { type: "string", minLength: 1, maxLength: 160 },
    description: text,
    goal: text,
    distance_km: number(1000),
    duration_min: number(10080),
    target_pace: pace,
    target_hr_min: integer(250, 20),
    target_hr_max: integer(250, 20),
    heart_rate_zone: integer(5, 1),
    repetitions: integer(100, 1),
    recovery_min: number(1440),
    recovery_distance_m: number(100000),
    warmup_min: number(1440),
    warmup: text,
    cooldown_min: number(1440),
    cooldown: text,
    notes: text,
    status: { type: "string", enum: statuses },
    intervals: {
      type: "object",
      additionalProperties: false,
      properties: {
        repetitions: integer(100, 1),
        distance_m: number(100000),
        duration_min: number(1440),
        target_pace: pace,
        recovery_min: number(1440),
        recovery_distance_m: number(100000),
        description: text,
      },
    },
  },
};
export const resultSchema = {
  type: "object",
  additionalProperties: false,
  required: ["fully_completed"],
  properties: {
    distance_km: number(1000),
    duration_sec: integer(604800),
    average_pace: {
      type: "string",
      pattern: "^\\d{1,3}:[0-5]\\d$",
      maxLength: 6,
    },
    avg_hr: integer(250, 20),
    max_hr: integer(250, 20),
    cadence: integer(300, 1),
    calories: integer(100000),
    rpe: integer(10, 1),
    comment: text,
    fully_completed: { type: "boolean" },
    notes: text,
    source: { type: "string", enum: ["manual", "garmin", "file"] },
    garmin_activity_id: { type: "string", pattern: "^[0-9]{1,30}$" },
    garmin_started_at: { type: "string", minLength: 10, maxLength: 40 },
    intervals: {
      type: "array",
      maxItems: 500,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["index"],
        properties: {
          index: integer(500, 1),
          kind: {
            type: "string",
            enum: ["warmup", "work", "recovery", "cooldown", "lap"],
          },
          distance_m: number(1000000),
          duration_sec: number(604800),
          average_pace: {
            type: "string",
            pattern: "^\\d{1,3}:[0-5]\\d$",
            maxLength: 6,
          },
          avg_hr: integer(250, 20),
          max_hr: integer(250, 20),
          start_offset_sec: number(604800),
          end_offset_sec: number(604800),
          elapsed_sec: number(604800),
          avg_cadence: number(400),
          max_cadence: number(400),
          avg_power_w: number(5000),
          max_power_w: number(5000),
          ascent_m: number(100000),
          descent_m: number(100000),
          avg_altitude_m: number(15000, -1000),
          min_altitude_m: number(15000, -1000),
          max_altitude_m: number(15000, -1000),
        },
      },
    },
  },
};
export const garminDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["version", "intervals", "samples", "recorded_samples"],
  properties: {
    version: { const: 1 },
    intervals: resultSchema.properties.intervals,
    recorded_samples: integer(100000),
    samples: {
      type: "array",
      maxItems: 5000,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["elapsed_sec"],
        properties: {
          elapsed_sec: number(604800),
          distance_m: number(1000000),
          heart_rate: integer(250, 20),
          speed_mps: number(100),
          cadence: number(400),
          power_w: number(5000),
          altitude_m: number(15000, -1000),
        },
      },
    },
  },
};
export const planSchema = {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: "https://running-tracker.local/schemas/training-plan.schema.json",
  title: "Running Training Tracker — training plan",
  type: "object",
  additionalProperties: false,
  required: ["plan_name", "workouts"],
  properties: {
    plan_name: { type: "string", minLength: 1, maxLength: 160 },
    athlete: { type: "string", maxLength: 80 },
    workouts: {
      type: "array",
      minItems: 1,
      maxItems: 1000,
      items: workoutSchema,
    },
  },
};
export const exportSchema = {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: "https://running-tracker.local/schemas/training-export.schema.json",
  title: "Running Training Tracker — plan and actual results",
  type: "object",
  additionalProperties: false,
  required: [
    "schema_version",
    "exported_at",
    "athlete",
    "period",
    "plans",
    "workouts",
  ],
  properties: {
    schema_version: { const: "1.0" },
    exported_at: timestamp,
    athlete: { type: "string" },
    period: {
      type: "object",
      additionalProperties: false,
      required: ["from", "to"],
      properties: {
        from: { anyOf: [date, { type: "null" }] },
        to: { anyOf: [date, { type: "null" }] },
      },
    },
    plans: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "plan_name"],
        properties: { id, plan_name: { type: "string" } },
      },
    },
    workouts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "id",
          "plan_id",
          "status",
          "planned",
          "actual",
          "attachments",
          "history",
        ],
        properties: {
          id,
          plan_id: { type: ["string", "null"] },
          is_unplanned: { type: "boolean" },
          status: { type: "string", enum: statuses },
          planned: workoutSchema,
          actual: {
            anyOf: [
              {
                ...resultSchema,
                required: ["fully_completed", "id", "updated_at"],
                properties: {
                  ...resultSchema.properties,
                  id,
                  updated_at: timestamp,
                },
              },
              { type: "null" },
            ],
          },
          garmin_details: garminDetailsSchema,
          attachments: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: [
                "id",
                "original_name",
                "mime_type",
                "size_bytes",
                "created_at",
              ],
              properties: {
                id,
                original_name: { type: "string" },
                mime_type: { type: "string" },
                size_bytes: integer(10485760),
                created_at: timestamp,
              },
            },
          },
          history: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: [
                "id",
                "kind",
                "from_date",
                "to_date",
                "reason",
                "created_at",
              ],
              properties: {
                id,
                kind: { type: "string" },
                from_date: { anyOf: [date, { type: "null" }] },
                to_date: { anyOf: [date, { type: "null" }] },
                reason: { type: ["string", "null"] },
                created_at: timestamp,
              },
            },
          },
        },
      },
    },
  },
};
