export const workoutTypes = [
  "recovery",
  "easy",
  "long_run",
  "tempo",
  "intervals",
  "race",
  "test",
  "other",
] as const;
export type WorkoutType = (typeof workoutTypes)[number];
export const statuses = [
  "planned",
  "completed",
  "partially_completed",
  "skipped",
  "rescheduled",
] as const;
export type WorkoutStatus = (typeof statuses)[number];
export interface IntervalInput {
  repetitions?: number;
  distance_m?: number;
  duration_min?: number;
  target_pace?: string;
  recovery_min?: number;
  recovery_distance_m?: number;
  description?: string;
}
export interface WorkoutInput {
  date: string;
  type: WorkoutType;
  title: string;
  description?: string;
  goal?: string;
  distance_km?: number;
  duration_min?: number;
  target_pace?: string;
  target_hr_min?: number;
  target_hr_max?: number;
  heart_rate_zone?: number;
  repetitions?: number;
  intervals?: IntervalInput;
  recovery_min?: number;
  recovery_distance_m?: number;
  warmup_min?: number;
  warmup?: string;
  cooldown_min?: number;
  cooldown?: string;
  notes?: string;
  status?: WorkoutStatus;
}
export interface ResultInterval {
  index: number;
  kind?: "warmup" | "work" | "recovery" | "cooldown" | "lap";
  distance_m?: number;
  duration_sec?: number;
  average_pace?: string;
  avg_hr?: number;
  max_hr?: number;
  /** Elapsed offsets include pauses; duration_sec remains the active timer time. */
  start_offset_sec?: number;
  end_offset_sec?: number;
  elapsed_sec?: number;
  /** Running cadence is normalized to steps per minute. */
  avg_cadence?: number;
  max_cadence?: number;
  avg_power_w?: number;
  max_power_w?: number;
  ascent_m?: number;
  descent_m?: number;
  avg_altitude_m?: number;
  min_altitude_m?: number;
  max_altitude_m?: number;
}
export interface GarminSample {
  elapsed_sec: number;
  distance_m?: number;
  heart_rate?: number;
  speed_mps?: number;
  cadence?: number;
  power_w?: number;
  altitude_m?: number;
}
/** Recorded measurements only; no GPS positions or source archive are retained. */
export interface GarminActivityDetails {
  version: 1;
  intervals: ResultInterval[];
  samples: GarminSample[];
  recorded_samples: number;
}
export interface ResultInput {
  distance_km?: number;
  duration_sec?: number;
  average_pace?: string;
  avg_hr?: number;
  max_hr?: number;
  cadence?: number;
  calories?: number;
  rpe?: number;
  comment?: string;
  fully_completed: boolean;
  notes?: string;
  source?: "manual" | "garmin" | "file";
  /** Read-only provenance and recorded splits supplied by the Garmin connector. */
  garmin_activity_id?: string;
  garmin_started_at?: string;
  intervals?: ResultInterval[];
}
export interface WorkoutResult extends ResultInput {
  id: string;
  updated_at: string;
}
export interface Attachment {
  id: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}
export interface WorkoutHistory {
  id: string;
  kind: string;
  from_date: string | null;
  to_date: string | null;
  reason: string | null;
  created_at: string;
}
export interface Workout extends WorkoutInput {
  id: string;
  user_id: string;
  plan_id: string | null;
  /** Server-owned provenance: this workout was recorded without a planned workout. */
  readonly is_unplanned?: boolean;
  status: WorkoutStatus;
  created_at: string;
  updated_at: string;
  result: WorkoutResult | null;
  attachments: Attachment[];
  history: WorkoutHistory[];
}
export interface User {
  id: string;
  username: string;
}
export interface TrainingPlanInput {
  plan_name: string;
  athlete?: string;
  workouts: WorkoutInput[];
}
export interface ImportPreview {
  plan: TrainingPlanInput;
  count: number;
  start: string;
  end: string;
  warnings: string[];
}
export interface ExportData {
  schema_version: "1.0";
  exported_at: string;
  athlete: string;
  period: { from: string | null; to: string | null };
  plans: { id: string; plan_name: string }[];
  workouts: {
    id: string;
    plan_id: string | null;
    is_unplanned?: boolean;
    status: WorkoutStatus;
    planned: WorkoutInput;
    actual: WorkoutResult | null;
    garmin_details?: GarminActivityDetails;
    attachments: Attachment[];
    history: WorkoutHistory[];
  }[];
}
export interface WeeklyStats {
  week: string;
  planned_km: number;
  actual_km: number;
  workouts: number;
  average_pace_sec: number | null;
  average_hr: number | null;
}
export interface Stats {
  total: number;
  planned_total: number;
  planned_completed: number;
  unplanned: number;
  completed: number;
  partial: number;
  skipped: number;
  planned: number;
  distance_km: number;
  duration_sec: number;
  average_pace_sec: number | null;
  average_hr: number | null;
  average_rpe: number | null;
  completion_percent: number;
  planned_distance_km: number;
  weeks: WeeklyStats[];
}
