import { table, type Ctx } from "../../src/core/define.ts";

/**
 * What every poster in this folder shares: the shape of a post, the shape of
 * a due item, and the queue table as a source.
 *
 * The posters are split into **sources** (where a post comes from) and a
 * **publisher** (how it goes out on one network):
 *
 *   sources     Notion database (`_notion.ts`)  ·  social_posts table (here)
 *   publishers  LinkedIn (`_linkedin.ts`)       ·  Threads (`_threads.ts`)
 *
 * Every source can do the same four things — list what is due, lock one,
 * load its posts, record the result — and the poster's run loop does them in
 * that order for whatever the poll found, whichever source it came from.
 * Anything that wants to post without Notion writes a social_posts row
 * (directly over MCP, through `social-post-intake`, or via `growth-outbox`
 * for the Growth repo).
 *
 * Credentials are never declared here — see the note in the Threads poster on
 * why a `_` file declaring one misattributes it. They are passed in.
 */

/** One post. A Threads chain is several; LinkedIn always posts one. */
export interface Post {
  text: string;
  images: string[];
}

/**
 * One due thing, reduced to what a run needs. `source` is absent on inputs
 * from before the queue existed (a resume of an old run), which were all
 * Notion — so absent means Notion.
 */
export interface DueItem {
  source?: "notion" | "queue";
  /** The Notion page id, or the social_posts row id. */
  id: string;
  /** For the alert and the run page. Never a credential. */
  title: string;
  /** Where to go to fix it: the Notion page, the source file, or the row. */
  url: string;
}

export const isQueue = (item: DueItem): boolean => item.source === "queue";

/** Step-name key. Notion keeps the bare page id its old runs used. */
export const stepKey = (item: DueItem): string => (isQueue(item) ? `queue:${item.id}` : item.id);

/** A publish that may have gone through. Never retried. */
export class AmbiguousFailure extends Error {
  readonly name = "AmbiguousFailure";
}

/** Sleeps, but gives up the moment the run is cancelled or times out. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason ?? new Error("aborted"));
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error("aborted"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Telegram's HTML mode. Only these three, and the text here is arbitrary. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Notion's rich_text caps a single fragment at 2000 characters. */
export const LOG_MAX = 1900;

/**
 * A post time as people write it, to epoch ms. "2026-12-03 21:07" (or with a
 * T, or seconds) with no zone is Malaysia time, which is how every post file
 * and every person here writes it; anything with a zone or Z is taken as
 * given. Null for "" / undefined; a string that is not a time is an Error.
 */
export function parsePostAt(value: string | null | undefined): number | null | Error {
  const s = (value ?? "").trim();
  if (!s) return null;
  const local = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/.exec(s);
  const ms = local ? Date.parse(`${local[1]}T${local[2]}+08:00`) : Date.parse(s);
  if (Number.isNaN(ms)) return new Error(`"${s}" is not a time — write it as 2026-12-03 21:07 (Malaysia time) or ISO 8601`);
  return ms;
}

/* -------------------------------------------------------------- the queue */

export const QUEUE = "social_posts";

export type Channel = "linkedin" | "threads";

export interface QueueRow {
  id: string;
  updated_at: number;
  channel: Channel;
  title: string;
  posts: unknown;
  post_at: number | null;
  status: "approved" | "posting" | "posted" | "failed" | "cancelled";
  post_url: string | null;
  log: string | null;
  posted_at: number | null;
  source: string | null;
  link: string | null;
  key: string | null;
  dry_run: boolean;
  staged: unknown;
  write_back: "pending" | "done" | "error" | null;
}

/** Where the dashboard shows a row, for the alert when it has no source link. */
export function rowUrl(id: string): string {
  const base = process.env.PUBLIC_URL?.replace(/\/+$/, "") ?? "";
  return `${base}/tables/${QUEUE}?q=${encodeURIComponent(id)}`;
}

/**
 * Due approved rows for one channel, oldest first. Read with the plain table
 * client because a poll's fetch has no `ctx.table`; it only reads.
 *
 * A row with no `post_at` is due now. Both kinds are asked for separately
 * because a `where` list is ANDed.
 */
export function dueRows(channel: Channel, max: number, now = Date.now()): QueueRow[] {
  let posts;
  try {
    posts = table(QUEUE);
  } catch {
    // Tables load at boot. A workflow hot-reloaded onto a server that has not
    // restarted since the table was added has no table yet — nothing is due.
    return [];
  }
  const base = [
    { column: "channel", op: "=" as const, value: channel },
    { column: "status", op: "=" as const, value: "approved" },
  ];
  const timed = posts.query({
    where: [...base, { column: "post_at", op: "<=", value: now }],
    order: { column: "post_at", direction: "asc" },
    limit: max,
  });
  const now_ = posts.query({
    where: [...base, { column: "post_at", op: "is null" }],
    order: { column: "created_at", direction: "asc" },
    limit: max,
  });
  return [...(timed as unknown as QueueRow[]), ...(now_ as unknown as QueueRow[])].slice(0, max);
}

/**
 * The poll id of a row. The row's `updated_at` is in it, so a row set back to
 * `approved` after failing is a new item to the poll's seen-set rather than
 * one it remembers and skips.
 */
export function queueItem(row: QueueRow): DueItem & { pollId: string } {
  return {
    source: "queue",
    id: row.id,
    title: row.title,
    url: row.link || rowUrl(row.id),
    pollId: `queue:${row.id}@${row.updated_at}`,
  };
}

export type LockResult = { locked: true } | { locked: false; reason: string };

/**
 * approved → posting, or nothing. The read and the write are one synchronous
 * stretch of SQLite with no await between them, so two runs cannot both see
 * `approved` — this is the queue's no-double-post guarantee.
 */
export function lockRow(ctx: Ctx<any>, id: string): LockResult {
  const posts = ctx.table(QUEUE);
  const row = posts.get(id) as unknown as QueueRow | null;
  if (!row) return { locked: false, reason: "the row is gone" };
  if (row.status !== "approved") return { locked: false, reason: `the row is ${row.status}, not approved` };
  posts.update(id, { status: "posting" });
  return { locked: true };
}

/**
 * A row's posts, checked for shape. A row written over MCP or by hand has had
 * no checking at all, so this is where a malformed one fails — as a failed
 * post with a sentence, never a crash.
 */
export function rowPosts(row: Pick<QueueRow, "posts">): Post[] | string {
  const raw = row.posts;
  if (!Array.isArray(raw)) return 'posts must be a list of {"text": "...", "images": [...]}';
  const out: Post[] = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i] as { text?: unknown; images?: unknown } | null;
    if (!entry || typeof entry !== "object") return `posts[${i}] is not an object`;
    if (entry.text !== undefined && entry.text !== null && typeof entry.text !== "string") {
      return `posts[${i}].text is not text`;
    }
    const images = entry.images ?? [];
    if (!Array.isArray(images) || images.some((u) => typeof u !== "string" || !/^https?:\/\//.test(u))) {
      return `posts[${i}].images must be a list of http(s) URLs`;
    }
    const text = ((entry.text as string | undefined) ?? "").trim();
    if (text || images.length > 0) out.push({ text, images: images as string[] });
  }
  return out;
}

/** The outcome of one item, whatever the source and network. */
export interface Outcome {
  ref: string;
  name: string;
  url: string;
  status: "Posted" | "Failed";
  /** What goes in the source's Log, and into the Telegram message. */
  log: string;
  postUrl: string | null;
  dryRun?: boolean;
  /** Threads only: posts left live after a chain broke. */
  postIds?: string[];
  needsCleanup?: boolean;
}

/** Writes a finished item back to its row. */
export function recordRow(ctx: Ctx<any>, id: string, outcome: Outcome): { status: string } {
  const posts = ctx.table(QUEUE);
  const row = posts.get(id) as unknown as QueueRow | null;
  const status = outcome.status === "Posted" ? "posted" : "failed";
  posts.update(id, {
    status,
    log: outcome.log,
    post_url: outcome.postUrl,
    posted_at: outcome.status === "Posted" ? Date.now() : null,
    // The Growth sync commits the result into the post file, then marks done.
    write_back: row?.source?.startsWith("growth:") ? "pending" : (row?.write_back ?? null),
  });
  return { status };
}
