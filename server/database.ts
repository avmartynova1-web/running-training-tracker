import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type {
  Attachment,
  Workout,
  WorkoutHistory,
  WorkoutInput,
  WorkoutResult,
} from "../shared/model.js";
import { migrate } from "./migrations.js";

interface WorkoutRow {
  id: string;
  user_id: string;
  plan_id: string | null;
  is_unplanned: number;
  date: string;
  status: Workout["status"];
  planned_json: string;
  created_at: string;
  updated_at: string;
}
interface ResultRow {
  id: string;
  result_json: string;
  updated_at: string;
}

export class Store {
  readonly db: DatabaseSync;
  readonly uploadsDir: string;
  private closed = false;

  constructor(dataDir: string) {
    const dir = resolve(dataDir);
    mkdirSync(dir, { recursive: true });
    this.uploadsDir = resolve(dir, "uploads");
    mkdirSync(this.uploadsDir, { recursive: true });
    this.db = new DatabaseSync(resolve(dir, "database.sqlite"));
    this.db.exec(
      "PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL",
    );
    migrate(this.db);
    this.db
      .prepare("DELETE FROM sessions WHERE expires_at <= ?")
      .run(new Date().toISOString());
  }

  close(): void {
    if (this.closed) return;
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    this.db.close();
    this.closed = true;
  }

  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  workout(userId: string, id: string): Workout | null {
    const row = this.db
      .prepare(
        "SELECT * FROM workouts WHERE id = ? AND user_id = ? AND deleted_at IS NULL",
      )
      .get(id, userId) as unknown as WorkoutRow | undefined;
    return row ? this.hydrate(row) : null;
  }

  workouts(userId: string, from?: string, to?: string): Workout[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM workouts WHERE user_id = ? AND deleted_at IS NULL AND (? IS NULL OR date >= ?) AND (? IS NULL OR date <= ?) ORDER BY date, created_at, id",
      )
      .all(
        userId,
        from ?? null,
        from ?? null,
        to ?? null,
        to ?? null,
      ) as unknown as WorkoutRow[];
    return rows.map((row) => this.hydrate(row));
  }

  createWorkout(
    userId: string,
    input: WorkoutInput,
    planId: string | null = null,
    isUnplanned = false,
  ): string {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO workouts(id,user_id,plan_id,is_unplanned,date,status,planned_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      )
      .run(
        id,
        userId,
        planId,
        isUnplanned ? 1 : 0,
        input.date,
        input.status ?? "planned",
        JSON.stringify(input),
        now,
        now,
      );
    return id;
  }

  updateWorkout(
    userId: string,
    id: string,
    input: WorkoutInput,
    status: Workout["status"],
  ): void {
    this.db
      .prepare(
        "UPDATE workouts SET date=?,status=?,planned_json=?,updated_at=? WHERE id=? AND user_id=? AND deleted_at IS NULL",
      )
      .run(
        input.date,
        status,
        JSON.stringify(input),
        new Date().toISOString(),
        id,
        userId,
      );
  }

  history(
    workoutId: string,
    kind: string,
    from: string | null = null,
    to: string | null = null,
    reason: string | null = null,
  ): void {
    this.db
      .prepare(
        "INSERT INTO workout_history(id,workout_id,kind,from_date,to_date,reason,created_at) VALUES (?,?,?,?,?,?,?)",
      )
      .run(
        randomUUID(),
        workoutId,
        kind,
        from,
        to,
        reason,
        new Date().toISOString(),
      );
  }

  private hydrate(row: WorkoutRow): Workout {
    const planned = JSON.parse(row.planned_json) as WorkoutInput;
    const resultRow = this.db
      .prepare(
        "SELECT id,result_json,updated_at FROM workout_results WHERE workout_id=?",
      )
      .get(row.id) as unknown as ResultRow | undefined;
    const result: WorkoutResult | null = resultRow
      ? {
          ...JSON.parse(resultRow.result_json),
          id: resultRow.id,
          updated_at: resultRow.updated_at,
        }
      : null;
    const attachments = this.db
      .prepare(
        "SELECT id,original_name,mime_type,size_bytes,created_at FROM attachments WHERE workout_id=? ORDER BY created_at,id",
      )
      .all(row.id) as unknown as Attachment[];
    const history = this.db
      .prepare(
        "SELECT id,kind,from_date,to_date,reason,created_at FROM workout_history WHERE workout_id=? ORDER BY created_at,rowid",
      )
      .all(row.id) as unknown as WorkoutHistory[];
    return {
      ...planned,
      id: row.id,
      user_id: row.user_id,
      plan_id: row.plan_id,
      is_unplanned: row.is_unplanned === 1,
      date: row.date,
      status: row.status,
      created_at: row.created_at,
      updated_at: row.updated_at,
      result,
      attachments,
      history,
    };
  }
}
