import type { Ctx, PollCtx } from "../../src/core/define.ts";
import type { DueItem, Outcome, Post } from "./_post.ts";

/**
 * The Notion source: a content database whose rows are **Approved** with a
 * **Post Date** that has arrived. Both posters read one (LinkedIn its own,
 * Threads the Founder's Contents Threads database), and behave exactly as
 * they did before the queue existed: the row is locked by flipping it to
 * Posting, and the result is written back as Posted/Failed with the Log and
 * the post's URL.
 *
 * The token is passed in, never read here — the credential is declared by the
 * workflow file that uses it.
 */

/** Pinned rather than floating: a schema change should not arrive unannounced. */
const NOTION_VERSION = "2022-06-28";

/** Blocks in one page body. Past this it is not a post, it is an essay. */
const MAX_BLOCK_PAGES = 5;

interface NotionTitleFragment {
  plain_text?: string;
}

interface NotionPage {
  id: string;
  url?: string;
  properties?: Record<string, { type?: string; title?: NotionTitleFragment[] }>;
}

interface NotionBlock {
  type?: string;
  [key: string]: unknown;
}

export function notionHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, "Notion-Version": NOTION_VERSION };
}

/**
 * The row's title. Found by property *type* rather than by the name "Name",
 * because a Notion database's title column can be called anything and renaming
 * it is a one-click accident.
 */
function titleOf(page: NotionPage): string {
  for (const prop of Object.values(page.properties ?? {})) {
    if (prop?.type !== "title") continue;
    const text = (prop.title ?? []).map((t) => t.plain_text ?? "").join("").trim();
    if (text) return text;
  }
  return "Untitled";
}

/**
 * Due rows, oldest Post Date first, capped in the *query* — poll marks
 * everything it emits as seen, so a row trimmed after emission would never be
 * offered again. A row with no Post Date matches no date filter and never
 * posts.
 */
export async function dueNotionRows(
  ctx: PollCtx,
  token: string,
  database: string,
  max: number,
): Promise<DueItem[]> {
  const res = await ctx.http.post<{ results: NotionPage[] }>(
    `https://api.notion.com/v1/databases/${database}/query`,
    {
      filter: {
        and: [
          { property: "Status", status: { equals: "Approved" } },
          { property: "Post Date", date: { on_or_before: new Date().toISOString() } },
        ],
      },
      sorts: [{ property: "Post Date", direction: "ascending" }],
      page_size: max,
    },
    { headers: notionHeaders(token) },
  );
  return res.results.map((page) => ({
    source: "notion" as const,
    id: page.id,
    title: titleOf(page),
    url: page.url ?? `https://www.notion.so/${page.id.replace(/-/g, "")}`,
  }));
}

/**
 * The one Notion write that happens before anything is published. The poll's
 * filter is `Status = Approved`, so Posting takes the row out of the query: a
 * run that dies after publishing can never post it twice.
 */
export async function lockNotionRow(ctx: Ctx<any>, token: string, pageId: string): Promise<{ status: string }> {
  await ctx.http.patch(
    `https://api.notion.com/v1/pages/${pageId}`,
    { properties: { Status: { status: { name: "Posting" } } } },
    { headers: notionHeaders(token) },
  );
  return { status: "Posting" };
}

export async function notionBlocks(ctx: Ctx<any>, token: string, pageId: string): Promise<NotionBlock[]> {
  return ctx.http
    .paginate<NotionBlock>(`https://api.notion.com/v1/blocks/${pageId}/children`, {
      headers: notionHeaders(token),
      query: { page_size: 100 },
      items: "results",
      next: { cursor: "next_cursor", param: "start_cursor" },
      maxPages: MAX_BLOCK_PAGES,
    })
    .all();
}

/** Writes the outcome back: Status, Log, and the URL column (null, never ""). */
export async function recordNotionRow(
  ctx: Ctx<any>,
  token: string,
  pageId: string,
  outcome: Outcome,
  urlProperty: string,
): Promise<{ status: string }> {
  await ctx.http.patch(
    `https://api.notion.com/v1/pages/${pageId}`,
    {
      properties: {
        Status: { status: { name: outcome.status } },
        Log: { rich_text: [{ text: { content: outcome.log } }] },
        [urlProperty]: { url: outcome.postUrl },
      },
    },
    { headers: notionHeaders(token) },
  );
  return { status: outcome.status };
}

/* ---------------------------------------------------------- body → posts */

const HEADINGS = new Set(["heading_1", "heading_2", "heading_3"]);
/** `quote` still counts, so pages written before the template changed work. */
const TEXTUAL = new Set(["paragraph", "quote"]);

function plainText(block: NotionBlock, type: string): string {
  const holder = block[type] as { rich_text?: NotionTitleFragment[]; text?: NotionTitleFragment[] } | undefined;
  const rich = holder?.rich_text ?? holder?.text ?? [];
  // plain_text keeps a soft break (shift+enter) as a bare \n, which is exactly
  // the tight line the author meant.
  return rich.map((t) => t.plain_text ?? "").join("");
}

function imageUrl(block: NotionBlock): string | undefined {
  const image = block.image as { file?: { url?: string }; external?: { url?: string } } | undefined;
  // A Notion-hosted file is a presigned S3 URL that expires in about an hour.
  // Fine: it is fetched seconds after the block read.
  return image?.file?.url ?? image?.external?.url;
}

/**
 * A page read top to bottom and cut into a chain (Threads).
 *
 * **A heading starts a new post.** Everything under it until the next heading
 * belongs to that post. Separate paragraph blocks are joined with a blank
 * line; a soft break inside one stays a tight line; empty paragraphs are
 * dropped. Everything else — the heading's own text, toggles, callouts,
 * dividers, code — is ignored and nested blocks are never fetched, which is
 * what keeps the Notion template's instruction toggle from being posted.
 */
export function chainFromBlocks(blocks: NotionBlock[]): Post[] {
  const drafts: { lines: string[]; images: string[] }[] = [];
  let current: { lines: string[]; images: string[] } | null = null;
  const start = () => {
    current = { lines: [], images: [] };
    drafts.push(current);
    return current;
  };

  for (const block of blocks) {
    const type = block.type;
    if (!type) continue;
    if (HEADINGS.has(type)) {
      start();
      continue;
    }
    if (TEXTUAL.has(type)) {
      // Text before any heading opens a post of its own rather than vanishing.
      (current ?? start()).lines.push(plainText(block, type));
      continue;
    }
    if (type === "image") {
      const url = imageUrl(block);
      if (url) (current ?? start()).images.push(url);
    }
  }

  return drafts
    .map((d) => ({ text: d.lines.filter((l) => l.trim()).join("\n\n").trim(), images: d.images }))
    // A structural heading like "# Contents" opens a post with nothing under it.
    .filter((p) => p.text !== "" || p.images.length > 0);
}

/**
 * The whole page body as one post (LinkedIn): every paragraph in order, a
 * blank line between, headings ignored, every image attached.
 */
export function postFromBlocks(blocks: NotionBlock[]): Post {
  const lines: string[] = [];
  const images: string[] = [];
  for (const block of blocks) {
    const type = block.type;
    if (!type) continue;
    if (TEXTUAL.has(type)) {
      const holder = block[type] as { rich_text?: NotionTitleFragment[] } | undefined;
      const text = (holder?.rich_text ?? []).map((t) => t.plain_text ?? "").join("");
      if (text.trim()) lines.push(text);
      continue;
    }
    if (type === "image") {
      const url = imageUrl(block);
      if (url) images.push(url);
    }
  }
  return { text: lines.join("\n\n").trim(), images };
}
