import type { ResultInput } from "./model.js";
export type { GarminActivityDetails, GarminSample } from "./model.js";

export interface GarminActivity {
  /** Garmin activityId, unique within the connected user's account. */
  id: string;
  name: string;
  started_at: string;
  /** The activity's Garmin local calendar date, not the server's timezone. */
  local_date: string;
  sport: "running" | "other";
  result: ResultInput;
  matched_workout_id: string | null;
  match_reason: string | null;
}

export interface GarminWellnessDay {
  date: string;
  steps: number | null;
  sleep_seconds: number | null;
  sleep_score: number | null;
}

export interface GarminConnectionStatus {
  connected: boolean;
  syncing: boolean;
  state:
    | "disconnected"
    | "connected"
    | "syncing"
    | "error"
    | "reauth_required"
    | "rate_limited";
  last_attempt_at: string | null;
  last_sync_at: string | null;
  next_sync_at: string | null;
  error: string | null;
  imported: number;
  matched: number;
  pending_count: number;
}

export interface GarminOverview {
  connection: GarminConnectionStatus;
  activities: GarminActivity[];
  wellness: GarminWellnessDay[];
}
