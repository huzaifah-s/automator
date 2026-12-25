/**
 * Turning the database into one encrypted file, and back.
 *
 *   bun run backup -- make    <automator.db> <out.db.enc>
 *   bun run backup -- check   <file.db.enc>
 *   bun run backup -- restore <file.db.enc> <out.db>
 *
 * The nightly backup (`src/core/backup.ts`) runs `make` and `check` from here
 * as a child process. Copying, compressing and checking a SQLite file are all
 * synchronous, and the runner is one process: done in place, the webhooks and
 * the healthcheck would wait for them. It also means `restore` — the one
 * nobody runs until the day it matters — is the same code `check` has proved
 * every night, not a second path that has never been tried.
 *
 * **It imports nothing that opens the database.** A restore happens on a
 * machine where there may not be one, and `src/core/db.ts` creates it.
 *
 * The file is
 *
 *   magic(8) ‖ salt(16) ‖ key check(8) ‖ iv(12) ‖ AES-256-GCM(gzip(db)) ‖ tag(16)
 *
 * The key is derived from SECRETS_ENCRYPTION_KEY (or OAUTH_ENCRYPTION_KEY, the
 * same fallback the secret store takes) rather than being a new one: a restored
 * database is useless without that key anyway, so a second would only be a
 * second thing to lose. The key check exists to tell "wrong key" from "damaged
 * file", because those send you to two different places.
 */
import { Database } from "bun:sqlite";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdtemp, open, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { decodeKey, keyProblem } from "../core/crypto.ts";

const KEY_ENVS = ["SECRETS_ENCRYPTION_KEY", "OAUTH_ENCRYPTION_KEY"] as const;

const MAGIC = Buffer.from("ATMRBK01", "latin1");
const SALT = 16;
const CHECK = 8;
const IV = 12;
const TAG = 16;
const HEADER = MAGIC.length + SALT + CHECK + IV;

/**
 * Emptied in the copy, each for its own reason:
 *
 * - `chat_messages` is forgotten after a set number of days, and that promise
 *   is worth nothing if a month of backups still has them.
 * - `inbox` is deliveries waiting to run. Restoring them would run again what
 *   the old server had already finished after the copy was made.
 * - `logs`, `steps` and `calls` are run history: most of the file, gone in two
 *   weeks anyway, and full of request bodies. `runs` stays — it is small, and
 *   it is what says when each workflow last ran.
 */
export const LEFT_OUT = ["chat_messages", "inbox", "logs", "steps", "calls"] as const;

/** Rows per table, which is what a copy is compared on. */
export type RowCounts = Record<string, number>;

export interface Made {
  bytes: number;
  rows: RowCounts;
}

/* ------------------------------------------------------------------ make */

/** Copies the live database, empties what is left out, and encrypts the rest. */
export async function makeBackup(dbPath: string, outPath: string): Promise<Made> {
  const master = masterKey();
  if (!existsSync(dbPath)) throw new Error(`There is no database at ${dbPath}`);

  const dir = await mkdtemp(join(tmpdir(), "automator-snapshot-"));
  try {
    const copy = join(dir, "copy.db");

    // VACUUM INTO and not a file copy: in WAL mode the newest rows are in a
    // second file, and copying the two while the server writes can catch them
    // at different moments. This reads one consistent moment and blocks nobody.
    // Neither connection waits for the disk: the copy is thrown away below.
    const live = new Database(dbPath, { readonly: true });
    try {
      live.exec("PRAGMA synchronous = OFF");
      live.exec("PRAGMA busy_timeout = 10000");
      live.query("VACUUM INTO ?").run(copy);
    } finally {
      live.close();
    }

    const db = new Database(copy);
    let rows: RowCounts;
    try {
      db.exec("PRAGMA synchronous = OFF");
      const present = new Set(tableNames(db));
      for (const table of LEFT_OUT) if (present.has(table)) db.exec(`DELETE FROM "${table}"`);
      // A deleted row's bytes stay in the file until it is rewritten.
      db.exec("VACUUM");
      rows = countRows(db);
    } finally {
      db.close();
    }

    const salt = randomBytes(SALT);
    const iv = randomBytes(IV);
    const { key, check } = deriveKey(master, salt);
    const header = Buffer.concat([MAGIC, salt, check, iv]);
    const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(header);

    await pipeline(
      createReadStream(copy),
      createGzip(),
      cipher,
      async function* (source: AsyncIterable<Buffer>) {
        yield header;
        yield* source;
        // Only known once everything has been through, so it goes last.
        yield cipher.getAuthTag();
      },
      createWriteStream(outPath, { mode: 0o600 }),
    );

    return { bytes: (await stat(outPath)).size, rows };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/* --------------------------------------------------------------- restore */

/**
 * Decrypts a backup into `outPath` and proves SQLite can read it. The file
 * only gets that name once it has passed, so a half-written or tampered copy
 * is never left looking like a database.
 */
export async function restoreBackup(file: string, outPath: string): Promise<RowCounts> {
  const master = masterKey();
  // The -wal too: SQLite would replay an old one into the restored file.
  for (const path of [outPath, `${outPath}-wal`]) {
    if (existsSync(path)) throw new Error(`${path} already exists — restore to a new name, nothing was changed`);
  }

  const { size } = await stat(file);
  if (size <= HEADER + TAG) throw new Error(`${file} is too short to be a backup`);

  const handle = await open(file, "r");
  const header = Buffer.alloc(HEADER);
  const tag = Buffer.alloc(TAG);
  try {
    await handle.read(header, 0, HEADER, 0);
    await handle.read(tag, 0, TAG, size - TAG);
  } finally {
    await handle.close();
  }
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error(`${file} is not an automator backup`);
  }

  let at = MAGIC.length;
  const salt = header.subarray(at, (at += SALT));
  const wanted = header.subarray(at, (at += CHECK));
  const iv = header.subarray(at);
  const { key, check } = deriveKey(master, salt);
  if (!check.equals(wanted)) {
    throw new Error(`Wrong key: this backup was made with a different ${KEY_ENVS.join(" or ")}`);
  }

  const partial = join(dirname(outPath), `.${basename(outPath)}.partial`);
  await rm(partial, { force: true });
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv).setAAD(header).setAuthTag(tag);
    await pipeline(
      createReadStream(file, { start: HEADER, end: size - TAG - 1 }),
      decipher,
      createGunzip(),
      createWriteStream(partial, { mode: 0o600 }),
    ).catch((err) => {
      // The key has already been checked, so what is left is the file.
      throw new Error(`${file} is damaged — ${err instanceof Error ? err.message : err}`);
    });

    const db = new Database(partial, { readonly: true });
    let rows: RowCounts;
    try {
      const verdict = db.query("PRAGMA integrity_check").all() as { integrity_check: string }[];
      if (verdict.length !== 1 || verdict[0]!.integrity_check !== "ok") {
        throw new Error(`The database inside ${file} is damaged — ${verdict[0]?.integrity_check}`);
      }
      rows = countRows(db);
    } finally {
      db.close();
    }
    await rename(partial, outPath);
    return rows;
  } finally {
    await rm(partial, { force: true });
  }
}

/** A restore into a folder that is thrown away: the proof, without the file. */
export async function checkBackup(file: string): Promise<RowCounts> {
  const dir = await mkdtemp(join(tmpdir(), "automator-check-"));
  try {
    return await restoreBackup(file, join(dir, "restored.db"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/* --------------------------------------------------------------- helpers */

function masterKey(): Uint8Array {
  for (const name of KEY_ENVS) {
    const bytes = decodeKey(process.env[name] ?? "");
    if (bytes) return bytes;
  }
  throw new Error(keyProblem(KEY_ENVS));
}

/** One derivation gives both halves, so the check says nothing about the key. */
function deriveKey(master: Uint8Array, salt: Buffer): { key: Buffer; check: Buffer } {
  const out = Buffer.from(hkdfSync("sha256", master, salt, "automator database backup v1", 32 + CHECK));
  return { key: out.subarray(0, 32), check: out.subarray(32) };
}

function tableNames(db: Database): string[] {
  const rows = db
    .query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all() as { name: string }[];
  return rows.map((r) => r.name);
}

function countRows(db: Database): RowCounts {
  return Object.fromEntries(
    tableNames(db).map((name) => [
      name,
      (db.query(`SELECT count(*) AS n FROM "${name.replaceAll('"', '""')}"`).get() as { n: number }).n,
    ]),
  );
}

/* ------------------------------------------------------------------- CLI */

const USAGE = `Usage:
  bun run backup -- restore <file.db.enc> <out.db>   decrypt a backup into a new database file
  bun run backup -- check   <file.db.enc>            prove a backup can be restored
  bun run backup -- make    <automator.db> <out>     write an encrypted copy

SECRETS_ENCRYPTION_KEY must hold the key of the server the backup came from.`;

/** Prints one line of JSON, which is what the server reads. Problems go to stderr. */
async function main(args: string[]): Promise<number> {
  const [command, from, to] = args;
  try {
    if (command === "make" && from && to) console.log(JSON.stringify(await makeBackup(from, to)));
    else if (command === "check" && from) console.log(JSON.stringify({ rows: await checkBackup(from) }));
    else if (command === "restore" && from && to) {
      console.log(JSON.stringify({ restored: to, rows: await restoreBackup(from, to) }));
    } else {
      console.error(USAGE);
      return 1;
    }
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
