/**
 * The public demo: the same runner, opened to anyone, with its hands tied.
 *
 * `DEMO=1` is for a deployment that exists to be looked at — its own
 * container, its own database, its own `WORKFLOWS_DIR`/`TABLES_DIR`/
 * `VIEWS_DIR` of workflows written to be shown, and no credential worth
 * having. It is not a mode to put a real runner in.
 *
 * What it changes, and why each line is where it is:
 *
 * - **No password.** The dashboard is the thing being demonstrated, so it
 *   is public, and `DASHBOARD_USER`/`DASHBOARD_PASS` are ignored rather than
 *   half-applied.
 * - **Reads are free; writes are an allowlist.** A visitor may press the
 *   three buttons that make the runner *do* something — Run now, Resume and
 *   Replay — and call webhooks. Every other write (credentials, secrets,
 *   variables, pausing, table rows, share links, MCP tokens) answers 403.
 *   An allowlist, not a denylist, so a route added next month is refused in
 *   the demo until somebody decides otherwise: the failure is a button that
 *   does not work, never a stranger reconfiguring the box.
 * - **MCP is off.** An agent endpoint on a public box is a way to run tools
 *   with nobody watching; there is nothing on it a visitor needs.
 * - **Everything a visitor can trigger is rate-limited per address.** The
 *   workflows call public APIs that rate-limit *us*, so one person holding
 *   down Run now must not get the demo banned from them for everyone else.
 * - **A browser that follows a webhook lands on the dashboard.** A link or a
 *   form in a view calls a hook; the JSON the hook answers is right for a
 *   machine and a dead end for a person. In the demo a navigation is sent to
 *   the run it started, or to the workflow page where an ignored or refused
 *   delivery is explained. Only here: on a real runner the person following
 *   an approval link is usually somebody without the dashboard password.
 */

import type { Context, MiddlewareHandler, Next } from "hono";
import type { Registry } from "../core/loader.ts";
import { log } from "../core/logger.ts";
import { demoRefusalPage } from "./views.ts";

export const isDemo = () => process.env.DEMO === "1";

/** Settings that cannot mean anything on a demo, refused at boot rather than quietly ignored. */
export function checkDemoConfig(): void {
  if (!isDemo()) return;
  if (process.env.DASHBOARD_WRITE === "1") {
    throw new Error(
      "DEMO=1 with DASHBOARD_WRITE=1: a public demo cannot also let the browser write credentials. Unset one.",
    );
  }
  if (process.env.MCP_TOKEN) log.warn("DEMO=1 — MCP_TOKEN is set but the MCP endpoint is switched off in the demo");
  log.warn(
    "DEMO=1 — the dashboard is public; visitors can Run now, Resume, Replay and call webhooks, and nothing else",
  );
}

/** The writes a visitor may make. Everything else that is not a read is refused. */
const RUNS = [/^\/workflows\/[^/]+\/run$/, /^\/runs\/[^/]+\/(resume|replay)$/];

/**
 * Per-address budgets, per minute. "run" is a button press; "hook" is a
 * webhook call, which is cheaper to send and so gets more. "all" is the whole
 * demo's ceiling on button presses, for the visitor with many addresses.
 */
const LIMITS = { run: 8, hook: 20, all: 90 } as const;
const WINDOW_MS = 60_000;
const hits = new Map<string, number[]>();

function allow(key: string, limit: number): boolean {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= limit) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  // A scanner rotating addresses must not grow this forever: past a size, drop
  // the entries whose window has passed. Cheap, and only ever on a busy minute.
  if (hits.size > 5_000) {
    for (const [k, ts] of hits) if (!ts.some((t) => now - t < WINDOW_MS)) hits.delete(k);
  }
  return true;
}

/**
 * Who is asking. The demo sits behind Cloudflare and a proxy, so the socket's
 * address is the proxy's; Cloudflare's header is the visitor's. Spoofable by
 * anyone who can reach the container directly, which on this deployment is
 * nobody — and the worst a spoofer gets is a fresh rate-limit budget.
 */
function caller(c: Context): string {
  return (
    c.req.header("cf-connecting-ip") ??
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
    c.req.header("x-real-ip") ??
    "unknown"
  );
}

/** A top-level page load, as opposed to fetch(), curl or a provider's POST. */
const isNavigation = (c: Context) =>
  c.req.header("sec-fetch-mode") === "navigate" ||
  (c.req.header("sec-fetch-mode") === undefined && (c.req.header("accept") ?? "").includes("text/html"));

function refuse(c: Context, status: 403 | 404 | 429, message: string) {
  return isNavigation(c) || c.req.method === "POST"
    ? c.html(demoRefusalPage(message) as any, status)
    : c.json({ error: message, demo: true }, status);
}

export function demoGuard(registry: Registry): MiddlewareHandler {
  return async (c: Context, next: Next) => {
    const path = c.req.path;
    const method = c.req.method;

    if (path === "/mcp" || path.startsWith("/mcp/")) {
      return refuse(c, 404, "The MCP endpoint is switched off in the public demo.");
    }

    if (path.startsWith("/hooks/")) {
      if (!allow(`hook:${caller(c)}`, LIMITS.hook)) {
        return refuse(c, 429, `Easy there — the demo takes ${LIMITS.hook} webhook calls a minute from one address.`);
      }
      const navigation = isNavigation(c);
      await next();
      if (navigation) return landOnDashboard(c, registry, path.slice("/hooks/".length), method);
      return;
    }

    if (method === "GET" || method === "HEAD") return next();

    if (method === "POST" && RUNS.some((r) => r.test(path))) {
      if (!allow(`run:${caller(c)}`, LIMITS.run) || !allow("run:*", LIMITS.all)) {
        return refuse(
          c,
          429,
          `Easy there — the demo runs ${LIMITS.run} workflows a minute per visitor, because the APIs behind them rate-limit us. Try again in a minute.`,
        );
      }
      return next();
    }

    return refuse(
      c,
      403,
      "That is switched off in the public demo. Here you can run, resume and replay workflows and call their webhooks; on your own runner everything else works too.",
    );
  };
}

/**
 * After a webhook answered a browser: send the person to the run it started,
 * or to the workflow page when no run was started (ignored, refused,
 * duplicate). The hook's own JSON is read, never trusted for a URL — the run
 * id is only ever used as a path segment we build, and only if it looks like
 * one.
 */
async function landOnDashboard(c: Context, registry: Registry, hookPath: string, method: string) {
  const res = c.res;
  if (!(res.headers.get("content-type") ?? "").includes("application/json")) return;
  let body: Record<string, unknown> = {};
  try {
    body = (await res.clone().json()) as Record<string, unknown>;
  } catch {
    return;
  }
  const runId = typeof body.runId === "string" && /^[A-Za-z0-9_-]+$/.test(body.runId) ? body.runId : null;
  if (runId) return sendTo(c, `/runs/${runId}`);
  const wf = registry.byHook(hookPath, method === "HEAD" ? "GET" : method);
  if (wf) sendTo(c, `/workflows/${wf.name}`);
}

/**
 * Replaces the hook's answer with a redirect. Not `c.redirect()`: once a
 * response is final, Hono's helpers write headers onto it, and the setter
 * merges the old response's headers (its Content-Length among them) into any
 * new one. Clearing it first and assigning a plain Response avoids both.
 */
function sendTo(c: Context, path: string) {
  c.res = undefined as unknown as Response;
  c.res = new Response(null, { status: 303, headers: { Location: path } });
}
