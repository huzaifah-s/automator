/**
 * The posters' sources, without the network: the Growth post-file reader and
 * writer, the Notion body readers, the queue row checks, and the queue lock
 * against a real (temporary) social_posts table.
 *
 * Publishing is not here — it needs LinkedIn and Threads. That is what
 * `bun run try` and a `dry_run` row are for (see workflows/social/).
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// The core opens the database at import, so this has to come first — the
// dynamic imports below are what make the ordering possible.
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "automator-social-")), "test.db");

const growth = await import("../workflows/social/_growth.ts");
const post = await import("../workflows/social/_post.ts");
const notion = await import("../workflows/social/_notion.ts");
const linkedin = await import("../workflows/social/_linkedin.ts");
const threads = await import("../workflows/social/_threads.ts");
const tables = await import("../src/core/tables.ts");

const FILE = `---
title: The button says "Tekan HANTAR", not "Submit"
channel: linkedin        # threads | linkedin
pillar: general
status: approved         # idea | draft | approved
post_at: "2026-12-02 21:07"
slot: ""
sources:
  - about.md Brand: field copy is in Malay
needs: ""
notion: ""
thread_url: ""
---

## Draft A

### #1

draft text that must never be posted

## Final

### #1

line one
tight line under it

line two (with brackets) and a #tag

![](../assets/2026-12-02-tekan-hantar/01-cover.jpg)

---

### #2

![](../assets/2026-12-02-tekan-hantar/02.png)

## Notes

- earlier note
`;
const PATH = "clients/braintree/content/posts/2026-12-02-tekan-hantar.md";

describe("Growth post files", () => {
  test("front matter: comments dropped, quotes removed, lists empty", () => {
    const f = growth.frontMatter(FILE);
    expect(f.title).toBe('The button says "Tekan HANTAR", not "Submit"');
    expect(f.channel).toBe("linkedin");
    expect(f.status).toBe("approved");
    expect(f.post_at).toBe("2026-12-02 21:07");
    expect(f.thread_url).toBe("");
    expect(f.sources).toBe("");
  });

  test("only post files in the outbox folders", () => {
    expect(growth.isGrowthPostPath(PATH)).toBe(true);
    expect(growth.isGrowthPostPath("brands/me/content/posts/x.md")).toBe(true);
    expect(growth.isGrowthPostPath("clients/other/content/posts/x.md")).toBe(false);
    expect(growth.isGrowthPostPath("brands/me/content/posts/sub/x.md")).toBe(false);
    expect(growth.isGrowthPostPath("brands/me/content/assets/x/y.md")).toBe(false);
  });

  test("## Final becomes posts, drafts and dividers ignored, images resolved", () => {
    const posts = growth.finalPosts(FILE, PATH);
    expect(posts).toEqual([
      {
        text: "line one\ntight line under it\n\nline two (with brackets) and a #tag",
        images: ["clients/braintree/content/assets/2026-12-02-tekan-hantar/01-cover.jpg"],
      },
      { text: "", images: ["clients/braintree/content/assets/2026-12-02-tekan-hantar/02.png"] },
    ]);
  });

  test("an empty Final or the template placeholder is nothing to post", () => {
    expect(growth.finalPosts(FILE.replace(/## Final[\s\S]*## Notes/, "## Final\n\n## Notes"), PATH)).toEqual([]);
    const placeholder = "## Final\n\n(empty until I approve. Then the exact text I approved.)\n\n## Notes\n";
    expect(growth.finalPosts(placeholder, PATH)).toEqual([]);
  });

  test("text before any ### heading is a post of its own", () => {
    expect(growth.finalPosts("## Final\n\nno heading here\n\n## Notes\n", PATH)).toEqual([
      { text: "no heading here", images: [] },
    ]);
  });

  test("Braintree files post only with outbox: true; brands/me needs no flag", () => {
    const fields = growth.frontMatter(FILE);
    const at = Date.parse("2026-12-02T13:07:00Z");
    expect(growth.duePostFile(PATH, fields, at)).toEqual({ skip: "clients/braintree posts only files with outbox: true" });
    expect(growth.duePostFile("brands/me/content/posts/x.md", fields, at)).toHaveProperty("channel", "linkedin");
  });

  test("due: approved, a channel, post_at passed (Malaysia time)", () => {
    const fields: Record<string, string> = { ...growth.frontMatter(FILE), outbox: "true" };
    const at = Date.parse("2026-12-02T13:07:00Z"); // 21:07 MYT
    const due = growth.duePostFile(PATH, fields, at);
    expect(due).toEqual({ path: PATH, title: fields.title!, channel: "linkedin", postAt: at, dryRun: false });
    expect(growth.duePostFile(PATH, fields, at - 60_000)).toEqual({ skip: "not due yet" });
    expect(growth.duePostFile(PATH, { ...fields, status: "draft" }, at)).toEqual({ skip: "status is draft" });
    expect(growth.duePostFile(PATH, { ...fields, post_at: "" }, at)).toEqual({ skip: "approved but post_at is empty" });
    expect(growth.duePostFile("clients/x/content/posts/a.md", fields, at)).toHaveProperty("skip");
    expect(growth.duePostFile(PATH, { ...fields, dry_run: "true" }, at)).toHaveProperty("dryRun", true);
  });

  test("set front matter keeps every other byte and inline comments", () => {
    const next = growth.setFrontMatter(FILE, { status: "posted", thread_url: "https://www.linkedin.com/feed/update/urn:li:share:1/" });
    expect(next).toContain("status: posted         # idea | draft | approved");
    expect(next).toContain('thread_url: "https://www.linkedin.com/feed/update/urn:li:share:1/"');
    expect(growth.frontMatter(next).thread_url).toBe("https://www.linkedin.com/feed/update/urn:li:share:1/");
    expect(next.replace(/^status:.*$/m, "").replace(/^thread_url:.*$/m, "")).toBe(
      FILE.replace(/^status:.*$/m, "").replace(/^thread_url:.*$/m, ""),
    );
  });

  test("notes are appended at the end of ## Notes", () => {
    const next = growth.appendNote(FILE, "new note");
    expect(next.endsWith("- earlier note\n- new note\n")).toBe(true);
    const none = growth.appendNote("---\na: b\n---\n\nbody\n", "first");
    expect(none).toBe("---\na: b\n---\n\nbody\n\n## Notes\n\n- first\n");
  });

  test("write back: posted, failed, dry run", () => {
    const row = { post_url: "https://x.test/p/1", log: "the log", posted_at: Date.parse("2026-12-02T13:08:00Z") };
    const posted = growth.writtenBack(FILE, { ...row, status: "posted", dry_run: false });
    expect(growth.frontMatter(posted).status).toBe("posted");
    expect(growth.frontMatter(posted).thread_url).toBe("https://x.test/p/1");

    const failed = growth.writtenBack(FILE, { ...row, status: "failed", post_url: null, dry_run: false });
    expect(growth.frontMatter(failed).status).toBe("failed");
    expect(failed).toContain("- 2026-12-02 21:08 automator: the log");

    const dry = growth.writtenBack(FILE, { ...row, status: "posted", dry_run: true });
    expect(growth.frontMatter(dry).status).toBe("approved");
    expect(dry).toContain("automator dry run, nothing published: the log");

    // A failed dry run must not stay approved, or it is queued again forever.
    const dryFailed = growth.writtenBack(FILE, { ...row, status: "failed", dry_run: true });
    expect(growth.frontMatter(dryFailed).status).toBe("failed");
    expect(dryFailed).toContain("automator dry run: the log");
  });
});

describe("post_at", () => {
  test("no zone means Malaysia time; a zone is taken as given", () => {
    expect(post.parsePostAt("2026-12-03 21:07")).toBe(Date.parse("2026-12-03T13:07:00Z"));
    expect(post.parsePostAt("2026-12-03T21:07:30")).toBe(Date.parse("2026-12-03T13:07:30Z"));
    expect(post.parsePostAt("2026-12-03T13:07:00Z")).toBe(Date.parse("2026-12-03T13:07:00Z"));
    expect(post.parsePostAt("")).toBeNull();
    expect(post.parsePostAt(undefined)).toBeNull();
    expect(post.parsePostAt("tomorrow")).toBeInstanceOf(Error);
  });
});

describe("Notion bodies (unchanged behaviour)", () => {
  const para = (text: string) => ({ type: "paragraph", paragraph: { rich_text: [{ plain_text: text }] } });
  const h3 = { type: "heading_3", heading_3: { rich_text: [{ plain_text: "#1" }] } };
  const img = (url: string) => ({ type: "image", image: { file: { url } } });
  const toggle = { type: "toggle", toggle: { rich_text: [{ plain_text: "instructions" }] } };

  test("Threads: a heading starts a post, empties dropped", () => {
    const blocks = [
      { type: "heading_1", heading_1: { rich_text: [{ plain_text: "Contents" }] } },
      toggle,
      h3, para("one"), para(""), para("two"), img("https://n/1.jpg"),
      h3, para("three"),
    ];
    expect(notion.chainFromBlocks(blocks)).toEqual([
      { text: "one\n\ntwo", images: ["https://n/1.jpg"] },
      { text: "three", images: [] },
    ]);
  });

  test("LinkedIn: the whole body is one post", () => {
    expect(notion.postFromBlocks([h3, para("one"), toggle, para("two"), img("https://n/1.jpg")])).toEqual({
      text: "one\n\ntwo",
      images: ["https://n/1.jpg"],
    });
  });
});

describe("publishers' pure parts", () => {
  test("LinkedIn little text escapes every markup character", () => {
    expect(linkedin.littleText("a (b) [c] {d} <e> @f #g *h _i ~j |k \\l")).toBe(
      "a \\(b\\) \\[c\\] \\{d\\} \\<e\\> \\@f \\#g \\*h \\_i \\~j \\|k \\\\l",
    );
  });

  test("LinkedIn joins a chain into one post and checks limits", () => {
    const one = linkedin.asOnePost([{ text: "a", images: ["u1"] }, { text: "", images: ["u2"] }, { text: "b", images: [] }]);
    expect(one).toEqual({ text: "a\n\nb", images: ["u1", "u2"] });
    expect(linkedin.linkedinProblem(one)).toBeNull();
    expect(linkedin.linkedinProblem({ text: "x".repeat(3001), images: [] })).toContain("3000");
    expect(linkedin.linkedinProblem({ text: "", images: [] })).toContain("nothing to post");
  });

  test("Threads limits", () => {
    expect(threads.threadsProblem({ text: "x".repeat(500), images: [] }, "post 1")).toBeNull();
    expect(threads.threadsProblem({ text: "x".repeat(501), images: [] }, "post 1")).toContain("500");
    expect(threads.threadsProblem({ text: "", images: Array(21).fill("u") }, "post 2")).toContain("post 2");
  });
});

describe("queue rows", () => {
  test("posts are checked for shape, a hand-written row included", () => {
    expect(post.rowPosts({ posts: [{ text: " hi ", images: ["https://a/b.jpg"] }, { text: "" }] })).toEqual([
      { text: "hi", images: ["https://a/b.jpg"] },
    ]);
    expect(post.rowPosts({ posts: "hello" })).toContain("must be a list");
    expect(post.rowPosts({ posts: [{ text: 5 }] })).toContain("not text");
    expect(post.rowPosts({ posts: [{ text: "a", images: ["/local.jpg"] }] })).toContain("http(s) URLs");
  });
});

describe("the queue table", () => {
  // Every table's DDL on a fresh file — a few seconds on a slow disk.
  beforeAll(async () => {
    await tables.loadTables(resolve(import.meta.dir, "../tables"));
  }, 60_000);

  const ctx = { table: (name: string) => tables.table(name) } as any;

  test("due rows: approved, this channel, post_at passed or empty", () => {
    const t = tables.table(post.QUEUE);
    const now = Date.now();
    const insert = (values: Record<string, unknown>) =>
      (t.insert({ channel: "linkedin", title: "t", posts: [{ text: "x" }], ...values }).row as any).id as string;

    const past = insert({ post_at: now - 60_000 });
    const asap = insert({});
    insert({ post_at: now + 3_600_000 });
    insert({ channel: "threads" });
    insert({ status: "posted" });

    const due = post.dueRows("linkedin", 10, now).map((r) => r.id);
    expect(due.sort()).toEqual([past, asap].sort());
  });

  test("the lock is taken once: approved → posting, then refused", () => {
    const t = tables.table(post.QUEUE);
    const id = (t.insert({ channel: "threads", title: "lock me", posts: [{ text: "x" }] }).row as any).id;
    expect(post.lockRow(ctx, id)).toEqual({ locked: true });
    expect((t.get(id) as any).status).toBe("posting");
    expect(post.lockRow(ctx, id)).toEqual({ locked: false, reason: "the row is posting, not approved" });
    expect(post.lockRow(ctx, "nope")).toEqual({ locked: false, reason: "the row is gone" });
  });

  test("a re-approved row is a new poll item", () => {
    const t = tables.table(post.QUEUE);
    const row = t.insert({ channel: "threads", title: "again", posts: [{ text: "x" }] }).row as any;
    const first = post.queueItem(row).pollId;
    Bun.sleepSync(2);
    const updated = t.update(row.id, { status: "failed" });
    const again = t.update(row.id, { status: "approved" }) as any;
    expect(post.queueItem(again).pollId).not.toBe(first);
    expect(updated).toBeTruthy();
  });

  test("record: growth rows wait for write-back, others do not", () => {
    const t = tables.table(post.QUEUE);
    const outcome = { ref: "", name: "", url: "", status: "Posted" as const, log: "ok", postUrl: "https://p/1" };
    const plain = (t.insert({ channel: "linkedin", title: "a", posts: [] }).row as any).id;
    const fromGrowth = (t.insert({ channel: "linkedin", title: "b", posts: [], source: "growth:brands/me/content/posts/x.md" }).row as any).id;
    post.recordRow(ctx, plain, outcome);
    post.recordRow(ctx, fromGrowth, { ...outcome, status: "Failed", postUrl: null });
    expect(t.get(plain)).toMatchObject({ status: "posted", post_url: "https://p/1", write_back: null });
    expect(t.get(fromGrowth)).toMatchObject({ status: "failed", post_url: null, write_back: "pending" });
  });

  test("the same key never makes a second row", () => {
    const t = tables.table(post.QUEUE);
    const a = t.insert({ channel: "linkedin", title: "k", posts: [], key: "same" });
    const b = t.insert({ channel: "linkedin", title: "k2", posts: [], key: "same" });
    expect(b.created).toBe(false);
    expect((b.row as any).id).toBe((a.row as any).id);
  });
});
