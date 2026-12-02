import { HttpError, type Ctx } from "../../src/core/define.ts";
import { AmbiguousFailure, sleep, type Post } from "./_post.ts";

/**
 * The Threads publisher: an ordered list of posts published as one connected
 * chain — post 1 stands alone, every post after it replies to the one before.
 * It knows nothing about where the posts came from.
 *
 * **Images are handed over as URLs.** Threads fetches each one itself, so an
 * image must be publicly fetchable: a Notion file URL (presigned), any public
 * https link, or the R2 copy `growth-outbox` makes of a repo image.
 *
 * **There is no rollback, by design.** The token has no `threads_delete`
 * scope, so if the chain breaks half way through, whatever is already live
 * stays live and the alert says which posts to delete by hand. Asking for
 * delete scope so an automation can remove posts unattended is a much larger
 * blast radius than a half thread somebody deletes by hand.
 */

/** The public Threads account these post from. */
export const THREADS_USER_ID = "37014715251504968";
const GRAPH = "https://graph.threads.net/v1.0";

export const THREADS_TEXT_MAX = 500;
export const THREADS_CAROUSEL_MAX = 20;
/** A one-item carousel is rejected; one image is an IMAGE post. */
const CAROUSEL_MIN = 2;

const MEDIA_POLL_EVERY_MS = 3_000;
/** Give up waiting on a media container that never finishes processing. */
const MEDIA_POLL_MAX_MS = 90_000;
/** Container → publish. Threads needs a beat even for a TEXT container. */
const PUBLISH_WAIT_MS = 5_000;
/** Publish → next container. The parent must become replyable first. */
const SETTLE_MS = 10_000;
/** Whole container+publish cycle, per post. */
const ATTEMPTS = 3;

type Http = Ctx["http"];

interface MetaErrorBody {
  error?: { message?: string; code?: number; error_subcode?: number; fbtrace_id?: string };
}

/**
 * The clearest sentence we can manage about a failed Graph call. Meta's
 * message is worth far more than "HTTP 400", and its `fbtrace_id` is the only
 * handle it gives you on an error whose body says nothing.
 */
function explain(err: unknown, what: string): string {
  if (err instanceof HttpError) {
    let body: MetaErrorBody | undefined;
    try {
      body = JSON.parse(err.body) as MetaErrorBody;
    } catch {
      body = undefined;
    }
    const meta = body?.error;
    if (meta?.message) {
      const sub = meta.error_subcode === undefined ? "" : `/${meta.error_subcode}`;
      const code = meta.code === undefined ? "" : ` [code ${meta.code}${sub}]`;
      const trace = meta.fbtrace_id ? ` (trace ${meta.fbtrace_id})` : "";
      return `${what}: ${meta.message}${code}${trace}`;
    }
    return `${what}: HTTP ${err.status} ${err.body.slice(0, 300)}`;
  }
  return `${what}: ${err instanceof Error ? err.message : String(err)}`;
}

/** What Threads would refuse anyway, as a sentence. Null when fine. */
export function threadsProblem(post: Post, what: string): string | null {
  if (post.text.length > THREADS_TEXT_MAX) {
    return `${what}: text is ${post.text.length} chars, Threads caps posts at ${THREADS_TEXT_MAX}`;
  }
  if (post.images.length > THREADS_CAROUSEL_MAX) {
    return `${what}: ${post.images.length} images attached, Threads caps carousels at ${THREADS_CAROUSEL_MAX}`;
  }
  return null;
}

type ContainerParams = Record<string, string | number | boolean | undefined>;

/**
 * Creates a media container and waits until Threads has finished processing
 * it. Every parameter goes on the **query string** — a JSON body earns a bare
 * 400 with no explanation of what it disliked.
 */
async function createContainer(
  http: Http,
  signal: AbortSignal,
  token: string,
  params: ContainerParams,
  what: string,
): Promise<string> {
  let created: { id?: string };
  try {
    created = await http.post<{ id?: string }>(`${GRAPH}/${THREADS_USER_ID}/threads`, undefined, {
      query: { ...params, access_token: token },
    });
  } catch (err) {
    throw new Error(explain(err, `${what} container`));
  }
  if (!created?.id) throw new Error(`${what} container: Threads answered with no id`);
  const id = created.id;

  // Nothing to process, and polling a TEXT container just wastes three seconds.
  if (params.media_type === "TEXT") return id;

  const deadline = Date.now() + MEDIA_POLL_MAX_MS;
  while (Date.now() < deadline) {
    await sleep(MEDIA_POLL_EVERY_MS, signal);
    let state: { status?: string; error_message?: string };
    try {
      state = await http.get<{ status?: string; error_message?: string }>(`${GRAPH}/${id}`, {
        query: { fields: "status,error_message", access_token: token },
      });
    } catch (err) {
      throw new Error(explain(err, `${what} status check`));
    }
    if (state?.status === "FINISHED") return id;
    if (state?.status === "ERROR" || state?.status === "EXPIRED") {
      throw new Error(
        `${what}: media ${String(state.status).toLowerCase()} — ${state.error_message ?? "no detail given"}`,
      );
    }
  }
  throw new Error(`${what}: media still processing after ${MEDIA_POLL_MAX_MS / 1000}s`);
}

/**
 * Publishes a container and returns the **published** id. `retries: 0` is
 * the whole point: a 5xx or a dropped connection here means we never found
 * out, so it is an AmbiguousFailure. A 4xx definitively did not publish, and
 * the caller's attempt loop retries it with a fresh container.
 */
async function publishContainer(http: Http, token: string, creationId: string, what: string): Promise<string> {
  let published: { id?: string };
  try {
    published = await http.post<{ id?: string }>(`${GRAPH}/${THREADS_USER_ID}/threads_publish`, undefined, {
      query: { creation_id: creationId, access_token: token },
      retries: 0,
    });
  } catch (err) {
    const message = explain(err, `${what} publish`);
    const definitive = err instanceof HttpError && err.status < 500;
    if (definitive) throw new Error(message);
    throw new AmbiguousFailure(
      `${message} — AMBIGUOUS, not retried: the post MAY be live, check the account before re-approving`,
    );
  }
  if (!published?.id) {
    // Threads answered 200, so it almost certainly published.
    throw new AmbiguousFailure(
      `${what} publish: Threads answered 200 with no id — AMBIGUOUS, not retried: ` +
        `the post is probably live, check the account before re-approving`,
    );
  }
  return published.id;
}

export interface ChainResult {
  /** Ids confirmed PUBLISHED, in order. */
  live: string[];
  failure: { index: number; message: string } | null;
  /** The first post's permalink, when anything went live. */
  threadUrl: string | null;
}

/**
 * Publishes the chain. Never throws: it always returns what got out and what
 * went wrong, because the caller's job is to record that.
 *
 * A dry run checks every post against Threads' limits and reads the account
 * with the token (proving it works), and creates no container.
 */
export async function publishChain(
  ctx: Ctx<any>,
  token: string,
  posts: Post[],
  opts: { dryRun?: boolean } = {},
): Promise<ChainResult & { dryRunLog?: string }> {
  if (opts.dryRun) {
    for (let i = 0; i < posts.length; i++) {
      const problem = threadsProblem(posts[i]!, `post ${i + 1}`);
      if (problem) return { live: [], failure: { index: i, message: problem }, threadUrl: null };
    }
    try {
      const me = await ctx.http.get<{ username?: string }>(`${GRAPH}/${THREADS_USER_ID}`, {
        query: { fields: "username", access_token: token },
      });
      const images = posts.reduce((n, p) => n + p.images.length, 0);
      return {
        live: [],
        failure: null,
        threadUrl: null,
        dryRunLog:
          `DRY RUN — nothing published. Would post a chain of ${posts.length} post(s), ` +
          `${images} image(s), as @${me?.username ?? "?"}`,
      };
    } catch (err) {
      return { live: [], failure: { index: 0, message: explain(err, "token check") }, threadUrl: null };
    }
  }

  const live: string[] = [];
  let previousId: string | null = null;
  let failure: ChainResult["failure"] = null;

  for (let i = 0; i < posts.length; i++) {
    const post = posts[i]!;
    const what = `post ${i + 1}`;

    try {
      const problem = threadsProblem(post, what);
      if (problem) throw new Error(problem);

      // Container and publish retry together, as one unit. Publishing a reply
      // fails with "resource does not exist" while its parent is not yet
      // replyable, and a fresh container on the next attempt is what works.
      let publishedId: string | undefined;
      let lastError: unknown;

      for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        const caption = post.text ? { text: post.text } : {};
        const reply = previousId ? { reply_to_id: previousId } : {};
        try {
          let creationId: string;
          if (post.images.length === 0) {
            creationId = await createContainer(
              ctx.http, ctx.signal, token, { media_type: "TEXT", text: post.text, ...reply }, what,
            );
          } else if (post.images.length < CAROUSEL_MIN) {
            creationId = await createContainer(
              ctx.http, ctx.signal, token,
              { media_type: "IMAGE", image_url: post.images[0]!, ...caption, ...reply }, what,
            );
          } else {
            // Carousel children carry no caption and no reply_to_id — both
            // live on the parent container.
            const children: string[] = [];
            for (const url of post.images) {
              children.push(
                await createContainer(
                  ctx.http, ctx.signal, token,
                  { media_type: "IMAGE", image_url: url, is_carousel_item: true }, `${what} image`,
                ),
              );
            }
            creationId = await createContainer(
              ctx.http, ctx.signal, token,
              { media_type: "CAROUSEL", children: children.join(","), ...caption, ...reply }, what,
            );
          }

          await sleep(PUBLISH_WAIT_MS, ctx.signal);
          publishedId = await publishContainer(ctx.http, token, creationId, what);
          lastError = undefined;
          break;
        } catch (err) {
          lastError = err;
          // Duplicate risk. Stop and let a human decide.
          if (err instanceof AmbiguousFailure) break;
          if (attempt < ATTEMPTS) await sleep(SETTLE_MS * attempt, ctx.signal);
        }
      }
      if (lastError) throw lastError;

      previousId = publishedId!;
      live.push(publishedId!);
      if (i < posts.length - 1) await sleep(SETTLE_MS, ctx.signal);
    } catch (err) {
      // Never keep posting past a gap — the reader would get a thread whose
      // middle is missing.
      failure = { index: i, message: err instanceof Error ? err.message : String(err) };
      break;
    }
  }

  // Fetched even on failure, so the alert links straight to the half thread
  // that needs deleting. Never worth failing the post over.
  let threadUrl: string | null = null;
  if (live.length > 0) {
    const permalink = await ctx.http
      .get<{ permalink?: string }>(`${GRAPH}/${live[0]}`, { query: { fields: "permalink", access_token: token } })
      .catch(() => null);
    threadUrl = permalink?.permalink ?? null;
  }

  return { live, failure, threadUrl };
}
