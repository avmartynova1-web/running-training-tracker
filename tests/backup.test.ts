import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
test("Backup creates restorable database plus attachment checksums; rejects writing backup inside data", (t) => {
  const root = mkdtempSync(join(tmpdir(), "running-tracker-backup-")),
    data = join(root, "data"),
    out = join(root, "backups");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(data, "uploads"), { recursive: true });
  const db = new DatabaseSync(join(data, "database.sqlite"));
  db.exec(
    "PRAGMA journal_mode=WAL;CREATE TABLE proof(value TEXT);INSERT INTO proof VALUES ('persisted')",
  );
  db.close();
  const bytes = Buffer.from([0, 255, 32, 8, 16]);
  writeFileSync(join(data, "uploads", "proof.bin"), bytes);
  const garminKey = Buffer.alloc(32, 7);
  writeFileSync(join(data, "garmin-encryption.key"), garminKey);
  const run = (args: string[]) =>
    spawnSync(process.execPath, ["scripts/backup.mjs", ...args], {
      env: { ...process.env, DATA_DIR: data },
      encoding: "utf8",
    });
  assert.equal(run([out]).status, 1);
  assert.notEqual(run(["--maintenance", join(data, "nested")]).status, 0);
  const result = run(["--maintenance", out]);
  assert.equal(result.status, 0, result.stderr);
  const folder = join(out, readdirSync(out)[0]),
    restored = new DatabaseSync(join(folder, "database.sqlite"), {
      readOnly: true,
    });
  try {
    assert.equal(
      restored.prepare("SELECT value FROM proof").get()!.value,
      "persisted",
    );
  } finally {
    restored.close();
  }
  const manifest = JSON.parse(
    readFileSync(join(folder, "backup-manifest.json"), "utf8"),
  );
  assert.equal(manifest.sqlite_integrity, "ok");
  const file = manifest.files.find(
    (f: { path: string }) => f.path === "uploads/proof.bin",
  );
  assert.equal(file.sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.deepEqual(readFileSync(join(folder, "uploads", "proof.bin")), bytes);
  assert.deepEqual(
    readFileSync(join(folder, "garmin-encryption.key")),
    garminKey,
  );
  assert.ok(
    manifest.files.some(
      (f: { path: string }) => f.path === "garmin-encryption.key",
    ),
  );
});
