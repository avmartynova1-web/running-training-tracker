import { backup, DatabaseSync } from "node:sqlite";
import {
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

// Stop all writers before using this script. SQLite backup is transactional,
// but a database snapshot and the uploads directory need the same quiet period.
const args = process.argv.slice(2);
if (!args.includes("--maintenance")) {
  console.error(
    "Stop the application, then run: node scripts/backup.mjs --maintenance [backup-directory]",
  );
  process.exit(1);
}
const outputArgument = args.find((arg) => !arg.startsWith("--"));
const dataDirectory = await realpath(resolve(process.env.DATA_DIR || "./data"));
const outputRoot = resolve(outputArgument || "./backups");
const belongsToData = (candidate) => {
  const path = relative(dataDirectory, candidate);
  return (
    !path ||
    (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path))
  );
};
// Resolve the nearest existing ancestor before creating anything. This handles
// symlinks and Windows short/long names even when the output does not exist yet.
async function canonicalFuturePath(path) {
  const suffix = [];
  let ancestor = path;
  while (true) {
    try {
      return join(await realpath(ancestor), ...suffix);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const parent = dirname(ancestor);
      if (parent === ancestor) throw error;
      suffix.unshift(basename(ancestor));
      ancestor = parent;
    }
  }
}
if (belongsToData(await canonicalFuturePath(outputRoot)))
  throw new Error("Backup directory must be outside DATA_DIR.");
await mkdir(outputRoot, { recursive: true });
const backupRoot = await realpath(outputRoot);
if (belongsToData(backupRoot)) {
  throw new Error("Backup directory must be outside DATA_DIR.");
}
const name = `running-tracker-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
const stagingDirectory = join(backupRoot, `${name}.partial`);
const finalDirectory = join(backupRoot, name);
await mkdir(stagingDirectory);

const databaseName = "database.sqlite";
const sourceDatabase = join(dataDirectory, databaseName);
const targetDatabase = join(stagingDirectory, databaseName);
let database;
try {
  database = new DatabaseSync(sourceDatabase, {
    readOnly: true,
    timeout: 5000,
  });
  await backup(database, targetDatabase);
} finally {
  database?.close();
}

const snapshot = new DatabaseSync(targetDatabase, { timeout: 5000 });
try {
  // A restored snapshot must stand alone; do not retain empty WAL/SHM sidecars
  // inherited from the source database's journal mode.
  snapshot.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE");
  const checks = snapshot.prepare("PRAGMA integrity_check").all();
  if (checks.length !== 1 || Object.values(checks[0])[0] !== "ok") {
    throw new Error(
      "SQLite integrity check failed. Partial backup retained for inspection.",
    );
  }
} finally {
  snapshot.close();
}

try {
  await cp(join(dataDirectory, "uploads"), join(stagingDirectory, "uploads"), {
    recursive: true,
    dereference: false,
  });
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  await mkdir(join(stagingDirectory, "uploads"));
}

const files = [];
// Garmin keys in SQLite are encrypted with an installation-specific key. Preserve
// its file with the same private backup, otherwise a restored connector cannot open it.
const garminKeyPath = join(dataDirectory, "garmin-encryption.key");
try {
  const keyInfo = await lstat(garminKeyPath);
  if (!keyInfo.isFile() || keyInfo.isSymbolicLink() || keyInfo.size !== 32)
    throw new Error(
      "Invalid Garmin encryption key file. Partial backup retained.",
    );
  await writeFile(
    join(stagingDirectory, "garmin-encryption.key"),
    await readFile(garminKeyPath),
    { mode: 0o600, flag: "wx" },
  );
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
async function inspect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink())
      throw new Error(
        `Symbolic links are not supported in backups: ${basename(path)}`,
      );
    if (entry.isDirectory()) {
      await inspect(path);
    } else if (entry.isFile()) {
      const information = await lstat(path);
      files.push({
        path: relative(stagingDirectory, path).split(sep).join("/"),
        bytes: information.size,
        sha256: createHash("sha256")
          .update(await readFile(path))
          .digest("hex"),
      });
    }
  }
}
await inspect(stagingDirectory);
await writeFile(
  join(stagingDirectory, "backup-manifest.json"),
  `${JSON.stringify(
    {
      backup_version: 1,
      created_at: new Date().toISOString(),
      database: databaseName,
      sqlite_integrity: "ok",
      requires_stopped_writers: true,
      files,
    },
    null,
    2,
  )}\n`,
);
await rename(stagingDirectory, finalDirectory);
console.log(`Backup created: ${finalDirectory}`);
console.log(
  "Copy this directory to another machine or storage account; a copy on the same VPS is not disaster recovery.",
);
