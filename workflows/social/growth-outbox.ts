import { randomUUID } from "node:crypto";
import {
  defineCredential,
  defineWorkflow,
  HttpError,
  poll,
  redact,
  table,
  type Ctx,
} from "../../src/core/define.ts";
import {
  duePostFile,
  finalPosts,
  frontMatter,
  isGrowthPostPath,
  writtenBack,
  type GrowthPostFile,
} from "./_growth.ts";
import { asOnePost, linkedinProblem } from "./_linkedin.ts";
import { escapeHtml, LOG_MAX, QUEUE, type Post, type QueueRow } from "./_post.ts";
import { threadsProblem } from "./_threads.ts";

/**
 * Growth repo → social_posts, and the result back into the post file.
 *
 * Huzaifah's content lives in the Growth repo (huzaifah-s/growth), one file
 * per post. When he approves one, Claude fills `## Final` and `post_at`, sets
 * `status: approved` and pushes. This workflow takes it from there — no
 * Notion row, nobody copying anything:
 *
 * 1. **Queue.** Every two minutes it reads the repo (one tree call; a file is
 *    only fetched again when its blob changed) and finds post files in
 *    `brands/me/` and `clients/braintree/` that are `approved`, for
 *    `linkedin` or `threads`, whose `post_at` (Malaysia time) has passed.
 *    A Braintree file also needs `outbox: true` — Huzaifah posts those by
 *    hand unless he asks for one to go out (see `GROWTH_FOLDERS`).
 *    Each becomes one social_posts row, keyed `growth:<path>` so a file can
 *    never be queued twice. Its images (`![](../assets/…)`) are copied to the
 *    public R2 bucket the cross-poster uses, because Threads fetches images
 *    by URL and the repo is private. The posters take the row on their next
 *    tick.
 * 2. **Write back.** When the poster has finished a row, the file is
 *    committed with `status: posted` and `thread_url` (the post's link, on
 *    either channel), or `status: failed` with the reason under `## Notes`.
 *    The R2 copies are deleted. A conflicting push is retried on the next
 *    tick, five times.
 *
 * A file only becomes a row once it is due, so editing it before post time
 * needs nothing. Re-approving a failed post (status back to approved, which
 * changes the file) queues it again — only after the failure was written
 * back, so a failure the file has not heard about yet is never re-posted on
 * its own. A posted row is never queued again. A problem with the file
 * itself (empty Final, missing image, too long) becomes a failed row and one
 * Telegram message, exactly like a failed post.
 *
 * `dry_run: true` in the front matter goes through everything and publishes
 * nothing; the write-back then only adds a note.
 */

/* ------------------------------------------------------------ credentials */

/**
 * A fine-grained token for huzaifah-s/growth only, with Contents read and
 * write — to read the post files and commit the result into them.
 */
const github = defineCredential("github", "growth");

/** The cross-poster's bucket. Must be marked primary so `ctx.s3` sees it. */
const bucket = defineCredential("r2", "the-mantra");

/** The same bot and chat as the posters' alerts. */
const telegram = defineCredential("telegram", "the-mantra");

/* ---------------------------------------------------------- configuration */

const TZ = "Asia/Kuala_Lumpur";
const REPO = "huzaifah-s/growth";
/**
 * The branch read and committed to. `GROWTH_OUTBOX_BRANCH` exists for one
 * thing: a practice run (`bun run try -- growth-outbox`) against a throwaway
 * branch holding a dry-run post, so the whole path can be exercised without a
 * test file ever landing on main. Never set it on the server.
 */
const BRANCH = process.env.GROWTH_OUTBOX_BRANCH || "main";
const API = `https://api.github.com/repos/${REPO}`;

/** Items per tick. More than a day's posts; the rest wait two minutes. */
const MAX_PER_POLL = 5;
const WRITE_BACK_ATTEMPTS = 5;

const IMAGE_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

/* ------------------------------------------------------------------ github */

function gh(token: string, accept = "application/vnd.github+json"): Record<string, string> {
  return { authorization: `Bearer ${token}`, accept, "x-github-api-version": "2022-11-28" };
}

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const fileUrl = (path: string) => `https://github.com/${REPO}/blob/${BRANCH}/${encodePath(path)}`;

/**
 * Front matter by blob sha. A blob's content never changes, so a file is
 * fetched again only when it changed. Lost on restart, which costs one fetch
 * per file.
 */
const frontCache = new Map<string, Record<string, string>>();

interface TreeEntry {
  path: string;
  type: string;
  sha: string;
}

type Item =
  | { kind: "queue"; path: string; sha: string; title: string; rearm?: string; pollId: string }
  | { kind: "writeback"; id: string; path: string; title: string; attempt: number; pollId: string };

/* ---------------------------------------------------------------- workflow */

export default defineWorkflow<Item[]>({
  name: "growth-outbox",
  description: "Queues approved, due Growth repo posts for LinkedIn/Threads and commits the result back",

  trigger: poll<Item>("*/2 * * * *", {
    tz: TZ,
    id: (item) => item.pollId,
    firstRun: "emit",
    async fetch(ctx) {
      if (!github.token) {
        ctx.log.warn("GitHub credential growth is not connected — not reading the Growth repo");
        return [];
      }
      let posts;
      try {
        posts = table(QUEUE);
      } catch {
        ctx.log.warn("The social_posts table is not loaded yet — restart the server after deploying it");
        return [];
      }

      const items: Item[] = [];

      // Results to commit first: they are what the file is waiting on.
      const finished = posts.query({
        where: [
          { column: "write_back", op: "=", value: "pending" },
          { column: "source", op: "like", value: "growth:%" },
        ],
        limit: MAX_PER_POLL,
      }) as unknown as QueueRow[];
      for (const row of finished) {
        const attempt = ((await ctx.state.get<number>(`writeback:${row.id}`)) ?? 0) + 1;
        items.push({
          kind: "writeback",
          id: row.id,
          path: row.source!.slice("growth:".length),
          title: row.title,
          attempt,
          pollId: `writeback:${row.id}#${attempt}`,
        });
      }

      const tree = await ctx.http.get<{ tree: TreeEntry[]; truncated?: boolean }>(
        `${API}/git/trees/${BRANCH}?recursive=1`,
        { headers: gh(github.token), private: true },
      );
      if (tree.truncated) ctx.log.warn("GitHub truncated the repo tree — some post files may be missed");

      for (const entry of tree.tree) {
        if (items.length >= MAX_PER_POLL) break;
        if (entry.type !== "blob" || !isGrowthPostPath(entry.path)) continue;

        let fields = frontCache.get(entry.sha);
        if (!fields) {
          const text = await ctx.http.get<string>(`${API}/git/blobs/${entry.sha}`, {
            headers: gh(github.token, "application/vnd.github.raw"),
            as: "text",
            private: true,
          });
          fields = frontMatter(text);
          frontCache.set(entry.sha, fields);
        }

        const due = duePostFile(entry.path, fields);
        if ("skip" in due) continue;

        const [row] = posts.query({
          where: [{ column: "key", op: "=", value: `growth:${entry.path}` }],
          limit: 1,
        }) as unknown as QueueRow[];
        const base = { kind: "queue" as const, path: entry.path, sha: entry.sha, title: due.title };
        // A run that could not read the file bumps this, which makes the item
        // new to the seen-set again — see queuePost.
        const retry = (await ctx.state.get<number>(`retry:${entry.path}@${entry.sha}`)) ?? 0;
        const pollId = `queue:${entry.path}@${entry.sha}#${retry}`;
        if (!row) items.push({ ...base, pollId });
        // Re-approved after a failure the file was told about.
        else if (row.status === "failed" && row.write_back === "done") items.push({ ...base, rearm: row.id, pollId });
      }

      return items;
    },
  }),

  /** A failed tick is not worth repeating at once; the next poll comes in two minutes. */
  retries: 0,
  timeoutMs: 300_000,
  checkpointTtlHours: 1,

  async run(ctx) {
    const items = Array.isArray(ctx.input) ? ctx.input : [];
    if (items.length === 0) {
      ctx.log.info("Nothing in the input — only the poll finds due posts and finished rows.");
      return { queued: 0, failed: 0, written: 0 };
    }
    const token = github.token!;
    const result = { queued: 0, failed: 0, written: 0, retrying: 0 };
    const gaveUp: string[] = [];

    const errors: string[] = [];

    for (const item of items) {
      if (item.kind === "queue") {
        // Caught per item: the poll has already marked every item in this
        // batch as seen, so one throwing must not cost the others their turn.
        try {
          const done = await ctx.step(
            `queue ${item.path}@${item.sha.slice(0, 7)}`,
            () => queuePost(ctx, token, item),
            { input: { file: item.path, rearm: item.rearm ?? null } },
          );
          if (done.status === "approved") result.queued++;
          if (done.status === "failed") result.failed++;
        } catch (err) {
          errors.push(redact(err instanceof Error ? err.message : String(err)));
        }
      } else {
        const done = await ctx.step(
          `write back ${item.id}#${item.attempt}`,
          () => writeBack(ctx, token, item),
          { input: { file: item.path, attempt: item.attempt } },
        );
        if (done.committed) result.written++;
        if (done.retry) result.retrying++;
        if (done.gaveUp) gaveUp.push(`${item.title}: ${done.gaveUp}`);
      }
    }

    if (gaveUp.length > 0) {
      // The post itself is fine — its result is in social_posts — only the
      // file was not updated.
      errors.push(
        `Could not write the result into ${gaveUp.length} post file(s) after ${WRITE_BACK_ATTEMPTS} tries ` +
          `(the posts themselves are recorded in social_posts): ${gaveUp.join(" | ")}`,
      );
    }
    if (errors.length > 0) {
      // Red, so the alert channel says so. Nothing was published by this run.
      throw new Error(errors.join(" | "));
    }
    return result;
  },
});

/* ------------------------------------------------------------------ queue */

async function rawFile(ctx: Ctx<any>, token: string, path: string, as: "text"): Promise<string>;
async function rawFile(ctx: Ctx<any>, token: string, path: string, as: "buffer"): Promise<ArrayBuffer>;
async function rawFile(ctx: Ctx<any>, token: string, path: string, as: "text" | "buffer") {
  return ctx.http.get(`${API}/contents/${encodePath(path)}?ref=${BRANCH}`, {
    headers: gh(token, "application/vnd.github.raw"),
    as,
    private: true,
    timeoutMs: 60_000,
  });
}

/** What the networks would refuse anyway, before anything is staged. */
function contentProblem(channel: GrowthPostFile["channel"], posts: Post[]): string | null {
  if (posts.length === 0) return "## Final is empty — nothing to post";
  if (channel === "linkedin") return linkedinProblem(asOnePost(posts));
  for (let i = 0; i < posts.length; i++) {
    const problem = threadsProblem(posts[i]!, `post ${i + 1}`);
    if (problem) return problem;
  }
  return null;
}

/**
 * One due file → one row. Everything that can go wrong here goes wrong before
 * anything is published, so it is caught, turned into a failed row (which the
 * write-back then puts in the file) and one Telegram message.
 */
async function queuePost(
  ctx: Ctx<any>,
  token: string,
  item: Extract<Item, { kind: "queue" }>,
): Promise<{ status: "approved" | "failed" | "skipped"; id?: string; reason?: string }> {
  const rows = ctx.table(QUEUE);
  const key = `growth:${item.path}`;
  const staged: string[] = [];

  const discardStaged = async () => {
    for (const k of staged) await ctx.s3.delete(k).catch(() => undefined);
  };

  const save = (values: Record<string, unknown>): { id: string; created: boolean } => {
    if (item.rearm) {
      rows.update(item.rearm, values);
      return { id: item.rearm, created: true };
    }
    const { row, created } = rows.insert({ ...values, key, source: key, link: fileUrl(item.path) });
    return { id: (row as unknown as QueueRow).id, created };
  };

  let due: GrowthPostFile | { skip: string };
  let text: string;
  try {
    text = await rawFile(ctx, token, item.path, "text");
    due = duePostFile(item.path, frontMatter(text));
  } catch (err) {
    // The repo could not be read, so there is nothing to record against yet.
    // Bumping the retry counter gives the item a new poll id, so the next
    // tick tries again — five times, then it stops and the red runs have said
    // so. Nothing was published.
    const retryKey = `retry:${item.path}@${item.sha}`;
    const tries = (await ctx.state.get<number>(retryKey)) ?? 0;
    if (tries < 4) await ctx.state.set(retryKey, tries + 1, { ttlSeconds: 7 * 24 * 3600 });
    throw new Error(`reading ${item.path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if ("skip" in due) {
    ctx.log.info(`${item.path} is no longer due (${due.skip}) — not queued`);
    return { status: "skipped", reason: due.skip };
  }

  try {
    const filePosts = finalPosts(text, item.path);
    const problem = contentProblem(due.channel, filePosts);
    if (problem) throw new Error(problem);

    // Stage the images. Threads fetches by URL and the repo is private.
    const images = filePosts.flatMap((p) => p.images);
    if (images.length > 0 && !process.env.S3_ENDPOINT) {
      throw new Error(
        bucket.endpoint
          ? 'the R2 credential "the-mantra" is connected but not marked primary, so ctx.s3 cannot see it — ' +
            'tick "use this for the built-in client" on the Credentials tab'
          : 'the R2 credential "the-mantra" is not connected — there is nowhere to put the images',
      );
    }
    const urls = new Map<string, string>();
    for (const path of new Set(images)) {
      let bytes: ArrayBuffer;
      try {
        bytes = await rawFile(ctx, token, path, "buffer");
      } catch (err) {
        if (err instanceof HttpError && err.status === 404) throw new Error(`image ${path} is not in the repo`);
        throw new Error(`downloading ${path}: ${err instanceof Error ? err.message : String(err)}`);
      }
      const name = path.split("/").pop()!;
      const ext = name.split(".").pop()!.toLowerCase();
      const objectKey = `social/${randomUUID()}/${name}`;
      const url = await ctx.s3.put(objectKey, new Uint8Array(bytes), { contentType: IMAGE_TYPES[ext] });
      staged.push(objectKey);
      urls.set(path, url);
    }

    const posts: Post[] = filePosts.map((p) => ({ text: p.text, images: p.images.map((i) => urls.get(i)!) }));
    const saved = save({
      channel: due.channel,
      title: due.title,
      posts,
      post_at: due.postAt,
      status: "approved",
      dry_run: due.dryRun,
      staged,
      log: null,
      post_url: null,
      posted_at: null,
      write_back: null,
    });
    if (!saved.created) {
      // Another tick got here first. Its row stands; these copies are spare.
      await discardStaged();
      return { status: "skipped", id: saved.id, reason: "already queued" };
    }
    ctx.log.info(`Queued ${item.path} for ${due.channel} as ${saved.id}`);
    return { status: "approved", id: saved.id };
  } catch (err) {
    await discardStaged();
    const reason = err instanceof Error ? err.message : String(err);
    const log = `${new Date().toISOString()} FAILED: ${reason}. Nothing was published.`.slice(0, LOG_MAX);
    const saved = save({
      channel: due.channel,
      title: due.title,
      posts: [],
      post_at: due.postAt,
      status: "failed",
      dry_run: due.dryRun,
      staged: null,
      log,
      post_url: null,
      posted_at: null,
      write_back: "pending",
    });

    try {
      await ctx.telegram.send(
        [
          "\u{1F6A8} <b>Post not queued</b>",
          "",
          escapeHtml(due.title),
          "",
          escapeHtml(redact(log)),
          "",
          escapeHtml(fileUrl(item.path)),
        ].join("\n"),
        {
          token: telegram.token,
          chatId: process.env.TELEGRAM_CHAT_ID_HUZAIFAH ?? telegram.chat_id,
          parseMode: "HTML",
        },
      );
    } catch (alertErr) {
      ctx.log.error(`Telegram alert failed: ${redact(String(alertErr))}`);
    }
    return { status: "failed", id: saved.id, reason };
  }
}

/* ------------------------------------------------------------- write back */

async function writeBack(
  ctx: Ctx<any>,
  token: string,
  item: Extract<Item, { kind: "writeback" }>,
): Promise<{ committed?: boolean; skipped?: string; retry?: number; gaveUp?: string }> {
  const rows = ctx.table(QUEUE);
  const row = rows.get(item.id) as unknown as QueueRow | null;
  if (!row || row.write_back !== "pending") return { skipped: "nothing pending" };

  try {
    const file = await ctx.http.get<{ sha: string; content: string }>(
      `${API}/contents/${encodePath(item.path)}?ref=${BRANCH}`,
      { headers: gh(token), private: true },
    );
    const text = Buffer.from(file.content, "base64").toString("utf8");
    const next = writtenBack(text, row);

    if (next !== text) {
      const verb = row.dry_run ? "dry run" : row.status;
      await ctx.http.put(
        `${API}/contents/${encodePath(item.path)}`,
        {
          message: `outbox: ${verb} "${row.title}"`,
          content: Buffer.from(next, "utf8").toString("base64"),
          sha: file.sha,
          branch: BRANCH,
        },
        // A 409 (somebody pushed in between) must not be retried blindly with
        // the old sha — the next tick reads the file again instead.
        { headers: gh(token), private: true, retries: 0 },
      );
    }

    for (const k of Array.isArray(row.staged) ? (row.staged as string[]) : []) {
      await ctx.s3.delete(k).catch((err) => ctx.log.warn(`Could not delete staged ${k}: ${redact(String(err))}`));
    }
    rows.update(item.id, { write_back: "done", staged: null });
    await ctx.state.delete(`writeback:${item.id}`);
    return { committed: next !== text };
  } catch (err) {
    const message = redact(err instanceof Error ? err.message : String(err)).slice(0, 300);
    if (item.attempt >= WRITE_BACK_ATTEMPTS) {
      rows.update(item.id, { write_back: "error" });
      return { gaveUp: message };
    }
    // The next attempt is a new poll id, so the next tick picks it up.
    await ctx.state.set(`writeback:${item.id}`, item.attempt);
    ctx.log.warn(`Write-back of ${item.path} failed (try ${item.attempt}/${WRITE_BACK_ATTEMPTS}), retrying next tick: ${message}`);
    return { retry: item.attempt };
  }
}
