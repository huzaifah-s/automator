/**
 * A workflow file that does not load: the runner keeps the version it has, and
 * says so on the alert channel.
 *
 * Only the log knew until 2026-12-25. A push goes live by itself, so nobody is
 * reading that log, and one bad file holds back every push after it.
 *
 * The real server, as a child process: the alert channel is read once at boot,
 * so it cannot be pointed somewhere else from inside a shared test process.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "automator-reload-test-"));
const file = join(dir, "reload-test.ts");

const alerts: string[] = [];
const chat = Bun.serve({
  port: 0,
  async fetch(req) {
    alerts.push(((await req.json()) as { text: string }).text);
    return new Response("ok");
  },
});

const workflow = (description: string) => `
import { defineWorkflow, manual } from ${JSON.stringify(join(repo, "src/core/define.ts"))};
export default defineWorkflow({
  name: "reload-test", description: ${JSON.stringify(description)}, trigger: manual(), async run() {},
});`;
writeFileSync(file, workflow("first"));

const server = Bun.spawn([process.execPath, "src/index.ts"], {
  cwd: repo,
  env: {
    PATH: process.env.PATH,
    DATABASE_PATH: ":memory:",
    WORKFLOWS_DIR: dir,
    TABLES_DIR: join(dir, "none"),
    VIEWS_DIR: join(dir, "none"),
    ALERT_CHANNEL: "",
    ALERT_WEBHOOK_URL: `http://127.0.0.1:${chat.port}/`,
    SCHEDULE: "off",
    PORT: "0",
  },
  stdout: "pipe",
  stderr: "inherit",
});

let said = "";
void (async () => {
  const text = new TextDecoder();
  for await (const chunk of server.stdout as unknown as AsyncIterable<Uint8Array>) said += text.decode(chunk);
})();

afterAll(async () => {
  server.kill();
  await server.exited;
  chat.stop(true);
});

async function until(what: string, done: () => boolean): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}. The server said:\n${said}`);
    await Bun.sleep(25);
  }
}

test("a broken workflow is alerted, the old one stays, and a fix goes live", async () => {
  await until("the server", () => said.includes(`Watching ${dir}`));

  writeFileSync(file, "export const forgotten = 1;");
  await until("the alert", () => alerts.length > 0);
  expect(alerts[0]).toContain("A workflow change did not load");
  expect(alerts[0]).toContain("reload-test.ts: no default export");
  // Nothing was swapped, in or out.
  expect(said).not.toContain("Reloaded");

  writeFileSync(file, workflow("fixed"));
  await until("the fix", () => said.includes("changed: reload-test"));
  expect(alerts).toHaveLength(1);
}, 40_000);
