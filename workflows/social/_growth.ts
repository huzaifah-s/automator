import { parsePostAt, type Channel, type QueueRow } from "./_post.ts";

/**
 * The Growth content repo's post files, read and rewritten as text. Pure — no
 * network, no ctx — so it is tested on its own (test/social.test.ts).
 *
 * A post file (Growth `shared/post-format.md`) is front matter, then drafts,
 * then `## Final` holding the exact approved text: each `### #N` heading
 * starts one post, paragraphs are separated by a blank line, and an image is
 * a `![](../assets/<folder>/<file>)` line under the post it belongs to.
 */

/**
 * Folders whose posts go out on Huzaifah's own accounts. Others never do.
 *
 * `optIn`: an approved file there is not enough, it also needs
 * `outbox: true`. Braintree's rule is "I post them myself, unless I ask you
 * to post one", and an approved Braintree file normally means "ready for me to
 * post by hand" — without the flag the automator would post those too.
 */
export const GROWTH_FOLDERS: { folder: string; optIn: boolean }[] = [
  { folder: "brands/me", optIn: false },
  { folder: "clients/braintree", optIn: true },
];

function folderOf(path: string): { folder: string; optIn: boolean } | undefined {
  return GROWTH_FOLDERS.find(({ folder }) => {
    if (!path.startsWith(`${folder}/content/posts/`)) return false;
    return /^[^/]+\.md$/.test(path.slice(`${folder}/content/posts/`.length));
  });
}

/** A post file inside one of those folders. */
export function isGrowthPostPath(path: string): boolean {
  return folderOf(path) !== undefined;
}

/* ----------------------------------------------------------- front matter */

const FENCE = /^---\s*$/;

/** The front matter's line range, or null when the file has none. */
function frontRange(lines: string[]): { start: number; end: number } | null {
  if (!FENCE.test(lines[0] ?? "")) return null;
  for (let i = 1; i < lines.length; i++) if (FENCE.test(lines[i]!)) return { start: 0, end: i };
  return null;
}

function unquote(raw: string): string {
  const v = raw.trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1);
  }
  return v;
}

/**
 * The top-level `key: value` pairs. Enough YAML for these files and no more:
 * a list (`sources:` and its `- ...` items) reads as "", a quoted value is
 * unquoted, and an unquoted value loses a trailing ` # comment`.
 */
export function frontMatter(markdown: string): Record<string, string> {
  const lines = markdown.split(/\r?\n/);
  const range = frontRange(lines);
  const out: Record<string, string> = {};
  if (!range) return out;
  for (let i = range.start + 1; i < range.end; i++) {
    const m = /^([A-Za-z_][\w-]*):(.*)$/.exec(lines[i]!);
    if (!m) continue;
    let value = m[2]!.trim();
    if (!value.startsWith('"') && !value.startsWith("'")) value = value.replace(/\s+#.*$/, "");
    else {
      // A quoted value may still carry a comment after its closing quote.
      const q = value[0]!;
      const close = value.indexOf(q, 1);
      if (close > 0) value = value.slice(0, close + 1);
    }
    out[m[1]!] = unquote(value);
  }
  return out;
}

/**
 * Sets top-level keys, keeping everything else byte for byte. A key that is
 * not there yet goes in just before the closing `---`. Values are written
 * double-quoted when they need it.
 */
export function setFrontMatter(markdown: string, updates: Record<string, string>): string {
  const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
  const lines = markdown.split(/\r?\n/);
  const range = frontRange(lines);
  if (!range) throw new Error("the file has no front matter");
  const render = (v: string) => (v === "" || /[:#"'\s]|^[-?!&*]/.test(v) ? JSON.stringify(v) : v);

  const pending = new Map(Object.entries(updates));
  for (let i = range.start + 1; i < range.end; i++) {
    const m = /^([A-Za-z_][\w-]*):(.*)$/.exec(lines[i]!);
    if (!m || !pending.has(m[1]!)) continue;
    // Keep an inline comment (status: draft   # idea | draft …) where it was.
    const comment = /(\s+#.*)$/.exec(m[2]!.trim().startsWith('"') ? "" : m[2]!)?.[1] ?? "";
    lines[i] = `${m[1]}: ${render(pending.get(m[1]!)!)}${comment}`;
    pending.delete(m[1]!);
  }
  const added = [...pending].map(([k, v]) => `${k}: ${render(v)}`);
  lines.splice(range.end, 0, ...added);
  return lines.join(eol);
}

/** Adds `- line` at the end of `## Notes`, creating the section if needed. */
export function appendNote(markdown: string, note: string): string {
  const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
  const lines = markdown.split(/\r?\n/);
  const at = lines.findIndex((l) => /^##\s+Notes\s*$/.test(l));
  const item = `- ${note.replace(/\s*\n\s*/g, " ")}`;
  if (at === -1) {
    while (lines.length && lines[lines.length - 1]!.trim() === "") lines.pop();
    lines.push("", "## Notes", "", item, "");
    return lines.join(eol);
  }
  let end = lines.length;
  for (let i = at + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  // Insert after the section's last non-blank line.
  let last = end - 1;
  while (last > at && lines[last]!.trim() === "") last--;
  lines.splice(last + 1, 0, ...(last === at ? ["", item] : [item]));
  return lines.join(eol);
}

/* ------------------------------------------------------------ ## Final */

/** One post as the file says it: text, and images as repo paths. */
export interface FilePost {
  text: string;
  images: string[];
}

/** Resolves `../assets/x/y.jpg` against the post file's folder, POSIX-style. */
export function resolveRepoPath(fromFile: string, relative: string): string {
  if (relative.startsWith("/")) return relative.replace(/^\/+/, "");
  const parts = fromFile.split("/").slice(0, -1);
  for (const seg of relative.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

const IMAGE_LINE = /^!\[[^\]]*\]\(\s*<?([^)>\s]+)>?(?:\s+"[^"]*")?\s*\)$/;

/**
 * `## Final`, cut into posts. Text before any `### ` heading opens a post of
 * its own; `---` dividers and other headings are ignored; consecutive lines
 * stay one paragraph (a tight line break), and paragraphs are joined by a
 * blank line. The template's "(empty until I approve …)" placeholder counts
 * as empty.
 */
export function finalPosts(markdown: string, filePath: string): FilePost[] {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+Final\s*$/.test(l));
  if (start === -1) return [];

  const posts: { paragraphs: string[][]; images: string[] }[] = [];
  let current: (typeof posts)[number] | null = null;
  let paragraph: string[] | null = null;
  const open = () => {
    current = { paragraphs: [], images: [] };
    posts.push(current);
    paragraph = null;
    return current;
  };

  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^##\s/.test(line)) break; // the next section
    if (/^###\s/.test(line)) {
      open();
      continue;
    }
    const trimmed = line.trim();
    if (trimmed === "" || /^#{1,6}\s/.test(trimmed) || /^-{3,}$/.test(trimmed)) {
      paragraph = null;
      continue;
    }
    const image = IMAGE_LINE.exec(trimmed);
    if (image) {
      (current ?? open()).images.push(resolveRepoPath(filePath, image[1]!));
      paragraph = null;
      continue;
    }
    const post: (typeof posts)[number] = current ?? open();
    if (!paragraph) {
      paragraph = [];
      post.paragraphs.push(paragraph);
    }
    paragraph.push(line.replace(/\s+$/, ""));
  }

  return posts
    .map((p) => ({ text: p.paragraphs.map((para) => para.join("\n")).join("\n\n").trim(), images: p.images }))
    .filter((p) => !/^\(empty until/i.test(p.text))
    .filter((p) => p.text !== "" || p.images.length > 0);
}

/* -------------------------------------------------------- what is due */

export interface GrowthPostFile {
  path: string;
  title: string;
  channel: Channel;
  postAt: number;
  dryRun: boolean;
}

/**
 * Whether a file is an approved, due post for one of the two channels — or
 * the reason it is not, for the log. A file with `status: approved` but no
 * `post_at` is not due: the post format sets post_at on approval, and Notion's
 * rule (no Post Date never posts) is kept.
 */
export function duePostFile(
  path: string,
  fields: Record<string, string>,
  now = Date.now(),
): GrowthPostFile | { skip: string } {
  const folder = folderOf(path);
  if (!folder) return { skip: "not a post file in an outbox folder" };
  if (fields.status !== "approved") return { skip: `status is ${fields.status || "empty"}` };
  if (folder.optIn && fields.outbox !== "true") return { skip: `${folder.folder} posts only files with outbox: true` };
  const channel = fields.channel;
  if (channel !== "linkedin" && channel !== "threads") return { skip: `channel is ${channel || "empty"}` };
  const postAt = parsePostAt(fields.post_at);
  if (postAt === null) return { skip: "approved but post_at is empty" };
  if (postAt instanceof Error) return { skip: `post_at: ${postAt.message}` };
  if (postAt > now) return { skip: "not due yet" };
  return {
    path,
    title: fields.title || path.split("/").pop()!.replace(/\.md$/, ""),
    channel,
    postAt,
    dryRun: fields.dry_run === "true",
  };
}

/* ------------------------------------------------------------ write back */

/** Epoch ms as Malaysia time, "2026-12-03 21:07". */
export function myt(ms: number): string {
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
}

/**
 * The post file as it should read once its row is finished: `posted` with the
 * link in `thread_url` (the post-format's name for the live link on either
 * channel), or `failed` with the reason under Notes. A dry run only adds a
 * note, and leaves the status alone.
 */
export function writtenBack(
  text: string,
  row: Pick<QueueRow, "status" | "post_url" | "log" | "dry_run" | "posted_at">,
  now = Date.now(),
): string {
  const when = myt(row.posted_at ?? now);
  if (row.status !== "posted") {
    // A failure is written as failed even on a dry run: left approved, the
    // file would be queued again on the next tick, and fail again, forever.
    const what = row.dry_run ? "automator dry run" : "automator";
    return appendNote(setFrontMatter(text, { status: "failed" }), `${when} ${what}: ${row.log ?? "failed"}`);
  }
  if (row.dry_run) {
    // Status left alone: a posted row is never queued again, and nothing went out.
    return appendNote(text, `${when} automator dry run, nothing published: ${row.log ?? ""}`);
  }
  const next = setFrontMatter(text, { status: "posted", thread_url: row.post_url ?? "" });
  return row.post_url
    ? next
    : appendNote(next, `${when} automator posted it but got no link back; find it on the profile`);
}
