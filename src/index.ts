import { loadWorkflows, Registry } from "./core/loader.ts";
import { loadTables } from "./core/tables.ts";
import { closeViewReader, loadViews, viewRegistry } from "./core/views.ts";
import {
  startScheduler,
  stopScheduler,
  nextRunFor,
  reportMissedTicks,
  schedulesOn,
} from "./core/scheduler.ts";
import {
  runWorkflow,
  beginShutdown,
  activeCount,
  queuedCount,
  runningCount,
  setRegistry,
} from "./core/runner.ts";
import { createApp } from "./server/app.ts";
import { seedDemo } from "./server/demo.ts";
import {
  startViewWatch,
  startWorkflowWatch,
  stopViewWatch,
  stopWorkflowWatch,
} from "./core/reload.ts";
import { reconcileWebhooks } from "./core/webhooks.ts";
import { recoverInbox } from "./core/inbox.ts";
import { store, db } from "./core/db.ts";
import { log } from "./core/logger.ts";
import {
  closeSql,
  closeTelegramUsers,
  registerIntegrationSecrets,
} from "./integrations/index.ts";
import { loadSecretStore, startSecretRefresh, stopSecretRefresh } from "./core/secret-store.ts";
import {
  loadVariables,
  startVariableRefresh,
  stopVariableRefresh,
  warnAboutSecretLookalikes,
} from "./core/variables.ts";
import {
  credentialReady,
  credentialRef,
  credentialRequirements,
  initCredentials,
} from "./core/credentials.ts";
import { alertBoot, alertInterrupted, describeAlertChannel } from "./core/alerts.ts";
import { isPaused, reportPauses } from "./core/pause.ts";
import { runSecretCli } from "./cli/secrets.ts";
import { runVariableCli } from "./cli/variables.ts";
import { runTelegramLoginCli } from "./cli/telegram-login.ts";
import { runTryCli } from "./cli/try.ts";
import { startPractice } from "./core/practice.ts";

const args = process.argv.slice(2);

// First, before a single module has had the chance to make a request: a
// practice run gates fetch for the whole process, and a gate installed after
// the first call is a gate with a hole in it. See src/core/practice.ts.
if (args[0] === "--try" && !args.includes("--live")) startPractice();

// The secret CLI runs before workflows are imported, and that ordering is the
// point of it: setting a credential for a workflow you have not deployed yet
// is exactly the case loadWorkflows() would abort on.
if (args[0] === "--secret") {
  process.exit(await runSecretCli(args.slice(1)));
}

// Same reasoning for variables: setting a board id for a workflow you have not
// deployed yet is exactly what the loader would abort on.
if (args[0] === "--variable") {
  process.exit(await runVariableCli(args.slice(1)));
}

// Same again: logging in is how the credential a workflow needs comes to
// exist, so it cannot wait on that workflow loading.
if (args[0] === "--telegram-login") {
  process.exit(await runTelegramLoginCli(args.slice(1)));
}

// Before anything reads the environment: fold the stored credentials into it,
// so defineSecrets validates against what is actually available and the
// integrations — which read process.env inside their own factories — see the
// same values. A key present only in the store must satisfy boot validation.
// Non-secret configuration first. It cannot collide with a secret — writes to
// either store refuse a name the other already holds — but if one ever did,
// loading secrets second means the encrypted, redacted value is the one left
// standing in process.env.
// The public demo's configuration is a seed, written before anything reads it.
await seedDemo();

const storedVariables = loadVariables();
if (storedVariables > 0) log.info(`Loaded ${storedVariables} variable(s)`);

const storedSecrets = await loadSecretStore();
if (storedSecrets > 0) log.info(`Loaded ${storedSecrets} secret(s) from the store`);

// Immediately after, and for the same reason: a credential's fields are stored
// secrets under derived names, and the one marked primary supplies the bare env
// vars an integration reads for itself. Both have to be in place before the
// loader imports a workflow that declares either.
const credentialFields = initCredentials();
if (credentialFields > 0) log.info(`Loaded ${credentialFields} credential field(s)`);

// Before anything can log: make the redactor aware of the credentials the
// built-in integrations read for themselves, not just workflow-declared ones.
const registered = registerIntegrationSecrets();
if (registered > 0) log.debug(`Redacting ${registered} integration credential(s)`);

/*
 * Sending one message through the configured alert channel and exiting.
 *
 * It exists for `scripts/pull-workflows.sh`, which runs on the *host* — it has
 * no Telegram token, no ALERT_CHANNEL, and no business holding either. The
 * container has all of it, so the script reaches this through `docker compose
 * exec` and the credential never leaves the place it was already kept.
 *
 * Placed after the stores have loaded and before the loader, for the same
 * reason `--secret` sits where it does: telling somebody a deploy is waiting
 * must not depend on the current code being loadable. That is frequently the
 * exact situation.
 */
if (args[0] === "--alert") {
  const text = args.slice(1).join(" ").trim();
  if (!text) {
    log.error("Usage: bun src/index.ts --alert <message>");
    process.exit(1);
  }
  if (!describeAlertChannel()) {
    log.error("No alert channel configured — set ALERT_CHANNEL");
    process.exit(1);
  }
  // Deliberately not `.catch(exit 1)`. The caller is a cron job whose real work
  // already succeeded or already failed; a Telegram outage must not turn that
  // into a second, wrong, exit code.
  await alertBoot(text).catch((err) =>
    log.error(`Could not send the alert — ${err instanceof Error ? err.message : err}`),
  );
  process.exit(0);
}

/**
 * Whether this process is the long-running server rather than somebody at a
 * terminal. Boot alerts are for the former: `bun run list` failing is already
 * on the screen of the person who ran it, and does not belong in a chat.
 */
const isServerBoot = args[0] !== "--list" && args[0] !== "--run" && args[0] !== "--try";

/*
 * Data tables come up before workflows, because a workflow may write to one on
 * its very first tick and `ctx.table()` refuses a name it does not know. This
 * also brings the schema in line with the definitions — see core/tables.ts —
 * which is DDL, so it happens once, here, and never from a request.
 *
 * It fails the same way loading workflows does: a table whose column type no
 * longer matches the database is a migration somebody has to make a decision
 * about, and booting anyway would read those rows as something they are not.
 */
await loadTables(process.env.TABLES_DIR ?? "./tables").catch(async (err) => {
  log.error(err.message);
  log.error("Fix the problems above and start again.");
  if (isServerBoot) {
    const problems = (err as { problems?: string[] }).problems;
    await alertBoot("data tables failed to load", problems?.join("\n") ?? err.message);
  }
  process.exit(1);
});

const registry = new Registry(
  await loadWorkflows(process.env.WORKFLOWS_DIR ?? "./workflows").catch(async (err) => {
    log.error(err.message);
    log.error("Fix the problems above and start again.");
    // A deploy that cannot load its workflows exits here and stays exited.
    // Without this the only evidence is a container log nobody is reading.
    if (isServerBoot) {
      const problems = (err as { problems?: string[] }).problems;
      await alertBoot("workflows failed to load", problems?.join("\n") ?? err.message);
    }
    process.exit(1);
  }),
);

/*
 * Views come up after workflows, and a broken one is a warning rather than a
 * dead boot. That is the opposite of how a bad workflow or a bad table is
 * treated, and deliberately so: those decide what *runs* and what the schema
 * *is*, while a view is a page somebody reads. A runner that refuses to start —
 * and therefore stops firing every workflow it has — because a chart references
 * a column that was renamed has traded something that matters for something
 * that does not. The Views tab shows what loaded; the log says what did not.
 */
viewRegistry.replace(
  await loadViews(process.env.VIEWS_DIR ?? "./views").catch((err) => {
    const problems = (err as { problems?: string[] }).problems;
    log.warn(
      `Views did not load, so the Views tab will be empty — ` +
        (problems?.join("; ") ?? (err instanceof Error ? err.message : String(err))),
    );
    return [];
  }),
);

// Only now do the secret declarations exist, so only now can we tell whether a
// variable is holding something a workflow considers a credential.
warnAboutSecretLookalikes();

// When each workflow file last changed, for the dashboard's "updated" column.
// Here rather than inside loadWorkflows(): loading is a read, this is a write.
const versions = store.recordWorkflowVersions(registry.all());
if (versions.added || versions.changed) {
  log.info(
    `Workflow files: ${versions.added} new, ${versions.changed} changed since the last boot`,
  );
}

// Pauses survive restarts, and something that quietly stops running after a
// deploy is the failure this line exists to prevent. Before the CLI section so
// `bun run list` says it too.
reportPauses(registry.all().map((w) => w.name));

// ctx.run() resolves workflow names through this. Set before the CLI section
// runs, so `bun run trigger` can drive a workflow that calls another one.
setRegistry(registry);

// Declared before the CLI section because shutdown() is called from inside it.
// Left below, these are still in their temporal dead zone at that point and
// every `bun run trigger` ends in a ReferenceError instead of its exit code.
let server: ReturnType<typeof Bun.serve> | undefined;
let shuttingDown = false;

/* ------------------------------------------------------------------- CLI */

if (args[0] === "--list") {
  for (const w of registry.all()) {
    const trigger =
      w.trigger.kind === "cron"
        ? `cron ${w.trigger.expression}`
        : w.trigger.kind === "poll"
          ? `poll ${w.trigger.expression}`
          : w.trigger.kind === "webhook"
            ? `${w.trigger.method ?? "POST"} /hooks/${w.trigger.path}`
            : "manual";
    // Three states, because there are three: running, switched off by an
    // operator, and switched off by the file. A paused workflow that printed
    // the same "○" as a disabled one would send you to the wrong fix.
    const mark = w.enabled === false ? "○" : isPaused(w.name) ? "◐" : "●";
    console.log(`${mark} ${w.name.padEnd(28)} ${trigger.padEnd(34)} ${w.file}`);
  }
  process.exit(0);
}

if (args[0] === "--run") {
  const name = args[1];
  const wf = name ? registry.get(name) : undefined;
  if (!wf) {
    log.error(name ? `Unknown workflow "${name}"` : "Usage: bun run trigger -- <workflow-name>");
    process.exit(1);
  }
  const outcome = await runWorkflow(wf, { trigger: "manual" });
  await shutdown("cli", outcome.status === "success" ? 0 : 1);
}

if (args[0] === "--try") {
  await shutdown("cli", await runTryCli(registry, args.slice(1)));
}

/* ---------------------------------------------------------------- server */

/*
 * Runs that were still going when the process stopped. Flipping them to failed
 * is all this used to do, and it is the one failure path `onFailure` never
 * sees — the process that would have run it is what went away. So each one is
 * also alerted, on its own workflow's channel: a run that died between doing
 * something and recording it can leave a lock nobody will clear, and the only
 * moment anything knows that happened is right here.
 *
 * Not awaited, like every other boot alert: a slow chat must not hold up a
 * start, least of all the start that follows a crash.
 */
const orphans = store.markOrphans();
if (orphans.length > 0) {
  log.warn(`Marked ${orphans.length} interrupted run(s) as failed`);
  for (const orphan of orphans) {
    // Falling back to a bare target keeps the alert honest about a run whose
    // workflow has since been deleted or renamed — it gets the default channel
    // rather than being dropped for having nothing to attribute it to.
    void alertInterrupted(registry.get(orphan.workflow) ?? { name: orphan.workflow }, orphan.id);
  }
}

// A `bun run secret set` writes to the database from another process; this is
// how the long-lived server hears about it without being restarted.
startSecretRefresh();
startVariableRefresh();

startScheduler(registry);

// After the jobs exist, because it asks each one what it would have done. The
// skipped row it writes also becomes the workflow's newest `cron` run, which is
// what stops a crash-looping process reporting the same gap on every boot.
reportMissedTicks(registry);

const port = Number(process.env.PORT ?? 3000);
server = Bun.serve({
  port,
  hostname: "0.0.0.0",
  idleTimeout: 60,
  fetch: createApp(registry).fetch,
});

log.info(`Dashboard on http://localhost:${port}`);

const alertChannel = describeAlertChannel();
if (alertChannel) log.info(`Alerts → ${alertChannel}`);
else {
  log.warn(
    "No alert channel configured — set ALERT_CHANNEL (e.g. telegram:the-mantra) " +
      "or problems are only visible on the dashboard",
  );
}

// Off is right on a laptop and a silent outage on the server, so it is always
// said, and alerted when there is a channel to say it on. SCHEDULE=off was
// somebody's decision and gets only the log line.
if (!schedulesOn()) {
  const forced = process.env.SCHEDULE?.trim().toLowerCase() === "off";
  const why = forced ? "SCHEDULE=off" : "NODE_ENV is not production";
  log.warn(
    `Schedules off (${why}) — cron and poll workflows run only when started by hand, ` +
      `and no webhook is registered with a provider. SCHEDULE=on to turn them on here.`,
  );
  if (alertChannel && !forced) {
    void alertBoot(
      "schedules are off — cron and poll workflows will not run",
      "NODE_ENV is not production. If this is the deployed server, its image lost the " +
        "Dockerfile's NODE_ENV=production; if it is a laptop, this is expected.",
    );
  }
}

// Warned about by the loader too, but a warning at boot is a line in a log.
// A workflow blocked on an unconnected credential runs nothing until somebody
// connects it, and a manual or webhook one may not fail visibly for weeks.
// Not awaited: an alert channel that is slow must not hold up a boot.
const blocked = credentialRequirements().filter((r) => !credentialReady(r.provider, r.id));
if (blocked.length > 0) {
  void alertBoot(
    `${blocked.length} credential(s) are not connected — the workflows that ` +
      `declare them cannot run`,
    blocked.map((r) => `${credentialRef(r.provider, r.id)} (${r.file ?? "unknown file"})`).join("\n"),
  );
}
for (const w of registry.enabled()) {
  if (w.trigger.kind === "webhook") {
    log.info(`Webhook ${w.trigger.method ?? "POST"} /hooks/${w.trigger.path} → ${w.name}`);
  }
}
// After the server is listening, and never awaited: a provider that pings its
// new subscription straight away should find the route answering, and one that
// is down must not hold up or fail a boot.
void reconcileWebhooks(registry).catch((err) =>
  log.error(`Webhook reconciliation failed: ${err instanceof Error ? err.message : err}`),
);

// Webhooks that were accepted but never finished — most often because the last
// deploy landed between the 202 and the run. Not awaited, for the same reason
// as above: a backlog to work through must not hold up a boot.
void recoverInbox(registry).catch((err) =>
  log.error(`Inbox recovery failed: ${err instanceof Error ? err.message : err}`),
);

// Last, because a reload swaps the registry every one of the lines above has
// already read. Starting it earlier would let a change land mid-boot, against
// a scheduler or a webhook reconciliation that had not finished setting up.
startWorkflowWatch(process.env.WORKFLOWS_DIR ?? "./workflows", registry);
startViewWatch(process.env.VIEWS_DIR ?? "./views", process.env.WORKFLOWS_DIR ?? "./workflows");

if (registry.enabled().some((w) => w.trigger.kind === "cron")) {
  const soonest = registry
    .enabled()
    .map((w) => nextRunFor(w.name))
    .filter((d): d is Date => d !== null)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  if (soonest) log.info(`Next scheduled run at ${soonest.toISOString()}`);
}

/* -------------------------------------------------- graceful shutdown */

async function shutdown(signal: string, code = 0): Promise<never> {
  if (shuttingDown) process.exit(code);
  shuttingDown = true;

  log.info(`${signal} received — shutting down`);
  beginShutdown();
  stopWorkflowWatch();
  stopViewWatch();
  stopScheduler();
  stopSecretRefresh();
  stopVariableRefresh();

  // Give in-flight runs a chance to finish before the process goes away. This
  // budget is only ever the smaller of two: the container runtime sends SIGKILL
  // at its own grace period regardless, 10s by default, so compose sets
  // stop_grace_period above this number. Raising this alone buys nothing.
  const deadline = Date.now() + Number(process.env.SHUTDOWN_TIMEOUT_MS ?? 20_000);
  // activeCount() covers queued runs too, so the loop stays alive long enough
  // for each of them to reach its turn and record itself as skipped.
  while (activeCount() > 0 && Date.now() < deadline) {
    const queued = queuedCount();
    log.info(
      `Waiting for ${runningCount()} run(s) to finish` +
        (queued > 0 ? ` — ${queued} queued run(s) will be skipped` : "") +
        "…",
    );
    await new Promise((r) => setTimeout(r, 1_000));
  }
  if (activeCount() > 0) log.warn(`${activeCount()} run(s) still going — leaving them behind`);

  await server?.stop(true);
  await closeSql().catch(() => {});
  await closeTelegramUsers().catch(() => {});
  closeViewReader();
  db.close(false);
  process.exit(code);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

process.on("unhandledRejection", (reason) => {
  // A workflow that forgot an await must not take the whole runner down.
  log.error("Unhandled promise rejection", { reason: String(reason) });
});
