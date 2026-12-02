import { defineCredential, defineWorkflow, poll, redact } from "../../src/core/define.ts";
import { asOnePost, publishLinkedIn } from "./_linkedin.ts";
import {
  dueNotionRows,
  lockNotionRow,
  notionBlocks,
  postFromBlocks,
  recordNotionRow,
} from "./_notion.ts";
import {
  AmbiguousFailure,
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

/**
 * Personal — LinkedIn poster.
 *
 * Posts to Huzaifah's own profile through the official Posts API, from two
 * sources:
 *
 * - **Notion**: rows in the LinkedIn database that are **Approved** and whose
 *   **Post Date** has arrived. Written back as Posted (with the Post URL) or
 *   Failed (with the Log). The page body is one post: paragraphs in order,
 *   headings ignored, images attached.
 * - **The social_posts table**: `channel = linkedin` rows that are `approved`
 *   with `post_at` passed or empty — put there by an agent over MCP, by
 *   `social-post-intake` (POST /hooks/social-post), or by `growth-outbox`
 *   from the Growth repo. Several `posts` entries are joined into one.
 *
 * Whichever source: the item is locked before anything publishes (Notion
 * Posting / row posting — never picked up again), a publish that may have
 * gone through is never retried, and a failed item turns the run red and
 * sends one Telegram message. The publishing itself is `_linkedin.ts`.
 */

/* ------------------------------------------------------------ credentials */

/** The integration that already sees the Founder's Contents databases. */
const notion = defineCredential("notion", "the-mantra-contents");

/** The same bot and chat as the Threads poster's alerts. */
const telegram = defineCredential("telegram", "the-mantra");

/** Huzaifah's member token. See the `linkedin` provider for how it is made. */
const linkedin = defineCredential("linkedin", "huzaifah");

/* ---------------------------------------------------------- configuration */

const TZ = "Asia/Kuala_Lumpur";

/** The Notion LinkedIn database (one data source). */
const LINKEDIN_DB = "41803cbd-c49e-812f-8962-ffa8f1874ef7";

/** Items per tick, per source. A personal account posts once or twice a day. */
const MAX_PER_POLL = 3;

/* ------------------------------------------------------------- the outcome */

function alertFor(outcome: Outcome): string {
  return [
    "\u{1F6A8} <b>LinkedIn post failed</b>",
    "",
    escapeHtml(outcome.name),
    "",
    escapeHtml(outcome.log),
    "",
    escapeHtml(outcome.url),
  ].join("\n");
}

interface AlertedError extends Error {
  alerted?: boolean;
}

/* ---------------------------------------------------------------- workflow */

export default defineWorkflow<DueItem[]>({
  name: "linkedin-poster",
  description: "Posts due LinkedIn posts (Notion LinkedIn database and the social_posts table) to Huzaifah's LinkedIn",

  /**
   * A tick that finds nothing creates no run, and `firstRun: "emit"` so items
   * already overdue at first boot post rather than being baselined away.
   * Notion items keep their bare page id as the poll id, as before; a queue
   * row's id carries its updated_at, so re-approving a failed row is new.
   */
  trigger: poll<DueItem & { pollId?: string }>("*/4 * * * *", {
    tz: TZ,
    id: (item) => item.pollId ?? item.id,
    firstRun: "emit",
    async fetch(ctx) {
      // Checked here, not only by the runner: poll marks whatever it emits as
      // seen, so emitting items the runner then refuses would strand them.
      if (!notion.token || !linkedin.access_token) {
        ctx.log.warn("Notion or LinkedIn credential is not connected — not looking for due posts");
        return [];
      }
      const fromQueue = dueRows("linkedin", MAX_PER_POLL).map(queueItem);
      // Notion being down must not hold up a queue post. With nothing queued
      // the error is thrown as before, so the poll still records it.
      try {
        const fromNotion = await dueNotionRows(ctx, notion.token, LINKEDIN_DB, MAX_PER_POLL);
        return [...fromNotion, ...fromQueue];
      } catch (err) {
        if (fromQueue.length === 0) throw err;
        ctx.log.error(`Notion query failed, posting the queue anyway: ${redact(String(err))}`);
        return fromQueue;
      }
    },
  }),

  /** No retries — a red run is the alert, and a re-run could double-post. */
  retries: 0,
  timeoutMs: 600_000,
  checkpointTtlHours: 1,

  async run(ctx) {
    const items = Array.isArray(ctx.input) ? ctx.input : [];
    if (items.length === 0) {
      ctx.log.info(
        "No posts in the input — only the poll finds due posts, so Run now has nothing to post. " +
          "To post something now, add an approved social_posts row (or POST /hooks/social-post). " +
          "To finish a run that died halfway, use Resume on that run.",
      );
      return { pages: 0, posted: 0, failed: 0 };
    }

    // Read outside a step so it is never checkpointed. The credential is
    // registered with the redactor; it only ever travels in a header.
    const token = linkedin.access_token!;
    const notionToken = notion.token!;

    const outcomes: Outcome[] = [];

    for (const item of items) {
      const key = stepKey(item);

      // Claim first. Notion: flipping to Posting takes the row out of the
      // poll's query. Queue: approved → posting in one SQLite stretch, which
      // also refuses a row somebody cancelled or that another run took.
      const lock = await ctx.step<LockResult | { status: string }>(
        `lock ${key}`,
        async () => (isQueue(item) ? lockRow(ctx, item.id) : lockNotionRow(ctx, notionToken, item.id)),
        { input: { post: item.title, source: item.source ?? "notion" } },
      );
      if ("locked" in lock && !lock.locked) {
        ctx.log.info(`Skipped "${item.title}": ${lock.reason}`);
        continue;
      }

      const outcome = await ctx.step<Outcome>(
        `post ${key}`,
        async () => {
          const stamp = new Date().toISOString();
          const fail = (message: string): Outcome => ({
            ref: item.id,
            name: item.title,
            url: item.url,
            status: "Failed",
            log: `${stamp} FAILED: ${message}`.slice(0, LOG_MAX),
            postUrl: null,
          });

          try {
            let post: Post;
            let dryRun = false;
            if (isQueue(item)) {
              const row = ctx.table(QUEUE).get(item.id) as unknown as QueueRow | null;
              if (!row) return fail("the row disappeared after it was locked. Nothing was published.");
              const posts = rowPosts(row);
              if (typeof posts === "string") return fail(`${posts}. Nothing was published.`);
              post = asOnePost(posts);
              dryRun = row.dry_run;
            } else {
              post = postFromBlocks(await notionBlocks(ctx, notionToken, item.id));
              if (!post.text && post.images.length === 0) {
                return fail("nothing to post — the page body has no paragraphs or images");
              }
            }

            const result = await publishLinkedIn(ctx, token, post, { dryRun });
            return {
              ref: item.id,
              name: item.title,
              url: item.url,
              status: "Posted",
              log: `${stamp} ${result.log}`.slice(0, LOG_MAX),
              postUrl: result.postUrl,
              dryRun,
            };
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            if (err instanceof AmbiguousFailure) return fail(message);
            return fail(`${message}. Nothing was published.`);
          }
        },
        { input: { post: item.title, url: item.url } },
      );

      outcomes.push(outcome);

      await ctx.step(
        `record ${key}`,
        async () =>
          isQueue(item)
            ? recordRow(ctx, item.id, outcome)
            : recordNotionRow(ctx, notionToken, item.id, outcome, "Post URL"),
        { input: { post: item.title, status: outcome.status } },
      );

      if (outcome.status === "Failed") {
        await ctx.step(`alert ${key}`, async () => {
          // Swallowed: the outcome is already at the source and on the run page.
          try {
            await ctx.telegram.send(alertFor(outcome), {
              token: telegram.token,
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
    if (failed.length > 0) {
      const error: AlertedError = new Error(
        `${failed.length} of ${outcomes.length} LinkedIn post(s) failed: ` +
          failed.map((o) => `${o.name} — ${o.log}`).join(" | "),
      );
      error.alerted = true;
      throw error;
    }

    return {
      pages: outcomes.length,
      posted: outcomes.filter((o) => !o.dryRun).length,
      dryRuns: outcomes.filter((o) => o.dryRun).length,
      failed: 0,
    };
  },

  /** Only for a crash — a post that failed was already alerted. */
  async onFailure(ctx, error) {
    if ((error as AlertedError).alerted) return;

    const base = process.env.PUBLIC_URL?.replace(/\/+$/, "");
    const lines = [
      "\u{1F525} <b>LinkedIn poster CRASHED</b>",
      "",
      escapeHtml(redact(error.message)),
      "",
      "\u{26A0}\u{FE0F} A post may be stuck on <b>Posting</b> — in Notion, or as <b>posting</b> in the " +
        "social_posts table. If it did NOT go out, set it back to Approved. If it did, set it to Posted.",
    ];
    if (base) lines.push("", `${base}/runs/${ctx.runId}`);

    await ctx.telegram.send(lines.join("\n"), {
      token: telegram.token,
      chatId: process.env.TELEGRAM_CHAT_ID_HUZAIFAH ?? telegram.chat_id,
      parseMode: "HTML",
    });
  },
});
