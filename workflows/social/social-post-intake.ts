import { z } from "zod";
import { defineWorkflow, webhook } from "../../src/core/define.ts";
import { LINKEDIN_IMAGES_MAX, LINKEDIN_TEXT_MAX } from "./_linkedin.ts";
import { parsePostAt, QUEUE, type Post, type QueueRow } from "./_post.ts";
import { THREADS_CAROUSEL_MAX, THREADS_TEXT_MAX } from "./_threads.ts";

/**
 * Queue a LinkedIn or Threads post from anywhere: `POST /hooks/social-post`.
 *
 * The door for scripts and anything without the automator MCP. (An agent with
 * the MCP can `add_row` on social_posts directly; this route adds the checks
 * up front, so a post that would fail at publish time is turned away now with
 * a 422 saying why, instead of a Telegram alert hours later.)
 *
 *   curl -X POST "$AUTOMATOR/hooks/social-post" \
 *     -H "x-automator-secret: $WEBHOOK_SECRET" -H "content-type: application/json" \
 *     -d '{"channel":"linkedin","text":"Hello","post_at":"2026-12-03 21:07","key":"hello-1"}'
 *
 * Body:
 *   channel   "linkedin" | "threads"
 *   text, images        one post (images: public https URLs), or
 *   posts               [{text, images}] — a Threads chain; LinkedIn joins them
 *   post_at   optional  "2026-12-03 21:07" (Malaysia time) or ISO 8601; empty = now
 *   title     optional  for the dashboard and the alert; defaults to the text's start
 *   key       optional  idempotency key: the same key again returns the first row
 *   source, link        optional, who queued it and where the post lives
 *   dry_run   optional  go through everything, publish nothing
 *
 * Answers `{ id, status, created, post_at }`. The poster takes it within four
 * minutes of post_at; the row's status and post_url say how it went.
 *
 * Images are URLs only, never uploaded bytes: a webhook's body is stored as
 * the run's input and in the inbox, and megabytes of base64 do not belong in
 * either.
 */

const imageUrl = z.string().regex(/^https?:\/\/\S+$/, "an image is a public http(s) URL");

const entry = z
  .object({
    text: z.string().optional(),
    images: z.array(imageUrl).optional(),
  })
  .strict();

const body = z
  .object({
    channel: z.enum(["linkedin", "threads"]),
    title: z.string().trim().max(200).optional(),
    text: z.string().optional(),
    images: z.array(imageUrl).optional(),
    posts: z.array(entry).max(25).optional(),
    post_at: z.string().nullable().optional(),
    key: z.string().trim().min(1).max(200).optional(),
    source: z.string().trim().max(200).optional(),
    link: z.string().trim().max(500).optional(),
    dry_run: z.boolean().optional(),
  })
  .strict()
  .transform((b, ctx) => {
    const issue = (message: string, path: string[] = []) => {
      ctx.addIssue({ code: "custom", message, path });
      return z.NEVER;
    };

    if (b.posts && (b.text !== undefined || b.images !== undefined)) {
      return issue("send either text/images (one post) or posts (a chain), not both");
    }
    const raw = b.posts ?? [{ text: b.text, images: b.images }];
    let posts: Post[] = raw
      .map((p) => ({ text: (p.text ?? "").trim(), images: p.images ?? [] }))
      .filter((p) => p.text || p.images.length > 0);
    if (posts.length === 0) return issue("nothing to post — no text and no images");

    if (b.channel === "linkedin") {
      const one = {
        text: posts.map((p) => p.text).filter(Boolean).join("\n\n"),
        images: posts.flatMap((p) => p.images),
      };
      if (one.text.length > LINKEDIN_TEXT_MAX) {
        return issue(`text is ${one.text.length} chars, LinkedIn caps posts at ${LINKEDIN_TEXT_MAX}`, ["text"]);
      }
      if (one.images.length > LINKEDIN_IMAGES_MAX) {
        return issue(`${one.images.length} images, LinkedIn caps a post at ${LINKEDIN_IMAGES_MAX}`, ["images"]);
      }
      posts = [one];
    } else {
      for (let i = 0; i < posts.length; i++) {
        const p = posts[i]!;
        if (p.text.length > THREADS_TEXT_MAX) {
          return issue(`post ${i + 1} is ${p.text.length} chars, Threads caps posts at ${THREADS_TEXT_MAX}`, ["posts", String(i)]);
        }
        if (p.images.length > THREADS_CAROUSEL_MAX) {
          return issue(`post ${i + 1} has ${p.images.length} images, Threads caps carousels at ${THREADS_CAROUSEL_MAX}`, ["posts", String(i)]);
        }
      }
    }

    const postAt = parsePostAt(b.post_at);
    if (postAt instanceof Error) return issue(postAt.message, ["post_at"]);

    const firstText = posts.find((p) => p.text)?.text ?? "";
    const title = b.title || firstText.split("\n")[0]!.slice(0, 80) || "Image post";

    return {
      channel: b.channel,
      title,
      posts,
      post_at: postAt,
      key: b.key ?? null,
      source: b.source || "api",
      link: b.link || null,
      dry_run: b.dry_run ?? false,
    };
  });

export type SocialPostRequest = z.output<typeof body>;

export default defineWorkflow<SocialPostRequest>({
  name: "social-post-intake",
  description: "Queues a LinkedIn or Threads post from any script (POST /hooks/social-post) into social_posts",

  trigger: webhook("social-post", {
    schema: body,
    // The caller is waiting for the row id, and the work is one local insert.
    respond: "sync",
  }),

  retries: 0,
  timeoutMs: 30_000,

  async run(ctx) {
    // A delivery arrives already parsed by the schema. A manual run — Run
    // now, the MCP `trigger` tool, a replay of something odd — skips the
    // door, so anything that is not the schema's output is parsed here.
    const given = ctx.input as unknown as Record<string, unknown> | undefined;
    const parsedAlready =
      !!given &&
      Array.isArray(given.posts) &&
      typeof given.source === "string" &&
      typeof given.dry_run === "boolean" &&
      (given.post_at === null || typeof given.post_at === "number");
    let req: SocialPostRequest;
    if (parsedAlready) req = ctx.input;
    else {
      const parsed = body.safeParse(given ?? {});
      if (!parsed.success) {
        throw new Error(
          "Not a post: " +
            parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "),
        );
      }
      req = parsed.data;
    }

    const { row, created } = await ctx.step(
      "queue",
      async () => {
        const result = ctx.table(QUEUE).insert({
          channel: req.channel,
          title: req.title,
          posts: req.posts,
          post_at: req.post_at,
          status: "approved",
          source: req.source,
          link: req.link,
          key: req.key,
          dry_run: req.dry_run,
        });
        const r = result.row as unknown as QueueRow;
        return { row: { id: r.id, status: r.status, post_at: r.post_at }, created: result.created };
      },
      { input: { channel: req.channel, title: req.title, key: req.key, dry_run: req.dry_run } },
    );

    if (!created) ctx.log.info(`Key "${req.key}" was already queued — returning that row, nothing new made`);

    return {
      id: row.id,
      status: row.status,
      created,
      post_at: row.post_at ? new Date(row.post_at).toISOString() : null,
    };
  },
});
