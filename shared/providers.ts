import type {
  ResultInput,
  Workout,
  ExportData,
  WorkoutInput,
} from "./model.js";
/** Generic providers fetch candidates. The opt-in Personal Garmin service separately
 * applies unambiguous matches; screenshot and file proposals still need confirmation. */
export interface ActivityCandidate {
  provider_id: string;
  activity_id: string;
  started_at: string;
  sport: "running" | "other";
  result: ResultInput;
}
export interface ActivityProvider {
  readonly id: string;
  fetchActivities(from: string, to: string): Promise<ActivityCandidate[]>;
}
export class ManualActivityProvider implements ActivityProvider {
  readonly id = "manual";
  async fetchActivities(): Promise<ActivityCandidate[]> {
    return [];
  }
}
/** Implement with an approved Garmin API connector; keep OAuth tokens on the server. No unofficial endpoint is assumed. */
export interface GarminActivityProvider extends ActivityProvider {
  readonly id: "garmin";
  connect(): Promise<{ authorization_url: string }>;
}
/** Phase 2: parse GPX/TCX/FIT into candidates; uploading an attachment does not parse it in the MVP. */
export interface ImportFileActivityProvider extends ActivityProvider {
  parseFile(file: Uint8Array, filename: string): Promise<ActivityCandidate[]>;
}
export type ScreenshotMetric =
  | "distance_km"
  | "duration_sec"
  | "average_pace"
  | "avg_hr"
  | "max_hr"
  | "cadence"
  | "calories";
export interface ScreenshotEvidence {
  label: string;
  text: string;
  method: "inline" | "adjacent" | "geometry";
  bbox?: { x0: number; y0: number; x1: number; y1: number };
}
export interface ScreenshotProposal {
  values: Partial<Pick<ResultInput, ScreenshotMetric>>;
  /** A parsing/OCR heuristic from 0 to 1, not a calibrated probability. */
  confidence: Partial<Record<ScreenshotMetric, number>>;
  evidence?: Partial<Record<ScreenshotMetric, ScreenshotEvidence[]>>;
  warnings: string[];
}
export interface ScreenshotRecognizer {
  recognize(image: Uint8Array, mimeType: string): Promise<ScreenshotProposal>;
}
export interface SuggestedChange {
  workout_id: string;
  before: WorkoutInput;
  after: WorkoutInput;
  reason: string;
}
export interface CoachProposal {
  summary: string;
  changes: SuggestedChange[];
}
export interface CoachProvider {
  propose(data: ExportData): Promise<CoachProposal>;
}
/** Conservative matching proposal only; the caller must obtain user confirmation before writing. */
export function suggestWorkout(
  activity: ActivityCandidate,
  workouts: Workout[],
): Workout | null {
  const date = activity.started_at.slice(0, 10);
  const sameDay = workouts.filter(
    (w) => w.date === date && !w.result && w.status !== "skipped",
  );
  if (sameDay.length !== 1) return null;
  const w = sameDay[0],
    km = activity.result.distance_km;
  return w.distance_km &&
    km &&
    Math.abs(w.distance_km - km) / w.distance_km > 0.3
    ? null
    : w;
}
