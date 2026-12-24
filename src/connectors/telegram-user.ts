import { z } from "zod";
import {
  createTelegramUser,
  type TelegramUserChat,
  type TelegramUserConnection,
  type TelegramUserFile,
  type TelegramUserMessage,
} from "../integrations/telegram-user.ts";
import type { Connector, ConnectorCall, ToolResult } from "./types.ts";

/**
 * Telegram, as the account itself — read-only, and only the chats a grant
 * names: by folder, by chat id, or both.
 *
 * **A folder is a live limit.** The grant stores the folder's title, not the
 * chats in it, so moving a chat into or out of the folder on the phone changes
 * what the token can read within a minute (`ALLOWED_TTL_MS`). That is the
 * point of naming a folder rather than a list: the phone stays the one place
 * the boundary is edited. A folder defined by rules ("all groups") reaches
 * whatever those rules match, exactly as the phone shows it.
 *
 * **The boundary is checked here, not trusted to the model.** Every tool that
 * takes a chat resolves it against the allowed list first, and a chat outside
 * it is refused by name — including a numeric id the model guessed or was
 * handed inside a message. `search` without a chat searches each allowed chat
 * rather than Telegram's global search, so a result from outside cannot come
 * back to be filtered out afterwards.
 *
 * **Nothing is kept.** Reads are `private` and go to the client and nowhere
 * else: no run record, no table, no log line with a message in it. Telegram's
 * service account (777000), where login codes arrive, is never readable, even
 * if a folder contains it.
 *
 * **A file is read, not kept.** `download` holds one message's photo or file
 * in memory for the call: a picture goes back as an image, a PDF as its text
 * row by row, a text file as text. Nothing is written to disk.
 *
 * **One write tool, `send`, and only to the same chats.** Decided on
 * 2026-12-24: a client like Claude sends a message the user has approved in
 * the conversation, as the account, to a chat the grant can already read —
 * resolved by `needChat`, so a chat outside the folders is refused by name
 * exactly as for a read. Like every `write` tool it is listed only for a
 * `full` grant, so a read token is unchanged. Plain text, no link preview.
 * The same text to the same chat inside `RESEND_MS` is refused, so a client
 * that retries a call it thinks failed does not send it twice. The text is
 * not kept or logged; the reply names only the chat and the new message id.
 * The personal assistant's agent still cannot send: this is a connector a
 * token is granted, not one of Maria's tools.
 */

interface Limits {
  folders: string[];
  chats: number[];
}

/** Telegram's own notifications account, which sends login codes. */
const TELEGRAM_SERVICE = 777000;
/** How long the allowed chat list is reused before the folders are read again. */
const ALLOWED_TTL_MS = 60_000;
/** Most chats `search` looks through when no chat is given. */
const SEARCH_CHATS = 40;
/** A long message is cut here; `history` around its id shows it again whole. */
const TEXT_MAX = 1_500;
/** Biggest file `download` fetches. */
const DOWNLOAD_MAX = 20 * 1024 * 1024;
/**
 * Biggest picture `download` hands over as an image. Claude refuses an image
 * over 5 MB, and base64 makes 3.7 MB into 5.
 */
const IMAGE_MAX = 3.7 * 1024 * 1024;
/** Most text `download` returns from one file; `from_page` reads on. */
const FILE_TEXT_MAX = 150_000;
/** Longest message `send` takes — Telegram's own limit. */
const SEND_MAX = 4_096;
/** How long the same text to the same chat is refused after a send. */
const RESEND_MS = 10 * 60_000;

const listOf = <T extends z.ZodTypeAny>(item: T) => z.array(item).default([]);

const schema = z
  .object({
    folders: listOf(z.string().trim().min(1, "A folder name cannot be empty")),
    chats: listOf(
      z.coerce
        .number({ error: "A chat is its numeric id, like -1001234567890" })
        .int("A chat is its numeric id, like -1001234567890")
        .refine((n) => n !== 0, "0 is not a chat id"),
    ),
  })
  .strict()
  .refine((l) => l.folders.length + l.chats.length > 0, {
    message: "Name at least one folder or chat — a Telegram grant does not mean every chat",
  }) as unknown as z.ZodType<Limits>;

function connection(values: Record<string, string>): TelegramUserConnection {
  const { api_id, api_hash, session } = values;
  if (!api_id || !api_hash || !session) {
    throw new Error("This Telegram credential is not connected — log in with `bun run telegram-login`");
  }
  return { api_id, api_hash, session };
}

/* ------------------------------------------------------- allowed chats */

const allowedCache = new Map<string, { at: number; chats: Promise<TelegramUserChat[]> }>();

/** Every chat this grant may read, from its folders and its named chats. */
function allowedChats(call: ConnectorCall<Limits>): Promise<TelegramUserChat[]> {
  const key = JSON.stringify([call.grant.connector, call.grant.credential, call.limits]);
  const hit = allowedCache.get(key);
  if (hit && Date.now() - hit.at < ALLOWED_TTL_MS) return hit.chats;

  const chats = (async () => {
    const tg = createTelegramUser(call.signal);
    const credential = connection(call.credential);
    const byId = new Map<number, TelegramUserChat>();
    for (const folder of call.limits.folders) {
      for (const chat of await tg.chats({ folder, limit: 200, credential, private: true })) {
        byId.set(chat.id, chat);
      }
    }
    for (const id of call.limits.chats) {
      if (byId.has(id)) continue;
      // A named chat that is not in the list (or no longer resolves) is
      // left out rather than failing the call: the grant still reaches the
      // others, and `chats` says how many came back.
      const peer = await tg.resolve(id, { credential, private: true }).catch(() => undefined);
      if (peer) {
        byId.set(id, {
          ...peer,
          unread: 0,
          mentions: 0,
          markedUnread: false,
          muted: false,
          pinned: false,
          archived: false,
          lastMessage: undefined,
        });
      }
    }
    byId.delete(TELEGRAM_SERVICE);
    return [...byId.values()];
  })();

  allowedCache.set(key, { at: Date.now(), chats });
  // A failure is not cached: the next call should try the folders again.
  chats.catch(() => allowedCache.get(key)?.chats === chats && allowedCache.delete(key));
  return chats;
}

/** The one allowed chat a tool was asked about, by id or exact name. */
async function needChat(args: Record<string, unknown>, call: ConnectorCall<Limits>): Promise<TelegramUserChat> {
  const raw = args["chat"];
  const given = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  if (!given) throw new Error("`chat` is required — an id or a name from `telegram_chats`.");

  const allowed = await allowedChats(call);
  const asId = /^-?\d+$/.test(given) ? Number(given) : undefined;
  const byId = asId !== undefined ? allowed.find((c) => c.id === asId) : undefined;
  if (byId) return byId;

  const wanted = given.replace(/^@/, "").toLowerCase();
  const named = allowed.filter(
    (c) => c.name.toLowerCase() === wanted || c.username?.toLowerCase() === wanted,
  );
  if (named.length === 1) return named[0]!;
  if (named.length > 1) {
    throw new Error(`Several chats are called "${given}": ${named.map((c) => c.id).join(", ")}. Pass the id.`);
  }
  throw new Error(
    `"${given}" is not a chat this token can read. Call \`telegram_chats\` for the ones it can.`,
  );
}

/* ---------------------------------------------------------- formatting */

const stamp = new Intl.DateTimeFormat("sv-SE", {
  timeZone: process.env.TZ || undefined,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const when = (iso: string) => stamp.format(new Date(iso));

const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s*\n\s*/g, " ⏎ ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

function messageLine(m: TelegramUserMessage, withChat = false): string {
  const who = m.outgoing ? "me" : (m.from?.name ?? m.chatName);
  const body = m.service
    ? "(service notice)"
    : [m.media ? `[${m.media}]` : "", oneLine(m.text, TEXT_MAX)].filter(Boolean).join(" ") || "(empty)";
  return (
    `#${m.id} ${when(m.date)} ` +
    (withChat ? `[${m.chatName}] ` : "") +
    `${who}${m.replyTo ? ` ↩#${m.replyTo}` : ""}: ${body}`
  );
}

const zoneNote = `Times are ${process.env.TZ || "the server's local time"}.`;

const num = (args: Record<string, unknown>, key: string, def: number, max: number) => {
  const n = Number(args[key] ?? def);
  return Number.isFinite(n) ? Math.min(max, Math.max(1, Math.trunc(n))) : def;
};

const optId = (args: Record<string, unknown>, key: string) => {
  if (args[key] === undefined || args[key] === null || args[key] === "") return undefined;
  const n = Number(args[key]);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`\`${key}\` is a message id — a positive whole number.`);
  return n;
};

/* ------------------------------------------------------------ download */

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const TEXT_TYPES = /^text\/|^application\/(json|xml|csv)\b/;

/**
 * A PDF page as lines read left to right, top to bottom. PDF.js hands text
 * back in the order it was drawn, which for a table is often one column
 * after another, so a price list's names and prices come apart. Grouping
 * by height puts each row back together; a wide gap becomes " | ".
 */
function pageRows(content: { items: unknown[] }): string {
  const items = content.items.flatMap((i) => {
    const it = i as { str?: string; transform?: number[]; width?: number; height?: number };
    return it.str?.trim() && it.transform
      ? [{ s: it.str, x: it.transform[4]!, y: it.transform[5]!, w: it.width ?? 0, h: it.height || 8 }]
      : [];
  });
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: (typeof items)[] = [];
  for (const it of items) {
    const row = rows.at(-1);
    if (row && Math.abs(row[0]!.y - it.y) <= Math.max(2, it.h * 0.4)) row.push(it);
    else rows.push([it]);
  }
  return rows
    .map((row) =>
      row
        .sort((a, b) => a.x - b.x)
        .reduce((line, it, n) => {
          if (n === 0) return it.s;
          const prev = row[n - 1]!;
          return line + (it.x - (prev.x + prev.w) > prev.h * 1.5 ? " | " : " ") + it.s;
        }, ""),
    )
    .join("\n");
}

/**
 * A downloaded file as something a model can read: a picture as an image,
 * a PDF as its text page by page, a text file as text. Anything else is
 * named and refused rather than handed over as bytes nobody can read.
 */
async function readable(
  file: TelegramUserFile,
  header: string,
  fromPage: number,
): Promise<ToolResult> {
  const size = `${(file.bytes.byteLength / 1024).toFixed(0)} KB`;
  const head = `${header} — ${file.fileName ?? file.media}, ${file.mimeType}, ${size}.`;

  if (IMAGE_TYPES.has(file.mimeType)) {
    if (file.bytes.byteLength > IMAGE_MAX) {
      return `${head} Too big to show as an image (most is ${(IMAGE_MAX / 1024 / 1024).toFixed(1)} MB).`;
    }
    return [
      { type: "text", text: head },
      { type: "image", data: Buffer.from(file.bytes).toString("base64"), mimeType: file.mimeType },
    ];
  }

  if (file.mimeType === "application/pdf" || file.fileName?.toLowerCase().endsWith(".pdf")) {
    const { getDocumentProxy } = await import("unpdf");
    // verbosity 0: PDF.js warns about font quirks on stdout, and that is not ours to log.
    const pdf = await getDocumentProxy(new Uint8Array(file.bytes), { verbosity: 0 });
    const totalPages = pdf.numPages;
    if (fromPage > totalPages) return `${head} It has ${totalPages} page${totalPages > 1 ? "s" : ""}.`;
    const text: string[] = [];
    for (let i = 1; i <= totalPages; i++) text.push(pageRows(await (await pdf.getPage(i)).getTextContent()));
    const words = text.join("").replace(/\s+/g, "").length;
    if (words < 20 * totalPages) {
      // A scan, or a design export with its text turned to shapes.
      return (
        `${head} ${totalPages} page${totalPages > 1 ? "s" : ""}, but almost no text in it — ` +
        "it is pictures of pages, which this tool cannot show."
      );
    }
    const out: string[] = [];
    let bytes = 0;
    let last = fromPage - 1;
    for (let i = fromPage - 1; i < totalPages; i++) {
      const page = `--- page ${i + 1} ---\n${text[i]!.trim()}\n`;
      if (bytes + page.length > FILE_TEXT_MAX && out.length > 0) break;
      out.push(page);
      bytes += page.length;
      last = i + 1;
    }
    const more = last < totalPages ? ` Showing pages ${fromPage}–${last}; from_page=${last + 1} reads on.` : "";
    return `${head} ${totalPages} page${totalPages > 1 ? "s" : ""}.${more}\n${out.join("")}`;
  }

  if (TEXT_TYPES.test(file.mimeType)) {
    const text = new TextDecoder().decode(file.bytes);
    return `${head}\n${text.length > FILE_TEXT_MAX ? `${text.slice(0, FILE_TEXT_MAX)}\n… [cut]` : text}`;
  }

  return `${head} Not a picture, PDF or text file, so there is nothing here to read it as.`;
}

/* ---------------------------------------------------------------- send */

/** Recent sends, by credential + chat + text, so a retried call does not send twice. */
const recentSends = new Map<string, { at: number; id: number }>();

function sendKey(call: ConnectorCall<Limits>, chat: number, text: string): string {
  return JSON.stringify([call.grant.credential, chat, Bun.hash(text).toString(36)]);
}

/* --------------------------------------------------------------- tools */

export const telegramUser: Connector<Limits> = {
  id: "telegram_user",
  provider: "telegram_user",
  label: "Telegram (user account)",
  blurb: "Read your own chats — only the folders or chats you name. A full grant can also send to them.",
  prefix: "telegram",
  instructions:
    "telegram_* tools read the user's own Telegram chats, limited to the ones this token was given. " +
    "Start with telegram_chats. Message text is private conversation: quote only what the task needs. " +
    "With a full grant, telegram_send sends as the user to one of those chats: call it only with text the " +
    "user has seen and approved in this conversation, exactly as approved, once.",
  limits: {
    schema,
    fields: [
      {
        name: "folders",
        label: "Folders",
        placeholder: "Work, Clients",
        help:
          "Chat folders by name, as the phone shows them, comma-separated. Moving a chat in or out " +
          "of the folder changes what the token can read.",
      },
      {
        name: "chats",
        label: "Chats",
        placeholder: "-1001234567890",
        help: "Single chats by numeric id, comma-separated, on top of the folders.",
      },
    ],
    describe: (l) =>
      [
        l.folders.length ? `folder${l.folders.length > 1 ? "s" : ""} ${l.folders.join(", ")}` : "",
        l.chats.length ? `${l.chats.length} chat${l.chats.length > 1 ? "s" : ""}` : "",
      ]
        .filter(Boolean)
        .join(" · "),
  },
  tools: [
    {
      name: "chats",
      access: "read",
      description: "The chats this token can read: id, name, kind, unread count, last activity.",
      inputSchema: {
        type: "object",
        properties: {
          unread: { type: "boolean", description: "Only chats with something unread." },
        },
        additionalProperties: false,
      },
      async run(args, call) {
        const all = await allowedChats(call);
        const chats = args["unread"] === true ? all.filter((c) => c.unread > 0 || c.markedUnread) : all;
        if (chats.length === 0) {
          return all.length === 0
            ? `No chats match this token's limits (${telegramUser.limits.describe(call.limits)}).`
            : "Nothing unread.";
        }
        const sorted = [...chats].sort((a, b) =>
          (b.lastMessage?.date ?? "").localeCompare(a.lastMessage?.date ?? ""),
        );
        return (
          `${sorted.length} chat${sorted.length > 1 ? "s" : ""}. ${zoneNote}\n` +
          "id | name | kind | unread | last\n" +
          sorted
            .map(
              (c) =>
                `${c.id} | ${c.name}${c.username ? ` @${c.username}` : ""} | ${c.type} | ` +
                `${c.unread}${c.mentions ? ` (${c.mentions} @me)` : ""} | ` +
                (c.lastMessage ? when(c.lastMessage.date) : "-"),
            )
            .join("\n")
        );
      },
    },
    {
      name: "history",
      access: "read",
      description:
        "Messages in one chat, oldest first. Without before/after, the latest ones; page back with before.",
      inputSchema: {
        type: "object",
        properties: {
          chat: { type: ["string", "number"], description: "Chat id, or its exact name, from telegram_chats." },
          limit: { type: "number", description: "How many. Default 30, max 100." },
          before: { type: "number", description: "Only messages older than this message id." },
          after: { type: "number", description: "Only messages newer than this message id." },
        },
        required: ["chat"],
        additionalProperties: false,
      },
      async run(args, call) {
        const chat = await needChat(args, call);
        const before = optId(args, "before");
        const after = optId(args, "after");
        if (before !== undefined && after !== undefined) throw new Error("Pass `before` or `after`, not both.");
        const messages = await createTelegramUser(call.signal).history(chat.id, {
          limit: num(args, "limit", 30, 100),
          before,
          after,
          credential: connection(call.credential),
          private: true,
        });
        if (messages.length === 0) return `No messages in ${chat.name} ${before ? `before #${before}` : after ? `after #${after}` : ""}.`;
        return (
          `${chat.name} (${chat.id}) — ${messages.length} message${messages.length > 1 ? "s" : ""}, ` +
          `oldest first. ${zoneNote} Older: before=${messages[0]!.id}.\n` +
          messages.map((m) => messageLine(m)).join("\n")
        );
      },
    },
    {
      name: "search",
      access: "read",
      description: "Telegram search for a word or phrase in one chat, or across every chat this token can read.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "What to look for." },
          chat: { type: ["string", "number"], description: "Limit to one chat (id or exact name)." },
          limit: { type: "number", description: "Most results. Default 20, max 100." },
        },
        required: ["query"],
        additionalProperties: false,
      },
      async run(args, call) {
        const query = typeof args["query"] === "string" ? args["query"].trim() : "";
        if (!query) throw new Error("`query` is required.");
        const limit = num(args, "limit", 20, 100);
        const tg = createTelegramUser(call.signal);
        const credential = connection(call.credential);

        const scope =
          args["chat"] !== undefined && args["chat"] !== ""
            ? [await needChat(args, call)]
            : [...(await allowedChats(call))]
                .sort((a, b) => (b.lastMessage?.date ?? "").localeCompare(a.lastMessage?.date ?? ""))
                .slice(0, SEARCH_CHATS);
        const found: TelegramUserMessage[] = [];
        for (const chat of scope) {
          found.push(...(await tg.search(chat.id, query, { limit, credential, private: true })));
        }
        if (found.length === 0) return `Nothing matches "${query}" in ${scope.length} chat${scope.length > 1 ? "s" : ""}.`;
        const newest = found.sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit);
        return (
          `${newest.length} of ${found.length} match${found.length > 1 ? "es" : ""}, newest first. ${zoneNote}` +
          (scope.length === SEARCH_CHATS ? ` Searched the ${SEARCH_CHATS} most recent chats only.` : "") +
          "\n" +
          newest.map((m) => messageLine(m, scope.length > 1)).join("\n")
        );
      },
    },
    {
      name: "download",
      access: "read",
      description:
        "Open the photo or file in one message (from history): a picture as an image, a PDF or text file as its text.",
      inputSchema: {
        type: "object",
        properties: {
          chat: { type: ["string", "number"], description: "Chat id, or its exact name, from telegram_chats." },
          message: { type: "number", description: "The message id, the #number history shows." },
          from_page: { type: "number", description: "A long PDF: the page to start from. Default 1." },
        },
        required: ["chat", "message"],
        additionalProperties: false,
      },
      async run(args, call) {
        const chat = await needChat(args, call);
        const message = optId(args, "message");
        if (message === undefined) throw new Error("`message` is required — the #id from `telegram_history`.");
        const file = await createTelegramUser(call.signal).download(chat.id, message, {
          maxBytes: DOWNLOAD_MAX,
          credential: connection(call.credential),
          private: true,
        });
        return readable(file, `${chat.name} #${message}`, num(args, "from_page", 1, 10_000));
      },
    },
    {
      name: "send",
      access: "write",
      description:
        "Send a text message as the user to one chat this token can read. Only text the user approved, exactly, once.",
      inputSchema: {
        type: "object",
        properties: {
          chat: { type: ["string", "number"], description: "Chat id, or its exact name, from telegram_chats." },
          text: { type: "string", description: "Exactly what to send, as the user approved it. Plain text." },
          reply_to: { type: "number", description: "A message id from telegram_history to reply to." },
        },
        required: ["chat", "text"],
        additionalProperties: false,
      },
      async run(args, call) {
        const chat = await needChat(args, call);
        const text = typeof args["text"] === "string" ? args["text"] : "";
        if (!text.trim()) throw new Error("`text` is required.");
        if (text.length > SEND_MAX) throw new Error(`\`text\` is ${text.length} characters; Telegram takes at most ${SEND_MAX}.`);
        const replyTo = optId(args, "reply_to");

        const key = sendKey(call, chat.id, text);
        const prior = recentSends.get(key);
        if (prior && Date.now() - prior.at < RESEND_MS) {
          return (
            `Not sent again: the same text went to ${chat.name} ${Math.round((Date.now() - prior.at) / 1000)}s ago ` +
            `as #${prior.id}. Check telegram_history before sending it a second time.`
          );
        }
        for (const [k, v] of recentSends) if (Date.now() - v.at >= RESEND_MS) recentSends.delete(k);

        const sent = await createTelegramUser(call.signal).send(chat.id, text, {
          ...(replyTo !== undefined ? { replyTo } : {}),
          credential: connection(call.credential),
          private: true,
        });
        recentSends.set(key, { at: Date.now(), id: sent.id });
        return `Sent to ${chat.name} (${chat.id}) as #${sent.id}.`;
      },
    },
  ],
};
