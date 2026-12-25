/**
 * The database backup: what goes in, what is left out, and that it comes back.
 *
 * A backup nobody has restored is a guess, so the first test is the restore.
 * The rest are the ways it can be useless without saying so: the wrong key, a
 * file damaged on the way, and old copies deleted that should not have been.
 */
import { Database } from "bun:sqlite";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startS3 } from "./s3-stub.ts";

const KEY = Buffer.alloc(32, 7).toString("base64");
const OTHER_KEY = Buffer.alloc(32, 8).toString("base64");
process.env.SECRETS_ENCRYPTION_KEY = KEY;
process.env.DATABASE_PATH ??= join(mkdtempSync(join(tmpdir(), "automator-test-")), "test.db");

const { LEFT_OUT, checkBackup, makeBackup, restoreBackup } = await import("../src/cli/backup.ts");
const { backupDatabase, pruneBackups } = await import("../src/core/backup.ts");
const { createS3 } = await import("../src/integrations/s3.ts");
const { db } = await import("../src/core/db.ts");

const folder = () => mkdtempSync(join(tmpdir(), "automator-backup-test-"));

/** A database with one row in everything, still open and in WAL mode, as a live one is. */
function sample(dir: string): { path: string; live: Database } {
  const path = join(dir, "live.db");
  const live = new Database(path, { create: true });
  live.exec("PRAGMA journal_mode = WAL");
  live.exec("PRAGMA synchronous = OFF"); // a test's database can be lost
  for (const table of ["feeds", ...LEFT_OUT]) {
    live.exec(`CREATE TABLE "${table}" (id INTEGER PRIMARY KEY, text TEXT)`);
    live.query(`INSERT INTO "${table}" (text) VALUES (?)`).run(`words-in-${table}`);
  }
  return { path, live };
}

beforeEach(() => {
  process.env.SECRETS_ENCRYPTION_KEY = KEY;
});

describe("the backup file", () => {
  test("restores every row that was kept, and none that was left out", async () => {
    const dir = folder();
    const { path, live } = sample(dir);
    const file = join(dir, "a.db.enc");

    const made = await makeBackup(path, file);
    const rows = await restoreBackup(file, join(dir, "restored.db"));
    live.close();

    expect(rows).toEqual(made.rows);
    expect(rows.feeds).toBe(1);
    for (const table of LEFT_OUT) expect(rows[table]).toBe(0);

    const restored = new Database(join(dir, "restored.db"), { readonly: true });
    expect(restored.query("SELECT text FROM feeds").get()).toEqual({ text: "words-in-feeds" });
    restored.close();

    // Deleted rows leave their bytes behind until the file is rewritten.
    const bytes = readFileSync(join(dir, "restored.db"), "latin1");
    for (const table of LEFT_OUT) expect(bytes).not.toContain(`words-in-${table}`);
    expect(readFileSync(file, "latin1")).not.toContain("words-in-feeds");
  });

  test("the wrong key says it is the wrong key", async () => {
    const dir = folder();
    const { path, live } = sample(dir);
    const file = join(dir, "a.db.enc");
    await makeBackup(path, file);
    live.close();
    process.env.SECRETS_ENCRYPTION_KEY = OTHER_KEY;
    expect(checkBackup(file)).rejects.toThrow("Wrong key");
  });

  test("a changed or cut-off file is refused, and leaves nothing behind", async () => {
    const dir = folder();
    const { path, live } = sample(dir);
    const file = join(dir, "a.db.enc");
    await makeBackup(path, file);
    live.close();
    const good = readFileSync(file);

    const changed = Buffer.from(good);
    changed[changed.length - 20]! ^= 1;
    const cases = { changed, cut: good.subarray(0, good.length - 30) };
    for (const [name, bytes] of Object.entries(cases)) {
      const bad = join(dir, `${name}.db.enc`);
      const out = join(dir, `${name}.db`);
      writeFileSync(bad, bytes);
      await expect(restoreBackup(bad, out)).rejects.toThrow("is damaged");
      expect(await Bun.file(out).exists()).toBe(false);
    }
  });

  test("a restore never writes over a database that is there", async () => {
    const dir = folder();
    const { path, live } = sample(dir);
    const file = join(dir, "a.db.enc");
    await makeBackup(path, file);
    await expect(restoreBackup(file, path)).rejects.toThrow("already exists");
    expect(live.query("SELECT count(*) AS n FROM feeds").get()).toEqual({ n: 1 });
    live.close();
  });
});

describe("the bucket", () => {
  // Pages of two, so the list has to follow its continuation token.
  const s3 = startS3(2);
  const signal = new AbortController().signal;
  const to = createS3(signal).bucket(s3.connection);
  afterAll(s3.stop);
  beforeEach(() => {
    s3.objects.clear();
    s3.fault.corrupt = false;
  });

  test("a backup is uploaded, downloaded again and read", async () => {
    db.exec("CREATE TABLE IF NOT EXISTS backup_test (id INTEGER)");
    db.exec("INSERT INTO backup_test VALUES (1), (2)");
    const result = await backupDatabase({ to, prefix: "automator", signal });
    db.exec("DROP TABLE backup_test");

    expect([...s3.objects.keys()]).toEqual([result.key]);
    expect(result.key).toMatch(/^automator\/\d{4}-\d{2}-\d{2}T\d{6}Z\.db\.enc$/);
    expect(result.bytes).toBe(s3.objects.get(result.key)!.length);
    expect(result.rows.backup_test).toBe(2);
    expect(result.readBack).toBe(true);
  });

  test("one that was damaged in the bucket fails the run", async () => {
    s3.fault.corrupt = true;
    await expect(backupDatabase({ to, prefix: "automator", signal })).rejects.toThrow("is damaged");
  });

  test("only the oldest backups are deleted, and nothing that is not one", async () => {
    const day = (n: number) => `automator/2026-01-0${n}T200000Z.db.enc`;
    const others = ["automator/notes.txt", "automator-two/2026-01-01T200000Z.db.enc"];
    for (const key of [day(3), day(1), day(5), day(2), day(4), ...others]) {
      await to.put(key, new Blob(["x"]));
    }
    const result = await pruneBackups({ to, prefix: "automator", keep: 3 });
    expect(result).toEqual({ kept: 3, deleted: [day(2), day(1)] });
    expect([...s3.objects.keys()].sort()).toEqual([...others, day(3), day(4), day(5)].sort());
  });

  test("keeping none is refused", async () => {
    await expect(pruneBackups({ to, prefix: "automator", keep: 0 })).rejects.toThrow("at least 1");
  });
});
