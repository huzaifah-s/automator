import { HttpError, type Ctx } from "../../src/core/define.ts";
import { AmbiguousFailure, sleep, type Post } from "./_post.ts";

/**
 * The LinkedIn publisher: one post to Huzaifah's own profile through the
 * official Posts API. It knows nothing about where the post came from.
 *
 * - **One post, not a chain.** LinkedIn has no reply-chain format.
 * - **Images are uploaded, not linked.** Each image URL is downloaded and PUT
 *   to an upload slot from the Images API, then referenced by URN. One image
 *   is an image post, 2–20 a multi-image post.
 * - **The text is escaped.** The Posts API reads `commentary` as "little
 *   text", where `( ) [ ] { } < > @ # * _ ~ | \` are markup. Unescaped, a
 *   bracket can silently cut the rest of the post off. Everything is escaped,
 *   so hashtags go out as plain text rather than links.
 * - **The token cannot refresh.** Self-serve apps get a 60-day token and no
 *   refresh token. `linkedin-token-alert` nags before it dies; a 401 here
 *   says so rather than as a bare status.
 * - **Publishing is never retried.** A 5xx or a dropped connection after the
 *   request left may be a live post, so it is an AmbiguousFailure.
 */

const REST = "https://api.linkedin.com/rest";
/**
 * Versioned API month. LinkedIn supports each version for at least a year,
 * then answers 426 for it. When that happens the Log says so — bump this to a
 * recent YYYYMM from learn.microsoft.com/linkedin/marketing/versioning.
 */
const LINKEDIN_VERSION = "202608";

export const LINKEDIN_TEXT_MAX = 3000;
export const LINKEDIN_IMAGES_MAX = 20;

const IMAGE_POLL_EVERY_MS = 3_000;
const IMAGE_POLL_MAX_MS = 60_000;

/** Little-text markup characters. Each is sent backslash-escaped. */
const RESERVED = /[\\|{}@[\]()<>#*_~]/g;

export function littleText(text: string): string {
  return text.replace(RESERVED, (c) => `\\${c}`);
}

function restHeaders(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    "LinkedIn-Version": LINKEDIN_VERSION,
    "X-Restli-Protocol-Version": "2.0.0",
  };
}

/** The clearest sentence available about a failed LinkedIn call. */
function explain(status: number, body: string, what: string): string {
  let message = body.trim().slice(0, 300);
  try {
    const parsed = JSON.parse(body) as { message?: string; code?: string };
    if (parsed?.message) message = parsed.code ? `${parsed.message} [${parsed.code}]` : parsed.message;
  } catch {
    // Not JSON — the truncated body is the best there is.
  }
  const hint =
    status === 401
      ? " — the token has expired or was revoked: make a new one in the LinkedIn token generator and paste it into Credentials › linkedin › huzaifah"
      : status === 426
        ? ` — LinkedIn no longer serves API version ${LINKEDIN_VERSION}; bump LINKEDIN_VERSION in workflows/social/_linkedin.ts`
        : "";
  return `${what}: HTTP ${status}${message ? ` ${message}` : ""}${hint}`;
}

function explainError(err: unknown, what: string): string {
  if (err instanceof HttpError) return explain(err.status, err.body, what);
  return `${what}: ${err instanceof Error ? err.message : String(err)}`;
}

/** Many posts in → the one LinkedIn post: texts joined by a blank line, images in order. */
export function asOnePost(posts: Post[]): Post {
  return {
    text: posts.map((p) => p.text).filter(Boolean).join("\n\n").trim(),
    images: posts.flatMap((p) => p.images),
  };
}

/** What LinkedIn would refuse anyway, as a sentence. Null when fine. */
export function linkedinProblem(post: Post): string | null {
  if (!post.text && post.images.length === 0) return "nothing to post — no text and no images";
  if (post.text.length > LINKEDIN_TEXT_MAX) {
    return `text is ${post.text.length} chars, LinkedIn caps posts at ${LINKEDIN_TEXT_MAX}`;
  }
  if (post.images.length > LINKEDIN_IMAGES_MAX) {
    return `${post.images.length} images, LinkedIn caps a post at ${LINKEDIN_IMAGES_MAX}`;
  }
  return null;
}

/** The member's person URN, from OpenID userinfo. Needs the openid scope. */
async function authorUrn(ctx: Ctx<any>, token: string): Promise<string> {
  let me: { sub?: string };
  try {
    me = await ctx.http.get<{ sub?: string }>("https://api.linkedin.com/v2/userinfo", {
      headers: { authorization: `Bearer ${token}` },
    });
  } catch (err) {
    throw new Error(explainError(err, "who am I"));
  }
  if (!me?.sub) throw new Error("who am I: LinkedIn gave no member id — the token needs the openid scope");
  return `urn:li:person:${me.sub}`;
}

async function download(ctx: Ctx<any>, url: string, what: string): Promise<ArrayBuffer> {
  try {
    // A Notion file URL is presigned and lives about an hour — fetched seconds
    // after the block read, so that is plenty.
    return await ctx.http.get<ArrayBuffer>(url, { as: "buffer", private: true, timeoutMs: 60_000 });
  } catch (err) {
    throw new Error(explainError(err, `${what} download`));
  }
}

/**
 * One image URL → one LinkedIn image URN, ready to attach. Nothing is
 * published here, so every failure is definitive.
 */
async function uploadImage(
  ctx: Ctx<any>,
  token: string,
  author: string,
  sourceUrl: string,
  what: string,
): Promise<string> {
  let slot: { value?: { uploadUrl?: string; image?: string } };
  try {
    slot = await ctx.http.post(
      `${REST}/images?action=initializeUpload`,
      { initializeUploadRequest: { owner: author } },
      { headers: restHeaders(token) },
    );
  } catch (err) {
    throw new Error(explainError(err, `${what} upload slot`));
  }
  const uploadUrl = slot?.value?.uploadUrl;
  const urn = slot?.value?.image;
  if (!uploadUrl || !urn) throw new Error(`${what} upload slot: LinkedIn gave no upload URL`);

  const bytes = await download(ctx, sourceUrl, what);

  const put = await ctx.http.raw(uploadUrl, {
    method: "PUT",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" },
    body: bytes,
    timeoutMs: 120_000,
  });
  if (!put.ok) throw new Error(explain(put.status, await put.text(), `${what} upload`));

  // Posting before the image is AVAILABLE is refused, so wait for it.
  const deadline = Date.now() + IMAGE_POLL_MAX_MS;
  while (Date.now() < deadline) {
    let state: { status?: string };
    try {
      state = await ctx.http.get(`${REST}/images/${encodeURIComponent(urn)}`, { headers: restHeaders(token) });
    } catch (err) {
      throw new Error(explainError(err, `${what} status check`));
    }
    if (state?.status === "AVAILABLE") return urn;
    if (state?.status === "PROCESSING_FAILED") throw new Error(`${what}: LinkedIn failed to process the image`);
    await sleep(IMAGE_POLL_EVERY_MS, ctx.signal);
  }
  throw new Error(`${what}: still processing after ${IMAGE_POLL_MAX_MS / 1000}s`);
}

/**
 * Publishes and returns the post's URN (or null if LinkedIn created it but
 * did not say what it is called). Through `raw` because the URN only comes
 * back in the `x-restli-id` header, and because this call must not be retried
 * by the client.
 */
async function createPost(
  ctx: Ctx<any>,
  token: string,
  author: string,
  post: Post,
  imageUrns: string[],
): Promise<string | null> {
  const body: Record<string, unknown> = {
    author,
    commentary: littleText(post.text),
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  };
  if (imageUrns.length === 1) body.content = { media: { id: imageUrns[0] } };
  if (imageUrns.length > 1) body.content = { multiImage: { images: imageUrns.map((id) => ({ id })) } };

  let res: Response;
  try {
    res = await ctx.http.raw(`${REST}/posts`, {
      method: "POST",
      headers: { ...restHeaders(token), "content-type": "application/json" },
      body: JSON.stringify(body),
      timeoutMs: 60_000,
    });
  } catch (err) {
    throw new AmbiguousFailure(
      `publish: ${err instanceof Error ? err.message : String(err)} — AMBIGUOUS, not retried: ` +
        `the post MAY be live, check the profile before re-approving`,
    );
  }

  if (!res.ok) {
    const message = explain(res.status, await res.text(), "publish");
    if (res.status < 500) throw new Error(message);
    throw new AmbiguousFailure(
      `${message} — AMBIGUOUS, not retried: the post MAY be live, check the profile before re-approving`,
    );
  }
  return res.headers.get("x-restli-id");
}

export interface LinkedInResult {
  /** The log line, without the timestamp. */
  log: string;
  postUrl: string | null;
}

/**
 * Publishes one post. Throws a plain Error when nothing went out, and an
 * AmbiguousFailure when it may have.
 *
 * A dry run does every read a real one does — who the token belongs to, each
 * image downloaded — and stops before the first write (the upload slot), so it
 * proves the token and the images without anything appearing on the profile.
 */
export async function publishLinkedIn(
  ctx: Ctx<any>,
  token: string,
  post: Post,
  opts: { dryRun?: boolean } = {},
): Promise<LinkedInResult> {
  const problem = linkedinProblem(post);
  if (problem) throw new Error(problem);

  const author = await authorUrn(ctx, token);

  if (opts.dryRun) {
    for (let i = 0; i < post.images.length; i++) {
      await download(ctx, post.images[i]!, `image ${i + 1}`);
    }
    return {
      log: `DRY RUN — nothing published. Would post ${post.text.length} chars and ${post.images.length} image(s) as ${author}`,
      postUrl: null,
    };
  }

  const urns: string[] = [];
  for (let i = 0; i < post.images.length; i++) {
    urns.push(await uploadImage(ctx, token, author, post.images[i]!, `image ${i + 1}`));
  }

  const urn = await createPost(ctx, token, author, post, urns);
  return {
    log: urn ? `OK — ${urn}` : "OK — LinkedIn created the post but returned no id; find it on the profile",
    postUrl: urn ? `https://www.linkedin.com/feed/update/${urn}/` : null,
  };
}
