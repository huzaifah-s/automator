import { existsSync, readFileSync, statSync, watch, type FSWatcher } from "node:fs";
import { basename, resolve } from "node:path";
import { loadWorkflows, type Registry } from "./loader.ts";
import { loadViews, viewRegistry } from "./views.ts";
import { startScheduler, stopScheduler } from "./scheduler.ts";
import { reconcileWebhooks } from "./webhooks.ts";
import { store } from "./db.ts";
import { alertBoot } from "./alerts.ts";
import { log } from "./logger.ts";

/**
 * Picking up a workflow change without restarting the process.
 *
 * The runner is one process holding one SQLite file, an in-memory run queue,
 * and a set of cron timers, so a redeploy is a restart and a restart costs
 * in-flight runs and a window where webhooks are refused. None of that is
 * needed to change a workflow: workflow files are leaves. Nothing in `src/`
 * imports them, so a new copy can be imported and swapped into the registry
 * while everything around it keeps running.
 *
 * What makes this safe is that a run holds the workflow object it started
 * with. It finishes on the code it started with; the next trigger gets the new
 * code. There is no such thing as a run that is half old and half new.
 *
 * Deliberately not a general-purpose hot reload. It reaches workflow files and
 * nothing else — a change under `src/`, or a new dependency, is still a
 * restart, and `_`-prefixed shared files are the awkward middle case handled
 * below.
 */

/** Set `WORKFLOW_RELOAD=0` to switch this off and go back to restart-only. */
const ENABLED = (process.env.WORKFLOW_RELOAD ?? "1") !== "0";

/**
 * How long to wait for the filesystem to go quiet before reloading. A `git
 * pull` writes many files and is not atomic across them, so the risk being
 * bought off here is loading half of one commit and half of the next. A second
 * is far longer than a pull takes to write and far shorter than anyone would
 * notice waiting.
 */
const QUIET_MS = 1_000;

let watcher: FSWatcher | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let reloading = false;
/** A change that arrived while a reload was already running. */
let again = false;
/**
 * Hashes of the `_`-prefixed files as this process first had them — the
 * version the module cache holds, or would hold once something imports it.
 * Only ever gains entries, for files seen for the first time; an edit never
 * updates one, because the cache would not update either. See `sharedDrift`.
 */
let sharedHashes = new Map<string, string>();
/** Set once a shared file has changed. Never cleared — only a restart clears it. */
let sharedStale = false;
/** Bumped per reload, and what makes the runtime re-import rather than reuse. */
let generation = 0;

/**
 * Starts watching the workflows directory.
 *
 * Failing to watch is a warning and not an error. The runner is completely
 * functional without this — it is a convenience that removes a restart, and a
 * platform whose `fs.watch` cannot do recursive directories should lose the
 * convenience rather than the deploy.
 */
export function startWorkflowWatch(dir: string, registry: Registry): void {
  if (!ENABLED) {
    log.info("Workflow reloading is off (WORKFLOW_RELOAD=0) — changes need a restart");
    return;
  }

  const root = resolve(dir);
  if (!existsSync(root)) return;

  sharedHashes = hashShared(root);

  try {
    watcher = watch(root, { recursive: true }, (_event, filename) => {
      // A rename with no name, and anything that is not a module, are both
      // noise. Editors also write .swp and friends into the same tree.
      if (filename && !/\.(ts|js)$/.test(filename)) return;
      clearTimeout(timer);
      timer = setTimeout(() => void reload(root, registry), QUIET_MS);
    });
  } catch (err) {
    log.warn(
      `Cannot watch ${root} for changes, so workflow edits will need a restart — ` +
        `${err instanceof Error ? err.message : err}`,
    );
    return;
  }

  log.info(`Watching ${root} — a workflow change reloads without a restart`);
}

export function stopWorkflowWatch(): void {
  clearTimeout(timer);
  watcher?.close();
  watcher = undefined;
}

/**
 * Loads the workflows again and swaps them in, or changes nothing at all.
 *
 * Every refusal below leaves the process exactly as it was, still serving the
 * previous set. That is the property worth protecting: the failure mode of a
 * reload has to be "your change is not live yet", which a person can see and
 * fix, and never "the runner is down", which is the thing restarts already
 * cost us.
 */
async function reload(root: string, registry: Registry): Promise<void> {
  if (reloading) {
    again = true;
    return;
  }
  reloading = true;

  try {
    if (sharedStale) return;

    /*
     * A `_`-prefixed file is shared code that workflows import directly, and
     * the cache-busting query the loader adds does not reach it: a relative
     * specifier resolves against the importing file's URL with the query
     * dropped, so the copy already in memory is the one that gets used.
     *
     * Reloading anyway would run new workflow code against a stale helper —
     * a mixed state, and the one outcome worse than not reloading, because it
     * is invisible. So a shared change switches reloading off until a restart,
     * which is what you were going to do anyway to pick it up.
     */
    const now = hashShared(root);
    const { stale: changed, added: newShared } = sharedDrift(sharedHashes, now);
    if (changed) {
      sharedStale = true;
      const message =
        `${changed} is shared code, not a workflow — it cannot be swapped in on its ` +
        `own, so reloading is off until the next restart`;
      log.warn(message);
      // Alerted rather than only logged, because it does not fix itself: it
      // stays off until somebody restarts, and until they do, every later
      // workflow change silently does not apply either. Nobody is reading the
      // container log to find that out.
      await alertBoot("Workflow reloading is off until a restart", message);
      return;
    }
    // Recorded before the load, not after it succeeds: a load that fails
    // part-way may already have imported the new file, and from then on the
    // cache holds this version whether or not the swap happened.
    for (const file of newShared) sharedHashes.set(file, now.get(file)!);
    if (newShared.length) {
      log.info(`New shared code: ${newShared.join(", ")} — loading it with the workflows`);
    }

    const next = await loadWorkflows(root, String(++generation)).catch(async (err) => {
      const problems = (err as { problems?: string[] }).problems ?? [
        err instanceof Error ? err.message : String(err),
      ];
      log.error(`Workflows did not reload — still running the previous set. ${problems.join("; ")}`);
      // This used to be only logged, on the reasoning that whoever saved the
      // file is watching. On a server they are not: the file came from a push,
      // through a cron job, and one that does not load holds back every
      // workflow change after it as well.
      await alertBoot(
        "A workflow change did not load, so the previous version is still running",
        `${problems.join("\n")}\n\nNo workflow change goes live until this is fixed.`,
      );
      return undefined;
    });
    if (!next) return;

    const before = new Map(registry.all().map((w) => [w.name, w.hash]));
    registry.replace(next);

    // The scheduler is rebuilt wholesale rather than diffed. Cron expressions
    // are absolute — croner computes the next 09:00 from the expression, not
    // from when the timer was created — so a job taken down and put back up
    // fires at exactly the same moment it would have. Diffing would buy
    // nothing and would be a second place for "is this workflow scheduled"
    // to disagree with the registry.
    stopScheduler();
    startScheduler(registry);

    const versions = store.recordWorkflowVersions(next);
    const added = next.filter((w) => !before.has(w.name)).map((w) => w.name);
    const removed = [...before.keys()].filter((n) => !next.some((w) => w.name === n));
    const changedNames = next
      .filter((w) => before.has(w.name) && before.get(w.name) !== w.hash)
      .map((w) => w.name);

    // Nothing to say when a write touched no workflow the runner can see —
    // a `git pull` that only changed a README should be silent.
    if (added.length || removed.length || changedNames.length || versions.changed) {
      log.info(
        `Reloaded ${next.length} workflow(s) without a restart` +
          (changedNames.length ? ` — changed: ${changedNames.join(", ")}` : "") +
          (added.length ? ` — new: ${added.join(", ")}` : "") +
          (removed.length ? ` — gone: ${removed.join(", ")}` : ""),
      );
    }

    // A workflow whose `register` block changed needs its subscription moved.
    // Idempotent and does nothing when every URL still matches, which is the
    // normal case — and never awaited, for the same reason as at boot.
    void reconcileWebhooks(registry).catch((err) =>
      log.error(`Webhook reconciliation failed: ${err instanceof Error ? err.message : err}`),
    );
  } finally {
    reloading = false;
    if (again) {
      again = false;
      timer = setTimeout(() => void reload(root, registry), QUIET_MS);
    }
  }
}

/* ------------------------------------------------------------------ views */

/*
 * Views reload on the same terms as workflows, and for a stronger reason: a
 * view is a pure read with no trigger, no schedule and no state, so there is
 * nothing that can be caught half-applied. `load()` runs inside a request and
 * its result is thrown away, which makes swapping the set the cheapest reload
 * in this process.
 *
 * It gets its own watcher, hashes and stale flag rather than sharing the
 * workflow ones. Sharing them would mean an edit to a workflow's shared helper
 * switching off view reloading too — two unrelated directories, one refusal.
 */
let viewWatcher: FSWatcher | undefined;
let viewTimer: ReturnType<typeof setTimeout> | undefined;
let viewReloading = false;
let viewAgain = false;
let viewSharedHashes = new Map<string, string>();
let viewSharedStale = false;
let viewGeneration = 0;

/** Where the views' own projects keep their `_` files; see `hashViewShared`. */
let viewWorkflowsRoot: string | undefined;

export function startViewWatch(dir: string, workflowsDir?: string): void {
  if (!ENABLED) return;

  const root = resolve(dir);
  if (!existsSync(root)) return;

  viewWorkflowsRoot = workflowsDir ? resolve(workflowsDir) : undefined;
  viewSharedHashes = hashViewShared(root);

  try {
    viewWatcher = watch(root, { recursive: true }, (_event, filename) => {
      if (filename && !/\.(ts|js)$/.test(filename)) return;
      clearTimeout(viewTimer);
      viewTimer = setTimeout(() => void reloadViews(root), QUIET_MS);
    });
  } catch (err) {
    log.warn(
      `Cannot watch ${root} for changes, so view edits will need a restart — ` +
        `${err instanceof Error ? err.message : err}`,
    );
    return;
  }

  log.info(`Watching ${root} — a view change reloads without a restart`);
}

export function stopViewWatch(): void {
  clearTimeout(viewTimer);
  viewWatcher?.close();
  viewWatcher = undefined;
}

/**
 * Loads the views again and swaps them in, or changes nothing at all.
 *
 * Same contract as the workflow reload above: every refusal leaves the
 * previous set serving. A view that no longer compiles has to read as "your
 * change is not live yet" on a page that still works, never as a Views tab
 * that went blank.
 */
async function reloadViews(root: string): Promise<void> {
  if (viewReloading) {
    viewAgain = true;
    return;
  }
  viewReloading = true;

  try {
    if (viewSharedStale) return;

    // Same hole as the workflow reloader has, for the same reason: the
    // cache-busting query does not reach a relative import, so a changed
    // `_shared.ts` would leave new view code running against the old copy.
    const now = hashViewShared(root);
    const { stale: changed, added: newShared } = sharedDrift(viewSharedHashes, now);
    if (changed) {
      viewSharedStale = true;
      log.warn(
        `${changed} is shared code, not a view — it cannot be swapped in on its own, ` +
          `so view reloading is off until the next restart`,
      );
      // Not alerted, unlike its workflow twin. That one goes to a chat because
      // a workflow that silently stops picking up changes keeps *running* on
      // old code at 3am; a stale view is a page somebody is looking at, and
      // they will see it has not changed.
      return;
    }
    for (const file of newShared) viewSharedHashes.set(file, now.get(file)!);

    const next = await loadViews(root, String(++viewGeneration)).catch((err) => {
      const problems = (err as { problems?: string[] }).problems;
      log.error(
        `Views did not reload — still serving the previous set. ` +
          (problems?.join("; ") ?? (err instanceof Error ? err.message : String(err))),
      );
      return undefined;
    });
    if (!next) return;

    const before = new Map(viewRegistry.all().map((v) => [v.name, v.hash]));
    viewRegistry.replace(next);

    const added = next.filter((v) => !before.has(v.name)).map((v) => v.name);
    const removed = [...before.keys()].filter((n) => !next.some((v) => v.name === n));
    const changedNames = next
      .filter((v) => before.has(v.name) && before.get(v.name) !== v.hash)
      .map((v) => v.name);

    if (added.length || removed.length || changedNames.length) {
      log.info(
        `Reloaded ${next.length} view(s) without a restart` +
          (changedNames.length ? ` — changed: ${changedNames.join(", ")}` : "") +
          (added.length ? ` — new: ${added.join(", ")}` : "") +
          (removed.length ? ` — gone: ${removed.join(", ")}` : ""),
      );
    }
  } finally {
    viewReloading = false;
    if (viewAgain) {
      viewAgain = false;
      viewTimer = setTimeout(() => void reloadViews(root), QUIET_MS);
    }
  }
}

/**
 * The shared code a view can be running: `_` files under views/, and those
 * of each project that has views — `views/<project>/` may import
 * `workflows/<project>/_*.ts`, which this watcher would otherwise never see.
 * Only those projects, so an edit to another folder's helper leaves view
 * reloading alone; the two watchers keep separate flags for that reason.
 */
function hashViewShared(root: string): Map<string, string> {
  const out = hashShared(root);
  if (!viewWorkflowsRoot) return out;
  for (const project of new Bun.Glob("*").scanSync({ cwd: root, onlyFiles: false })) {
    const dir = `${viewWorkflowsRoot}/${project}`;
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    for (const [rel, hash] of hashShared(dir)) out.set(`workflows/${project}/${rel}`, hash);
  }
  return out;
}

/** Current contents of every `_`-prefixed module, by path. */
function hashShared(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const glob = new Bun.Glob("**/_*.{ts,js}");
  for (const rel of glob.scanSync({ cwd: root })) {
    if (!basename(rel).startsWith("_")) continue;
    try {
      out.set(rel, Bun.hash(readFileSync(`${root}/${rel}`, "utf8")).toString(36));
    } catch {
      // A file that vanished between the scan and the read counts as changed,
      // which the caller works out from it being absent from this map.
    }
  }
  return out;
}

/**
 * Whether the shared code on disk has moved away from the copy in memory.
 *
 * `stale` is the first file that has: one edited since this process first had
 * it, or one removed, which a workflow still importing it would keep using
 * from the cache. Either leaves new workflow code able to run against an old
 * helper, and switches reloading off.
 *
 * `added` is the files this process has never had. Those are safe, and they
 * are the common case: a push that brings a new folder with its own `_`
 * helper. A path the cache has never seen cannot be served from it, so the
 * first import reads the disk like anything else. Treating it as stale, as
 * this used to, switched reloading off for every new folder of workflows.
 */
function sharedDrift(
  known: Map<string, string>,
  now: Map<string, string>,
): { stale?: string; added: string[] } {
  const added: string[] = [];
  for (const [file, hash] of now) {
    const had = known.get(file);
    if (had === undefined) added.push(file);
    else if (had !== hash) return { stale: file, added };
  }
  for (const file of known.keys()) if (!now.has(file)) return { stale: file, added };
  return { added };
}
