/**
 * Every workflow, table and view in the repository loads, the way the server
 * loads them.
 *
 * A push to workflows/ goes live within a minute, and one file the loader
 * refuses — a name used twice, a missing default export — holds back that push
 * and every one after it. The type checker sees none of that. This starts the
 * real entry point on an empty database and asks it to list what it found.
 */
import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { placeholderSecrets } from "./placeholder-secrets.ts";

const repo = resolve(import.meta.dir, "..");

for (const root of [".", "demo"]) {
  test(`${root === "." ? "the repository" : root} loads`, async () => {
    const dir = (name: string) => join(repo, root, name);
    const proc = Bun.spawn([process.execPath, "src/index.ts", "--list"], {
      cwd: repo,
      env: {
        ...process.env,
        ...(await placeholderSecrets([dir("workflows")])),
        // Every column of every table is its own write to a new database, and
        // on disk that is most of a minute of waiting for syncs.
        DATABASE_PATH: ":memory:",
        WORKFLOWS_DIR: dir("workflows"),
        TABLES_DIR: dir("tables"),
        VIEWS_DIR: dir("views"),
        ALERT_CHANNEL: "",
        ALERT_WEBHOOK_URL: "",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const said = `${out}\n${err}`;
    expect(code, said).toBe(0);
    // A view that does not load is a warning and not a dead boot, so the exit
    // code alone would miss it.
    expect(said).not.toContain("Views did not load");
    expect(out).toContain("●");
  }, 30_000);
}
