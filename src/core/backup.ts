import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { S3Bucket } from "../integrations/s3.ts";
import type { Made, RowCounts } from "../cli/backup.ts";
import { databasePath } from "./db.ts";
import { isPractice } from "./practice.ts";

/**
 * The runner's own database, copied somewhere that is not this server.
 *
 * Everything automator remembers is one SQLite file on one disk. Workflows,
 * tables and views are in git; the rows, the stored credentials and
 * `ctx.state` are nowhere else.
 *
 * What goes in the file, how it is encrypted and how it comes back are in
 * `src/cli/backup.ts`, run here as a child process. This is the trip to the
 * bucket — and back: a copy only counts once it has been downloaded again and
 * opened.
 */

const CLI = join(import.meta.dir, "../cli/backup.ts");

/** `<prefix>/2026-12-25T201500Z.db.enc` — sorts by age, and is all `prune` will touch. */
const NAME = /^\d{4}-\d{2}-\d{2}T\d{6}Z\.db\.enc$/;

export interface BackupResult {
  key: string;
  bytes: number;
  /** Rows in every table of the copy, as read back from the bucket. */
  rows: RowCounts;
  /** False only in a practice run, where nothing was uploaded to read back. */
  readBack: boolean;
}

export async function backupDatabase(opts: {
  to: S3Bucket;
  /** Folder in the bucket. One per server, so two never prune each other's. */
  prefix: string;
  signal: AbortSignal;
}): Promise<BackupResult> {
  const { to, signal } = opts;
  const dir = await mkdtemp(join(tmpdir(), "automator-backup-"));
  try {
    const file = join(dir, "backup.db.enc");
    const made = await cli<Made>(["make", databasePath, file], signal);

    const key = `${folder(opts.prefix)}${stamp(new Date())}.db.enc`;
    await to.put(key, Bun.file(file));

    const readBack = !isPractice();
    const copy = readBack ? join(dir, "downloaded.db.enc") : file;
    if (readBack) await to.download(key, copy);

    const { rows } = await cli<{ rows: RowCounts }>(["check", copy], signal);
    const wrong = Object.keys({ ...made.rows, ...rows }).filter((t) => made.rows[t] !== rows[t]);
    if (wrong.length > 0) {
      throw new Error(`The backup ${key} came back different from what was sent: ${wrong.join(", ")}`);
    }
    return { key, bytes: made.bytes, rows, readBack };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Deletes all but the newest `keep` backups, and nothing it does not recognise
 * as one. By count and not by age, so a month of failing backups cannot empty
 * the bucket of the good ones that came before it.
 */
export async function pruneBackups(opts: {
  to: S3Bucket;
  prefix: string;
  keep: number;
}): Promise<{ kept: number; deleted: string[] }> {
  if (!Number.isInteger(opts.keep) || opts.keep < 1) {
    throw new Error(`pruneBackups: keep must be a whole number of at least 1, not ${opts.keep}`);
  }
  const prefix = folder(opts.prefix);
  const backups = (await opts.to.list(prefix))
    .map((o) => o.key)
    .filter((key) => NAME.test(key.slice(prefix.length)))
    .sort()
    .reverse();
  const deleted = backups.slice(opts.keep);
  for (const key of deleted) await opts.to.delete(key);
  return { kept: backups.length - deleted.length, deleted };
}

const folder = (prefix: string) => `${prefix.replace(/^\/+|\/+$/g, "")}/`;

const stamp = (at: Date) => `${at.toISOString().slice(0, 19).replaceAll(":", "")}Z`;

async function cli<T>(args: string[], signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const proc = Bun.spawn([process.execPath, CLI, ...args], {
    // Only what it needs: by now this process's environment also holds every
    // stored credential.
    env: Object.fromEntries(
      ["PATH", "TMPDIR", "SECRETS_ENCRYPTION_KEY", "OAUTH_ENCRYPTION_KEY"].flatMap((name) => {
        const value = process.env[name];
        return value ? [[name, value]] : [];
      }),
    ),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const kill = () => proc.kill();
  signal.addEventListener("abort", kill, { once: true });
  try {
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    signal.throwIfAborted();
    if (code !== 0) throw new Error(err.trim() || `backup ${args[0]} exited with code ${code}`);
    return JSON.parse(out) as T;
  } finally {
    signal.removeEventListener("abort", kill);
  }
}
