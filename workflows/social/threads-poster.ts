import { defineCredential, defineOAuth, defineWorkflow, poll, redact } from "../../src/core/define.ts";
import {
  chainFromBlocks,
  dueNotionRows,
  lockNotionRow,
  notionBlocks,
  recordNotionRow,
} from "./_notion.ts";
import {
  dueRows,
  escapeHtml,
  isQueue,
  lockRow,
  LOG_MAX,
  QUEUE,
  queueItem,
  recordRow,
  rowPosts,
  stepKey,
  type DueItem,
  type LockResult,
  type Outcome,
  type Post,
  type QueueRow,
} from "./_post.ts";
import { publishChain } from "./_threads.ts";

/**
 * The Mantra — Threads poster.
 *
 * Publishes an ordered chain of Threads posts for each due item, from two
 * sources:
 *
 * - **Notion**: rows in the Founder's Contents Threads database that are
 *   **Approved** and whose **Post Date** has arrived. Each `### #N` heading in
 *   the page body starts one post. Written back as Posted (Thread URL) or
 *   Failed (Log).
 * - **The social_posts table**: `channel = threads` rows that are `approved`
 *   with `post_at` passed or empty — from an agent over MCP,
 *   `social-post-intake`, or `growth-outbox`. Each `posts` entry is one post
 *   in the chain.
 *
 * The publishing is `_threads.ts`. This was a port of three n8n graphs
 * (checker, poster, error handler) merged into one; what that fixed is in the
 * git history of `workflows/the-mantra/threads-poster.ts`. The parts that
 * still hold:
 *
 * - **A backlog never becomes one enormous run.** Each source is capped at
 *   MAX_PER_POLL oldest-first, in the query, because poll marks everything it
 *   emitted as seen.
 * - **Run now is safe.** The trigger owns the query, so Run now arrives with
 *   nothing and does nothing; Resume carries the failed run's items instead.
 * - **The token is never in the run record.** `defineOAuth` hands it over in
 *   the process only, and the redactor scrubs the `access_token` parameter.
 * - **A failed item makes the run red** and sends one Telegram message.
 * - **A publish that may have gone through is never retried.**
 */

/* ------------------------------------------------------------ credentials */

/**
 * The same Notion slot the runway alert and the Contents notifier use. It must
 * be able to edit the Threads database: this workflow writes Status, Log and
 * Thread URL, and a read-only share shows up as a 404 on the update.
 */
const notion = defineCredential("notion", "the-mantra-contents");

/** The Mantra's own bot, so the failure lands next to the runway nudge. */
const telegram = defineCredential("telegram", "the-mantra");

/**
 * The Threads token, declared exactly as
 * `workflows/the-mantra/threads-token-auto-refresh.ts` declares it — same
 * name, token URL, flow and assumed TTL — and therefore sharing one stored
 * token. `defineOAuth` refuses two declarations that disagree about the token
 * URL, which is the drift that would actually hurt.
 *
 * A copy rather than an import: importing the refresher's module from here
 * would run its `defineCredential` calls while the loader thinks it is loading
 * *this* file, attributing its Telegram credential to this workflow.
 *
 * This workflow never calls `refresh()`; the weekly refresher keeps the token
 * alive.
 */
const threads = defineOAuth("threads-huzaifah", {
  tokenUrl: "https://graph.threads.net/refresh_access_token",
  flow: "self",
  grantType: "th_refresh_token",
  defaultTtlSeconds: 60 * 24 * 60 * 60,
});

/* ---------------------------------------------------------- configuration */

const TZ = "Asia/Kuala_Lumpur";

/** The Threads database — the same id the runway alert counts rows in. */
const THREADS_DB = "39903cbd-c49e-807d-b83d-ed68a2ced55c";

/**
 * Items taken per tick per source, oldest first. At a tick every four minutes
 * this drains a backlog at 75 threads an hour — gone within the hour, and one
 * run stays inside `timeoutMs`.
 */
const MAX_PER_POLL = 5;

/* ------------------------------------------------------------------ telegram */

/**
 * `parse_mode` is HTML and every dynamic field is escaped. Markdown was worse:
 * a permalink with an underscore in it took the whole message down once.
 */
function alertFor(outcome: Outcome): string {
  const lines = ["\u{1F6A8} <b>Thread failed to post</b>", "", escapeHtml(outcome.name), "", escapeHtml(outcome.log)];
  if (outcome.needsCleanup) {
    lines.push(
      "",
      `\u{26A0}\u{FE0F} NOT rolled back — ${outcome.postIds?.length ?? 0} post(s) are STILL LIVE. Delete them by hand:`,
      escapeHtml(outcome.postUrl ?? `ids: ${(outcome.postIds ?? []).join(", ")}`),
    );
  }
  lines.push("", escapeHtml(outcome.url));
  return lines.join("\n");
}

/** Marks the error thrown at the end of a batch whose failures were alerted. */
interface AlertedError extends Error {
  alerted?: boolean;
}

/* ---------------------------------------------------------------- workflow */

export default defineWorkflow<DueItem[]>({
  name: "the-mantra-threads-poster",
  description: "Posts due threads (Notion Threads database and the social_posts table) to Threads",

  /**
   * A tick that finds nothing due creates no run. `firstRun: "emit"`, because
   * baselining would mark every overdue Approved row as seen without posting
   * it. Notion items keep their bare page id as the poll id; a queue row's id
   * carries its updated_at, so re-approving a failed row is a new item.
   */
  trigger: poll<DueItem & { pollId?: string }>("*/4 * * * *", {
    tz: TZ,
    id: (item) => item.pollId ?? item.id,
    firstRun: "emit",
    async fetch(ctx) {
      // Without this the fetch would 401 every four minutes. The runner
      // refuses the run itself, but a poll's fetch runs before the runner.
      if (!notion.token) {
        ctx.log.warn("Notion credential is not connected — not looking for due posts");
        return [];
      }
      const fromQueue = dueRows("threads", MAX_PER_POLL).map(queueItem);
      // Notion being down must not hold up a queue post. With nothing queued
      // the error is thrown as before, so the poll still records it.
      try {
        const fromNotion = await dueNotionRows(ctx, notion.token, THREADS_DB, MAX_PER_POLL);
        return [...fromNotion, ...fromQueue];
      } catch (err) {
        if (fromQueue.length === 0) throw err;
        ctx.log.error(`Notion query failed, posting the queue anyway: ${redact(String(err))}`);
        return fromQueue;
      }
    },
  }),

  /**
   * **No retries, on purpose.** The http client retries a 429 or a 5xx, the
   * chain retries a container three times, and an item this run could not
   * claim comes back. What is left is a run that posted part of a thread —
   * and re-running that is the one outcome nobody wants.
   */
  retries: 0,

  /** Ten items, each a chain with ten-second settles and image processing. */
  timeoutMs: 900_000,

  /**
   * A checkpoint outliving the run is dangerous: resuming tomorrow would replay
   * a chain against a row somebody has since edited. Within the hour it does
   * the one thing worth doing — a resumed run does not re-post what went out.
   */
  checkpointTtlHours: 1,

  async run(ctx) {
    // Read outside a step, deliberately: a step result is checkpointed to
    // disk, and this is a live credential.
    const token = await threads.accessToken();
    const notionToken = notion.token!;

    const items = Array.isArray(ctx.input) ? ctx.input : [];
    if (items.length === 0) {
      ctx.log.info(
        "No posts in the input — only the poll finds due posts, so Run now arrives with none. " +
          "To post something now, add an approved social_posts row (or POST /hooks/social-post). " +
          "To finish a run that died halfway, use Resume on that run.",
      );
      return { pages: 0, posted: 0, failed: 0 };
    }

    const outcomes: Outcome[] = [];

    for (const item of items) {
      const key = stepKey(item);

      /*
       * Claim the item *before* anything is published. Notion: the poll's
       * filter is Status = Approved, so Posting takes the row out of the
       * query. Queue: approved → posting in one SQLite stretch. Either way an
       * item left locked by a dead run is never picked up again — that is the
       * whole no-double-post guarantee.
       */
      const lock = await ctx.step<LockResult | { status: string }>(
        `lock ${key}`,
        async () => (isQueue(item) ? lockRow(ctx, item.id) : lockNotionRow(ctx, notionToken, item.id)),
        { input: { page: item.title, source: item.source ?? "notion" } },
      );
      if ("locked" in lock && !lock.locked) {
        ctx.log.info(`Skipped "${item.title}": ${lock.reason}`);
        continue;
      }

      const outcome = await ctx.step<Outcome>(
        `post ${key}`,
        async () => {
          const stamp = new Date().toISOString();
          const base = { ref: item.id, name: item.title, url: item.url };
          const fail = (message: string): Outcome => ({
            ...base,
            status: "Failed",
            log: `${stamp} FAILED: ${message}`.slice(0, LOG_MAX),
            postUrl: null,
            postIds: [],
            needsCleanup: false,
          });

          let posts: Post[];
          let dryRun = false;
          if (isQueue(item)) {
            const row = ctx.table(QUEUE).get(item.id) as unknown as QueueRow | null;
            if (!row) return fail("the row disappeared after it was locked. Nothing was published.");
            const parsed = rowPosts(row);
            if (typeof parsed === "string") return fail(`${parsed}. Nothing was published.`);
            posts = parsed;
            dryRun = row.dry_run;
          } else {
            posts = chainFromBlocks(await notionBlocks(ctx, notionToken, item.id));
          }

          if (posts.length === 0) {
            return fail(
              isQueue(item)
                ? "nothing to post — the row's posts have no text and no images"
                : "nothing to post — add a heading (### #1) with text under it",
            );
          }

          const { live, failure, threadUrl, dryRunLog } = await publishChain(ctx, token, posts, { dryRun });

          const needsCleanup = failure !== null && live.length > 0;
          const log = failure
            ? `${stamp} FAILED on post ${failure.index + 1}/${posts.length}: ${failure.message}.` +
              (needsCleanup
                ? ` ${live.length} post(s) ARE STILL LIVE and were NOT deleted — remove by hand: ${live.join(", ")}.`
                : " Nothing was published.")
            : dryRunLog
              ? `${stamp} ${dryRunLog}`
              : `${stamp} OK — posted ${live.length}/${posts.length}. ids: ${live.join(", ")}`;

          return {
            ...base,
            status: failure ? "Failed" : "Posted",
            log: log.slice(0, LOG_MAX),
            postUrl: threadUrl,
            postIds: live,
            needsCleanup,
            dryRun: dryRun && !failure,
          };
        },
        { input: { page: item.title, url: item.url } },
      );

      outcomes.push(outcome);

      await ctx.step(
        `record ${key}`,
        async () =>
          isQueue(item)
            ? recordRow(ctx, item.id, outcome)
            : recordNotionRow(ctx, notionToken, item.id, outcome, "Thread URL"),
        { input: { page: item.title, status: outcome.status } },
      );

      if (outcome.status === "Failed") {
        await ctx.step(`alert ${key}`, async () => {
          // Swallowed on purpose: the outcome is already at the source and on
          // the run page; a Telegram outage should cost this message, not the
          // items still to post.
          try {
            await ctx.telegram.send(alertFor(outcome), {
              token: telegram.token,
              // Shared with the runway alert and the token refresh. Unset, it
              // falls back to this credential's own chat id.
              chatId: process.env.TELEGRAM_CHAT_ID_HUZAIFAH ?? telegram.chat_id,
              parseMode: "HTML",
            });
            return { sent: true };
          } catch (err) {
            ctx.log.error(`Telegram alert failed: ${redact(String(err))}`);
            return { sent: false };
          }
        });
      }
    }

    const failed = outcomes.filter((o) => o.status === "Failed");
    const summary = {
      pages: outcomes.length,
      posted: outcomes.filter((o) => o.status === "Posted" && !o.dryRun).length,
      dryRuns: outcomes.filter((o) => o.dryRun).length,
      failed: failed.length,
      needsCleanup: failed.filter((o) => o.needsCleanup).map((o) => o.name),
    };

    if (failed.length > 0) {
      const error: AlertedError = new Error(
        `${failed.length} of ${outcomes.length} thread(s) failed: ` +
          failed.map((o) => `${o.name} — ${o.log}`).join(" | "),
      );
      // One message per failed item already went out; this stops onFailure
      // sending a second, less useful one about the batch.
      error.alerted = true;
      throw error;
    }

    return summary;
  },

  /**
   * Only ever speaks about a *crash* — an unexpected failure in a lock, the
   * block fetch, a write-back, or the token. A post that failed to publish has
   * already been alerted with far more detail.
   */
  async onFailure(ctx, error) {
    if ((error as AlertedError).alerted) {
      ctx.log.info("Per-item alerts already went out — not sending a batch message");
      return;
    }

    const base = process.env.PUBLIC_URL?.replace(/\/+$/, "");
    const lines = [
      "\u{1F525} <b>Threads poster CRASHED</b>",
      "",
      // Composed here and sent *out*, so it misses every redaction the runner
      // does on the way to disk — and the Threads token travels in the URL.
      escapeHtml(redact(error.message)),
      "",
      "\u{26A0}\u{FE0F} A post may be stuck on <b>Posting</b> — in Notion, or as <b>posting</b> in the " +
        "social_posts table. If the thread did NOT go out, set it back to Approved. If it did, set it " +
        "to Posted. An item left on Posting is never picked up again.",
    ];
    if (base) lines.push("", `${base}/runs/${ctx.runId}`);

    await ctx.telegram.send(lines.join("\n"), {
      token: telegram.token,
      chatId: process.env.TELEGRAM_CHAT_ID_HUZAIFAH ?? telegram.chat_id,
      parseMode: "HTML",
    });
  },
});
