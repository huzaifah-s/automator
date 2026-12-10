import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { basicAuth } from "hono/basic-auth";
import { checkDemoConfig, demoGuard, isDemo } from "./demo.ts";
import { HTTPException } from "hono/http-exception";
import { logger as httpLogger } from "hono/logger";
import { store } from "../core/db.ts";
import { callersOf, flowFor, traceRun } from "../core/flow.ts";
import { log } from "../core/logger.ts";
import { acceptDelivery, deliver } from "../core/inbox.ts";
import { noteDelivery } from "../core/quiet.ts";
import { alertRejection } from "../core/alerts.ts";
import { queuedCount, runningCount, runWorkflow } from "../core/runner.ts";
import { timingSafeEqual } from "../core/verify.ts";
import { nextRunFor, scheduleWorkflow, unscheduleWorkflow } from "../core/scheduler.ts";
import { allPauses, isEnabled, isPaused, pause, pausedInfo, resume } from "../core/pause.ts";
import {
  deleteSecret,
  secretStoreReady,
  secretValue,
  setSecret,
  storedSecretKeys,
} from "../core/secret-store.ts";
import {
  credentialReady,
  credentialRef,
  credentialRequirements,
  deleteCredential,
  fieldKey,
  getCredential,
  listCredentials,
  saveCredential,
  testCredential,
  type CredentialStatus,
} from "../core/credentials.ts";
import { PROVIDERS, isProviderId, providerIds, type Provider } from "../core/providers.ts";
import {
  allTables,
  getTable,
  table as dataTable,
  type ColumnDef,
  type LoadedTable,
} from "../core/tables.ts";
import {
  deleteVariable,
  listVariables,
  setVariable,
  variableValue,
} from "../core/variables.ts";
import {
  buildViewCtx,
  entryList,
  resolveControls,
  viewRegistry,
  type EntryChange,
  type LoadedView,
  type Panel,
} from "../core/views.ts";
import {
  createViewLink,
  deleteViewLink,
  noteViewLinkUse,
  resolveViewLink,
  viewLinks,
} from "../core/view-links.ts";
import type { ViewLinkRecord } from "../core/types.ts";
import type { Registry } from "../core/loader.ts";
import { planReplay, workflowsBlockedBy } from "./inspect.ts";
import { createMcpRouter, opsConnector } from "./mcp.ts";
import { tablesConnector } from "./mcp-tables.ts";
import { agentByName, allAgents, processConnections, profileTools } from "../core/agents.ts";
import {
  createMcpToken,
  identify,
  tokenPath,
  deleteMcpToken,
  isAudience,
  isScope,
  listMcpTokens,
  mcpTokenById,
  renameMcpToken,
  updateMcpTokenAccess,
  updateMcpTokenGrants,
  tokenGrants,
  type McpAudience,
  type McpGrant,
} from "../core/mcp-tokens.ts";
import {
  agentConnectors,
  agentOf,
  allConnectors,
  connectorFor,
  grantRef,
  registerConnector,
  describeGrant,
  grantToolList,
  splitList,
  validateGrant,
  validateGrants,
} from "../connectors/index.ts";
import type { LoadedWorkflow, RunRecord, WebhookDecision } from "../core/types.ts";
import {
  credentialFormPage,
  credentialsPage,
  tablePage,
  tablesPage,
  type TableSummary,
  variablesPage,
  mcpTokensPage,
  mcpTokenPage,
  agentsPage,
  agentPage,
  DEFAULT_RANGE,
  DEFAULT_RANGE_MS,
  executionsPage,
  providerPickerPage,
  rangeSpan,
  runPage,
  secretFormPage,
  unauthorizedPage,
  publicViewPage,
  viewAppPage,
  viewPage,
  viewsPage,
  workflowPage,
  workflowsPage,
  type CredentialView,
  type McpTokenView,
  type McpTokenDraft,
  type ConnectionChoice,
  type ProviderView,
  type RunRange,
  type SecretView,
} from "./views.ts";

const RUN_STATUSES = ["success", "failed", "running", "skipped"];

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** A `YYYY-MM-DD` field as a UTC instant, or null if it is not a real date. */
function utcDay(value: string, endOfDay: boolean): number | null {
  if (!DATE_ONLY.test(value)) return null;
  const ms = Date.parse(`${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Resolves the executions tab's window from `?range=` and the two `?from=`
 * `?to=` date fields, which win when either is set — their presence *is* the
 * custom range, so a chip that clears them is enough to leave it.
 *
 * The dates are read as **UTC** days because the tables print timestamps with
 * `toISOString()`: the day you type has to mean the day you can see, and the
 * zone the server happens to run in is not on the screen anywhere.
 *
 * An absent or unparseable `?range=` lands on the default window rather than
 * on all of time: the tab has to open on something, and the widest possible
 * list is the one least likely to be the question. "All time" is still a chip,
 * it just has to be asked for by name — which is why it carries the key "all"
 * and not the empty string.
 */
function resolveRange(q: { range: string; from: string; to: string }): RunRange {
  let since = utcDay(q.from, false);
  let until = utcDay(q.to, true);

  if (since !== null || until !== null) {
    // A backwards range is a typo, not a request for nothing.
    if (since !== null && until !== null && since > until) {
      [since, until] = [utcDay(q.to, false)!, utcDay(q.from, true)!];
      [q.from, q.to] = [q.to, q.from];
    }
    return {
      key: "custom",
      from: since === null ? "" : q.from,
      to: until === null ? "" : q.to,
      since: since ?? undefined,
      until: until ?? undefined,
    };
  }

  // An unknown key is not a window anybody asked for, so it falls back to the
  // default the same way an absent one does.
  const key = rangeSpan(q.range) === undefined ? DEFAULT_RANGE : q.range;
  const span = rangeSpan(key)!;
  // "all" spans zero, which is no lower bound — not a zero-length window.
  return { key, from: "", to: "", since: span ? Date.now() - span : undefined };
}

export function createApp(registry: Registry): Hono {
  const app = new Hono();
  // The same default index.ts uses; the flow reader needs the directory the
  // files were loaded from, and a LoadedWorkflow only carries the relative path.
  const workflowsDir = process.env.WORKFLOWS_DIR ?? "./workflows";

  if (process.env.LOG_LEVEL === "debug") app.use("*", httpLogger());

  // First, so it stands in front of every route — webhooks and MCP included,
  // which are registered before the dashboard's own auth. See demo.ts.
  if (isDemo()) {
    checkDemoConfig();
    app.use("*", demoGuard(registry));
  }

  /* ---------------------------------------------------------- liveness */

  app.get("/healthz", (c) =>
    c.json({
      ok: true,
      // Counted the way everything else counts them: what actually runs on its
      // own right now, which is neither the number of files nor the number the
      // files enable.
      workflows: registry.enabled().length,
      paused: allPauses().size,
      uptime: process.uptime(),
      // The concurrency cap is invisible from the outside otherwise: a queue
      // that never drains looks exactly like a quiet runner.
      running: runningCount(),
      queued: queuedCount(),
      // Accepted webhooks that have not finished. Steady state is 0; a number
      // that stays up is deliveries being recorded and never settled.
      inbox: store.pendingDeliveryCount(),
      // Not "connected" — there is no connection to have. Tokens that exist,
      // and when one of them was last used by anything.
      mcp: {
        tokens: store.mcpTokenCount() + (process.env.MCP_TOKEN ? 1 : 0),
        lastUsed: store.mcpLastSeen() === null ? null : new Date(store.mcpLastSeen()!).toISOString(),
      },
    }),
  );

  /* ----------------------------------------------------------- webhooks */

  // Registered before the auth middleware: webhook callers authenticate with
  // WEBHOOK_SECRET, not with the dashboard's basic-auth credentials.
  app.all("/hooks/:path{.*}", async (c) => {
    const path = c.req.param("path");
    const method = c.req.method;
    const matched = registry.byHook(path, method === "HEAD" ? "GET" : method);
    // A handshake answers on any method on its path, because Meta verifies a
    // callback URL with a GET and then delivers events to the same URL with a
    // POST. Only consulted when nothing claimed this exact method — an exact
    // match always wins, so this can never divert a real delivery.
    const wf = matched ?? registry.byHandshake(path);
    // What that fallback is allowed to do: answer a handshake, and nothing
    // else. A request that turns out not to be one is still unhandled.
    const handshakeOnly = !matched;

    if (!wf || wf.trigger.kind !== "webhook") {
      return c.json({ error: `No workflow handles ${method} /hooks/${path}` }, 404);
    }

    /**
     * Counts a delivery that will never become a run, so the dashboard can say
     * why a webhook workflow looks like it was never called. Only reachable
     * once `wf` resolved — an unclaimed path is a 404 above and is recorded
     * nowhere, which is what keeps a URL scanner from writing a row per guess.
     */
    const reject = (reason: string, detail?: string | null) => {
      store.recordRejection({ workflow: wf.name, path, reason, detail });
      // Not awaited: the caller's 401 does not wait on a chat message, and an
      // alert channel that hangs must not hold a request socket open. The
      // cooldown in alerts.ts is what keeps a scanner hammering a known path
      // from becoming a message per attempt.
      alertRejection(wf, path, reason, detail);
    };

    // Read the body once, as text. A verifier recomputes an HMAC over exactly
    // the bytes that arrived, so parsing first and re-serialising would never
    // match; the parse below works from this same string.
    let raw = "";
    if (method !== "GET" && method !== "HEAD") {
      try {
        raw = await c.req.raw.text();
      } catch (err) {
        // The stream broke before the body arrived: the caller hung up, or a
        // proxy cut it. The message says which, and is safe to store — it is
        // ours, not the body's. Bun's wording alone ("The connection was
        // closed.") reads as if something here closed it, so the detail says
        // what actually happened and what it costs: nothing was lost on this
        // side, and a sender that got no answer retries — which is what makes
        // a handful of these harmless and a steady stream of them a network
        // problem in front of the runner.
        const why = err instanceof Error ? err.message : String(err);
        log.warn(`Body for ${wf.name} unreadable — ${why}`);
        reject(
          "unreadable body",
          `${why} The sender (or a proxy between us) dropped the connection before ` +
            "the whole request arrived, so there was nothing to run. Senders retry an " +
            "unanswered delivery; this matters only if it keeps happening.",
        );
        return c.json({ error: "Could not read request body" }, 400);
      }
    }

    // Before the auth gate, and it has to be: a handshake is by definition the
    // request that arrives before the shared secret exists on the far side.
    // The hole that opens is closed by the handshake function itself — see
    // WebhookHandshake in types.ts, and metaVerification/mondayChallenge for
    // what "authenticates itself" means in each case.
    if (wf.trigger.handshake) {
      let reply: string | Record<string, unknown> | undefined;
      try {
        reply = await wf.trigger.handshake({
          method,
          query: c.req.query(),
          body: raw,
          headers: c.req.raw.headers,
        });
      } catch (err) {
        // Same treatment as a verifier that throws: the caller gets a 401
        // either way, and the reason is ours to read.
        const why = err instanceof Error ? err.message : String(err);
        log.warn(`Handshake for ${wf.name} threw — ${why}`);
        reject("handshake failed", why);
        return c.json({ error: "Unauthorized" }, 401);
      }

      if (reply !== undefined) {
        log.info(`Answered a ${method} verification handshake for ${wf.name}`);
        // Verbatim, with nothing wrapped around it. That is the entire point:
        // Meta compares the body to the challenge it sent, byte for byte.
        return typeof reply === "string" ? c.text(reply) : c.json(reply);
      }
    }

    // Not a handshake, and nothing else on this path handles this method.
    if (handshakeOnly) {
      return c.json({ error: `No workflow handles ${method} /hooks/${path}` }, 404);
    }

    if (wf.trigger.verify) {
      let ok = false;
      let thrown: string | null = null;
      try {
        ok = await wf.trigger.verify({ body: raw, headers: c.req.raw.headers });
      } catch (err) {
        // A verifier that throws is a failed check, not a 500: the caller
        // gets the same 401 either way, and the reason is ours to read.
        thrown = err instanceof Error ? err.message : String(err);
        log.warn(`Verifier for ${wf.name} threw — ${thrown}`);
      }
      if (!ok) {
        log.warn(`Rejected webhook for ${wf.name}: failed verification`);
        // The thrown message is the whole diagnostic where there is one — "the
        // token is not set" and "that signature is wrong" are the same 401 to
        // the caller and completely different problems to the operator. A
        // verifier that simply returned false has nothing to add, and saying
        // more would be inventing it.
        reject("failed verification", thrown);
        return c.json({ error: "Unauthorized" }, 401);
      }
    } else {
      // `secret: false` is an explicit opt-out, not an absent override: a route
      // whose caller is a person following a link cannot carry the shared secret,
      // so that workflow authenticates the caller from its own payload instead.
      const expected =
        wf.trigger.secret === false
          ? undefined
          : (wf.trigger.secret ?? process.env.WEBHOOK_SECRET);
      if (expected) {
        const provided =
          c.req.header("x-automator-secret") ??
          c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ??
          c.req.query("secret") ??
          "";
        if (!timingSafeEqual(provided, expected)) {
          log.warn(`Rejected webhook for ${wf.name}: bad secret`);
          // No detail: the only thing there is to say is what was sent, and
          // that is a guess at a secret, which is not going in the database.
          reject(provided === "" ? "no secret supplied" : "bad secret");
          return c.json({ error: "Unauthorized" }, 401);
        }
      }
    }

    let input: unknown;
    try {
      input = method === "GET" ? c.req.query() : await parseBody(raw, c.req.raw);
    } catch {
      reject("unparseable body", c.req.header("content-type") ?? null);
      return c.json({ error: "Could not parse request body" }, 400);
    }

    if (wf.trigger.schema) {
      const parsed = wf.trigger.schema.safeParse(input);
      if (!parsed.success) {
        // Which fields, not what was in them. A caller controls both, and only
        // one of the two is a thing worth keeping.
        reject(
          "validation failed",
          parsed.error.issues
            .slice(0, 8)
            .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
            .join("; "),
        );
        return c.json({ error: "Validation failed", issues: parsed.error.issues }, 422);
      }
      input = parsed.data;
    }

    // Every door check has passed, so whatever was turning callers away is no
    // longer turning them away. Stamped here rather than inferred later from a
    // delivery record: only the async branch below writes to the inbox, and a
    // sync hook would otherwise keep alarming about a problem it no longer has.
    // A no-op — matching no rows — for any workflow with nothing outstanding,
    // which is nearly all of them nearly all of the time.
    store.resolveRejections(wf.name);
    // The same moment is the proof that the sender is still calling, which is
    // what the quiet-webhook check measures. Before the filter, because an
    // ignored delivery proves it just as well.
    noteDelivery(wf);

    /*
     * The last gate, and the only one that is about the payload rather than
     * the caller. Everything above decides whether this delivery is allowed
     * in; this decides whether there is anything behind it worth a run.
     *
     * Placed before acceptDelivery on purpose. A "noop" run status would have
     * tidied the run list and paid for it anyway — the inbox row, the log
     * lines, the concurrency slot, and for a workflow with onOverlap: "queue"
     * a place in the queue ahead of the delivery that *does* matter. The whole
     * value is in not starting.
     *
     * Applies to sync hooks too. A caller waiting on a result is still owed
     * the truth that nothing ran, and it is cheaper to tell it here.
     */
    if (wf.trigger.filter) {
      let decision: WebhookDecision = true;
      try {
        decision = await wf.trigger.filter(input);
      } catch (err) {
        // Fails towards running. A predicate that throws is a bug in workflow
        // code, and the two ways of being wrong are not symmetrical: a run
        // nobody needed costs a row, and a delivery dropped on a broken
        // predicate costs the work and leaves a counter that says it was
        // deliberate. The same stance as the reachability probe in webhooks.ts
        // — a diagnostic that decides things is worse than the fault it finds.
        log.warn(
          `Filter for ${wf.name} threw — running the delivery anyway: ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }

      if (decision !== true) {
        store.recordIgnored({ workflow: wf.name, reason: decision });
        log.debug(`Ignored a delivery for ${wf.name} — ${decision}`);
        // 200 rather than 202: 202 means "accepted, will act on it later",
        // which is exactly what did not happen. Any 2xx settles it for a
        // provider; what matters is that it is not a retryable status, because
        // this delivery will be declined identically every time.
        return c.json({ accepted: false, ignored: true, reason: decision, workflow: wf.name });
      }
    }

    // Async is the default: most providers time out or retry on a slow reply.
    if ((wf.trigger.respond ?? "async") === "async") {
      // Written down before the 202 goes back, so a restart between the
      // acknowledgement and the run finishes the delivery afterwards instead
      // of losing work the caller was told had been accepted.
      //
      // Only the async branch records. A sync caller is still holding the
      // connection: it sees the failure and decides for itself, and a delivery
      // replayed after a restart would produce a result nobody is waiting for.
      const accepted = acceptDelivery(wf, method, path, raw, input);

      if (accepted.kind === "duplicate") {
        log.info(`Duplicate webhook for ${wf.name} — already accepted, not running it again`);
        return c.json({ accepted: true, duplicate: true, workflow: wf.name }, 202);
      }

      queueMicrotask(() =>
        accepted.kind === "recorded"
          ? void deliver(wf, accepted.id, input)
          : void runWorkflow(wf, { input, trigger: "webhook" }),
      );
      return c.json({ accepted: true, workflow: wf.name }, 202);
    }

    const outcome = await runWorkflow(wf, { input, trigger: "webhook" });
    return c.json(
      {
        runId: outcome.runId,
        status: outcome.status,
        result: outcome.result ?? null,
        error: outcome.error?.message ?? null,
      },
      outcome.status === "failed" ? 500 : 200,
    );
  });

  /* ----------------------------------------------------------------- mcp */

  // Registered before the auth middleware for the same reason /hooks is: an
  // agent authenticates with MCP_TOKEN, not with the dashboard's basic-auth
  // credentials. Unset, the router answers 503 rather than opening.
  // Before "/mcp", so the more specific path wins: Hono matches in
  // registration order and "/mcp" would otherwise swallow "/mcp/tables".
  // The runner's own tools are connectors like any platform's, built here
  // because they read the loaded workflows. A token gets them by grant.
  registerConnector(opsConnector(registry));
  registerConnector(tablesConnector);
  // One router for a token's own /mcp/<id>, whatever it is for; the shared
  // /mcp is the runner's endpoint and refuses an agent's token.
  const opsMcp = createMcpRouter();
  const sharedMcp = createMcpRouter({ refuseAgents: true });
  // The old single-purpose path: the same router, narrowed to the tables
  // grant, so a client set up for it sees exactly what it always saw.
  const tablesMcp = createMcpRouter({ only: "tables", here: "the data-table MCP", serverName: "automator-tables" });
  app.route("/mcp/tables", tablesMcp);

  /**
   * Each agent's shared path, /mcp/<agent name>, for a client set up before
   * tokens had URLs of their own and for an in-process token
   * (`agentConnection`), which has no id. The same router again, narrowed to
   * that agent's grant. Made on first use and kept by name: the
   * router reads the agent's tools per request, so a reload of the agent
   * needs no new router.
   */
  const agentRouters = new Map<string, ReturnType<typeof createMcpRouter>>();
  const agentRouter = (name: string, label: string) => {
    let r = agentRouters.get(name);
    if (!r) {
      r = createMcpRouter({ only: name, here: `the ${label} agent's MCP`, serverName: `automator-${name}` });
      agentRouters.set(name, r);
    }
    return r;
  };

  /** Hands a request to a sub-router at "/", with its method, headers and body as they arrived. */
  const handOver = (router: { fetch(req: Request): Response | Promise<Response> }, c: { req: { url: string; raw: Request } }) => {
    const url = new URL(c.req.url);
    url.pathname = "/";
    return router.fetch(new Request(url, c.req.raw));
  };

  /**
   * A token's own URL, /mcp/<id> — the one to give a client.
   *
   * Nothing is served here that the shared paths do not serve: the request
   * goes to whichever endpoint the token is for, unchanged, and that endpoint
   * checks the token again as it always does. What this route adds is that
   * the header must be the token the URL names. A token pasted under another
   * token's URL is refused rather than served, because a config whose URL says
   * one token and whose header carries another is a mix-up, and finding out
   * from the wrong tool list is the worst way to find out.
   *
   * A request with no valid token learns nothing about which ids exist: it
   * gets the same 401 as anywhere else. MCP_TOKEN has no id and no URL of
   * its own — it is the way back in and uses the shared paths.
   */
  app.all("/mcp/:id", async (c) => {
    // An agent's name, not a token id: its shared path. An agent's name can
    // never look like an id (defineAgent refuses eight hex characters).
    const agent = agentByName(c.req.param("id"));
    if (agent) return handOver(agentRouter(agent.name, agent.label), c);

    const presented =
      c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? c.req.header("x-mcp-token") ?? "";
    const identity = identify(presented);
    if (!identity) {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } }, 401, {
        "WWW-Authenticate": "Bearer",
      });
    }
    const id = c.req.param("id");
    if (identity.id !== id) {
      return c.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32001,
            message: identity.id
              ? `This URL is for another token. "${identity.label}" has its own: ${tokenPath(identity.id)}`
              : `"${identity.label}" has no URL of its own — connect it to /mcp, /mcp/tables or an agent's /mcp/<agent>.`,
          },
        },
        403,
      );
    }
    // Whatever its grants bring — operations, tables, Telegram, an agent —
    // is served by the one router.
    return handOver(opsMcp, c);
  });

  app.route("/mcp", sharedMcp);

  /**
   * Running a view and rendering it.
   *
   * `load()` is workflow-shaped code written by hand, so it can throw, and the
   * decision about what that means is made here rather than in the view: a
   * dashboard page shows the error, because somebody is standing in front of it
   * who can fix it, and a shared page shows nothing of the sort — a stack trace
   * on a public URL is a description of the inside of this server.
   */
  /*
   * `queries()` and not `query()`, because a `multi` control renders a row of
   * checkboxes that all submit under the same name — `query()` hands back only
   * the first of them, which would silently reduce every tickbox row to its
   * topmost ticked box. Every other control still reads the first value; see
   * `resolveControls`.
   */
  const runView = async (
    def: LoadedView,
    query: Record<string, string | string[] | undefined>,
    opts: { isPublic: boolean; link?: ViewLinkRecord | null },
  ): Promise<{ panels: Panel[]; controls: Record<string, string> }> => {
    const controls = resolveControls(def, query);
    try {
      const panels = await def.load(buildViewCtx(def, controls, opts));
      return { panels, controls };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      log.error(`View "${def.name}" failed to load — ${detail}`);
      return {
        controls,
        panels: [
          {
            kind: "note",
            title: "This view could not be built",
            body: opts.isPublic
              ? "Something went wrong building this page. Whoever shared it with you can see why."
              : detail,
          },
        ],
      };
    }
  };

  /* ------------------------------------------------------- shared views */

  /*
   * A view over a share link.
   *
   * Registered *above* the auth block deliberately, so it reads in this file
   * the way it behaves: this is the one dashboard-adjacent route the password
   * does not cover, and the token in the path is the whole of its access.
   *
   * Four things are load-bearing and each one looks removable:
   *
   *   - The view name comes out of the row, never out of the URL. A link
   *     minted for the finance view cannot be aimed at another one.
   *   - `shareable` is re-read from the file on every request, so setting it
   *     back to false revokes every link at once without anybody having to
   *     remember which were handed out.
   *   - An unknown token, an expired one, a deleted view and a view that
   *     stopped being shareable all answer the same bare 404. Telling the
   *     holder of a dead link which of those it was tells somebody who should
   *     not have it that it was once real.
   *   - `noindex` on the response as well as in the document, because a link
   *     pasted into a chat gets fetched by things that never parse the HTML.
   */
  /** The tables a view's links may write to that are actually loaded, in the file's order. */
  const entryTables = (def: LoadedView): { table: LoadedTable; label: string }[] =>
    entryList(def).flatMap(({ table, label }) => {
      const loaded = getTable(table);
      return loaded ? [{ table: loaded, label }] : [];
    });

  const renderPublicView = async (
    c: any,
    link: ViewLinkRecord,
    def: LoadedView,
    extra: { error?: string | null; tab?: string; editId?: string; status?: number } = {},
  ) => {
    const token = c.req.param("token");
    const { panels, controls } = await runView(def, c.req.queries(), { isPublic: true, link });

    // The tab comes from the querystring and is only ever a *choice among*
    // the view's own entry tables — an unknown one falls back to the first.
    const tables = entryTables(def);
    const asked = extra.tab ?? c.req.query("t") ?? "";
    const active = (tables.find((t) => t.table.name === asked) ?? tables[0])?.table;
    // An edit only ever opens on the active tab's table, so an id from one
    // table cannot be read through another's form. A failed write says which
    // row it was editing itself; a GET carries it in the querystring.
    const editId = extra.tab !== undefined ? extra.editId : c.req.query("edit");
    const editing = active && editId ? dataTable(active.name).get(editId) : null;

    c.header("X-Robots-Tag", "noindex, nofollow");
    // A shared page is a live read of the database, and a proxy holding a copy
    // of somebody's ledger is not a caching win worth having.
    c.header("Cache-Control", "no-store");
    return c.html(
      publicViewPage({
        view: def,
        panels,
        controls,
        path: `/v/${token}`,
        entry: active
          ? {
              label: link.label,
              tables: tables.map(({ table, label }) => ({
                table,
                label,
                recent: dataTable(table.name).query({ limit: 5 }),
              })),
              active: active.name,
              editing: editing && !editing.deleted_at ? editing : null,
              error: extra.error ?? null,
            }
          : null,
      }) as any,
      extra.status ?? 200,
    );
  };

  app.get("/v/:token", async (c) => {
    const link = resolveViewLink(c.req.param("token"));
    const def = link ? viewRegistry.get(link.view) : undefined;
    if (!link || !def || !def.shareable) return c.notFound();

    noteViewLinkUse(link.id);
    if (def.app && def.appScript) {
      c.header("X-Robots-Tag", "noindex, nofollow");
      c.header("Cache-Control", "no-store");
      return c.html(
        viewAppPage({
          view: def,
          // Read per request, so an edit to the script is live on the next
          // load without the view reloader having to know about it.
          script: await Bun.file(def.appScript).text(),
          base: `/v/${c.req.param("token")}`,
          label: link.label,
        }) as any,
      );
    }
    return renderPublicView(c, link, def);
  });

  /*
   * What a view's app reads — `app.data()`, with the same read-only ctx and
   * the same checks as the page itself. A failure says only that it failed:
   * the holder of a link does not get the stack.
   */
  app.get("/v/:token/data", async (c) => {
    const link = resolveViewLink(c.req.param("token"));
    const def = link ? viewRegistry.get(link.view) : undefined;
    if (!link || !def || !def.shareable || !def.app) return c.notFound();
    c.header("X-Robots-Tag", "noindex, nofollow");
    c.header("Cache-Control", "no-store");
    try {
      const ctx = buildViewCtx(def, resolveControls(def, c.req.queries()), { isPublic: true, link });
      return c.json(await def.app.data(ctx));
    } catch (err) {
      log.error(`View "${def.name}" app data failed — ${err instanceof Error ? err.message : err}`);
      return c.json({ error: "This page could not be loaded. Whoever shared it with you can see why." }, 500);
    }
  });

  /*
   * Writing through a share link — the one way a person without the
   * dashboard's credentials adds a row.
   *
   * Every check the read route makes, plus one: the table must be named in
   * the view file's `entry`, re-read on every request. The table name in the
   * path is only ever *tested against* that list; it never widens it. So a
   * link minted for the baby view cannot write to `expenses` by editing the
   * URL, and taking a table out of `entry` stops every link writing to it on
   * the next request. Anything that fails a check answers the same bare 404
   * as a dead link, for the reason the read route gives.
   *
   * The rows go in through the same `rowFromForm` and table client as the
   * Tables tab, stamped with the link's label so the table says who logged
   * what. Deleting is the Tables tab's soft delete: a mistake made from a
   * phone is restorable from the dashboard.
   */
  const entryTarget = (token: string, name: string) => {
    const link = resolveViewLink(token);
    const def = link ? viewRegistry.get(link.view) : undefined;
    if (!link || !def || !def.shareable) return null;
    if (!entryList(def).some((e) => e.table === name)) return null;
    const table = getTable(name);
    return table ? { link, def, table } : null;
  };

  /*
   * The view's own `canWrite`, asked after `entryTarget` has said yes. It can
   * only refuse: a table `entryTarget` turned away never gets this far, and
   * an allowed write still goes through the table client's validation. A
   * throw refuses with a bare sentence and the detail goes to the log, the
   * way a failing `data()` does.
   */
  const refusal = async (
    target: { link: ViewLinkRecord; def: LoadedView; table: LoadedTable },
    op: EntryChange["op"],
    id: string | null,
    values: Record<string, unknown> | null,
  ): Promise<string | null> => {
    const { link, def, table } = target;
    if (!def.canWrite) return null;
    const row = id ? dataTable(table.name).get(id) : null;
    try {
      const ctx = buildViewCtx(def, resolveControls(def, {}), { isPublic: true, link });
      const why = await def.canWrite(ctx, { table: table.name, op, row: row && !row.deleted_at ? row : null, values });
      return why ? String(why) : null;
    } catch (err) {
      log.error(`View "${def.name}" canWrite failed — ${err instanceof Error ? err.message : err}`);
      return "This change could not be checked, so it was not saved.";
    }
  };

  /*
   * A view with an app writes through the JSON routes below, never these
   * form routes: its link page is the app, so the panels these redraw on an
   * error are a page its links were never meant to show — `load()` is the
   * dashboard's, and may not narrow itself to the link holder. They answer
   * the same bare 404 as any other route a link may not use.
   */
  const formTarget = (token: string, name: string) => {
    const target = entryTarget(token, name);
    return target && !target.def.app ? target : null;
  };

  const backToTab = (token: string, table: string) => `/v/${token}?t=${encodeURIComponent(table)}`;

  app.post("/v/:token/rows/:table", async (c) => {
    const target = formTarget(c.req.param("token"), c.req.param("table"));
    if (!target) return c.notFound();
    const { link, def, table } = target;
    try {
      const values = rowFromForm(table, await c.req.parseBody());
      const refused = await refusal(target, "insert", null, values);
      if (refused) throw new Error(refused);
      const { row } = dataTable(table.name).insert(values, {
        writtenBy: `link:${link.label}`,
        ifExists: "error",
      });
      log.info(`Row ${row.id} added to ${table.name} through share link "${link.label}"`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return renderPublicView(c, link, def, { error: message, tab: table.name, status: 400 });
    }
    return c.redirect(backToTab(c.req.param("token"), table.name), 303);
  });

  app.post("/v/:token/rows/:table/:id", async (c) => {
    const target = formTarget(c.req.param("token"), c.req.param("table"));
    if (!target) return c.notFound();
    const { link, def, table } = target;
    try {
      const values = rowFromForm(table, await c.req.parseBody());
      const refused = await refusal(target, "update", c.req.param("id"), values);
      if (refused) throw new Error(refused);
      dataTable(table.name).update(c.req.param("id"), values, {
        writtenBy: `link:${link.label}`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return renderPublicView(c, link, def, {
        error: message,
        tab: table.name,
        editId: c.req.param("id"),
        status: 400,
      });
    }
    return c.redirect(backToTab(c.req.param("token"), table.name), 303);
  });

  app.post("/v/:token/rows/:table/:id/delete", async (c) => {
    const target = formTarget(c.req.param("token"), c.req.param("table"));
    if (!target) return c.notFound();
    const { link, def, table } = target;
    const refused = await refusal(target, "delete", c.req.param("id"), null);
    if (refused) return renderPublicView(c, link, def, { error: refused, tab: table.name, status: 403 });
    if (!dataTable(table.name).remove(c.req.param("id"))) {
      return renderPublicView(c, link, def, {
        error: "That entry is already deleted, or was never there.",
        tab: table.name,
        status: 400,
      });
    }
    log.info(`Row ${c.req.param("id")} deleted from ${table.name} through share link "${link.label}"`);
    return c.redirect(backToTab(c.req.param("token"), table.name), 303);
  });

  /*
   * The same three writes for a view's app, in JSON. Same `entryTarget`, same
   * table client, same stamp — only the shapes differ: the body is the API's
   * own units (money in cents, dates as YYYY-MM-DD), because a script is not a
   * person typing "42.50", and the answer is `{ row }` or `{ error }` rather
   * than a redirect.
   */
  const jsonBody = async (c: any): Promise<Record<string, unknown>> => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("expected a JSON object");
    return body as Record<string, unknown>;
  };

  app.post("/v/:token/api/rows/:table", async (c) => {
    const target = entryTarget(c.req.param("token"), c.req.param("table"));
    if (!target) return c.notFound();
    const { link, table } = target;
    try {
      const values = await jsonBody(c);
      const refused = await refusal(target, "insert", null, values);
      if (refused) return c.json({ error: refused }, 403);
      const { row } = dataTable(table.name).insert(values, {
        writtenBy: `link:${link.label}`,
        ifExists: "error",
      });
      log.info(`Row ${row.id} added to ${table.name} through share link "${link.label}"`);
      return c.json({ row });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/v/:token/api/rows/:table/:id", async (c) => {
    const target = entryTarget(c.req.param("token"), c.req.param("table"));
    if (!target) return c.notFound();
    const { link, table } = target;
    try {
      const values = await jsonBody(c);
      const refused = await refusal(target, "update", c.req.param("id"), values);
      if (refused) return c.json({ error: refused }, 403);
      const row = dataTable(table.name).update(c.req.param("id"), values, {
        writtenBy: `link:${link.label}`,
      });
      return c.json({ row });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/v/:token/api/rows/:table/:id/delete", async (c) => {
    const target = entryTarget(c.req.param("token"), c.req.param("table"));
    if (!target) return c.notFound();
    const { link, table } = target;
    const refused = await refusal(target, "delete", c.req.param("id"), null);
    if (refused) return c.json({ error: refused }, 403);
    if (!dataTable(table.name).remove(c.req.param("id"))) {
      return c.json({ error: "That entry is already deleted, or was never there." }, 400);
    }
    log.info(`Row ${c.req.param("id")} deleted from ${table.name} through share link "${link.label}"`);
    return c.json({ ok: true });
  });

  /* --------------------------------------------------------------- auth */

  const user = process.env.DASHBOARD_USER;
  const pass = process.env.DASHBOARD_PASS;
  // A demo is public on purpose; a password left in its environment would
  // only put a prompt in front of the thing being shown.
  if (user && pass && !isDemo()) {
    const credentials = basicAuth({ username: user, password: pass });

    // basicAuth throws its own 401 with an octet-stream body, which a browser
    // cannot render for a top-level navigation — a dismissed prompt then looks
    // like the site is unreachable. Re-dress it as HTML, keeping the
    // WWW-Authenticate header that is what makes the prompt appear at all.
    const auth: MiddlewareHandler = async (c, next) => {
      try {
        return await credentials(c, next);
      } catch (err) {
        if (!(err instanceof HTTPException) || err.status !== 401) throw err;
        const challenge = err.getResponse().headers.get("www-authenticate");
        return c.html(
          unauthorizedPage() as any,
          401,
          challenge ? { "WWW-Authenticate": challenge } : undefined,
        );
      }
    };

    // "/runs" and "/workflows" are listed alongside their wildcards: a bare
    // "/runs/*" does not match "/runs" itself, and the executions tab lives
    // there.
    for (const p of [
      "/",
      "/runs",
      "/runs/*",
      "/workflows",
      "/workflows/*",
      "/credentials",
      "/credentials/*",
      "/secrets",
      "/secrets/*",
      "/mcp-tokens",
      "/mcp-tokens/*",
      "/agents",
      "/agents/*",
      // Both of these were missing, which left the Variables tab — and every
      // write route on it — reachable without the dashboard's credentials.
      // Tables holds data rather than configuration, so the same omission
      // would be worse here.
      "/variables",
      "/variables/*",
      "/tables",
      "/tables/*",
      // The Views tab is a dashboard tab like any other. The one route that is
      // deliberately absent from this list is "/v/*" — a share link is its own
      // credential, and putting it behind the dashboard password as well would
      // make the whole feature pointless.
      "/views",
      "/views/*",
      "/api/*",
    ])
      app.use(p, auth);
  } else if (!isDemo()) {
    log.warn("DASHBOARD_USER / DASHBOARD_PASS are not set — the dashboard is public");
  }

  /* ---------------------------------------------------------- dashboard */

  /** Workflows blocked by an unconnected credential — see server/inspect.ts. */
  const blockedWorkflows = () => workflowsBlockedBy(registry);

  app.get("/", (c) =>
    c.html(
      workflowsPage(
        registry.all(),
        nextRunFor,
        store.recentRunsPerWorkflow(12),
        store.statusCountsSince(Date.now() - DEFAULT_RANGE_MS),
        store.workflowVersions(),
        blockedWorkflows(),
        store.rejectionTotals(),
        allPauses(),
      ) as any,
    ),
  );

  // The executions tab. Both filters are optional and validated here rather
  // than in the view, so an unknown ?status= widens to "everything" instead of
  // rendering a tab that can only ever be empty.
  app.get("/runs", (c) => {
    const asked = c.req.query("status") ?? "";
    const status = RUN_STATUSES.includes(asked) ? asked : "";
    const range = resolveRange({
      range: c.req.query("range") ?? "",
      from: c.req.query("from") ?? "",
      to: c.req.query("to") ?? "",
    });

    // A run stores a workflow name and not the folder it came from, so the
    // folder filter is resolved to the names currently in it. `/` is the top
    // level, which has no name of its own; an unknown folder widens to all,
    // the same as an unknown status does.
    const choices = registry.all().map((w) => ({ name: w.name, folder: w.folder }));
    const askedFolder = c.req.query("folder") ?? "";
    const inFolder = choices.filter((w) => (w.folder ?? "/") === askedFolder);
    const folder = inFolder.length > 0 ? askedFolder : "";
    // Kept only while it is inside the chosen folder. A workflow left over
    // from another one would answer every query with nothing, which reads as
    // a broken page rather than as two filters disagreeing.
    const picked = registry.get(c.req.query("workflow") ?? "");
    const workflow = picked && (!folder || (picked.folder ?? "/") === folder) ? picked.name : "";

    const limit = 100;
    const window = {
      since: range.since,
      until: range.until,
      workflow,
      workflows: folder ? inFolder.map((w) => w.name) : undefined,
    };
    // Counted over the window rather than a fixed 24h, so the numbers above
    // the list describe the list. The status filter is deliberately left out —
    // the cards *are* the statuses — so the total is summed back here, and the
    // list's own total picks the one card the status filter narrowed it to.
    const counts = store.statusCounts(window);
    const matching = status
      ? (counts[status] ?? 0)
      : Object.values(counts).reduce((a, b) => a + b, 0);

    return c.html(
      executionsPage(
        store.filteredRuns({ status, ...window }, limit),
        { status, workflow, folder, range },
        counts,
        choices,
        runningCount(),
        {
          limit,
          matching,
          // The same counts the cards are drawn from, so the badge and the
          // list can never disagree — narrowing to one workflow narrows the
          // badge with it.
          failedMatching: counts.failed ?? 0,
        },
      ) as any,
    );
  });

  // "/workflows" is not a page of its own — the workflows tab is the index.
  app.get("/workflows", (c) => c.redirect("/", 302));

  app.get("/workflows/:name", (c) => {
    const wf = registry.get(c.req.param("name"));
    if (!wf) return c.notFound();
    return c.html(
      workflowPage(
        wf,
        nextRunFor(wf.name),
        store.statsForWorkflow(wf.name),
        store.runsForWorkflow(wf.name, 40),
        store.workflowVersions().get(wf.name),
        blockedWorkflows().get(wf.name) ?? [],
        store.rejectionsFor(wf.name),
        store.lastPoll(wf.name),
        store.ignoredFor(wf.name),
        pausedInfo(wf.name),
        flowFor(wf, workflowsDir),
        callersOf(wf.name, registry.all(), workflowsDir),
      ) as any,
    );
  });

  /**
   * Zeroes a workflow's rejection counters. Not gated behind DASHBOARD_WRITE:
   * this is observational data like a run record, not a credential, and the
   * button exists so a fixed route stops showing red forever.
   */
  app.post("/workflows/:name/rejections/clear", (c) => {
    const wf = registry.get(c.req.param("name"));
    if (!wf) return c.notFound();
    const cleared = store.clearRejections(wf.name);
    log.info(`Cleared ${cleared} rejection counter(s) for ${wf.name}`);
    return c.redirect(`/workflows/${wf.name}`, 303);
  });

  /*
   * The pause switch: stop this workflow firing on its own, and start it again.
   *
   * Not gated behind DASHBOARD_WRITE, and the reason is what that flag is
   * actually for. It decides whether a *browser* may put a credential into the
   * encrypted store — a value, typed by a person, that outlives the process.
   * This writes no value and configures nothing; it is the same category as
   * Run now and Resume, which have never been gated: operational control over
   * whether runs happen, expressed as a row that says "off". A deployment that
   * does not want strangers touching either of those wants
   * DASHBOARD_USER/DASHBOARD_PASS, which covers both — see README.
   *
   * The scheduler is updated here rather than being made to consult the pause
   * on every tick, so that a paused workflow has no timer at all and the "next
   * run" on the page is the truth. Both calls are idempotent.
   */
  /**
   * Where a switch sends you back to. The form carries it, because the same
   * two buttons appear on the list and on the workflow page and each should
   * leave you where you were — and only these two destinations exist, so an
   * unrecognised value goes to the list rather than anywhere a caller chose.
   */
  const switchedBack = (body: Record<string, unknown>, name: string) =>
    body["back"] === "workflow" ? `/workflows/${name}` : "/";

  app.post("/workflows/:name/pause", async (c) => {
    const wf = registry.get(c.req.param("name"));
    if (!wf) return c.notFound();

    const body = await c.req.parseBody();
    // Trimmed to nothing when the box was left empty; db.ts redacts and caps it.
    const note = ((body["note"] as string | undefined) ?? "").trim() || null;
    if (!pause(wf, note)) {
      // enabled: false in the file. There is nothing for a pause to subtract
      // from, and writing a row that changes nothing would be a button that
      // lies about what it did.
      return c.text(
        `${wf.name} is already disabled in workflows/${wf.file} (enabled: false). ` +
          `The dashboard can switch a workflow off, never on — change the file.`,
        409,
      );
    }
    unscheduleWorkflow(wf.name);
    return c.redirect(switchedBack(body, wf.name), 303);
  });

  app.post("/workflows/:name/resume", async (c) => {
    const wf = registry.get(c.req.param("name"));
    if (!wf) return c.notFound();
    const body = await c.req.parseBody();
    resume(wf.name);
    // Only if the file agrees. Resuming restores what the file says rather
    // than overriding it, so one that reads enabled: false stays without a
    // timer — and the page keeps saying so.
    if (isEnabled(wf)) scheduleWorkflow(wf);
    return c.redirect(switchedBack(body, wf.name), 303);
  });

  app.post("/workflows/:name/run", async (c) => {
    const wf = registry.get(c.req.param("name"));
    if (!wf) return c.notFound();
    const outcome = await runWorkflow(wf, { trigger: "manual" });
    return c.redirect(outcome.runId ? `/runs/${outcome.runId}` : "/", 303);
  });

  app.get("/runs/:id", (c) => {
    const run = store.getRun(c.req.param("id"));
    if (!run) return c.notFound();
    const steps = store.stepsForKey(run.checkpoint_key ?? run.id);
    // The graph is of the workflow as it is now; a run of an older version
    // still lays over it as far as the names still match.
    const wf = registry.get(run.workflow);
    const flow = wf ? flowFor(wf, workflowsDir) : null;
    return c.html(
      runPage(
        run,
        store.logsForRun(run.id),
        steps,
        store.callsForRun(run.id),
        store.childRuns(run.id),
        wf && flow ? { wf, flow, trace: traceRun(flow, steps, run.id) } : null,
      ) as any,
    );
  });

  // Re-runs a failed workflow against the same checkpoint key, so every step
  // that already succeeded is reused instead of repeated.
  app.post("/runs/:id/resume", async (c) => {
    const run = store.getRun(c.req.param("id"));
    if (!run) return c.notFound();

    const wf = registry.get(run.workflow);
    if (!wf) return c.text(`Workflow "${run.workflow}" no longer exists`, 409);

    const outcome = await runWorkflow(wf, {
      trigger: "manual",
      checkpointKey: run.checkpoint_key ?? run.id,
      resumedFrom: run.id,
    });
    return c.redirect(outcome.runId ? `/runs/${outcome.runId}` : `/runs/${run.id}`, 303);
  });

  // Replays a run against its original input, with a *fresh* checkpoint key:
  // it redoes the work, where resume skips past whatever already succeeded.
  app.post("/runs/:id/replay", async (c) => {
    const plan = planReplay(registry, c.req.param("id"));
    if ("error" in plan) return c.text(plan.error, plan.code);

    const outcome = await runWorkflow(plan.wf, {
      trigger: "manual",
      input: plan.input,
      replayedFrom: plan.run.id,
    });
    return c.redirect(outcome.runId ? `/runs/${outcome.runId}` : `/runs/${plan.run.id}`, 303);
  });

  /* -------------------------------------------------------- credentials */

  /*
   * The one part of the dashboard that writes, and the only one gated by a
   * flag. DASHBOARD_WRITE is the switch that decides whether "the dashboard is
   * read-only" still holds for this deployment: off, the tab renders exactly
   * the same page with no buttons on it.
   *
   * The reason to allow it at all is narrower than convenience. A credential
   * typed into this form goes from a person straight into the encrypted store.
   * Every other route into the store — the CLI, the API — means whoever is
   * driving handles the raw value on the way past, and when that is an agent
   * writing workflow code, the credential ends up in a transcript. This form
   * is the only path where it does not.
   */
  const writable = process.env.DASHBOARD_WRITE === "1";
  if (writable) log.warn("DASHBOARD_WRITE=1 — credentials can be changed from the browser");

  /** Blocks a write route when the flag is off, rather than hiding the button. */
  const requireWrite = (c: any) =>
    writable
      ? null
      : c.text(
          "The dashboard is read-only. Set DASHBOARD_WRITE=1 to change credentials here, " +
            "or use `bun run secret` and the API.",
          403,
        );

  const providerView = (id: string): ProviderView => {
    const p = PROVIDERS[id as keyof typeof PROVIDERS] as Provider;
    return {
      id,
      label: p.label,
      blurb: p.blurb,
      docs: p.docs,
      envNamesForPrimary: Object.values(p.envMap ?? {}),
      fields: Object.entries(p.fields).map(([name, f]) => ({
        name,
        label: f.label,
        secret: f.secret !== false,
        optional: f.optional === true,
        set: false,
        placeholder: f.placeholder,
        help: f.help,
      })),
    };
  };

  /**
   * A stored credential as the browser is allowed to see it. Secret fields
   * report only whether a value exists; non-secret ones — a hostname, a port —
   * carry their value, because an edit form you cannot read is not one.
   */
  const credentialView = (status: CredentialStatus): CredentialView => {
    const { row, provider } = status;
    const requiredBy = credentialRequirements()
      .filter((r) => r.provider === row.provider && r.id === row.id)
      .map((r) => r.file)
      .filter((f): f is string => f !== null);

    return {
      provider: row.provider,
      id: row.id,
      folder: row.folder,
      platform: provider?.label ?? null,
      primary: row.is_primary === 1,
      envNames: row.is_primary === 1 ? Object.values(provider?.envMap ?? {}) : [],
      missing: status.missing,
      testedAt: row.tested_at,
      testOk: row.test_ok === null ? null : row.test_ok === 1,
      testDetail: row.test_detail,
      requiredBy,
      fields: Object.entries(provider?.fields ?? {}).map(([name, f]) => {
        const stored = secretValue(fieldKey(row.provider, row.id, name));
        return {
          name,
          label: f.label,
          secret: f.secret !== false,
          optional: f.optional === true,
          set: stored !== undefined,
          value: f.secret === false ? stored : undefined,
          placeholder: f.placeholder,
          help: f.help,
        };
      }),
    };
  };

  /** Loose secrets are the rows no credential owns. */
  const looseSecrets = (): SecretView[] =>
    store
      .secretMeta()
      .filter((r) => r.owner === null)
      .map((r) => ({ key: r.key, folder: r.folder, updatedAt: r.updated_at }));

  const knownFolders = (): string[] => {
    const set = new Set<string>();
    for (const row of store.credentialRows()) if (row.folder) set.add(row.folder);
    for (const r of store.secretMeta()) if (r.folder) set.add(r.folder);
    return [...set].sort();
  };

  /** Declared by a workflow with nothing stored for it yet. */
  const wantedCredentials = () => {
    const have = new Set(store.credentialRows().map((r) => credentialRef(r.provider, r.id)));
    const seen = new Map<string, { provider: string; id: string; requiredBy: string[] }>();
    for (const r of credentialRequirements()) {
      const ref = credentialRef(r.provider, r.id);
      if (have.has(ref)) continue;
      const entry = seen.get(ref) ?? { provider: r.provider, id: r.id, requiredBy: [] };
      if (r.file) entry.requiredBy.push(r.file);
      seen.set(ref, entry);
    }
    return [...seen.values()].map((w) => ({ ...w, known: isProviderId(w.provider) }));
  };

  const renderCredentials = (c: any, error?: string) =>
    c.html(
      credentialsPage({
        credentials: listCredentials().map(credentialView),
        secrets: looseSecrets(),
        wanted: wantedCredentials(),
        writable,
        encryptionReady: secretStoreReady(),
        failedInWindow: store.statusCountsSince(Date.now() - DEFAULT_RANGE_MS).failed ?? 0,
        workflowCount: registry.all().length,
        error: error ?? null,
      }) as any,
      error ? 400 : 200,
    );

  app.get("/credentials", (c) => renderCredentials(c));

  /* --------------------------------------------------------- variables */

  const renderVariables = (c: any, error?: string, status: 200 | 400 = 200) => {
    const editKey = c.req.query("edit");
    const rows = listVariables().map((v) => ({
      key: v.key,
      value: v.value,
      note: v.note,
      updatedAt: v.updated_at,
    }));
    return c.html(
      variablesPage({
        variables: rows,
        writable,
        failedInWindow: store.statusCountsSince(Date.now() - DEFAULT_RANGE_MS).failed ?? 0,
        workflowCount: registry.all().length,
        unconnected: wantedCredentials().length,
        editing: editKey ? (rows.find((r) => r.key === editKey) ?? null) : null,
        error: error ?? null,
      }) as any,
      status,
    );
  };

  /* ----------------------------------------------------------- mcp tokens */

  /*
   * The MCP tab. Minting a token needs BOTH DASHBOARD_WRITE=1 and a dashboard
   * that actually authenticates — which is a stricter bar than the Credentials
   * tab, deliberately.
   *
   * The reasoning there was that a credential typed into a form is a
   * credential that never passes through a transcript, and the flag exists so
   * a deployment can decline that trade. This is the mirror image: the form
   * *emits* a credential, for an endpoint that can trigger and replay
   * production workflows. On an unauthenticated dashboard that is not hygiene
   * with a flag on it, it is a public "give me an API key" button.
   */
  const dashboardAuthenticated = Boolean(user && pass);
  const publicUrl = process.env.PUBLIC_URL?.replace(/\/+$/, "") || null;

  /** The stored scope for display. Unreadable means "all", as identify() has it. */
  const parseTokenTables = (raw: string | null): string[] | null => {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) && parsed.length ? parsed.map(String) : null;
    } catch {
      return null;
    }
  };

  const tokenView = (t: ReturnType<typeof listMcpTokens>[number]): McpTokenView => {
    // What the token reaches, from the same rule identify() applies: its
    // stored grants, or — minted before grants — the grant its kind implies.
    const grants = tokenGrants(t);
    const tablesGrant = grants.find((g) => g.connector === "tables");
    const grantTables = tablesGrant?.limits["tables"];
    // An agent's token — stored as one, or an `assistant` row from before
    // agents, read as the grant on it. Shown even when the agent is not
    // loaded now, so the page can say so rather than call it something else.
    const stored = isAudience(t.audience) ? t.audience : "ops";
    const agentName = agentOf(grants) ?? (stored === "agent" || stored === "assistant" ? grants[0]?.connector ?? null : null);
    const agentConnector = agentName ? connectorFor(agentName) : undefined;
    return {
      id: t.id,
      name: t.name,
      scope: isScope(t.scope) ? t.scope : "full",
      prefix: t.prefix,
      createdAt: t.created_at,
      lastUsedAt: t.last_used_at,
      lastClient: t.last_client,
      calls: t.calls,
      tables: tablesGrant
        ? Array.isArray(grantTables) ? grantTables.map(String) : null
        : parseTokenTables(t.tables),
      hasTables: Boolean(tablesGrant),
      audience: agentName ? "agent" : stored,
      agent: agentName
        ? {
            name: agentName,
            label: agentConnector?.label ?? agentName,
            description: agentConnector?.blurb ?? "Not loaded on this server now — it reaches nothing until it is.",
            loaded: Boolean(agentConnector),
          }
        : null,
      grants: grants.map(describeGrant),
      grantValues: grants.map((g) => ({ ref: grantRef(g), limits: g.limits })),
    };
  };
  const tokenViews = (): McpTokenView[] => listMcpTokens().map(tokenView);

  /** The loaded tables as the token forms offer them. */
  const tablePicks = () =>
    allTables().map((t) => ({ name: t.name, folder: t.folder, description: t.description ?? null }));

  /**
   * What a token can be given, one box each: the runner's own connectors
   * once, and a platform's once per credential of that platform — connected
   * or not, so the form explains why one cannot be picked rather than hiding
   * it.
   */
  const connectionChoices = (): ConnectionChoice[] => {
    const credentials = listCredentials();
    return allConnectors().flatMap((k): ConnectionChoice[] => {
      const base = {
        label: k.label,
        blurb: k.blurb,
        fields: k.limits.fields,
        tools: k.tools.map((t) => (k.prefix ? `${k.prefix}_${t.name}` : t.name)),
      };
      if (!k.provider) return [{ ...base, ref: k.id, id: null, ready: true }];
      return credentials
        .filter((s) => s.row.provider === k.provider)
        .map((s) => ({ ...base, ref: `${k.id}:${s.row.id}`, id: s.row.id, ready: s.missing.length === 0 }));
    });
  };

  /** The loaded agents, as the create form offers them: what a token can be for. */
  const agentChoices = () =>
    agentConnectors().map((k) => ({ name: k.id, label: k.label, description: k.blurb, tools: k.tools.length }));

  const renderMcp = (
    c: any,
    opts: {
      created?: { name: string; token: string; audience: McpAudience; id: string } | null;
      error?: string;
      status?: 200 | 400;
      draft?: McpTokenDraft;
    } = {},
  ) =>
    c.html(
      mcpTokensPage({
        tokens: tokenViews(),
        writable,
        authenticated: dashboardAuthenticated,
        dataTables: tablePicks(),
        draft: opts.draft ?? null,
        connections: connectionChoices(),
        agents: agentChoices(),
        envToken: Boolean(process.env.MCP_TOKEN),
        publicUrl,
        created: opts.created ?? null,
        failedInWindow: store.statusCountsSince(Date.now() - DEFAULT_RANGE_MS).failed ?? 0,
        workflowCount: registry.all().length,
        unconnected: wantedCredentials().length,
        error: opts.error ?? null,
      }) as any,
      opts.status ?? 200,
    );

  /**
   * A new token's plaintext, held for the one GET the create form redirects
   * to. Creating answers with a redirect like every other form, so a refresh
   * re-reads the page instead of posting again — answering the POST with the
   * page itself minted one more token per refresh (2026-11-05: three tokens
   * from one create). The plaintext is still never stored or put in a URL:
   * the URL carries a random handle, the first GET takes the entry out, and
   * an entry nobody fetched is dropped after HANDOFF_MS. In memory only, so a
   * restart in between loses it — create another.
   */
  const handoffs = new Map<string, { created: { name: string; token: string; audience: McpAudience; id: string }; until: number }>();
  const HANDOFF_MS = 5 * 60_000;
  const takeHandoff = (key: string | undefined) => {
    const now = Date.now();
    for (const [k, v] of handoffs) if (v.until < now) handoffs.delete(k);
    if (!key) return null;
    const entry = handoffs.get(key);
    handoffs.delete(key);
    return entry?.created ?? null;
  };

  // `?agent=<name>` opens the form with that agent picked — the Agents tab's
  // "create a token" link. `?created=<handle>` is the redirect after a create.
  app.get("/mcp-tokens", (c) => {
    const created = takeHandoff(c.req.query("created"));
    if (created) return renderMcp(c, { created });
    const agent = c.req.query("agent");
    return renderMcp(
      c,
      agent && agentByName(agent)
        ? { draft: { name: "", audience: "agent", agent, scope: "read", tables: null, grants: [] } }
        : {},
    );
  });

  /**
   * The table boxes as the form sent them: null for "All tables", otherwise
   * the ticked names (possibly none, which the tables connector refuses with
   * a sentence). A form with no `tables_mode` is read from `tables` alone.
   */
  const tablePickFrom = (form: Record<string, unknown>): string[] | null => {
    const mode = String((Array.isArray(form.tables_mode) ? form.tables_mode[0] : form.tables_mode) ?? "");
    if (mode === "all") return null;
    const raw = form.tables;
    const names = (Array.isArray(raw) ? raw.map(String) : String(raw ?? "").split(/[\s,]+/))
      .map((n) => n.trim())
      .filter(Boolean);
    return mode === "pick" || names.length ? names : null;
  };

  /** A ticked box's value: `ops`, or `telegram_user:me` for a platform's credential. */
  const splitRef = (ref: string): { connector: string; credential?: string } => {
    const at = ref.indexOf(":");
    return at < 0 ? { connector: ref } : { connector: ref.slice(0, at), credential: ref.slice(at + 1) };
  };

  /** The limits a form sent for one ticked connection, as the connector's fields name them. */
  const limitsFromForm = (form: Record<string, unknown>, ref: string): Record<string, unknown> => {
    const connector = connectorFor(splitRef(ref).connector);
    const limits: Record<string, unknown> = {};
    for (const f of connector?.limits.fields ?? []) {
      // One tables grant per token, so its picker keeps its plain field names.
      limits[f.name] = f.kind === "tables" ? tablePickFrom(form) : splitList(form[`limit:${ref}:${f.name}`]);
    }
    return limits;
  };

  /**
   * The grants a token form asks for: one per ticked box, each with its
   * limits, and the form's access for every one of them.
   */
  const grantsFromForm = (form: Record<string, unknown>, access: string): McpGrant[] => {
    const picked = splitList(form.grant);
    if (picked.length === 0) throw new Error("Tick at least one thing this token can use.");
    return validateGrants(picked.map((ref) => ({ ...splitRef(ref), access, limits: limitsFromForm(form, ref) })));
  };

  app.post("/mcp-tokens", async (c) => {
    const denied = requireWrite(c);
    if (denied) return denied;
    if (!dashboardAuthenticated) {
      return c.text(
        "Set DASHBOARD_USER and DASHBOARD_PASS before creating an MCP token. This " +
          "dashboard is unauthenticated, and the token it would hand out can run " +
          "production workflows.",
        403,
      );
    }

    // `all: true` so ticked boxes (one name, several values) arrive as a list.
    const form = await c.req.parseBody({ all: true });
    const one = (v: unknown) => String((Array.isArray(v) ? v[0] : v) ?? "");
    const name = one(form.name).trim();
    const scope = one(form.scope) || "read";
    // Two kinds: a client using the runner's capabilities, ticked as boxes,
    // or one of the project's agents — `agent:<name>`. An agent token's one
    // grant is the agent, and nothing is ticked beside it.
    const picked = one(form.audience);
    const agent = picked.startsWith("agent:") ? picked.slice("agent:".length) : null;
    const audience: McpAudience = agent ? "agent" : "connections";
    const draft: McpTokenDraft = {
      name,
      audience,
      agent,
      scope: scope === "full" ? "full" : "read",
      tables: tablePickFrom(form),
      grants: splitList(form.grant).map((ref) => ({ ref, limits: limitsFromForm(form, ref) })),
    };
    const refuse = (error: string) => renderMcp(c, { error, status: 400, draft });

    if (!name) return refuse("A token needs a name.");
    if (!isScope(scope)) return refuse("Scope must be read or full.");

    let grants: McpGrant[];
    try {
      grants = agent ? validateGrants([{ connector: agent, access: scope }]) : grantsFromForm(form, scope);
      if (agent && !agentOf(grants)) throw new Error(`"${agent}" is not an agent on this server.`);
    } catch (err) {
      return refuse(err instanceof Error ? err.message : String(err));
    }

    const { token, id } = createMcpToken(name, scope, { audience, grants });
    // Redirected, so a refresh cannot mint another; see `handoffs`.
    takeHandoff(undefined);
    const handle = randomBytes(16).toString("hex");
    handoffs.set(handle, { created: { name, token, audience, id }, until: Date.now() + HANDOFF_MS });
    return c.redirect(`/mcp-tokens?created=${handle}`, 303);
  });

  /**
   * One token's page: what it reaches, its tools, how to connect it, and the
   * form that changes its access.
   */
  const renderToken = (
    c: any,
    row: NonNullable<ReturnType<typeof mcpTokenById>>,
    opts: { error?: string; status?: 200 | 400; saved?: boolean } = {},
  ) => {
    const view = tokenView(row);
    const tools = grantToolList(tokenGrants(row));
    return c.html(
      mcpTokenPage({
        token: view,
        dataTables: tablePicks(),
        tools,
        connections: connectionChoices(),
        writable,
        authenticated: dashboardAuthenticated,
        publicUrl,
        saved: opts.saved ?? false,
        error: opts.error ?? null,
        failedInWindow: store.statusCountsSince(Date.now() - DEFAULT_RANGE_MS).failed ?? 0,
        workflowCount: registry.all().length,
        unconnected: wantedCredentials().length,
        agents: listMcpTokens().filter((t) => t.last_used_at !== null).length,
      }) as any,
      opts.status ?? 200,
    );
  };

  app.get("/mcp-tokens/:id", (c) => {
    const row = mcpTokenById(c.req.param("id"));
    if (!row) return c.notFound();
    return renderToken(c, row, { saved: c.req.query("saved") === "1" });
  });

  app.post("/mcp-tokens/:id", async (c) => {
    const denied = requireWrite(c);
    if (denied) return denied;
    // Raising a token to full scope is as good as minting one, so it needs
    // the same thing minting does.
    if (!dashboardAuthenticated) {
      return c.text("Set DASHBOARD_USER and DASHBOARD_PASS before changing an MCP token.", 403);
    }
    const row = mcpTokenById(c.req.param("id"));
    if (!row) return c.notFound();

    const form = await c.req.parseBody({ all: true });
    const scope = String((Array.isArray(form.scope) ? form.scope[0] : form.scope) ?? "");
    if (!isScope(scope)) {
      return renderToken(c, row, { error: "Scope must be read or full.", status: 400 });
    }
    // A form without the field (a script, an older page) leaves the name be.
    const rawName = Array.isArray(form.name) ? form.name[0] : form.name;
    const name = rawName === undefined ? row.name : String(rawName).trim();
    if (!name) return renderToken(c, row, { error: "A token needs a name.", status: 400 });
    if (name.length > 40) return renderToken(c, row, { error: "A name is at most 40 characters.", status: 400 });
    // The whole set again, from the form: a box unticked drops that grant,
    // and the access applies to every one, as on creation. An operations,
    // data-table or assistant token minted before grants becomes a grants
    // token here — the same tools until something is ticked differently. An
    // agent's token stays that agent's: only its access changes.
    const agent = tokenView(row).agent;
    try {
      if (agent) {
        updateMcpTokenGrants(row.id, validateGrants([{ connector: agent.name, access: scope }]), "agent");
      } else {
        updateMcpTokenGrants(row.id, grantsFromForm(form, scope));
      }
    } catch (err) {
      return renderToken(c, row, { error: err instanceof Error ? err.message : String(err), status: 400 });
    }
    if (name !== row.name) renameMcpToken(row.id, name);
    return c.redirect(`/mcp-tokens/${row.id}?saved=1`, 303);
  });

  app.post("/mcp-tokens/:id/delete", (c) => {
    const denied = requireWrite(c);
    if (denied) return denied;
    deleteMcpToken(c.req.param("id"));
    return c.redirect("/mcp-tokens", 303);
  });

  /* -------------------------------------------------------------- agents */

  /** An agent as its tab shows it — the loaded definition, and what reaches it. */
  const agentView = (name: string) => {
    const a = agentByName(name);
    if (!a) return null;
    return {
      name: a.name,
      label: a.label,
      description: a.description,
      file: a.file,
      instructions: a.instructions,
      tools: a.tools.map((t) => ({ name: t.name, description: t.description, write: t.access === "write" })),
      profiles: Object.keys(a.profiles ?? {}).map((p) => ({ name: p, tools: profileTools(a, p) })),
      tokens: listMcpTokens()
        .filter((t) => tokenView(t).agent?.name === a.name)
        .map((t) => ({
          id: t.id,
          name: t.name,
          scope: (isScope(t.scope) ? t.scope : "full") as "read" | "full",
          lastUsedAt: t.last_used_at,
          calls: t.calls,
        })),
      local: processConnections(a.name),
    };
  };
  const shellCounts = () => ({
    failedInWindow: store.statusCountsSince(Date.now() - DEFAULT_RANGE_MS).failed ?? 0,
    workflowCount: registry.all().length,
    unconnected: wantedCredentials().length,
    agents: listMcpTokens().filter((t) => t.last_used_at !== null).length,
  });

  app.get("/agents", (c) =>
    c.html(
      agentsPage({
        ...shellCounts(),
        list: allAgents().flatMap((a) => agentView(a.name) ?? []),
        publicUrl,
      }) as any,
    ),
  );

  app.get("/agents/:name", (c) => {
    const view = agentView(c.req.param("name"));
    if (!view) return c.notFound();
    return c.html(
      agentPage({
        ...shellCounts(),
        agent: view,
        agentCount: allAgents().length,
        publicUrl,
        canMint: writable && dashboardAuthenticated,
      }) as any,
    );
  });

  /* -------------------------------------------------------- data tables */

  /*
   * The Tables tab. Rows are editable here and columns are not — see
   * core/tables.ts for why that line is where it is.
   *
   * Deliberately *not* behind DASHBOARD_WRITE. That flag decides whether a
   * browser may put a credential into the encrypted store, which is a
   * different question from whether it may correct a misread receipt: gating
   * row editing on it would make the tab read-only by default and the feature
   * pointless. DASHBOARD_USER/DASHBOARD_PASS is what covers this, the same as
   * Run now, Resume, Replay and the pause switch.
   */

  /** Summary counts for the tiles on the index. */
  const summarise = (def: LoadedTable): TableSummary => {
    const client = dataTable(def.name);
    const hasReview = def.columns.needs_review?.kind === "bool";
    const newest = client.query({ limit: 1, order: { column: "updated_at", direction: "desc" } });
    return {
      table: def,
      rows: client.count(),
      review: hasReview
        ? client.count({ where: [{ column: "needs_review", op: "=", value: true }] })
        : null,
      newest: newest[0]?.updated_at ?? null,
    };
  };

  /**
   * One submitted form as row values.
   *
   * Two conversions happen here and nowhere else, because this is the only
   * boundary with a person on the other side of it:
   *
   *   - **money** is typed as a decimal and stored as minor units. Every other
   *     way into the table takes cents and refuses a decimal outright, which
   *     is what stops "42.50" being stored as 42 sen; a form field is the one
   *     place the intent is unambiguous, so it is the one place that converts.
   *   - **datetime-local** is a wall-clock string and the column is epoch
   *     milliseconds.
   *
   * An empty field is `null` for a nullable column and *absent* otherwise —
   * absent so the validator reports it as missing on an insert, and leaves it
   * untouched on an update.
   */
  const rowFromForm = (
    def: LoadedTable,
    form: Record<string, unknown>,
  ): Record<string, unknown> => {
    const values: Record<string, unknown> = {};

    for (const [name, col] of Object.entries(def.columns) as [string, ColumnDef][]) {
      if (col.kind === "bool") {
        values[name] = form[name] !== undefined;
        continue;
      }

      const raw = form[name];
      const text = typeof raw === "string" ? raw.trim() : "";
      if (text === "") {
        if (col.nullable) values[name] = null;
        continue;
      }

      switch (col.kind) {
        case "money": {
          const amount = Number(text.replace(/[, ]/g, ""));
          if (!Number.isFinite(amount)) throw new Error(`${name}: "${text}" is not an amount`);
          // Rounding is safe here in a way it is not on the API: the form
          // states its units, so a fractional cent is a typo rather than an
          // ambiguity about which unit was meant.
          values[name] = Math.round(amount * 100);
          break;
        }
        case "int":
        case "real": {
          const n = Number(text);
          if (!Number.isFinite(n)) throw new Error(`${name}: "${text}" is not a number`);
          values[name] = col.kind === "int" ? Math.round(n) : n;
          break;
        }
        case "datetime": {
          const ms = Date.parse(text);
          if (Number.isNaN(ms)) throw new Error(`${name}: "${text}" is not a date and time`);
          values[name] = ms;
          break;
        }
        case "json":
          try {
            values[name] = JSON.parse(text);
          } catch {
            throw new Error(`${name}: that is not valid JSON`);
          }
          break;
        default:
          values[name] = text;
      }
    }

    return values;
  };

  const renderTable = (c: any, def: LoadedTable, error?: string | null, status = 200) => {
    const client = dataTable(def.name);
    const query = (c.req.query("q") ?? "").trim();
    const showDeleted = c.req.query("deleted") === "1";
    const editId = c.req.query("edit");

    const opts = {
      search: query || undefined,
      includeDeleted: showDeleted,
      limit: 500,
    };

    // The summary already knows how to count these, and computing them twice
    // in two shapes is how the tile and the page come to disagree.
    const summary = summarise(def);

    return c.html(
      tablePage({
        table: def,
        rows: client.query(opts),
        total: client.count({ search: opts.search, includeDeleted: showDeleted }),
        review: summary.review,
        newest: summary.newest,
        query,
        showDeleted,
        editing: editId ? client.get(editId) : null,
        error,
        failedInWindow: store.statusCountsSince(Date.now() - DEFAULT_RANGE_MS).failed ?? 0,
        workflowCount: registry.all().length,
        unconnected: wantedCredentials().length,
        tableCount: allTables().length,
      }) as any,
      status,
    );
  };

  app.get("/tables", (c) =>
    c.html(
      tablesPage({
        tables: allTables().map(summarise),
        failedInWindow: store.statusCountsSince(Date.now() - DEFAULT_RANGE_MS).failed ?? 0,
        workflowCount: registry.all().length,
        unconnected: wantedCredentials().length,
      }) as any,
    ),
  );

  app.get("/tables/:name", (c) => {
    const def = getTable(c.req.param("name"));
    if (!def) return c.notFound();
    return renderTable(c, def);
  });

  app.post("/tables/:name", async (c) => {
    const def = getTable(c.req.param("name"));
    if (!def) return c.notFound();
    try {
      // "error" rather than the default "ignore": somebody who filled in this
      // form meant to add a row, and silently handing back the one that
      // already had that key would look like the form did nothing.
      const { row } = dataTable(def.name).insert(rowFromForm(def, await c.req.parseBody()), {
        writtenBy: "dashboard",
        ifExists: "error",
      });
      log.info(`Row ${row.id} added to ${def.name} from the dashboard`);
    } catch (err) {
      return renderTable(c, def, err instanceof Error ? err.message : String(err), 400);
    }
    return c.redirect(`/tables/${def.name}`, 303);
  });

  app.post("/tables/:name/:id", async (c) => {
    const def = getTable(c.req.param("name"));
    if (!def) return c.notFound();
    try {
      dataTable(def.name).update(c.req.param("id"), rowFromForm(def, await c.req.parseBody()), {
        writtenBy: "dashboard",
      });
    } catch (err) {
      return renderTable(c, def, err instanceof Error ? err.message : String(err), 400);
    }
    return c.redirect(`/tables/${def.name}`, 303);
  });

  app.post("/tables/:name/:id/delete", (c) => {
    const def = getTable(c.req.param("name"));
    if (!def) return c.notFound();
    if (!dataTable(def.name).remove(c.req.param("id"))) {
      return renderTable(c, def, "That row is already deleted, or was never there.", 400);
    }
    return c.redirect(`/tables/${def.name}`, 303);
  });

  app.post("/tables/:name/:id/restore", (c) => {
    const def = getTable(c.req.param("name"));
    if (!def) return c.notFound();
    try {
      if (!dataTable(def.name).restore(c.req.param("id"))) {
        return renderTable(c, def, "That row is not deleted.", 400);
      }
    } catch (err) {
      return renderTable(c, def, err instanceof Error ? err.message : String(err), 400);
    }
    return c.redirect(`/tables/${def.name}?deleted=1`, 303);
  });

  /* -------------------------------------------------------------- views */

  /** Everything a view page needs for the tab badges. */
  const viewBadges = () => ({
    failedInWindow: store.statusCountsSince(Date.now() - DEFAULT_RANGE_MS).failed ?? 0,
    workflowCount: registry.all().length,
    unconnected: wantedCredentials().length,
    tableCount: allTables().length,
  });

  app.get("/views", (c) =>
    c.html(
      viewsPage({
        views: viewRegistry.all().map((view) => ({
          view,
          // Only links that would actually open. A revoked-by-expiry link is
          // not sharing, and counting it would report a view as shared when
          // nothing can read it.
          links: view.shareable
            ? viewLinks(view.name).filter((l) => !l.expires_at || l.expires_at > Date.now()).length
            : 0,
        })),
        ...viewBadges(),
      }) as any,
    ),
  );

  const renderView = async (
    c: any,
    def: LoadedView,
    extra: {
      created?: { label: string; url: string } | null;
      error?: string | null;
      status?: number;
    } = {},
  ) => {
    const { panels, controls } = await runView(def, c.req.queries(), { isPublic: false });
    return c.html(
      viewPage({
        view: def,
        panels,
        controls,
        links: def.shareable ? viewLinks(def.name) : [],
        // Same bar as minting an MCP token, and for the same reason: this form
        // emits a credential rather than consuming one.
        canShare: writable && Boolean(process.env.DASHBOARD_USER && process.env.DASHBOARD_PASS),
        created: extra.created ?? null,
        error: extra.error ?? null,
        ...viewBadges(),
      }) as any,
      extra.status ?? 200,
    );
  };

  app.get("/views/:name", async (c) => {
    const def = viewRegistry.get(c.req.param("name"));
    if (!def) return c.notFound();
    return renderView(c, def);
  });

  app.post("/views/:name/links", async (c) => {
    const def = viewRegistry.get(c.req.param("name"));
    if (!def) return c.notFound();

    /*
     * Three refusals, in the order they matter.
     *
     * The file's `shareable` is checked first and is not overridable from
     * here: the repository decides whether this view may ever be public, and
     * the dashboard only decides whether it is *right now*. Then the same two
     * gates the MCP token form has — a write flag and a dashboard password —
     * because both forms hand back a credential.
     */
    if (!def.shareable) {
      return renderView(c, def, {
        error:
          `"${def.name}" cannot be shared. Add shareable: true to ${def.file} if this view ` +
          `is meant to be readable without signing in.`,
        status: 403,
      });
    }
    if (!writable) {
      return renderView(c, def, {
        error: "Set DASHBOARD_WRITE=1 to create share links from the browser.",
        status: 403,
      });
    }
    if (!process.env.DASHBOARD_USER || !process.env.DASHBOARD_PASS) {
      return renderView(c, def, {
        error:
          "Set DASHBOARD_USER and DASHBOARD_PASS before creating a share link. Minting a " +
          "public URL from a dashboard anybody can open is not a thing this will do.",
        status: 403,
      });
    }

    const body = await c.req.parseBody();
    const label = String(body.label ?? "").trim().slice(0, 60);
    if (!label) {
      return renderView(c, def, { error: "Give the link a label.", status: 400 });
    }
    const days = Number(body.expires ?? "");
    const { token } = createViewLink(def.name, label, {
      expiresInDays: Number.isFinite(days) && days > 0 ? days : null,
    });

    const base = process.env.PUBLIC_URL?.replace(/\/+$/, "") || new URL(c.req.url).origin;
    return renderView(c, def, { created: { label, url: `${base}/v/${token}` } });
  });

  app.post("/views/:name/links/:id/delete", async (c) => {
    const def = viewRegistry.get(c.req.param("name"));
    if (!def) return c.notFound();
    if (!deleteViewLink(c.req.param("id"))) {
      return renderView(c, def, { error: "That link is already gone.", status: 400 });
    }
    return c.redirect(`/views/${def.name}`, 303);
  });

  app.get("/variables", (c) => renderVariables(c));

  app.post("/variables", async (c) => {
    const denied = requireWrite(c);
    if (denied) return denied;

    const form = await c.req.parseBody();
    const key = String(form.key ?? "").trim();
    const value = String(form.value ?? "").trim();
    const note = String(form.note ?? "").trim();

    try {
      setVariable(key, value, note || null);
    } catch (err) {
      // Back to the same page with the message, rather than a bare 400 — the
      // refusals here are the ones worth reading, and they explain what to do
      // instead ("put it in Secrets").
      return renderVariables(c, err instanceof Error ? err.message : String(err), 400);
    }

    // The name and nothing else, same as a secret write. A variable is not a
    // credential, but a log line is not the place to prove it either.
    log.info(`Variable ${key} was set from the dashboard`);
    return c.redirect("/variables", 303);
  });

  app.post("/variables/:key/delete", (c) => {
    const denied = requireWrite(c);
    if (denied) return denied;
    const key = c.req.param("key");
    if (!deleteVariable(key)) return renderVariables(c, `${key} was not stored.`, 400);
    log.info(`Variable ${key} was deleted from the dashboard`);
    return c.redirect("/variables", 303);
  });

  // Registered before "/credentials/:provider/:id" so a literal "new" is not
  // read as a platform name. No provider is called "new", but relying on that
  // rather than on the order would be relying on a coincidence.
  app.get("/credentials/new", (c) => {
    const denied = requireWrite(c);
    if (denied) return denied;
    return c.html(providerPickerPage(providerIds().map(providerView)) as any);
  });

  app.get("/credentials/new/:provider", (c) => {
    const denied = requireWrite(c);
    if (denied) return denied;
    const provider = c.req.param("provider");
    if (!isProviderId(provider)) return c.notFound();
    return c.html(
      credentialFormPage({
        provider: providerView(provider),
        suggestedId: c.req.query("id"),
        folders: knownFolders(),
      }) as any,
    );
  });

  app.get("/credentials/:provider/:id", (c) => {
    const denied = requireWrite(c);
    if (denied) return denied;
    const status = getCredential(c.req.param("provider"), c.req.param("id"));
    if (!status || !status.provider) return c.notFound();
    return c.html(
      credentialFormPage({
        provider: providerView(status.row.provider),
        existing: credentialView(status),
        folders: knownFolders(),
      }) as any,
    );
  });

  app.post("/credentials", async (c) => {
    const denied = requireWrite(c);
    if (denied) return denied;

    const body = await c.req.parseBody();
    const text = (name: string): string | undefined => {
      const value = body[name];
      return typeof value === "string" ? value : undefined;
    };

    const providerId = text("provider") ?? "";
    if (!isProviderId(providerId)) return c.notFound();
    const provider = PROVIDERS[providerId] as Provider;
    const id = (text("id") ?? "").trim();
    const folder = (text("folder") ?? "").trim();

    // A field the form did not send stays untouched — that is what makes
    // submitting an unchanged password placeholder keep the stored value
    // rather than blanking it. An empty *secret* box means "unchanged"; an
    // empty non-secret box means "clear it".
    const values: Record<string, string | undefined> = {};
    for (const [name, field] of Object.entries(provider.fields)) {
      const given = text(`f_${name}`);
      if (given === undefined) continue;
      if (field.secret !== false && given === "") continue;
      values[name] = given;
    }

    try {
      await saveCredential({
        provider: providerId,
        id,
        folder: folder || null,
        primary: body.primary === "1",
        values,
      });
    } catch (err) {
      const existing = getCredential(providerId, id);
      // Non-secret values come back so one bad field does not cost the rest.
      const submitted: Record<string, string> = { "@id": id, "@folder": folder };
      for (const [name, field] of Object.entries(provider.fields)) {
        if (field.secret !== false) continue;
        const given = text(`f_${name}`);
        if (given !== undefined) submitted[name] = given;
      }
      return c.html(
        credentialFormPage({
          provider: providerView(providerId),
          existing: existing?.provider ? credentialView(existing) : undefined,
          folders: knownFolders(),
          submitted,
          error: err instanceof Error ? err.message : String(err),
        }) as any,
        400,
      );
    }

    // Saving and connecting are the same act as far as anyone using this is
    // concerned, so the test runs here rather than waiting for a second click.
    await testCredential(providerId, id).catch(() => {});
    return c.redirect("/credentials", 303);
  });

  app.post("/credentials/:provider/:id/test", async (c) => {
    const denied = requireWrite(c);
    if (denied) return denied;
    const provider = c.req.param("provider");
    const id = c.req.param("id");
    if (!getCredential(provider, id)) return c.notFound();
    await testCredential(provider, id).catch(() => {});
    return c.redirect("/credentials", 303);
  });

  app.post("/credentials/:provider/:id/delete", (c) => {
    const denied = requireWrite(c);
    if (denied) return denied;
    deleteCredential(c.req.param("provider"), c.req.param("id"));
    return c.redirect("/credentials", 303);
  });

  /* ------------------------------------------------------ loose secrets */

  app.get("/secrets/new", (c) => {
    const denied = requireWrite(c);
    if (denied) return denied;
    return c.html(secretFormPage({ folders: knownFolders() }) as any);
  });

  app.get("/secrets/:key", (c) => {
    const denied = requireWrite(c);
    if (denied) return denied;
    const key = c.req.param("key");
    const row = store.secretMeta().find((r) => r.key === key && r.owner === null);
    if (!row) return c.notFound();
    return c.html(
      secretFormPage({ existingKey: key, folder: row.folder, folders: knownFolders() }) as any,
    );
  });

  app.post("/secrets", async (c) => {
    const denied = requireWrite(c);
    if (denied) return denied;

    const body = await c.req.parseBody();
    const key = typeof body.key === "string" ? body.key.trim() : "";
    const value = typeof body.value === "string" ? body.value : "";
    const folder = typeof body.folder === "string" ? body.folder.trim() : "";

    // A credential's fields are stored secrets too. Letting this form write one
    // directly would edit a credential from behind its own validation.
    const existing = store.secretMeta().find((r) => r.key === key);
    if (existing?.owner) {
      return c.html(
        secretFormPage({
          folders: knownFolders(),
          error: `${key} belongs to credential ${existing.owner} — edit it there.`,
        }) as any,
        400,
      );
    }

    // An empty value box on a secret that already exists means "keep it" — the
    // same contract the credential form uses for its password fields. Moving a
    // secret between folders is metadata, and making it cost a trip to the
    // password manager is how a value ends up mistyped or pasted from the
    // wrong place.
    if (existing && value === "") {
      store.secretSetFolder(key, folder || null);
      log.info(`Secret ${key} was moved to ${folder || "no folder"} from the dashboard`);
      return c.redirect("/credentials", 303);
    }

    try {
      await setSecret(key, value, { folder: folder || null });
      if (!folder) store.secretSetFolder(key, null);
    } catch (err) {
      return c.html(
        secretFormPage({
          existingKey: existing ? key : undefined,
          folder: folder || null,
          folders: knownFolders(),
          error: err instanceof Error ? err.message : String(err),
        }) as any,
        400,
      );
    }
    log.info(`Secret ${key} was set from the dashboard`);
    return c.redirect("/credentials", 303);
  });

  app.post("/secrets/:key/delete", (c) => {
    const denied = requireWrite(c);
    if (denied) return denied;
    const key = c.req.param("key");
    if (store.secretMeta().find((r) => r.key === key)?.owner) {
      return renderCredentials(c, `${key} belongs to a credential — delete that instead.`);
    }
    deleteSecret(key);
    log.info(`Secret ${key} was deleted from the dashboard`);
    return c.redirect("/credentials", 303);
  });

  /* ---------------------------------------------------------------- API */

  app.get("/api/workflows", (c) => {
    const versions = store.workflowVersions();
    const rejected = store.rejectionTotals();
    const ignored = store.ignoredTotals();
    const polls = store.lastPolls();
    return c.json(
      registry.all().map((w) => {
        const version = versions.get(w.name);
        const poll = polls.get(w.name);
        return {
          name: w.name,
          description: w.description ?? null,
          trigger: w.trigger,
          // Three fields rather than one, because there are genuinely two
          // switches and the interesting answer is the AND of them.
          // `enabled` is what the file says; `paused` is what an operator did
          // on the dashboard; `active` is whether it fires on its own now.
          enabled: w.enabled !== false,
          paused: isPaused(w.name),
          pausedAt: (() => {
            const p = pausedInfo(w.name);
            return p ? new Date(p.paused_at).toISOString() : null;
          })(),
          pauseNote: pausedInfo(w.name)?.note ?? null,
          active: isEnabled(w),
          file: w.file,
          // The file's own history: `version` is a hash of its source, and
          // `updatedAt` moves only when that hash does. Neither says anything
          // about runs — /api/runs is the place for those.
          version: w.hash,
          addedAt: version ? new Date(version.first_seen).toISOString() : null,
          updatedAt: version ? new Date(version.updated_at).toISOString() : null,
          nextRun: nextRunFor(w.name)?.toISOString() ?? null,
          // The last time a poll trigger looked, whether or not it found
          // anything. Null for every other trigger kind, and for a poll that
          // has not ticked since this process started. A poll deliberately
          // records no run when there is nothing new, so this is the only
          // field that distinguishes a quiet schedule from a stopped one.
          lastPoll: poll
            ? {
                at: new Date(poll.at).toISOString(),
                items: poll.items,
                fresh: poll.fresh,
                error: poll.error,
              }
            : null,
          // Deliveries turned away before a run existed, which is why they
          // cannot be counted from /api/runs. Null, not 0, when there have
          // never been any: "none ever" and "cleared" read the same otherwise.
          rejected: rejected.has(w.name)
            ? {
                count: rejected.get(w.name)!.count,
                lastAt: new Date(rejected.get(w.name)!.last_at).toISOString(),
              }
            : null,
          // Deliveries this workflow's own filter declined to run. Not a
          // problem like `rejected` is — it is the number that makes the run
          // count add up against the provider's delivery log. Null, not 0,
          // when there have never been any.
          ignored: ignored.has(w.name)
            ? {
                count: ignored.get(w.name)!.count,
                lastAt: new Date(ignored.get(w.name)!.last_at).toISOString(),
              }
            : null,
        };
      }),
    );
  });

  /** What a workflow's filter is declining to run, reason by reason. */
  app.get("/api/workflows/:name/ignored", (c) => {
    const wf = registry.get(c.req.param("name"));
    if (!wf) return c.json({ error: "Unknown workflow" }, 404);
    return c.json(
      store.ignoredFor(wf.name).map((r) => ({
        reason: r.reason,
        count: r.count,
        firstAt: new Date(r.first_at).toISOString(),
        lastAt: new Date(r.last_at).toISOString(),
      })),
    );
  });

  /**
   * The node graph read from the workflow's source — the same one the
   * workflow page draws. Static: what the code can do, not what a run did.
   */
  app.get("/api/workflows/:name/flow", (c) => {
    const wf = registry.get(c.req.param("name"));
    if (!wf) return c.json({ error: "Unknown workflow" }, 404);
    return c.json({
      ...flowFor(wf, workflowsDir),
      calledBy: callersOf(wf.name, registry.all(), workflowsDir),
    });
  });

  /** Why a workflow's hook is turning callers away, reason by reason. */
  app.get("/api/workflows/:name/rejections", (c) => {
    const wf = registry.get(c.req.param("name"));
    if (!wf) return c.json({ error: "Unknown workflow" }, 404);
    return c.json(
      store.rejectionsFor(wf.name).map((r) => ({
        reason: r.reason,
        detail: r.detail,
        count: r.count,
        firstAt: new Date(r.first_at).toISOString(),
        lastAt: new Date(r.last_at).toISOString(),
      })),
    );
  });

  app.post("/api/workflows/:name/run", async (c) => {
    const wf = registry.get(c.req.param("name"));
    if (!wf) return c.json({ error: "Unknown workflow" }, 404);

    const input = c.req.header("content-type")?.includes("json")
      ? await c.req.json().catch(() => ({}))
      : {};
    const outcome = await runWorkflow(wf, { input, trigger: "manual" });

    return c.json({
      runId: outcome.runId,
      status: outcome.status,
      result: outcome.result ?? null,
      error: outcome.error?.message ?? null,
    });
  });

  app.post("/api/runs/:id/resume", async (c) => {
    const run = store.getRun(c.req.param("id"));
    if (!run) return c.json({ error: "Unknown run" }, 404);
    const wf = registry.get(run.workflow);
    if (!wf) return c.json({ error: `Workflow "${run.workflow}" no longer exists` }, 409);

    const outcome = await runWorkflow(wf, {
      trigger: "manual",
      checkpointKey: run.checkpoint_key ?? run.id,
      resumedFrom: run.id,
    });
    return c.json({
      runId: outcome.runId,
      status: outcome.status,
      resumedFrom: run.id,
      result: outcome.result ?? null,
      error: outcome.error?.message ?? null,
    });
  });

  app.post("/api/runs/:id/replay", async (c) => {
    const plan = planReplay(registry, c.req.param("id"));
    if ("error" in plan) return c.json({ error: plan.error }, plan.code);

    const outcome = await runWorkflow(plan.wf, {
      trigger: "manual",
      input: plan.input,
      replayedFrom: plan.run.id,
    });
    return c.json({
      runId: outcome.runId,
      status: outcome.status,
      replayedFrom: plan.run.id,
      result: outcome.result ?? null,
      error: outcome.error?.message ?? null,
    });
  });

  /* ------------------------------------------------------------ secrets */

  /*
   * Write access to credentials, and the only write surface in the whole app
   * that isn't "start a run". It lives on /api and not on the dashboard on
   * purpose: the dashboard stays read-only, which is the thing that keeps a
   * browser from being able to break production.
   *
   * A write here lands in the running process, so it is live on the next run
   * with no restart at all. The CLI writes to the database instead and is
   * picked up by the refresh tick — same result, a few seconds later.
   *
   * No route returns a value. Reading a credential back over HTTP is not a
   * thing this needs to do, and not offering it is cheaper than guarding it.
   */

  app.get("/api/secrets", (c) => {
    const stored = new Set(storedSecretKeys());
    const rows = store.secretMeta().map((r) => ({
      key: r.key,
      source: "store" as const,
      updatedAt: r.updated_at,
      folder: r.folder,
      // `provider:id` when this row is one field of a credential — those are
      // edited through /api/credentials, which validates the whole bundle.
      credential: r.owner,
    }));

    // Rows the store holds but this process could not decrypt still exist and
    // should be visible — otherwise a wrong master key looks like a missing key.
    return c.json({
      encryptionReady: secretStoreReady(),
      secrets: rows.map((r) => ({ ...r, readable: stored.has(r.key) })),
    });
  });

  app.put("/api/secrets/:key", async (c) => {
    const key = c.req.param("key");
    const body = await c.req.json().catch(() => null);
    const value = (body as { value?: unknown } | null)?.value;
    const folder = (body as { folder?: unknown } | null)?.folder;

    if (typeof value !== "string") {
      return c.json({ error: "Body must be {\"value\": \"…\"}" }, 400);
    }

    const owner = store.secretMeta().find((r) => r.key === key)?.owner;
    if (owner) {
      return c.json(
        { error: `${key} is a field of credential ${owner} — use /api/credentials` },
        409,
      );
    }

    try {
      await setSecret(key, value, { folder: typeof folder === "string" ? folder : null });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }

    // The name only. The value is the one thing that must not come back out.
    log.info(`Secret ${key} was set over the API`);
    return c.json({ key, ok: true });
  });

  app.delete("/api/secrets/:key", (c) => {
    const key = c.req.param("key");
    const owner = store.secretMeta().find((r) => r.key === key)?.owner;
    if (owner) {
      return c.json(
        { error: `${key} is a field of credential ${owner} — delete that instead` },
        409,
      );
    }
    if (!deleteSecret(key)) return c.json({ error: "Not in the store" }, 404);

    log.info(`Secret ${key} was deleted over the API`);
    return c.json({ key, ok: true, fallsBackToEnv: secretValue(key) !== undefined });
  });

  /*
   * Variables over the API — configuration that is deliberately not a secret.
   *
   * The one place in this server where a stored value is returned in full, and
   * that is the distinction the whole store rests on: a board id you cannot
   * read back is not configuration. What keeps it honest is that the setter
   * refuses a name or a value that looks like a credential, so nothing that
   * needs hiding is supposed to be in here in the first place.
   */
  /*
   * Views over JSON.
   *
   * The panels a view builds are plain data — that is why no panel field is
   * ever a function — so the same `load()` that draws the page serves an agent
   * or a script without a second code path. Behind the dashboard's auth like
   * every other /api route; a share link reaches the HTML page and not this.
   */
  app.get("/api/views", (c) =>
    c.json(
      viewRegistry.all().map((v) => ({
        name: v.name,
        title: v.title,
        description: v.description ?? null,
        file: v.file,
        folder: v.folder,
        shareable: Boolean(v.shareable),
        controls: v.controls ?? {},
      })),
    ),
  );

  app.get("/api/views/:name", async (c) => {
    const def = viewRegistry.get(c.req.param("name"));
    if (!def) return c.json({ error: "no such view" }, 404);
    const { panels, controls } = await runView(def, c.req.queries(), { isPublic: false });
    return c.json({ name: def.name, title: def.title, controls, panels });
  });

  app.get("/api/variables", (c) =>
    c.json({
      variables: listVariables().map((v) => ({
        key: v.key,
        value: v.value,
        note: v.note,
        updatedAt: v.updated_at,
      })),
    }),
  );

  app.put("/api/variables/:key", async (c) => {
    const key = c.req.param("key");
    const body = await c.req.json().catch(() => null);
    const value = (body as { value?: unknown } | null)?.value;
    const note = (body as { note?: unknown } | null)?.note;

    if (typeof value !== "string") {
      return c.json({ error: 'Body must be {"value": "…"}' }, 400);
    }
    try {
      setVariable(key, value, typeof note === "string" ? note : null);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
    log.info(`Variable ${key} was set over the API`);
    return c.json({ key, ok: true });
  });

  app.delete("/api/variables/:key", (c) => {
    const key = c.req.param("key");
    if (!deleteVariable(key)) return c.json({ error: "Not stored" }, 404);
    log.info(`Variable ${key} was deleted over the API`);
    return c.json({ key, ok: true, fallsBackToEnv: variableValue(key) !== undefined });
  });

  /*
   * Credentials over the API. Same rule as secrets, one step further: a field
   * declared `secret` is never returned, and neither is a field's value in any
   * response — `fields` says which ones are set, and that is the whole of it.
   *
   * Not gated by DASHBOARD_WRITE. The flag exists to decide whether a *browser
   * session* can change production; the API was already a write surface before
   * this tab existed, and quietly narrowing it would break the CLI-shaped
   * callers it was built for.
   */

  app.get("/api/providers", (c) =>
    c.json(
      providerIds().map((id) => {
        const p = PROVIDERS[id] as Provider;
        return {
          id,
          label: p.label,
          blurb: p.blurb,
          docs: p.docs ?? null,
          suppliesEnv: Object.values(p.envMap ?? {}),
          fields: Object.entries(p.fields).map(([name, f]) => ({
            name,
            label: f.label,
            secret: f.secret !== false,
            optional: f.optional === true,
          })),
        };
      }),
    ),
  );

  app.get("/api/credentials", (c) =>
    c.json(
      listCredentials().map((status) => {
        const view = credentialView(status);
        return {
          provider: view.provider,
          id: view.id,
          folder: view.folder,
          platform: view.platform,
          primary: view.primary,
          suppliesEnv: view.envNames,
          // Whether every required field has a value — not whether the last
          // test passed. A credential can be complete and still be refused by
          // the platform, which is exactly what lastTest is for.
          complete: view.missing.length === 0 && view.platform !== null,
          missing: view.missing,
          requiredBy: view.requiredBy,
          lastTest:
            view.testedAt === null
              ? null
              : {
                  at: new Date(view.testedAt).toISOString(),
                  ok: view.testOk,
                  detail: view.testDetail,
                },
          // Which fields hold a value — never what the value is.
          fields: view.fields.map((f) => ({ name: f.name, secret: f.secret, set: f.set })),
        };
      }),
    ),
  );

  app.put("/api/credentials/:provider/:id", async (c) => {
    const body = await c.req.json().catch(() => null);
    const values = (body as { values?: unknown } | null)?.values;
    if (values === null || typeof values !== "object") {
      return c.json({ error: 'Body must be {"values": {…}}' }, 400);
    }

    try {
      await saveCredential({
        provider: c.req.param("provider"),
        id: c.req.param("id"),
        folder: (body as { folder?: string }).folder ?? null,
        primary: (body as { primary?: boolean }).primary === true,
        values: values as Record<string, string>,
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }

    // Names only, as everywhere else.
    log.info(`Credential ${credentialRef(c.req.param("provider"), c.req.param("id"))} set over the API`);
    const test = await testCredential(c.req.param("provider"), c.req.param("id")).catch(
      (err) => ({ ok: false, detail: err instanceof Error ? err.message : String(err), at: Date.now() }),
    );
    return c.json({ ok: true, test: { ok: test.ok, detail: test.detail } });
  });

  app.post("/api/credentials/:provider/:id/test", async (c) => {
    const provider = c.req.param("provider");
    const id = c.req.param("id");
    if (!getCredential(provider, id)) return c.json({ error: "No such credential" }, 404);
    const result = await testCredential(provider, id);
    return c.json({ ok: result.ok, detail: result.detail, at: new Date(result.at).toISOString() });
  });

  app.delete("/api/credentials/:provider/:id", (c) => {
    const provider = c.req.param("provider");
    const id = c.req.param("id");
    if (!deleteCredential(provider, id)) return c.json({ error: "No such credential" }, 404);
    log.info(`Credential ${credentialRef(provider, id)} deleted over the API`);
    return c.json({ ok: true });
  });

  /* --------------------------------------------------------- mcp tokens */

  /*
   * Same three operations as the tab, for scripting a rotation. Unlike the
   * browser form these are not gated on DASHBOARD_WRITE — that flag governs
   * what a *browser* may do, and /api is already behind the same basic auth as
   * everything else. A token is still returned exactly once, here in the
   * create response, because there is nowhere to fetch it from afterwards.
   */
  app.get("/api/mcp-tokens", (c) =>
    c.json(
      listMcpTokens().map((t) => ({
        id: t.id,
        name: t.name,
        scope: t.scope,
        prefix: t.prefix,
        createdAt: new Date(t.created_at).toISOString(),
        // Null means it has never been used — which, for a token somebody has
        // already configured somewhere, means it has never worked.
        lastUsedAt: t.last_used_at === null ? null : new Date(t.last_used_at).toISOString(),
        lastClient: t.last_client,
        calls: t.calls,
        url: `${publicUrl ?? ""}${tokenPath(t.id)}`,
        audience: isAudience(t.audience) ? t.audience : "ops",
        // What it can use and its limits — never anything a grant could reach.
        grants: tokenGrants(t),
        agent: agentOf(tokenGrants(t)),
      })),
    ),
  );

  app.post("/api/mcp-tokens", async (c) => {
    const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
    const name = String((body as any).name ?? "").trim();
    const scope = String((body as any).scope ?? "read");
    if (!name) return c.json({ error: "A token needs a name" }, 400);
    if (!isScope(scope)) return c.json({ error: "scope must be 'read' or 'full'" }, 400);

    // "ops" and "tables" are still accepted, as shorthand for a token with
    // that one grant, and "assistant" for the agent of that name — scripts
    // written before grants and agents keep working.
    const asked = String((body as any).audience ?? "ops");
    if (!isAudience(asked)) {
      return c.json({ error: "audience must be 'connections', 'agent', 'ops', 'tables' or 'assistant'" }, 400);
    }

    let grants: McpGrant[] = [];
    try {
      if (asked === "agent" || asked === "assistant") {
        const agent = asked === "assistant" ? "assistant" : String((body as any).agent ?? "");
        grants = validateGrants([{ connector: agent, access: scope }]);
        if (!agentOf(grants)) {
          throw new Error(
            `"${agent}" is not an agent on this server — agents are ${agentConnectors().map((k) => k.id).join(", ") || "(none)"}`,
          );
        }
      }
      if (asked === "ops") grants = [validateGrant({ connector: "ops", access: scope })];
      if (asked === "tables") {
        const raw = (body as any).tables;
        const tables = Array.isArray(raw) && raw.length ? raw : typeof raw === "string" && raw.trim() ? splitList(raw.replace(/\s+/g, ",")) : null;
        grants = [validateGrant({ connector: "tables", access: scope, limits: { tables } })];
      }
      if (asked === "connections") {
        const raw = (body as any).grants;
        if (!Array.isArray(raw) || raw.length === 0) {
          throw new Error(
            "A token needs `grants`: [{ connector, credential?, access, limits }] — connectors are " +
              allConnectors().map((k) => k.id).join(", "),
          );
        }
        grants = validateGrants(raw.map((g: any) => ({ access: scope, ...(g ?? {}) })));
      }
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }

    // A grants token's own scope is the widest of its grants, so the tab's
    // "read only" pill never claims less than the token can do.
    const tokenScope = grants.some((g) => g.access === "full") ? "full" : "read";
    const audience: McpAudience = agentOf(grants) ? "agent" : "connections";
    const { token, id } = createMcpToken(name, tokenScope, { audience, grants });
    return c.json(
      {
        id,
        name,
        scope: tokenScope,
        audience,
        grants,
        // The token's own address, relative unless PUBLIC_URL says where this runs.
        url: `${publicUrl ?? ""}${tokenPath(id)}`,
        token,
      },
      201,
    );
  });

  app.delete("/api/mcp-tokens/:id", (c) =>
    deleteMcpToken(c.req.param("id"))
      ? c.json({ ok: true })
      : c.json({ error: "No such token" }, 404),
  );

  app.get("/api/runs", (c) =>
    c.json(store.recentRuns(Number(c.req.query("limit") ?? 50))),
  );

  app.get("/api/runs/:id", (c) => {
    const run = store.getRun(c.req.param("id"));
    if (!run) return c.json({ error: "Unknown run" }, 404);
    return c.json({
      ...run,
      logs: store.logsForRun(run.id),
      steps: store.stepsForKey(run.checkpoint_key ?? run.id),
      calls: store.callsForRun(run.id),
      children: store.childRuns(run.id),
    });
  });

  return app;
}

/**
 * Parses the body text the handler already read. Form bodies go back through
 * a rebuilt Request so multipart parsing stays the runtime's job — which does
 * mean a binary part is decoded as text on the way in, and webhook payloads
 * here are documents, not uploads.
 */
async function parseBody(text: string, req: Request): Promise<unknown> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) return JSON.parse(text);
  if (type.includes("form")) {
    const rebuilt = new Request("http://body.local", {
      method: "POST",
      headers: { "content-type": type },
      body: text,
    });
    const form = await rebuilt.formData();
    return Object.fromEntries(form.entries() as Iterable<[string, FormDataEntryValue]>);
  }
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}


