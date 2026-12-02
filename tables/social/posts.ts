import { bool, datetime, defineTable, enumOf, json, text } from "../../src/core/define.ts";

/**
 * Posts waiting to go out on LinkedIn or Threads, from anywhere but Notion.
 *
 * The posters (`workflows/social/`) read two sources: their Notion database,
 * and this table. Anything can put a row here — an agent over MCP
 * (`add_row`), a script through `POST /hooks/social-post`
 * (`social-post-intake`), the Growth repo through `growth-outbox`, or a person
 * on the Tables tab. The poster takes an `approved` row once `post_at` has
 * passed (empty means now), flips it to `posting` before anything is
 * published, and writes `posted` with the link, or `failed` with the reason.
 *
 * `posting` is the lock. A row left on it after a crash is never picked up
 * again: check the account, then set it to `posted` or back to `approved` by
 * hand. A `failed` row whose log says AMBIGUOUS may be live — look before
 * re-approving it.
 */
export default defineTable({
  name: "social_posts",
  description:
    "Posts for LinkedIn and Threads from outside Notion. approved: waiting for post_at. " +
    "posting: being published (a row stuck here needs a look). posted / failed: finished. " +
    "cancelled: never to go out.",

  columns: {
    channel: enumOf(["linkedin", "threads"], {
      label: "Channel",
      help: "linkedin: Huzaifah's profile. threads: the account the Notion Threads database posts to.",
    }),
    title: text({ label: "Title", help: "For the dashboard and the failure alert. Never posted." }),
    posts: json({
      label: "Posts",
      help:
        'A list of {"text": "...", "images": ["https://..."]}. Threads: one entry per post in the chain ' +
        "(each ≤ 500 chars, ≤ 20 images). LinkedIn: one entry (≤ 3000 chars, ≤ 20 images); more are joined. " +
        "Images are public https URLs.",
    }),
    post_at: datetime({
      nullable: true,
      label: "Post at",
      help: "Epoch milliseconds. Empty: as soon as the poster next looks (every 4 minutes).",
    }),
    status: enumOf(["approved", "posting", "posted", "failed", "cancelled"], {
      default: "approved",
      label: "Status",
    }),
    post_url: text({ nullable: true, label: "Post URL", help: "The live link, once posted." }),
    log: text({ nullable: true, label: "Log", help: "What the poster did, or why it failed." }),
    posted_at: datetime({ nullable: true, label: "Posted" }),
    source: text({
      nullable: true,
      label: "Source",
      help: 'Who queued it: "growth:<path in the repo>", "api", or a name of your choosing.',
    }),
    link: text({
      nullable: true,
      label: "Source link",
      help: "Where the post lives at its source (a GitHub file, a doc). The failure alert links here.",
    }),
    key: text({
      nullable: true,
      label: "Key",
      help: "Optional idempotency key. A second row with the same key is never made, so a retried call is safe.",
    }),
    dry_run: bool({
      default: false,
      label: "Dry run",
      help: "Go through everything but publish nothing. The log says what would have gone out.",
    }),
    staged: json({
      nullable: true,
      label: "Staged images",
      help: "R2 keys growth-outbox put the repo's images under, deleted once the post is finished.",
    }),
    write_back: enumOf(["pending", "done", "error"], {
      nullable: true,
      label: "Write back",
      help: "Growth rows only: whether the result has been committed into the post file yet.",
    }),
  },

  dedupe: "key",
  order: { column: "created_at", direction: "desc" },
});
