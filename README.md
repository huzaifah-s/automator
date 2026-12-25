# automator

A code-first automation runner. Workflows are TypeScript files, not JSON blobs
in a database — you get type checking, code review, and `git revert`.

Built to replace a self-hosted n8n that was eating too much of a small server.
Most of n8n's weight is the visual editor and 400+ node packages — none of
which you need if you're happy writing the code.

The image is **188 MB** (measured, `oven/bun:1-alpine`), runs as a non-root
user, and needs no Postgres or Redis alongside it — state lives in one SQLite
file on a mounted volume.

## What it is

Four small pieces:

| Piece | Job |
|---|---|
| **Loader** | Imports `workflows/**/*.ts`, validates everything at boot |
| **Triggers** | cron (croner), webhooks (Hono), manual |
| **Runner** | Retries, timeouts, overlap control, run history in SQLite |
| **Dashboard** | Two tabs — workflows by folder, and every execution |

Everything else is just TypeScript — which is the point.

## Quick start

```bash
cp .env.example .env       # fill in what your workflows need
docker compose up -d
```

Dashboard on `http://localhost:3000`.

Locally, without Docker:

```bash
bun install
bun run dev
```

**Away from the deployed server, nothing fires by itself.** Cron and poll
workflows get no timer and no webhook is registered with a provider, because a
laptop running beside the deploy, on the same credentials, does everything
twice: its state is its own database, so it cannot see that production already
made the copy or sent the message. Run now, `bun run trigger` and `bun run try`
work as usual. Only the deployed container fires on its own (the Dockerfile
sets `NODE_ENV=production`); `SCHEDULE=on` turns the timers on anywhere, and
`SCHEDULE=off` turns them off anywhere.

## Writing a workflow

Drop a file in `workflows/`. Default-export `defineWorkflow`. That's it.

```ts
import { z } from "zod";
import { cron, defineSecrets, defineWorkflow } from "../src/core/define.ts";

const secrets = defineSecrets({
  GITHUB_TOKEN: z.string().min(10),
});

export default defineWorkflow({
  name: "daily-digest",
  trigger: cron("0 9 * * 1-5", { tz: "Asia/Kuala_Lumpur" }),
  retries: 2,

  async run(ctx) {
    const commits = await ctx.step("fetch", () =>
      ctx.http.get("https://api.github.com/repos/you/repo/commits", {
        headers: { authorization: `Bearer ${secrets.GITHUB_TOKEN}` },
      }),
    );

    const messages = commits.map((c) => c.commit.message).join("\n");
    const summary = await ctx.ai.claude(`Summarise for standup:\n${messages}`);
    await ctx.slack.send("#general", summary);

    return { commits: commits.length };   // shows up on the run page
  },
});
```

Worked examples ship in `workflows/`: a cron + AI + Slack digest, a
schema-validated Stripe webhook, a minimal uptime check, and demos for
checkpoint resume, `ctx.state`, and polling.

### Folders

Subdirectories are filing, nothing more. The loader recurses, so
`workflows/pblsh/send-signed-agreement.ts` loads exactly like a top-level file.
The dashboard's **Workflows** tab is organised around them: one collapsible
section per folder, each with the health strip of its workflows' recent runs.
Which sections you collapse is remembered in the browser, and the filter box
searches names, descriptions and paths — so typing a folder name narrows the
page to it.

Names stay global and flat — a folder is **not** a namespace. A workflow in
`workflows/pblsh/` still has to pick a `name` no other workflow uses, and the
convention worth keeping is to prefix it with the project
(`pblsh-send-signed-agreement`). Hook paths nest if you want them to:
`webhook("pblsh/agreement-signed")` mounts `/hooks/pblsh/agreement-signed`.

The one thing to remember is the import depth — a workflow one level down
imports `../../src/core/define.ts`. Nothing else about a folder is load-bearing:
secrets, state namespaces, the concurrency cap, and run history are all
unaffected by where the file sits.

**A file whose name starts with `_` is not a workflow.** Every other `.ts` file
here has to default-export one, and failing to is an error rather than a
silent skip — that guard is what catches a typo'd export. `_` is the explicit
way out, for shared code a folder of related workflows needs and that does not
belong in `src/`: `workflows/studentqr/_studentqr.ts` holds the message
catalogue its ten workflows send from, so the parameter order of a WhatsApp
template is written down once instead of ten times.

Keep that narrow. It is for code one folder owns. Anything the whole runner
would use is an integration, and the moment two folders want the same helper
that is what it has become.

The one exception is a project's own views. A view in `views/<project>/` may
import `workflows/<project>/_*.ts`, so a page shows the numbers its project
already counts rather than a second copy of them:
`views/personal-assistant/maria-scorecard.ts` reads the same `scorecard()`
(`workflows/personal-assistant/_scorecard.ts`) as the twice-weekly card and
the assistant's own tool. Nothing in `src/` knows about any one project.

### Triggers

```ts
cron("0 9 * * *", { tz: "Asia/Kuala_Lumpur" })   // 5- or 6-field, DST-aware
webhook("stripe", { schema, respond: "async" })   // → POST /hooks/stripe
poll("*/5 * * * *", { fetch, id })                // runs only when there's something new
manual()                                          // dashboard button / CLI only
```

Webhooks default to `respond: "async"` — a 202 with the run id, immediately.
Most providers retry on a slow reply, so waiting for the workflow is usually
the wrong default. Use `respond: "sync"` when the caller genuinely needs the
result.

An async delivery is written down before that 202 goes back, and finished on
the next boot if a restart landed in between — see
[The webhook inbox](#the-webhook-inbox).

### Options

| Option | Default | Notes |
|---|---|---|
| `retries` | `2` | Extra attempts, exponential backoff with jitter |
| `timeoutMs` | `300_000` | Per attempt |
| `onOverlap` | `"skip"` | `"skip"` drops the new run, `"queue"` serialises it |
| `enabled` | `true` | Keep the file, stop scheduling it. The dashboard can switch a workflow off but never on — see [Pausing a workflow](#pausing-a-workflow-from-the-dashboard) |
| `onFailure` | — | Runs once after every attempt has failed |
| `checkpoint` | `true` | Memoise successful `ctx.step` results (see below) |
| `checkpointTtlHours` | `24` | Checkpoints older than this are ignored on resume |
| `alerts` | `true` | Connect this workflow to the alert channel — see [Alerts](#alerts--being-told-when-something-breaks) |

### What's on `ctx`

`http` `slack` `telegram` `discord` `ai` `email` `sql` `sheets` `drive` `s3`
`scrape` `monday` `whatsapp` `evolution` `telegramUser`, plus `log`, `step`, `run`, `state`,
`table`, `chatLog`, `signal`, `input`, `attempt`, `runId`.

All of them except `http` are lazy — a workflow that only makes an HTTP call
never opens a Postgres pool or reads an unrelated env var.

`ctx.http.paginate(url)` walks a paginated endpoint — see
[Pagination](#pagination). `ctx.run(name, input)` runs another workflow — see
[Calling one workflow from another](#calling-one-workflow-from-another).

`ctx.drive.download(fileId)` reads a Google Drive file with the service account
in `GOOGLE_SERVICE_ACCOUNT_JSON` — the file has to be *shared with that
account's address*, and a 404 usually means it isn't. `ctx.s3.put(key, bytes)`
uploads to any S3-compatible bucket (written for Cloudflare R2) and returns the
public URL; `ctx.s3.delete(key)` takes it down again. For a *private* bucket,
name its credential: `ctx.s3.bucket(storage)`, where `storage` is
`defineCredential("r2", "…")`, has `put`, `download`, `list` and `delete`, and
no public URL to hand back.

Neither goes through `ctx.http`, deliberately: that client JSON-encodes bodies,
retries, and records request and response bodies onto the run page, and none of
that is right for a 200MB video.

`ctx.monday` is Monday.com's GraphQL API — `item(id)`, `itemsByColumn(…)`,
`createItem(…)`, `setColumn(…)`, `assets(id)`, and `fields(item)` for reading
cells by column id. `fields` returns `undefined` for an empty cell rather than
`""` or `"-"`, so what to send instead is a decision at the call site. The
webhook payload has a schema and two readers of its own — `mondayEvent`,
`pulseId(payload)`, `changedLabel(payload)`.

`ctx.whatsapp` sends WhatsApp Business Cloud messages: `template(…)` for an
approved template (the only way to *open* a conversation) and `text(to, body)`
for free-form text, which Meta allows only inside the 24-hour window an inbound
message opens. `to` is a phone number, or `{ userId }` for somebody with a
WhatsApp username whose number Meta withholds (the `user_id` on their inbound
message). Template parameters are flattened on the way out — Meta rejects
a parameter that is empty or contains a newline, a tab, or five spaces in a
row, and it rejects the whole send rather than rendering that placeholder oddly.
Doing that at the wire instead of per call site is deliberate; see the note on
`sanitise` in `src/integrations/whatsapp.ts`.

`ctx.evolution` and `ctx.telegramUser` are WhatsApp and Telegram as an
ordinary *account* rather than a business number or a bot — see
[WhatsApp and Telegram as an account](#whatsapp-and-telegram-as-an-account).

`ctx.step(name, fn, { input })` wraps a unit of work. It gets its own timing
line, its input and output are recorded, and its result becomes a checkpoint.

`ctx.signal` aborts on timeout or shutdown. Pass it to `fetch` and other
cancellable calls — the runner can *stop waiting* on work that ignores it, but
it can't *cancel* it.

## WhatsApp and Telegram as an account

`ctx.whatsapp` and `ctx.telegram` are the official business routes: Meta's
Cloud API, with templates and a 24-hour window, and a Telegram bot, which
cannot message anyone who has not messaged it first. Two more clients speak as
an ordinary account instead.

| | `ctx.evolution` | `ctx.telegramUser` |
|---|---|---|
| What it is | [Evolution API](https://github.com/EvolutionAPI/evolution-api), a WhatsApp gateway you host | Your Telegram account, over MTProto |
| Credential | **Evolution API (WhatsApp)** — server URL, key, instance | **Telegram (user account)** — made by `bun run telegram-login` |
| Sends | `text(to, body)`, `media(to, {…})` | `send(peer, text)`, `sendMedia(peer, {…})` |
| Reads | `chats()`, `messages(chat)`, `contactName(jid)`, `exists(numbers)`, `state()` | `chats()`, `history(peer)`, `resolve(peer)`, `me()` |
| Inbound | a webhook that registers itself | `poll()` over `history()` |

Both pass `{ credential }` to speak as a credential other than the primary one,
the way `ctx.telegram` takes `token`:

```ts
const shop = defineCredential("evolution", "shop");
await ctx.evolution.text("+60 12-000 0000", "Your order shipped", { credential: shop });
```

**The trade, for both: an account is not a business API.** Nobody approves
your templates, and nobody will appeal for you either. WhatsApp bans numbers it
decides are bots, and Telegram limits accounts that message strangers
(`PEER_FLOOD`) and watches accounts on unofficial clients. Message people who
expect to hear from you, at a human rate.

### Evolution API

Connect it on the Credentials tab. The instance's own token is enough, and
reaches only that instance. The connection test fails if the phone is not
linked, as well as on a bad key — a wrong key and an unlinked phone fail
differently, and only the second fails silently on every send.

`to` is a phone number in any punctuation, or a JID passed through untouched —
`1203…@g.us` for a group. Sends are not retried by the client (a retried send
can be a second message); a failed step is retried by the run.

Receiving is a webhook whose `register` keeps the instance pointed at it:

```ts
import { z } from "zod";
import {
  defineCredential, defineSecrets, defineWorkflow, evolutionEvent,
  evolutionMessage, evolutionRegistration, evolutionSecret, webhook,
} from "../../src/core/define.ts";

const shop = defineCredential("evolution", "shop");
const secrets = defineSecrets({ EVOLUTION_WEBHOOK_SECRET: z.string().min(16) });

export default defineWorkflow({
  name: "shop-whatsapp-inbound",
  trigger: webhook("shop/whatsapp", {
    schema: evolutionEvent,
    filter: (e) => (evolutionMessage(e) ? true : "not an inbound message"),
    verify: evolutionSecret(() => secrets.EVOLUTION_WEBHOOK_SECRET),
    register: evolutionRegistration({
      credential: shop,
      secret: () => secrets.EVOLUTION_WEBHOOK_SECRET,
    }),
  }),
  async run(ctx) {
    const m = await ctx.step("read message", async () => evolutionMessage(ctx.input)!);
    await ctx.step("reply", () => ctx.evolution.text(m.chat, "Thanks!", { credential: shop }));
  },
});
```

- **Evolution signs nothing.** `evolutionRegistration` asks it to send
  `x-evolution-secret` on every delivery and `evolutionSecret` checks it — a
  per-workflow secret, so the copy kept in Evolution's database opens one route.
- **`evolutionMessage` returns `undefined` for anything that is not a new
  inbound message** — receipts, connection changes, status broadcasts, and
  messages *this account* sent, which arrive down the same webhook and would
  otherwise have a bot replying to itself. `from` is the sender's number when
  WhatsApp disclosed it; behind a privacy `@lid` it is `undefined`, and `chat`
  is still where a reply goes.
- **`evolutionEvent` drops the body's `apikey`.** Evolution includes the
  instance token in every delivery when its
  `AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES` is on; the schema's output is what
  the inbox and the run page store, so it never reaches disk.
- **One instance, one receiving workflow.** An instance has a single webhook,
  so two workflows registering the same instance overwrite each other on every
  boot.
- **Reading back is `chats()` and `messages(chat)`.** `chats({ since, limit })`
  lists chats newest first, each with `unread` and its `lastMessage`;
  `messages(chat, { since, limit })` is one chat, oldest first, both sides —
  `outgoing` says which. Neither marks anything read. Both answer from
  Evolution's own database, so they are empty unless the server runs with
  `DATABASE_SAVE_DATA_NEW_MESSAGE=true`, and hold nothing from before the
  phone was linked unless `DATABASE_SAVE_DATA_HISTORIC` was on when it was.
  `unread` is Evolution's count and in practice stays 0; whether
  `lastMessage.outgoing` is false — they spoke last — is the signal that holds.
  A person's chat is named from their last message, so one where you spoke
  last can come back without a `name`; `contactName(jid)` looks them up in
  Evolution's contacts. Evolution stores the phone number where WhatsApp gave
  no name, so `contactName` and `realName()` treat a number as no name — some
  people simply have none, and a `@lid` chat has no visible number either.
- **Evolution 2.4 needs license activation**, and answers `503
  LICENSE_REQUIRED` to everything until it has it. 2.3.7 does not.

### Telegram as you

Log in once, on the machine that will use it. On the deployment that means
inside the running container — on Coolify, the app's **Terminal** tab, where
the command is just:

```bash
bun run telegram-login -- me --primary
```

or, over SSH on the host (Coolify suffixes the container's name on every
deploy, so it is found by name rather than through `docker compose exec`):

```bash
docker exec -it $(docker ps --format '{{.Names}}' | grep -m1 -E '^automator[-_]') bun run telegram-login -- me --primary
```

It asks for the API ID and hash from [my.telegram.org](https://my.telegram.org/apps),
your phone number, the code Telegram sends, and your 2FA password if you have
one, then saves the session as the credential `telegram_user:me` and tests it.
**The session is never printed** — it is the account, and it goes from Telegram
into the encrypted store and nowhere else. It needs `SECRETS_ENCRYPTION_KEY`.

**Log in separately on every machine; never copy a session.** Telegram treats
one session used from two places at once as stolen and revokes it
(`AUTH_KEY_DUPLICATED`), and the account then needs logging in again by hand.
A laptop login is a second device on the account with its own session, which
is the safe way to practise against real chats. Inside one process this cannot
happen: every call, poll and connection test shares one connection per session.

```ts
await ctx.telegramUser.send("@someone", "<b>Hello</b>", { format: "html" });
await ctx.telegramUser.send("somechannel", "Posted as the channel");
await ctx.telegramUser.sendMedia("+60120000000", { url: "https://…/card.jpg", caption: "Your card" });
```

A peer is `@username`, a `t.me/` link, `"me"` (Saved Messages), a phone number
**with its `+`**, or a numeric chat id from `chats()` or `history()`. The `+` is what tells a phone number
from an id. A phone resolves only if the person is in your contacts or lets
anyone find them by number; prefer usernames. `format` is `plain` (default),
`html` — the Bot API's tags, so text written for `ctx.telegram` reads the same —
or `markdown`.

Nothing listens. The connection opens on the first call and closes five minutes
after the last (`TELEGRAM_USER_IDLE_MS`), so a laptop beside the deploy holds
nothing open. Reading a channel or a group is a poll:

```ts
trigger: poll("*/5 * * * *", {
  fetch: (ctx) => ctx.telegramUser.history("somechannel", { limit: 50 }),
  id: (m) => `${m.chatId}:${m.id}`,
}),
```

`history` returns plain objects, oldest first — `id`, `chatId`, `chatName`,
`date`, `text`, `from`, `replyTo`, `outgoing`, `service` (a notice such as
"joined Telegram", with no text) and `media` (`photo`, `voice`, …) — and
`after: <id>` returns only newer messages.

`chats()` is the chat list as the phone orders it, each chat with `unread`,
`mentions`, `muted`, `pinned`, `archived` and its `lastMessage`.
`chats({ unread: true })` is the ones with something waiting — searched
among the newest 500, archived left out unless `archived: true`. An `id` from
either is what `history` and `send` take, in this run or a later one. Reading
never marks anything read; the phone still shows it as new.

Every call is on the run page as `MTPROTO mtproto://telegram/<call>`, and a
practice run holds the sends and makes the reads for real.

### Reading chats without copying them to the run page

A run page normally shows every call's response, which for `history` or
`messages` is somebody's private conversation. Pass `private: true` to any of
the reads — `ctx.telegramUser.chats`/`history`, `ctx.evolution.chats`/`messages`,
or any `ctx.http` call — and the call is still listed, with its status and
timing, but the body is recorded as its size:

```ts
const list = await ctx.telegramUser.history(chat.id, { after: cursor, private: true });
// on the run page: {"private":"body not recorded","items":12,"bytes":3104}
```

An error's body is still recorded, because that is the provider talking.

Where the messages go instead is `ctx.chatLog` — a store with no tab and no
route, read only by the assistant, that forgets every message
`CHAT_LOG_RETENTION_DAYS` (default 14, never off) after it was sent — your
own messages after `CHAT_LOG_OWN_RETENTION_DAYS` (default 90, never less
than the first), because they are what a draft has to sound like.
`ctx.chatLog.record(entries)` stores the ones it has not seen (a message is
its channel, chat and id) and returns how many were new. Text is redacted on
the way in. Keep what the step *returns* to counts, since a step's result is
on the run page too.

`workflows/personal-assistant/sync-chats.ts` is the one user: every two
minutes it copies new WhatsApp and Telegram messages into the log and adds
each new chat to the `people` table (`tables/personal-assistant/`) with no
priority, for the assistant to ask about. It polls rather than taking
Evolution's webhook, because a webhook delivery is stored as the run's input.
It skips Telegram channels, bots, muted and archived chats and Saved Messages,
WhatsApp broadcast lists and channels, and always Telegram's service account
(777000, which sends login codes). A `people` row set to `ignore` skips a chat;
`always` reads one the defaults would skip.

### The assistant's tools

**What is still on (since 2026-10-25).** Nothing about the assistant runs on
a schedule any more except the copying: Telegram chats into the chat log
(`personal-assistant-sync-chats`) and the To Do list into `tasks`. No hourly
routine, no digests, no follow-up or scorecard cards, no chat pass. Maria
answers only when you message the bot, and the cards she makes then still
arrive. WhatsApp is gone from the assistant: Evolution API was shut down, as
WhatsApp moves to Close. The WhatsApp chats and messages already here can be
read, but nothing new comes in and a draft to WhatsApp is refused. The
switched-off workflows say `enabled: false` and why; turning one back on is
removing that line.

The assistant is an [agent](#agents--a-projects-own-ai-agent), `assistant`,
declared in `workflows/personal-assistant/agent.ts` with its tools in
`_tools.ts` beside it: the chat log, the `tables/personal-assistant/`
tables, and the Notion To Do list. A client reaches them with a token minted
for it — **Create token → Personal assistant** on the MCP tab, or the button
on its page on the Agents tab, full access — at the token's own
`/mcp/<id>`, or at `/mcp/assistant`. That token reaches nothing else, and no
other token reaches these tools.

| Tool | Does |
|---|---|
| `waiting` | Chats where they spoke last, priority first, then longest wait — and whose message the newest one replies to |
| `thread` | One chat's messages, with what `people` knows about it; a reply says who it answers (`↩ me`, `↩ Amin`) |
| `people` / `update_person` | Priorities and notes. A priority is the assistant's own call (with a one-line `reason`, shown on the "I sorted these" card and recorded in `sorting`) or yours (citing the question or note you said it in). Hers is refused on a chat you set |
| ~~`find_chat`~~ | Removed with WhatsApp (2026-10-25). Brought in a WhatsApp chat the sync had not seen — somebody you have not written to lately — by name (as they set it on WhatsApp) or number, through `personal-assistant-find-chat`: added to `people`, with its messages from the last 14 days and yours from the last 90. A number you have never chatted with only when it is in your own note. `older: true` reads a 1:1 chat already in `people` again, for older messages the sync never saw — `thread` suggests it when it holds fewer than three of yours. A `people` search that finds nobody lists the chats nobody has named yet |
| `awaiting` / `offer_followup` | Chats where you wrote last and nobody has answered; a card offering to follow up — in 2 days, a week, two weeks, or no need. A tap opens a loop and adds the follow-up to your To Do for that day, at once, and what you chose is a correction it learns from |
| `drafts` / `draft_reply` | Replies waiting for approval; a new one, or a revision. The card quotes what it answers |
| `withdraw_draft` | Takes back a draft that should not be sent at all ("that was for Amin"), with a reason shown on its card |
| `questions` / `ask` / `answer_question` / `close_question` | Asking you something, recording an answer you typed, and acting on it. Never "how important is this chat?" — she decides that herself. At most two new questions an hour about chats (or anything else) and two about To Do tasks; past that, `ask` refuses. A question about a chat quotes their latest messages on its card; one about an automated sender, or about a person nobody has a note on who has written no words, is refused. Closing an open one drops it, and its card says so |
| `create_task` | A task in the Notion To Do database, through the `personal-assistant-create-task` workflow |
| `update_task` | The title, category or due date of a task the assistant created itself, once you have said — and on your own tasks the due date only, when you ask it to move it |
| `trash_task` | Moves a task the assistant created to Notion's trash when you ask (restorable for 30 days), with your reason, which it then learns from — never your own tasks |
| `set_task_status` | Moves any open task — yours too — to Done, In progress, To Do or KIV, only when you tell it to, with your words. Each one is listed in the next digest under Handled, linked, and moving the task back afterwards is a correction it learns from |
| `todo` / `task` | Your open To Do tasks, most urgent first; one task with its page text, the assistant's notes on it and its questions about it |
| `task_note` | Writes the assistant's work on a task's page — a draft, a plan, its questions, your answer — through `personal-assistant-task-note` |
| `lessons` / `outcomes` / `learn` | What you have taught it; drafts that ended, task notes you reacted to and chats she sorted that you moved, not learned from yet; recording a lesson |
| `brain` / `remember` / `forget` | What it knows is true about you — roles, companies, projects, who people are to you, preferences — one line per fact, grouped by topic. A changed fact replaces the old one, which is retired with the reason, so it stays about a page (~3k tokens) |
| `loops` / `open_loop` / `update_loop` / `close_loop` | What is in flight — waiting on you or on them, with its chat or task and due date — so it is not lost when the chat scrolls past. Overdue ones, and ones waiting on them for two days (and not nudged in the last two), are marked |
| `brief` | An update to you, or an answer threaded under your note (`reply_to`), in a few marks — `# heading`, `- bullet`, `> quote`, `*bold*`, `_italic_`, `[[Task title]]` (a link to the task) — that every card renders the same way |
| `digest` | The morning or night digest: the assistant gives the items per section, the endpoint lays them out (title and date, headings, bullets, five per section, empty ones left out) |
| `now` | Your local time, and whether a digest is due and already sent |
| `log_run` | Called last every run: a row in `run_log` with its own account of what it did and why, and counts the runner measures itself |

**It cannot send anything.** `draft_reply` saves a `pending` row in `drafts`
and that is all; there is no tool that sends or approves. It only drafts to a
chat already in `people`, and keeps one open draft per chat — a revision
names the draft it `replaces`, which becomes `replaced`, so every version and
your comments on it stay in the table. Times are shown in `ASSISTANT_TZ`
(default `Asia/Kuala_Lumpur`).

`create_task` sets Name, Status (the first "To-do" option), Due Date and
Category — a category that is not one of the database's is refused with the
list, not added. The due date is required: the one that was said, or the
assistant's guess, marked as one. A category it is unsure of is left empty
and asked about, then set with `update_task` from your answer. Every task it
creates is announced on Telegram — title, due date, category, where it came
from — with an **Open in Notion** button, and when you change the category
or due date it chose, the next sync records it as a correction to learn
from. The same title within a week returns the existing task. Both
`update_task` and `trash_task` work on a task made minutes ago, before the
sync has mirrored it — the assistant's own record of creating it is what lets
it touch the task at all.
The page is made from the database's **default template** (marked "Default"
in Notion's template menu), so it gets that template's icon and content;
notes and the source are added below them. With no default template the
page is made plain.

### The To Do list

`personal-assistant-sync-tasks` mirrors every task that is not Done into the
`tasks` table every ten minutes — properties, and the text of any page that
changed — so the assistant reads its list from SQLite rather than calling
Notion twenty times an hour. Edit tasks in Notion; the table is overwritten.

The assistant works on up to three tasks a run: it writes the email, outline
or plan a task needs, asks you (a Telegram card that names the task) what only
you know, drafts the WhatsApp or Telegram message a task is about, and writes
your answers down on the page. Each note is a grey **🤖 Maria · 7 Oct 14:05 ·
Draft** callout added at the end of the page. It never changes a task's due
date or anything already on the page, and changes its status only when you
tell it to ("that's done") — deciding a task is finished is yours.

**Correct it in Notion.** Edit its note, delete it, or write on the page, and
the next sync records what you did (`task_work`); the assistant turns it into
a lesson on its next run, the same as a comment on a draft. Marking the task
Done or KIV after a note is recorded too. A repeating task's next copy starts
without the assistant's notes (`todo-repeat` leaves them out).

### The approval bot

Drafts and questions reach you as cards from a Telegram bot of your own —
the `telegram` credential **maria**, whose *Default chat id* is your
Telegram user id (the bot answers nobody else, and says nothing to them).
`personal-assistant-deliver-cards` posts a card for each new `pending` draft
and `open` question every minute, and one "I sorted these" card for the chats
the assistant gave a priority on its own, once the run that sorted them has
logged its end; `personal-assistant-bot` handles what comes back:


| You | Happens |
|---|---|
| **✅ Send** | Sent from your own WhatsApp or Telegram, exactly as drafted; the card says when |
| **Skip** | Closed; nothing is sent |
| **💬 Open chat** | Opens the conversation — on a draft to a WhatsApp number (wa.me) or a Telegram supergroup (t.me/c); there is no working link for a WhatsApp group, a hidden number or a Telegram person |
| Reply to a draft card | Your words go in `feedback`, the draft goes to `revise`, and the assistant writes a new version — whose card says what you asked for, while the old card's buttons are removed. `thread` shows every draft to that chat from the last three days with what you said about each, so a new version keeps all of it; a comment about how you write becomes a lesson at once, for every chat |
| Tap an option on a question card | The answer — always / normal / ignore is applied to `people` at once |
| Tap a numbered button on the "How important are these chats?" card | The same, for that chat; the card is redrawn with the answer and keeps buttons only for the chats still open |
| Tap a numbered button on the "🗂 I sorted these" card | Changes the priority she chose for that chat (✓ marks hers), or agrees with it. Either way it is yours from then on; a change is listed in `outcomes` until she has learned from it. No tap: her choice stands. Changing a priority of hers on the dashboard counts the same |

| Reply to a question card, a digest or an answered card | A note about that card (on the chats card, it lists every chat on it, and even a bare `normal` is left to the assistant to place). The assistant decides whether it answers the question (`answer_question`, and the card is rewritten) or asks something back (answered under your message) — by meaning, not by a "?". A bare `always` / `normal` / `ignore` is applied at once, like a tap |
| `/now` (also in the bot's menu) | What needs you right now — drafts waiting, open questions, overdue and due-today tasks, loops you owe that are due — read from the tables on the spot, without waiting for a run |
| `/brain` (also in the bot's menu) | Everything the assistant believes about you, grouped by topic. Reply to it to correct a fact; the assistant fixes it on its next run |
| 🗑 / ↩ on the Sunday lessons card | Retires that lesson, or brings it back; replying to the card is a note asking to reword one |
| ↩ / ↪ on the "🧹 Tidied my lessons" card | Undoes that merge — the lessons it replaced are back, the merged one retired — or redoes it |
| Any other message | A note the assistant reads on its next run, and answers under your message |

A question unanswered for two days expires: its card says so and loses its
buttons, and the next digest lists it once under "Expired, no answer".
`personal-assistant-lessons-review` (off since 2026-10-25) posts the week's new lessons every Sunday
at 20:00, one 🗑 button each — the assistant follows every lesson it writes,
so one drawn the wrong way is worth seeing.

Two or more "how important is this chat?" questions from the same minute
arrive as one card — up to eight chats, each with its own numbered row of
always / normal / ignore buttons — instead of a card each.

Every message you send gets a reply straight away — "on it now" when the
assistant was started early, "within a couple of minutes" when it was just
started and the next start is queued, "on my next run" when early starts are
not configured. Every card
about a chat names its app ("ANSARA Lounge · WhatsApp group"), and the
assistant is refused a second question about a chat within a week, or about
one that already has a priority.

Updates are handled one at a time (`onOverlap: "queue"`), so a double tap on
Send sends once. A failed send is written on the card with Send still there.
The webhook secret is derived from the bot token, so the credential is the
only thing to set up: add it, set the chat id, press **Start** in the bot,
and restart the server — webhooks register at boot.

### The scheduled assistant

**Off since 2026-10-25** — the routine was switched off at claude.ai, and
the workflows below that only served it say `enabled: false`. What follows is
how it worked.

A Claude Code routine runs the assistant — Maria — every hour from 08:00 to
23:00 Malaysia time. It does not clone this repository: its playbook and MCP
connection live in their own private repository,
[huzaifah-s/maria-personal-assistant](https://github.com/huzaifah-s/maria-personal-assistant)
— `CLAUDE.md` is the playbook, so changing how it behaves is a commit there,
and `.mcp.json` connects to `/mcp/assistant` with the token in the routine
environment's `ASSISTANT_MCP_TOKEN` (`run.aidi.vision` has to be in the
environment's allowed domains). Kept apart so a run clones two files instead
of the runner, and the agent never sees this code. It is given the
assistant's tools and nothing else: no shell, no file edits.

**It learns.** Every draft that ends — sent as written, skipped, or replaced
after your comment — and every task note you edited or deleted is listed by
`outcomes` until the assistant has turned it into a lesson with `learn` (or
decided there is none). Lessons are rows in
`tables/personal-assistant/lessons.ts`, read at the start of every run, and
yours to edit or retire on the Tables tab. Replying to a card you already
sent or skipped records the reason, which is exactly what it learns from.

**It writes like you, and a second reader checks.** The `thread` a draft is
written from carries your own words — your earlier messages to that person
(the chat log keeps yours 90 days), your messages to chats like it when you
have written little there, and drafts you did not take as written: its first
try, what you said, and what went out. Then every `draft_reply` goes past a
second Claude that did not write it, holding it against those words, the
lessons and your comments (`workflows/personal-assistant/_check.ts`), plus a code
check for a Malay "aku/saya/awak…" you never use with that person. A draft
it fails goes back to be rewritten before you see it; the rewrite is checked
once more and saved either way. Every verdict is a row in `draft_checks`.

**Chats are read one at a time, by the server.** `personal-assistant-chat-pass`
(off since 2026-10-25) runs every five minutes from 08:00 to 23:55 and gives each chat where somebody
wrote last a Claude call of its own (`workflows/personal-assistant/_writer.ts`): that
chat, its lessons, the brain, your own words to them and your comments on
earlier drafts — nothing else. It answers with one decision — draft or leave
it, and the priority, task, loop or note the chat makes plain — and the
workflow applies it through the same tools the routine uses, second reader
included. A comment on a draft that live Maria did not revise within three
minutes is revised the same way. Group messages that neither reply to you nor
name you are not read by a model at all (an `always` group is looked at every
half hour in case something was asked of everyone). Each chat it reads is a
`chat_passes` row with its one-line reason, so "why didn't she draft to X?"
has an answer. While it is on, `waiting` tells the routine to leave drafting,
sorting and chat tasks to it; pause it and the routine does them as before.
Calls are Claude Code on your subscription (`CLAUDE_CODE_OAUTH_TOKEN`),
capped at `ASSISTANT_PASS_MAX_PER_DAY` (200). `ASSISTANT_HIS_NAMES`
(default `huzaifah`) is how a group message to you is spotted.

**"Smarter" is a number.** `personal-assistant-eval` (off since 2026-10-25) replays moments that
already happened — a draft you corrected or took, a message you answered
yourself, a group message you let pass, a chat you re-sorted — through that
writer, with everything as it stood at the time, and a fresh Claude grades
each new draft against what you really sent: send as written, edit, or wrong
(`workflows/personal-assistant/_eval.ts`). `baseline` is what she actually did then.
It runs Wednesday and Sunday at 19:00 and writes counts to `evals`. To try a
change to how she writes, add it to `WRITER_VARIANTS`, deploy, run the eval
with `{"variants": ["current", "<name>"]}`, and promote it only if it scores
higher.

**Lessons are tidied every night.** At 23:45 `personal-assistant-tidy-lessons`
(off since 2026-10-25) merges lessons that say the same thing — only within one chat or everyone,
and one kind (writing, tasks, sorting, follow-ups); never style or scorecard
lessons — and sends a card with an ↩ per merge. Lessons it finds
contradicting each other come as a second card for you to settle by replying.

**It remembers.** Three kinds of memory, kept apart and read at the start of
every run: `lessons` (how to act), `brain` (what is true about you and your
world) and `loops` (what is still in flight). What you tell it that stays
true goes into the brain, so it does not ask twice; `/brain` shows you all of
it. A thread left hanging — "partner to send his client's free times" — is a
loop until a later run sees it settle; the digest lists the ones overdue on
you and the ones where it is time to nudge them.

**It starts early** when you comment on a draft, send the bot a note, or a
chat marked `always` gets a message — if the routine has an API trigger and
automator knows it: the variable `ASSISTANT_ROUTINE_FIRE_URL` and the secret
`ASSISTANT_ROUTINE_TOKEN`, both shown once when the trigger is added. Both are
read on every run, so setting them needs no restart. Without them the hourly
schedule still does everything, a little later. At most one early start every
two minutes; one asked for inside those two minutes is queued, not dropped,
and `deliver-cards` makes it (once, for everything queued) as soon as they
are up.

## Checkpoints and resume

A successful `ctx.step` stores its result. A later run against the same
checkpoint key gets that result back instead of doing the work again.

Two things fall out of that:

**Retries don't repeat completed work.** If a workflow sends an email in step 2
and fails in step 3, attempt 2 skips the email. This is on by default.

**Failed runs get a Resume button.** Fix the code, redeploy, open the failed
run, click *Resume from last good step*. The resumed run gets the same input
the failed one was given, and every step that already succeeded is reused —
tagged `reused` in the UI, with its original timing — so execution picks up at
the one that broke.

```
▶ resumed from e286a6b6
↳ fetch users ⤿ reused from checkpoint
↳ enrich      ⤿ reused from checkpoint
↳ deliver     ok (0ms)
✓ succeeded
```

The input comes from the same recording Replay uses, and it is never faked: if
it was truncated by `CAPTURE_MAX_BYTES`, never recorded (`CAPTURE_DATA=false`),
or no longer parses, the run resumes with an empty `ctx.input` and says so in
its log rather than handing the workflow a preview of its own payload. Steps
that read the input are checkpointed, so those runs still resume cleanly.

Also available on the API: `POST /api/runs/:id/resume`.

### Replay — the other button

A run records the input its trigger handed it, so any run with one gets a
*Replay with this input* button (and `POST /api/runs/:id/replay`). That is the
end of re-sending a webhook payload by hand every time you change the workflow.

**Replay is not resume.** Both run the workflow on the same input. Resume
reuses the failed run's checkpoint key and skips every step that already
succeeded; replay starts a *fresh* checkpoint key and does all of it again.
Reach for resume to finish a run, replay to develop one.

Three things it will tell you rather than fake:

- **The input is the redacted copy.** It goes through the same secret filter as
  everything else on disk, so a credential inside a payload comes back as
  `«redacted»` — that is the invariant working, not a bug, but it does mean a
  payload that *carries* a secret can't be replayed faithfully.
- **`CAPTURE_DATA=false` means no stored inputs**, so those runs aren't
  replayable. Recording them anyway would ignore the setting.
- **An input over `CAPTURE_MAX_BYTES` was stored as a preview**, and replay
  refuses rather than handing the workflow a truncated payload.

### What checkpointing needs from you

- **Stable, unique step names.** `ctx.step("send email")` inside a loop
  collides across iterations. Use ``ctx.step(`send email ${user.id}`)`` instead.
- **JSON-serialisable results.** A DB handle or a stream can't be a checkpoint.
- **Results under `CHECKPOINT_MAX_BYTES`** (256KB). Larger results are still
  recorded for viewing, but flagged `truncated` and re-run on resume — the log
  says so when it happens.
- **Freshness awareness.** A step that reads a live value ("current price")
  will replay the old one. Checkpoints expire after `checkpointTtlHours`
  (24 by default), and `ctx.step(name, fn, { checkpoint: false })` opts a
  single step out permanently.

## Pagination

`ctx.http.paginate(url)` walks a paginated GET endpoint. Every page is an
ordinary request — same retries, same 429 handling, same `ctx.signal`, and each
one lands in the run page's HTTP log.

```ts
// Auto-detected: GitHub sends Link: <…>; rel="next".
for await (const issue of ctx.http.paginate<Issue>(url, { query: { per_page: 100 } })) {
  await ctx.step(`triage ${issue.number}`, () => triage(issue));
}

// Or take the whole thing.
const all = await ctx.http.paginate<Issue>(url).all();
```

The iterator holds one page at a time; `.all()` holds everything; `.pages()`
yields page by page when the boundaries matter.

**Auto-detection covers only what a response says unambiguously:** an RFC 5988
`Link: rel="next"` header, and a body field (`next`, `next_url`, `links.next`, …)
holding an actual URL. An opaque cursor token needs the query parameter spelled
out, because nothing in the response says what to call it:

```ts
// Cursor token in the body (Slack, Notion, Stripe-style)
{ next: { cursor: "response_metadata.next_cursor", param: "cursor" } }
// Page counter                     // Offset counter, advanced by page size
{ next: { page: "page" } }          { next: { offset: "offset" } }
// Anything else
{ next: (info) => info.body.paging?.after && `${url}?after=${info.body.paging.after}` }
```

Items are found the same way: the body if it's an array, else its one
array-valued field (`data`, `items`, `results`, …). Point at it with
`items: "data.records"` or a function when that's ambiguous.

| Option | Default | Notes |
|---|---|---|
| `items` | auto | Dotted path or function |
| `next` | auto | `Link` header, then a URL-valued body field |
| `maxPages` | `100` | Hard ceiling — **throws** when hit |
| `maxItems` | — | Stops cleanly |
| `headers` `query` `timeoutMs` `retries` | | As `get()`; `query` applies to the first page |

**It errs loud, not short.** A walk that hits `maxPages`, revisits a URL it
already fetched, or finds a cursor token it has no parameter name for *throws*.
Returning what it has so far would be a partial answer that looks like a
complete one — the bug you find weeks later in a report with missing rows. The
quiet endings are the honest ones: an empty page, no next link, `maxItems`.

## Webhooks that register themselves

A webhook is normally a URL you paste into a provider's dashboard once and then
have to remember. Fine at five, bad at thirty — nothing tells you when somebody
deletes one provider-side. Give the trigger a `register` block and the runner
keeps the subscription in step with the workflow:

```ts
trigger: webhook("github-push", {
  register: {
    async create(ctx) {
      const hook = await ctx.http.post(`https://api.github.com/repos/${repo}/hooks`, {
        config: { url: ctx.url, content_type: "json", secret: process.env.WEBHOOK_SECRET },
        events: ["push"],
      }, { headers: { authorization: `Bearer ${secrets.GITHUB_TOKEN}` } });
      return String(hook.id);            // the provider's id, kept in ctx.state
    },
    async remove(ctx, id) {
      const res = await ctx.http.raw(`https://api.github.com/repos/${repo}/hooks/${id}`, {
        method: "DELETE", headers: { authorization: `Bearer ${secrets.GITHUB_TOKEN}` },
      });
      if (!res.ok && res.status !== 404) throw new Error(`GitHub said ${res.status}`);
    },
  },
})
```

`ctx.url` is this workflow's own hook, externally: `${PUBLIC_URL}/hooks/<path>`.
Set `PUBLIC_URL` or nothing registers.

**It reconciles at boot; it does not register at boot.** Once the server is
listening, each `register` block is compared against the id stored in state:

| On disk | In state | What happens |
|---|---|---|
| enabled | same URL | nothing — this is the redeploy case |
| enabled | different URL | old subscription deleted, new one created |
| enabled | none | created |
| `enabled: false` | any | deleted |
| file deleted | any | **warned about, every boot** — see below |

**Nothing here can fail a boot.** A provider that is down is logged and left
exactly as it was, so the next start tries the same thing again. The server
comes up and serves either way.

**Subscriptions are not deleted on shutdown**, deliberately. A redeploy is a
process restart: deleting on the way down would drop the subscription on every
deploy and race to recreate it, losing events in the window — and `SIGKILL`
never runs the cleanup anyway, so it could never be relied on. Boot-time
reconciliation gets the same result without the hole.

**Deleting the workflow file strands its subscription.** The code that knows
how to call the provider went with the file, so the runner can only tell you
about it — which it does, on every boot, naming the id. To clean up properly,
put the file back with `enabled: false` for one boot; the subscription is then
deleted and the warning stops.

### Monday.com boards

`mondayWebhook()` is a ready-made `register` block for a Monday board:

```ts
trigger: webhook("studentqr/badges-status", {
  method: "POST",
  schema: mondayEvent,
  handshake: mondayChallenge(),
  register: mondayWebhook({
    boardId: process.env.STUDENTQR_BOARD_BADGES,
    event: "change_specific_column_value",
    columnId: "status",
  }),
})
```

Set the board's variable and the deploy creates the subscription; leave it
unset and `mondayWebhook` returns `undefined`, so that workflow does not
self-register and you paste its URL by hand. "Not configured yet" is therefore
not a boot alert every restart.

Prefer `change_specific_column_value` over `change_column_value`: the latter
fires on a corrected address or an added note as well, and each of those wakes
a run that fetches the item and does nothing.

Two things to know. Monday's `create_webhook` sends a `{"challenge":"…"}` POST
that has to be echoed, which is what `mondayChallenge()` is for — without a
handshake, registration cannot succeed. And the URL carries `WEBHOOK_SECRET` in
the query string, because Monday has nowhere to put a header; reconciliation
compares the bare URL, so **rotating `WEBHOOK_SECRET` does not re-register
anything** and Monday keeps sending the old one until you clear the
subscription from the workflow's state and restart.

## Sample payloads

Every webhook keeps the payload shapes it has to accept next to it, in
`workflows/<folder>/__fixtures__/<file>/*.json`, and `bun run test` runs each
one through the route's schema and filter:

```
✓ studentqr/issue-solved › status-cleared-to-blank-label
✓ studentqr/welcome-message › name-null
✓ studentqr/whatsapp-relay › delivered-receipt
```

It exists because the two bugs fixed on 2026-09-28 were both the same thing: a
real delivery in a shape the schema turned away. When a
[rejection](#rejected-deliveries) turns out to be a shape that should have run,
the fix adds it as a sample, so the next edit to that schema cannot turn it
away again. Samples use made-up values only; see AGENTS.md "Webhook samples"
for the format and the rules.

## Practice runs — trying a workflow before deploying

n8n lets you press "execute" on a node and see what came back before you
publish. Here that is `bun run try`: it runs a workflow **on your laptop,
against the real services**. Every *read* goes out for real, so the run sees
real data. Every *write* is **held back** and printed, never sent.

```bash
bun run try -- todo-repeat                       # a poll: runs its fetch() for real, then run() on what it found
bun run try -- studentqr-issue-solved            # a webhook: uses its first "run" sample from __fixtures__
bun run try -- studentqr-issue-solved --input payload.json   # …or a payload you give it
bun run try -- ./scratch/look.ts                 # any file default-exporting defineWorkflow, anywhere
bun run try -- todo-repeat --live                # no gate: writes are really sent
```

```
▶ todo-repeat  (practice run — writes held back)
  input: poll fetch() — 1 item(s), seen-list ignored

✓ success in 1.4s
steps
  ✓ read database        out  {"id":"…","start":"Not started"}
  ✓ create next …        out  {"practice_run":true,…}

held back — 1 write(s), none of them sent
  POST   https://api.notion.com/v1/pages   · changes something
         {"parent":{"database_id":"…"},"properties":{"Due Date":{"date":{"start":"2026-10-24"}}…}}
```

**Read or write is decided at `fetch`, for every connection.** The gate
replaces `globalThis.fetch` for the process, so it covers `ctx.http`, a bare
`fetch()` in a workflow, Drive, S3, OAuth and the alert channel alike. Which
calls count as reads:

| Goes out for real | Held back |
|---|---|
| every `GET` / `HEAD` | every other method, unless listed on the left |
| a GraphQL `query` (Monday, and any other GraphQL API) | a GraphQL `mutation` |
| Notion `…/query` and `/v1/search` | creating or updating a Notion page |
| Telegram `get*` methods | `sendMessage` and every other Telegram write |
| Anthropic and OpenAI model calls | `ctx.email` (SMTP) |
| a token exchange that does not rotate (service account, client credentials) | a `refresh_token` grant, because some providers retire the old token and the server would be left holding a dead one |

`ctx.sql` is refused outright in a practice run, because a SQL string does not
say whether it reads or writes. Anything the gate cannot classify is held: a
read held by mistake shows as a placeholder, while a write sent by mistake is a
message to a customer.

**A held write answers `{"practice_run": true}`.** Code that needs the reply of
a write, such as the id of a page it just created, gets no id. That is the
cost of the mode, and the report names which call it was.

**It needs the credentials on this machine.** A practice run uses whatever
this laptop holds: its `.env`, its secret store and its Credentials tab
(`bun run dev`, then `http://localhost:3000/credentials`). The server's copies
never leave the server, and adding a route that hands them out would be a much
bigger hole than pasting a token in twice.

**The scratch-file form is for looking things up.** To find out which columns a
Notion database has, or what a Monday board's status labels are called, write a
five-line `manual()` workflow anywhere outside `workflows/`, point
`defineCredential` at the connection and run it with `try`. The output is
redacted the same way the run page is, and the file is never loaded by the
server. This is how an agent answers "what is that field called?" itself
instead of asking you.

Each practice run is also written to the *local* database with a warning
saying it was one, so the local dashboard's run page shows its steps and calls.
It runs once, with no retries, and it ignores the poll seen-list without
updating it.

## Rejected deliveries

A webhook turned away at the door — a bad secret, a signature that did not
check out, a body that would not parse, a payload the schema refused — never
becomes a run. So it used to leave nothing behind but a warn line on stdout,
and the dashboard showed a workflow that looked as though nobody had ever
called it. That is the wrong picture, and it is the one you get on the day a
provider is retrying against a route that is quietly 401ing.

Those attempts are now counted per workflow and shown on its page, above the
run table, with the reason and — where the check had something to say — why:

```
Rejected deliveries
  failed verification   3×   Notion webhook verification token is not set
```

**They go quiet on their own.** The moment a delivery gets all the way through
the door, that workflow's rejections are stamped as resolved: the red box
becomes a grey line of history, each row is tagged `resolved`, and the badge
leaves the workflows list. The record stays — "this route was broken for eight
minutes this morning" is worth being able to answer — but a route that works
stops looking like a route that doesn't. A **Clear counters** button removes
them for good, and a fresh rejection after a resolution alarms again.

The stamp is written where every door check has passed, not inferred afterwards
from a delivery record: only an async webhook reaches the inbox, so a
`respond: "sync"` hook would otherwise alarm forever.

`GET /api/workflows/<name>/rejections` has the same thing as JSON, and
`GET /api/workflows` carries a `rejected` summary per workflow — unresolved
only, so it means "is this broken now".

**Counted, not logged per attempt.** A public endpoint is exactly what gets
hammered, and a row per rejection is a way to fill a disk from outside. The key
is `(workflow, path, reason)`, which bounds the table at a handful of rows, and
a path no workflow claims is a 404 that records nothing at all — otherwise a
scanner walking URLs would write a row per guess.

**The request body is never stored.** A rejected call is by definition one
nobody authenticated. What it sent is whatever a stranger chose to send, and a
wrong secret is still somebody's guess at a secret.

## Deliveries with nothing behind them

A rejection is a caller turned away at the door. This is the other half: a
caller let all the way in who turned out to have nothing to say.

One callback URL is often two things. Meta posts a teacher's WhatsApp message
to `/hooks/studentqr/whatsapp`, and it posts a `sent`, `delivered` and `read`
receipt to the same URL for every notification that number sends — so the
receipts outnumber the real traffic several to one. Every one of them used to
be a run: a row, an inbox entry, log lines, and, because that workflow is
`onOverlap: "queue"`, a place in the queue *ahead of* the teacher waiting on
support.

A webhook trigger can now say a delivery is not worth running:

```ts
trigger: webhook("studentqr/whatsapp", {
  schema: inbound,
  filter: (body) => worthRunning(body) || "a delivery receipt for a message we sent",
}),
```

Return `true` to run it. Return anything else and it is the **reason** — the
caller gets a 200, the reason is counted against the workflow, and nothing
starts. There is deliberately no `false`: a delivery that vanishes without a
run has to say why, because the counter is the only trace it leaves.

```
Ignored deliveries
  a delivery receipt for a message we sent            1,284×
  a message with no text — a sticker, image or reaction   6×
```

This is the same idea `poll()` already has for the other kind of trigger —
nothing new means no run at all — and it needs the same antidote: a bounded
counter, so a quiet hook and a dead one do not look identical. The workflow
page carries an **ignored** tile and the breakdown above the run table;
`GET /api/workflows/<name>/ignored` has it as JSON, and `GET /api/workflows`
carries an `ignored` summary per workflow.

**A filter that throws runs the workflow anyway.** The two ways of being wrong
are not symmetrical: a run nobody needed costs one row, and a delivery dropped
on a broken predicate costs the work *and* leaves a counter claiming it was
deliberate. Write filters to fail towards running, and keep the real decision
in `run()` — a manual run, a replay, and inbox recovery do not go through the
filter, so it is a shortcut and never the thing enforcing correctness.

**Counted, not stored per delivery**, for the same reason as rejections: this
is the high-volume path by construction. That is the honest cost — an ignored
delivery leaves a number and no payload, so a filter that is wrong shows up as
a count going up with nothing to inspect. Give the cases you ignore separate
reasons where they mean different things: burying "a teacher sent a photo and
got no answer" inside the volume of "read receipt" is exactly the mistake.

The reason is workflow-authored text in a primary key, so it is redacted,
capped at 80 characters, and the distinct reasons per workflow are bounded at
20 — write reasons as constants, not built out of the payload.

## Quiet webhooks

Rejected and ignored deliveries are a sender calling and being turned away, or
calling with nothing to say. This is the case where it stops calling at all —
and it is the one failure with nothing behind it. No run fails, nothing is
rejected, and the workflow page shows a last run a few days old, which is also
what a slow week looks like.

It is not hypothetical. Notion switched off the Contents subscription on
2026-09-24 after counting deliveries as failed that never reached us, and the
first anyone knew was four days later. A webhook trigger can say how long is
too long:

```ts
trigger: webhook("the-mantra/notion-contents", {
  verify: notionSignature(() => secrets.NOTION_WEBHOOK_TOKEN),
  quietAfterMs: 2 * 24 * 60 * 60 * 1000,   // two days with nothing is not a slow week
}),
```

Past that, the workflow's alert channel gets one message, and one more when a
delivery arrives again — so whoever re-enabled the subscription is told it
worked:

```
🔇 the-mantra-notion-contents-update-notification: nothing has arrived at
/hooks/the-mantra/notion-contents for 2d 1h
The last delivery that got through was at 2026-09-24T09:12:40.000Z. …

🔊 the-mantra-notion-contents-update-notification: /hooks/the-mantra/notion-contents
is receiving deliveries again, after 4d 2h of quiet
```

The MCP `overview` lists quiet routes in a section of their own.

**What counts as hearing from the sender** is a delivery that got past every
check at the door — authentication, parsing, the schema. A run counts, and so
do a duplicate and a delivery the `filter` ignored: each proves the sender is
calling. A **rejection does not**, because a stranger probing a public URL must
not be what keeps this quiet. When a route has been rejecting deliveries while
it was quiet, the alert says so: that is a sender still calling and failing a
check here — a rotated signing secret, a changed payload — which is a
different fix from a subscription that was switched off.

**Pick the number from the route's history, weekends included.** The trend
tool on the MCP endpoint shows runs per day. Set it well above the longest gap
in normal use: a route that is legitimately silent from Friday evening to
Monday morning wants three days, not two. It must be at least an hour, since
the check runs every fifteen minutes; a value that is not a number of
milliseconds stops the boot rather than loading and never firing.

Three details:

- **The first check after adding it measures from the last delivery already on
  record**, not from the deploy, so a route that was dead before the option
  existed is reported on the first pass rather than a full window later.
- **A paused workflow is never quiet.** Nobody should be calling it, and its
  clock is held at the present while it is off, so resuming it after a week is
  not greeted with "nothing for a week".
- **One alert per stretch of quiet**, recorded in the database rather than the
  alert throttle, so neither the next check nor a restart sends it twice.

## Calling one workflow from another

`ctx.run(name, input)` runs another workflow and returns its result. The child
gets its own run page, its own retries, and its own checkpoints — which is what
you lose by importing the other workflow's function directly, and what you pay
for in webhook secrets by POSTing your own hook.

```ts
const enriched = await ctx.run<Customer[]>("enrich-customers", { ids });
await ctx.step("deliver", () => ctx.slack.send("#ops", `${enriched.length} ready`));
```

Both run pages show the relationship: the parent lists *Workflows it ran*, the
child says who started it, and its trigger reads `workflow`.

**A failing child fails the parent** — `ctx.run` throws, so wrap it in
`try`/`catch` if that isn't what you want. It also throws, before starting
anything, when:

- the call would **loop** back into a workflow already in the chain
  (`a → b → a`, or a workflow calling itself), or go deeper than 8 workflows;
- the child is **already running** and its `onOverlap` is `"skip"`. Give a
  workflow that gets called by others `onOverlap: "queue"` and the parent waits
  its turn instead;
- the name is unknown or the workflow is disabled.

Two things worth knowing:

- **A child inherits the parent's concurrency slot** rather than taking a
  second one. The parent is blocked waiting for it, so nothing more is running
  at once — and taking a slot per level would deadlock as soon as every slot
  held a parent waiting on a child.
- **A parent timeout aborts its children.** `ctx.signal` is chained down, so a
  child doesn't outlive the run that asked for it.

To make a parent's resume skip a child that already succeeded, wrap the call:
`ctx.step("enrich", () => ctx.run("enrich-customers", { ids }))`.

## Polling

`poll()` is a cron that only starts a run when the source has something new.

```ts
export default defineWorkflow<Issue[]>({
  name: "new-issues",
  trigger: poll("*/5 * * * *", {
    fetch: (ctx) => ctx.http.get("https://api.github.com/repos/you/repo/issues"),
    id: (issue) => issue.id,
  }),

  async run(ctx) {
    // ctx.input is only the issues this workflow has never seen.
    for (const issue of ctx.input) {
      await ctx.step(`notify ${issue.id}`, () => ctx.slack.send("#dev", issue.title));
    }
    return { notified: ctx.input.length };
  },
});
```

**Nothing new means no run at all** — not a run that returns zero. A five-minute
poll would otherwise bury the dashboard under 288 empty runs a day.

Which is why the workflow page carries a **last polled** stat. An empty run list
is what a healthy quiet poll and a dead scheduler both look like, and that
timestamp is the only thing that separates them. It moves on every tick, run or
no run, and says what the fetch saw — `3 item(s), 0 new` — or carries the error
if the fetch threw. `/api/workflows` exposes the same thing as `lastPoll`.

| Option | Default | Notes |
|---|---|---|
| `fetch` | — | Gets every client a run has: `http`, `sql`, `state`, … |
| `id` | hash of the whole item | What "seen before" is decided on |
| `remember` | `500` | How many recent ids to keep |
| `firstRun` | `"skip"` | Baseline instead of firing for everything already there |
| `timeoutMs` | `60_000` | Ceiling on `fetch`, separate from the run's own timeout |
| `tz` | `TZ` | Same as `cron()` |

Four behaviours worth knowing before you rely on it:

**The first poll doesn't run.** It records what is already there and stops, so
pointing a workflow at a feed of 500 open issues doesn't send 500 messages.
Use `firstRun: "emit"` if you want the opposite.

**Items are marked seen only after the run succeeds.** A failed run gets the
same items again on the next tick rather than dropping them — at-least-once,
because silent loss is the worse failure. A workflow that fails forever will
retry forever; that is what [alerts](#alerts--being-told-when-something-breaks)
are for.

**Give it an `id`.** Without one the whole item is hashed, so an item whose
title or timestamp changed reads as new.

**A `fetch` that throws becomes a failed run** with the error on its run page,
and alerts like any other failure. Polling never stops silently.

The seen-set lives in [`ctx.state`](#durable-state) under `@poll:seen`, so it
survives restarts and redeploys; the `@poll:` prefix is reserved. It widens
automatically if one page is bigger than `remember`, so a large fetch can't push
its own items out of the window and re-deliver them forever.

## Durable state

`ctx.state` is a key/value store that outlives the run — and the process, the
redeploy, and run-history pruning. It is for what a run needs to remember about
the last one.

```ts
// Polling: only handle what you haven't seen before.
const since = (await ctx.state.get<number>("cursor")) ?? 0;
const items = await ctx.http.get(`https://api.example.com/items?since=${since}`);
if (items.length) await ctx.state.set("cursor", items.at(-1).id);
```

| Method | Notes |
|---|---|
| `get<T>(key)` | `undefined` when absent or expired |
| `set(key, value, { ttlSeconds })` | JSON-serialisable, under `STATE_MAX_BYTES` (256KB) |
| `update<T>(key, fn, opts)` | Read-modify-write in one tick — see below |
| `delete(key)` | `true` if a key was actually removed |
| `keys(prefix?)` | Live keys, sorted |

Keys are namespaced per workflow, so two workflows can both keep a `"cursor"`.
`ctx.state.shared` reaches a namespace every workflow can see, for handing data
between them — a webhook resolving an approval that a cron workflow created.
Those keys are global, so prefix them.

**Use `update` for anything you increment.** `get` then `set` is two awaits with
a gap in between, and concurrent runs interleave in that gap. `update` runs the
whole read-modify-write synchronously before it yields, so it cannot lose a
write. Under 100-way concurrency `update` counted 100; get-then-set counted 1.

```ts
await ctx.state.update<number>("processed", (n) => (n ?? 0) + 1);
```

### State is deliberately not redacted

Everything else this project writes to SQLite goes through the secret filter,
because that data is observational — nobody reads a log line back and acts on
it. State is the exception, on purpose: it is operational. Store a rotating
OAuth refresh token and you need the same bytes back, so scrubbing on write
would destroy the value rather than protect it. (Tokens written by
[`defineOAuth`](#oauth2-with-refresh-tokens) are encrypted instead, which
protects the bytes without losing them.)

What holds the guarantee is that **state is never displayed** — no dashboard
view, no API route, no log line renders it. It goes in from a workflow and comes
back out to that workflow alone. Adding a state viewer would put credentials on
a web page; don't.

Values that cannot round-trip are rejected rather than quietly mangled:
`undefined`, functions, bigints, circular structures, and anything over
`STATE_MAX_BYTES` all throw with a message naming the key.

## Data tables

`ctx.state` is a key/value store. A **data table** is the other half: rows with
columns, which is what you need the moment a question starts with "how much" or
"how many". Expenses, invoices, readings, anything you would otherwise have put
in a spreadsheet.

**Structure is code, data is data.** A table is a file under `tables/` that
default-exports `defineTable()`, discovered at boot exactly the way workflows
are. The Tables tab edits *rows*; it has no button that creates a table or
changes a column. Adding one is a commit — reviewable, revertable, and visible
to whoever reads the repo.

```ts
// tables/personal-finance/expenses.ts
import { bool, date, defineTable, enumOf, money, text } from "../../src/core/define.ts";

export default defineTable({
  name: "expenses",
  description: "Money out — receipts, bills and anything else spent.",
  columns: {
    occurred_on:  date(),
    merchant:     text(),
    amount_cents: money({ help: "Whole cents/sen. RM 42.50 is 4250." }),
    currency:     text({ default: "MYR" }),
    category:     enumOf(["food", "groceries", "transport", "other"]),
    note:         text({ nullable: true }),
    needs_review: bool({ default: false }),
    entry_key:    text({ nullable: true }),
  },
  dedupe: "entry_key",
  order: { column: "occurred_on", direction: "desc" },
});
```

Every table also gets `id`, `created_at`, `updated_at`, `deleted_at` and
`written_by` — the last of which is why "which of these did the agent write" is
a column rather than a guess.

Columns: `text()` `int()` `real()` `money()` `bool()` `date()` `datetime()`
`json()` `enumOf([...])` `oneOf("other_table")`. All take `{ nullable, default, label, help }`.

`oneOf("split_people")` is a dropdown of another table's rows: the value must
be the `name` (or `{ column: "…" }`) of a live row there, so the people using a
page can grow the list themselves where `enumOf` would need a commit.
`linkDefault: true` starts a share link's form on the row matching the link's
label.

**Changing a column.** A new column is added at the next boot and is NULL on
every row that predates it — `default` only applies to writes. `backfill`
fills those older rows, typically from a column the file has since dropped:

```ts
backfill: {
  wee:  { sql: "kind IN ('wee', 'both')",  needs: ["kind"] },
  poop: { sql: "kind IN ('poop', 'both')", needs: ["kind"] },
},
```

It runs every boot as `UPDATE … SET col = (sql) WHERE col IS NULL`, so after
the first it does nothing. `needs` skips it on a fresh database, where the old
column never existed. A dropped column is never deleted — it stays in SQLite,
unread (`tables/baby/nappies.ts` is the example).

### Reading and writing

From a workflow, `ctx.table(name)`:

```ts
const expenses = ctx.table("expenses");

expenses.insert({ occurred_on: "2026-09-02", merchant: "Jaya Grocer",
                  amount_cents: 8750, category: "groceries" });

// Aggregating happens in SQL, which is the point of having columns at all.
expenses.aggregate({
  select: [{ fn: "sum", column: "amount_cents", as: "total" }],
  groupBy: ["category"],
  where: [{ column: "occurred_on", op: ">=", value: "2026-09-01" }],
});
```

`insert` `update` `get` `query` `count` `aggregate` `remove` `restore`. Nothing
hard-deletes: `remove` is a soft delete, the row stays, and the Tables tab can
put it back.

Three things are refused rather than smoothed over, and each one is a mistake
that would otherwise be stored:

- **A decimal in a `money()` column.** It holds whole minor units, and the
  error says `42.50 is 4250`. The dashboard form is the one place that converts
  a typed decimal, because a form field states its units.
- **A value outside an `enumOf`.** This is what stops a category column
  collecting `Groceries`, `groceries` and `grocery` inside a month and
  quietly answering every later question about a third of the rows.
- **A field that is not a column.** A misspelt key is an error, not a value
  that silently never arrives.

### Idempotency

A table's `dedupe` column is a unique key among live rows. A null opts out — so
an optional `entry_key` means "supply a stable key and writing the same row
twice is a no-op; leave it out and every insert is a row". This is what makes a
retried tool call safe without making two identical RM 5 coffees on the same
day collide.

### The Tables tab

Rows, a search box, add/edit/delete, and deleted rows behind a filter. Not
behind `DASHBOARD_WRITE` — that flag is about whether a browser may put a
credential into the encrypted store, which is a different question from whether
it may correct a misread receipt. `DASHBOARD_USER`/`DASHBOARD_PASS` covers it,
the same as Run now, Resume, Replay and the pause switch.

### Asking an agent about them

The data tables are one of the things an MCP token can be given: tick **Data
tables** when you create it. That brings these tools:

| Tool | |
|---|---|
| `tables` | The tables this token can reach, with their columns. Call it first. |
| `rows` | Rows, filtered. |
| `totals` | Sums, counts and averages, grouped — the arithmetic happens in SQL. |
| `add_row` `edit_row` `delete_row` | Writes. Full-scope tokens only. |

A token gets them only if it was given the data tables. A tool is a cost paid
on every turn of every conversation whether or not anything calls it, so a
"what is failing" chat should not be carrying ledger tools. `/mcp/tables`
still answers for clients set up before this, with just these tools.

A token can be **limited to named tables** (on the MCP tab, **Which data
tables → Only the ones I tick**, or `"limits": { "tables": [...] }` in the
API). It then sees only those: not in a result, not in its tool list, and not
tables added later. **All tables** (`"tables": null`) is every one of them.

`totals` adds `currency` to the grouping whenever it is summing a `money()`
column and you did not ask for it, because a total across currencies is a
number that is not an amount of anything and looks exactly like one.

```
$ totals table=expenses sum=amount_cents group_by=["category"]

category   currency  rows  total
---------  --------  ----  ------
groceries  MYR       2     130.50
fuel       MYR       1     90.00
shopping   USD       1     20.00
```

Money is stored as cents and *displayed* as decimals; written back it is cents
again, and the validator refuses anything else rather than guessing.

### The personal-finance tables

`tables/personal-finance/` is the worked example, and two rules in it are worth
knowing because they are the ones that quietly ruin a ledger. Both live in the
tables' `description` fields, which is what an agent reads before it writes a
row — a rule in a code comment reaches nobody.

**One row per purchase, never per payment.** RM300 of shoes on Atome paid over
three months is one RM300 row on the day you bought them; the three instalments
are not rows. A RM50 lunch on a credit card is a RM50 row; the RM3000 card bill
is not. Moving money from the bank into ShopeePay is not a row at all. Logging
both sides double-counts everything. `account` says which card or wallet
carried the purchase, and that is all the ledger knows about payment —
how that balance is later cleared is the card's business.

**Money you front for someone else is not spending, and their payback is not
income.** RM200 dinner with RM150 of it for the family, recorded as a RM200
expense plus RM150 of income, gets you two wrong numbers from one event. It
stays one row:

```
paid_for = family        amount_cents = 20000     reimbursed_cents = 0
                                   ↓ she pays you back
paid_for = family        amount_cents = 20000     reimbursed_cents = 15000
```

Net spend is `amount_cents - reimbursed_cents`. `paid_for` includes `company`,
which is the same shape with a longer wait — an expense claim can sit unsettled
for months, and `reimbursed_on` is what makes "how long has this been
outstanding" answerable.

**Who it was for is not the same question as who owes you.** Buying the family
dinner and fronting the family dinner are the same `paid_for` and different
events, so a third column settles it: `my_treat`. Set it and the row is simply
your spending, still attributed to the person it was for; leave it off and the
row stays outstanding until `reimbursed_cents` catches up — reading `paid_for`
alone reports every meal you ever bought somebody as a debt they do not know
about.

**Whose money left is a third question again, and it is `paid_by`.** Three
columns, three things they each answer and nothing else:

| column | question |
| --- | --- |
| `account` | which card, wallet or bank *instrument* carried it |
| `paid_by` | whose *money* left — `me` or `company` |
| `paid_for` | who *benefited* |

The case that forced it: your own company pays the RM18 internet bill. Without
`paid_by` the only place to put that is `paid_for = company`, which says *you
fronted it and are owed for it* — so an RM18 debt appears that nobody owes.
With all three columns it is `account = company_rhb`, `paid_by = company`,
`paid_for = me`, and all four combinations mean something:

```
paid_by = me       paid_for = me        ordinary personal spending
paid_by = me       paid_for = company   a claim you are waiting on
paid_by = company  paid_for = company   the company buying its own things
paid_by = company  paid_for = me        the company paying for something of yours
```

A company-paid row is **never a debt in either direction**. Nothing left your
pocket, so `reimbursed_cents` stays 0 on it; and the reverse — calling it money
you owe the company, the way an accountant would book a director's drawing — is
deliberately not modelled. It is your company. The dashboard shows what it paid
for and leaves it there.

Which makes "still owed to you" a question about three columns: `paid_by` is
`me`, `paid_for` is not `me`, `my_treat` is false, and the two amounts differ.
The company buying your family dinner leaves nobody owing you anything,
however the other two columns read.

Both questions are one `totals` call, because `sum` takes several columns:

```
$ totals table=expenses sum=["amount_cents","reimbursed_cents"] group_by=["paid_for"]

paid_for  currency  rows  sum_amount_cents  sum_reimbursed_cents
--------  --------  ----  ----------------  --------------------
company   MYR       1     450.00            0.00
family    MYR       1     200.00            150.00
company   USD       1     60.00             0.00
```

### Posting to LinkedIn and Threads from anywhere

`linkedin-poster` and `the-mantra-threads-poster` (`workflows/social/`) each
read two sources, every four minutes:

- **Notion** — their content database, exactly as before: an **Approved** row
  whose **Post Date** has passed is locked (Posting), published, and written
  back as Posted with its URL or Failed with the Log.
- **The `social_posts` table** — an `approved` row for that `channel` whose
  `post_at` has passed or is empty. Locked by flipping it to `posting`, then
  written back as `posted` (`post_url`) or `failed` (`log`).

So nothing about posting needs Notion. Three ways to put a row in the table:

| From | How |
|---|---|
| An agent with the automator MCP | `add_row` on `social_posts`: `channel`, `title`, `posts` (`[{"text": "…", "images": ["https://…"]}]`), optional `post_at` (epoch ms), `key`, `dry_run` |
| A script | `POST /hooks/social-post` with the webhook secret — see the header of `workflows/social/social-post-intake.ts`. Checks the limits up front and answers `{id, status, created, post_at}` |
| The Growth repo | `growth-outbox` reads huzaifah-s/growth every two minutes, queues `status: approved` post files in `brands/me/` (and in `clients/braintree/` only with `outbox: true`) whose `post_at` has passed, and commits `posted` + `thread_url` (or `failed` + the reason) back into the file |

```bash
curl -X POST "$AUTOMATOR/hooks/social-post" \
  -H "x-automator-secret: $WEBHOOK_SECRET" -H "content-type: application/json" \
  -d '{"channel":"threads","posts":[{"text":"one"},{"text":"two"}],"post_at":"2026-12-03 21:07","key":"my-post-1"}'
```

The guarantees are the same whichever source: an item is locked before
anything is published, and one left locked by a crash is never picked up again;
a publish that may have gone through is never retried; each failure sends one
Telegram message, linking to the Notion page, the source file or the row.

`dry_run: true` (a row column, a webhook field, or front matter in a Growth
file) goes through everything — the token is checked, LinkedIn images are
downloaded — and publishes nothing. That is how to test the live path.

`growth-outbox` needs two credentials: **GitHub › growth**, a fine-grained
token for huzaifah-s/growth only with Contents read and write, and
**R2 › the-mantra** marked primary, because the repo is private and Threads
fetches images by URL — repo images are copied there and deleted once the post
is finished.

## Views — pages built from the data

A **view** is a read-only page: the ledger as a chart, the runner as a health
board, whatever is worth looking at rather than querying. It is a file under
`views/` that default-exports `defineView()`, found at boot the way workflows
and tables are, and — like a workflow and unlike a table — **it reloads on a
file change without a restart**, because a view only ever reads. There is no
schema to bring into line and nothing that can be caught half-applied.

A view imports from `define.ts`, and may import its own project's `_` files
under `workflows/<project>/` (see "A file whose name starts with `_`" above).
Editing one of those switches view reloading off until a restart, as editing a
workflow's `_` file does for workflows — the old copy stays in memory.

```ts
import { bars, defineView, formatMoney, stats } from "../src/core/define.ts";

export default defineView({
  name: "spend",                     // lowercase, digits, dashes — it is a URL
  title: "Spending",
  description: "One line, shown on the Views tab",
  refresh: 120,                      // seconds between background refreshes

  controls: {
    period: { kind: "period", default: "12m" },
  },

  async load(ctx) {
    const period = ctx.period("period");
    const rows = ctx.table("expenses").aggregate({
      select: [{ fn: "sum", column: "amount_cents", as: "spent" }],
      groupBy: ["category"],
      where: [{ column: "occurred_on", op: ">=", value: period.from }],
      order: { column: "spent", direction: "desc" },
    });

    return [
      stats([{ label: "Rows", value: String(rows.length) }]),
      bars({
        title: "By category",
        rows: rows.map((r) => ({
          label: String(r.category),
          value: Number(r.spent) / 100,             // charts plot display units
          display: formatMoney(Number(r.spent), "RM"),
        })),
      }),
    ];
  },
});
```

### Controls

Filters rendered above the panels and resolved from the querystring, so the
state of the page is the URL and a share link carries whatever its sender was
looking at. Four kinds:

```ts
controls: {
  period: { kind: "period", default: "12m", options: ["7d", "12m", "all"] },
  cat:    { kind: "select", label: "Category", options: ["food", "rent"], all: "Everything" },
  who:    { kind: "multi",  label: "For", options: [{ value: "me", label: "Me" }] },
  q:      { kind: "search", placeholder: "Merchant" },
}
```

Read them back with `ctx.period(name)` (resolved against the clock),
`ctx.multi(name)` (a `string[]`), or `ctx.control(name)` for the other two.

Anything unrecognised falls back to the default rather than being rejected: a
share link with a stale parameter on it should render the page, not a 400.
Every value handed to a view is one the file declared — so it is safe to
*bind*, and still never safe to interpolate.

Two things about `multi` specifically:

- **Nothing ticked means nothing, not everything.** The tempting shortcut is to
  read an empty set as "no filter", because it keeps a page from ever looking
  broken. It runs the control backwards at one end of its range: unticking the
  last box would put *more* on the page than unticking the second-to-last did.
  `ctx.multi()` hands back `[]` and the view is expected to say so — the reason
  is the row of empty boxes right above the message.
- An unticked checkbox submits **no parameter at all**, which is
  indistinguishable from a first visit. What separates them is an empty hidden
  input the renderer puts in front of the boxes, so the parameter is always
  present once the form has been submitted. That is also why the view routes
  read `c.req.queries()` and not `c.req.query()` — the latter returns only the
  first value, which would silently reduce a tickbox row to its topmost box.

### What a view can read

On `ctx`: `table(name)` (the *read* side of a data table — query, count,
aggregate, get), `tables()`, `runs` (the numbers behind the Executions tab —
`counts`, `list`, `daily`, `stepHotspots`, `callHotspots`), `control(name)`,
`period(name)`, `multi(name)`, `controls`, `now`, and `isPublic`.

And `ctx.sql` for the queries the other two cannot express — a sum of an
*expression*, a `substr` of a date to group by month, a union across two
tables. Three things about it:

- It runs on a **separate read-only handle** to the same database. The
  `SELECT`-only check is the error message; the handle is the enforcement, and
  a `WITH … DELETE` that slips past the string check is still refused by
  SQLite with *attempt to write a readonly database*.
- Values go through placeholders, identifiers go through `ctx.from("expenses")`.
  **Never interpolate a control value into the query string.** A control is
  data from the querystring; treat it as such.
- It throws rather than truncating past 5,000 rows. Aggregate it in SQL — a
  chart drawn from the first five thousand of something is wrong in a way
  nobody looking at it can see.

### What a view can draw

Seven panel builders, and no others: `stats` (a row of KPI tiles), `bars` (a
ranked breakdown), `series` (a grouped column chart over time), `rows` (a
table), `note` (a paragraph), `map` (points and tracks on a dotted world map)
and `form` (a form that starts a workflow). Panels are plain data — no field is
ever a function — which is what lets `GET /api/views/<name>` serve the same
page as JSON without a second code path.

**`map`** draws latitude/longitude points (a `tone`, a `size` from 1 to 4, and
`pulse` for the one thing happening now) and `paths` (a track, split where it
crosses the date line) over a land mask built into the runner — Natural Earth
on a 2.5° grid, so it needs no tile server and no network. Its table twin lists
every point.

**`form`** is a GET form aimed at one of this runner's webhooks, and nothing
else: `action` must be `/hooks/<path>`, so the hook's `schema` and `filter`
judge it like any other caller. A hook that needs `WEBHOOK_SECRET` refuses it,
which is right — a form cannot carry the secret. The page's background refresh
leaves a form alone while anything is typed in it.

**Links in a table.** A `rows` column with `href: "<key>"` links its cell to
the URL in that field of the row, drawn as a small button with `button: true`.
Only a path on this runner or an `https://` URL becomes a link; anything else
— a `javascript:` URL in a row somebody else wrote — prints as text.

`series` carries at most three series and refuses a fourth rather than
inventing a colour nobody can tell from the third; fold the tail into one
"other" series or split the chart. Every chart also ships a **table twin** —
the `Show the numbers` disclosure under it — generated from the same numbers,
so no value is reachable only by hovering.

### Public and private

Views are private. `/views` and `/views/<name>` sit behind
`DASHBOARD_USER`/`DASHBOARD_PASS` like every other tab.

A view whose file says `shareable: true` can *also* be given an **unguessable
link** that opens it with no credentials at all: `/v/<token>`, minted from the
**Sharing** drawer at the foot of the view's own page — shut by default, with
one line saying how many live links exist, because minting a link is something
you do once and then not again for months. The token is 48 hex characters,
shown once, stored only as a SHA-256 digest, optionally expiring, and
revocable. Minting one needs
`DASHBOARD_WRITE=1` **and** a dashboard password — the same bar as an MCP
token, because this form emits a credential rather than consuming one.

Three properties are worth stating plainly, because the page renders real
money:

- **The file decides whether a link may exist at all.** Delete `shareable:
  true` and every link ever minted for that view stops resolving on the next
  request — without anybody having to remember which ones were handed out. The
  database may only ever subtract from what the repository allows, the same
  asymmetry as pausing a workflow.
- **A link is scoped to one view**, and the view name comes out of the stored
  row rather than the URL. A finance link cannot be aimed at an ops view by
  editing the path.
- **An unknown token, an expired one, a revoked one, a deleted view and a view
  that stopped being shareable all answer the same bare 404.** Saying which
  would tell whoever holds a dead link that it was once real.

The shared page is its own document — no tabs, no breadcrumb, no links
anywhere, `X-Robots-Tag: noindex` and `Cache-Control: no-store`. Not the
dashboard with the chrome hidden.

So: keep the ops view private, share the finance one with the person who asks
you how the month went.

### Logging through a share link

A shareable view can also name **entry tables** — the tables its links may add
rows to, edit and delete from. It is the one way somebody without the dashboard
password writes data, and it exists so a person can log things from their
phone without being handed the keys to the credentials and the workflows.

```ts
export default defineView({
  name: "baby",
  title: "Baby",
  shareable: true,                       // entry needs it: writes go through links
  entry: [
    { table: "baby_feeds", label: "Milk" },   // the tab label
    "baby_expenses",                          // or a bare name
  ],
  load(ctx) { /* panels, as usual — load() still never writes */ },
});
```

The link page then opens with a tab per table, a form built from the table's
columns (times start at *now*, and update themselves if the page was left open
in the background), and that table's five newest rows with **Edit** and
**Delete**. The panels follow below. Every row it writes is stamped with the
link's label — `written_by: link:Wife` — so mint one link per person. The
Sharing drawer on the dashboard says plainly which tables a view's links can
write to.

Same rules as reading, plus one:

- **The file decides which tables, and it is re-read on every request.** Take a
  table out of `entry` and every link stops writing to it at once; the page
  still reads. A table name in the URL is only ever *tested against* that list,
  so a link for the baby view cannot write to `expenses`.
- **Anything that fails a check is the same bare 404** as a dead link.
- **Writes go through the same validation as the Tables tab** (`rowFromForm`
  and the table client — decimals in a money field are converted there, as
  they are on the dashboard). Delete is the Tables tab's soft delete, so a
  mistake made from a phone is restorable from the dashboard.

**A view can narrow what a link may write** with `canWrite(ctx, change)`: it is
asked about every write a link makes, sees `ctx.link` (the link's label) and
the row and values involved, and returns a sentence to refuse. It can only
refuse — the `entry` list and the table's validation still apply. A view with
its own phone `app` takes writes only through the app's JSON routes; its HTML
form routes answer 404.

**Split bills** (`views/split/`) uses both: each person gets a share link, and
a link *is* a person. Make one labelled "Ali" and Ali can be ticked into a
group before he has opened it; the first open adds him to People. A link
opens as the person whose name matches its label, or whose **Share link**
column names it — links made before that column existed ask their holder
"Who are you?" once and fill it in. A link shows and writes only the groups
its holder is in, so a friend on a trip never sees the household's bills.
The dashboard's **Share links** panel says who each link opens as.

`views/baby/baby.ts` with `tables/baby/` is the worked example: milk (ml,
breast milk, Nestlé NAN or Dutch Baby, a Vitamin D tick), diaper changes (wee / poop ticks), sleep, vaccine
appointments, growth readings and spending by which parent paid (Huzaifah or Zahidah).

### The personal-finance view

`views/personal-finance/overview.ts` is the worked example — money in and out
by month, spending by category, by account and by who it was for, what is still
owed, what needs a second look, and the latest rows.

Spending is **net of reimbursements** (`amount_cents - reimbursed_cents`)
everywhere on the page, which is the number the tables say is what you actually
spent. "Still owed to you" is deliberately **not** bounded by the period — a
company claim sits for months, and filtering it to *this month* would quietly
report the debt as settled the moment the calendar turned over — and it reads
`my_treat` as well as `paid_for`, because only the first says whether the money
is coming back.

The period defaults to **this month**, which is the question the page is opened
with, and offers *Today* and *Last 7 days* for the other half of the usage —
checking what was logged after a day of spending. Whichever one is selected is
in the URL, so a share link carries the slice its sender was looking at.

**Two tickbox rows on top of it** — *Whose money* (`paid_by`) and *For*
(`paid_for`) — both opening with everything ticked, because the whole picture
is the right first thing to see and the split is already visible in the tiles.

The page never adds the two pockets into a single headline. **Net is income
minus your own spending only**, because a bill the company settled never
touched your balance and cannot change what is left of it; the company figure
sits beside it rather than inside it. Three details fall out of taking that
seriously:

- **Net disappears when the *For* row is narrowed.** Income cannot be filtered,
  so subtracting a slice of spending from all of income is not a comparison.
  Ticking only *Wife* was producing a Net of nearly a whole salary reading as
  "you are up RM 8,870", when all it said was that little was spent on one
  person. A number that invites one reading, and that reading is false, is
  worse than no number.
- **"Still owed to you" is always `paid_by = me`**, whatever is ticked. A debt
  *to you* can only arise from your own money, so unticking *Mine* cannot turn
  company-paid rows into debts. It does honour the *For* row, because "what
  does my wife owe me" is a real question.
- **Income is never filtered by either row** and says so on the tile, because
  money arriving has no pocket it left.

Untick everything in a row and you get an empty page saying exactly that,
rather than the whole ledger back. See `kind: "multi"` under *Controls* for why
that is the right way round.

## Agents — a project's own AI agent

Operations, data tables and a Telegram account are things the runner
*offers*; a token is given some of them. An **agent** is something a project
*builds* on top of things like those: a set of tools with its own rules —
what it may write, to whom, and what it can never do — and the instructions
a client is handed with them. It lives beside its workflows and tables, as a
file under `workflows/` whose default export is `defineAgent`:

```ts
// workflows/support/agent.ts
import { defineAgent } from "../../src/core/define.ts";
import { TOOLS } from "./_tools.ts";

export default defineAgent({
  name: "support",                       // its grant, and /mcp/support
  label: "Support desk",
  description: "Reads the ticket tables and drafts replies — never sends.",
  instructions: "You help with support tickets. Draft; a person sends.",
  tools: TOOLS,                          // { name, description, access, inputSchema, run }
  profiles: { triage: ["tickets", "ticket", "draft_reply"] },
});
```

A tool is a function and a JSON schema, like an MCP tool anywhere, with
`access: "read"` or `"write"`. Its rules go *in* the function — refuse a
recipient you don't know, refuse what a read token may not do — because the
model only picks which tool to call; it cannot change what one does. A tool
that has nothing to call from `ctx` reads tables with `table(name)` and starts
workflows with `startWorkflow(name, input)`, both from `define.ts`. An error
whose text quotes somebody's words is a `ToolRefusal`, which logs only its
safe half; anything else a tool throws is logged by the tool's name alone.

The loop that decides what to call is never in the runner. It is whatever
connects:

- **An MCP client** — your Claude, a scheduled session — with a token minted
  for the agent, at the token's own `/mcp/<id>` or at `/mcp/<agent>`. That
  token gets the agent's tools and nothing else: an agent is not mixed with
  operations or an account in one token.
- **A CLI a workflow starts**, such as Claude Code run headless:
  `agentConnection(name, { label, profile })` gives it a URL on 127.0.0.1 and
  a token kept in memory, limited by the server to the profile's tools.
- **A workflow's own code**, as the loop: `agentTools(name, { label })` calls
  the same functions in-process, with the same rules.

The **Agents** tab lists every agent the project defines: its tools, its
profiles, its instructions, the tokens minted for it and the in-process
connections made for it since boot. Editing the agent file reloads it like
a workflow; its `_` helpers, like any shared code, need a restart.

## Approval gates

There is no Wait node here, and there is not going to be one. A run is a single
async function under a `timeoutMs` ceiling; suspending one for a day would mean
holding the process open for a day, which breaks graceful shutdown, the
concurrency cap, and the timeout contract in one go. What replaces it is two
workflows that meet in `ctx.state.shared`:

```
approval-request  (any trigger)  → writes shared "approval:<random-id>" = { status: "pending", … }
                                 → posts the decision links
       …hours or days pass, no run is in flight, the runner can restart freely…
approval-resolve  (GET webhook)  → claims "approval:<id>", acts on it, records the decision
```

That pair no longer ships as example files, so the pattern below is the whole
specification. The resolving half answers a `GET` hook:

```bash
curl "http://localhost:3000/hooks/approval?id=<id>&decision=approve"
```

**What it is not.** No single run sits there pending, so there is nothing to
watch and no "waited 2h 14m" on any timeline. The two halves get separate run
pages, joined only by the `openedByRun` id in the resolving run's result. If you
need one run that genuinely spans the wait, that is a durable execution engine
(Temporal, Inngest), not a change to this runner.

The pieces that make it correct are worth copying if you write your own:

- **The id is a `crypto.randomUUID()`**, because it is the credential (below).
- **`ctx.state.shared.update()` claims the decision**, so a second click — or a
  contradicting one — is refused with `already approved` rather than paying out
  twice. Whether the claim succeeded travels back *inside* the checkpointed
  step result; as a closure variable it would read `false` on a retry and the
  retry would refuse to finish what it had itself just started.
- **The claim and the payout are separate steps.** A payout that fails for good
  leaves an approved-but-unpaid approval, and clicking the link again will not
  fix it — the decision is already made. Resume the failed run from its run
  page instead: the claim is reused from its checkpoint and only the payout
  re-runs, so a resume can never flip a decision on its way through.
- **A TTL is the whole expiry mechanism.** Nothing sweeps abandoned approvals;
  the row simply stops being readable and the link starts answering
  `unknown or expired` — the same answer a made-up id gets, so a wrong guess
  learns nothing.
- **`onOverlap: "queue"`.** The default is `"skip"`, which would drop the second
  of two clicks landing at once — including clicks on two *different*
  approvals — and answer that manager with a skipped run instead of a decision.

### Links a human clicks

A webhook whose caller is a person following a link cannot carry
`WEBHOOK_SECRET`: putting it in the URL would paste the runner's shared secret
into a Slack channel. Such a route opts out explicitly, and authenticates the
caller from its own payload instead:

```ts
trigger: webhook("approval", { method: "GET", schema: query, secret: false })
```

`secret: false` is the opt-out; omitting `secret` still falls back to the global
`WEBHOOK_SECRET`, so this can only happen on purpose. It shifts the whole burden
onto the workflow: an unguessable single-use id in the query string is what
stands between a stranger and an approved refund, which is why the id is
generated with a CSPRNG and why a used one is refused. Do not reach for it on a
route a machine calls — a provider can hold a secret, and should.

The id does reach the run page in the request run's result. Anyone holding the
dashboard password can therefore approve their own request — and could already
trigger any workflow here, so it is not an escalation. It is worth knowing
before you point `PUBLIC_URL` at something and hand out the password.

## Seeing the data

Every run page shows what actually happened, n8n-style:

- **Steps** — each `ctx.step` with its input, output, duration, and whether it
  was reused from a checkpoint.
- **HTTP calls** — every `ctx.http` request with method, URL, status, timing,
  request body, and response body. Failed and retried attempts all appear.

The **Executions** tab opens on the **last 7 days**. The window is a chip —
24 hours, 7 days, 14 days, or a pair of UTC dates you apply together — and the
counts above the list, plus the red failure count on the tab itself, describe
whatever the filters are set to: the window *and* the workflow or folder.
Nothing on the page is pinned to a fixed 24 hours any more. The status chip is
the one filter the counts ignore, since the cards are the statuses. The other
tabs have no chips of their own and count over the same 7-day default.

The widest chip is 14 days because that is where `RUN_RETENTION_DAYS` prunes,
so it already covers every run that exists — there is no "all time" chip to
promise more than that. Raise retention and a wider chip becomes worth adding.

Everything is redacted through the same secret filter as the logs before it's
stored — including workflow return values, error messages, and recorded URLs, and capped at `CAPTURE_MAX_BYTES` (32KB) per value so run history can't
run away with your disk. Request *headers* are never captured at all, so
`Authorization` never reaches SQLite.

Set `CAPTURE_DATA=false` to turn observational capture off. Step outputs are
still stored — resume depends on them.

### The flow — a workflow as a node graph

Under the description on every workflow page is a **Flow** button. Closed,
its one line is the whole story: the steps by name and the services they
touch (`Lock → Cross-post → Record → Alert · talks to Notion, Google Drive,
S3/R2 storage, Facebook / Instagram, Threads and Telegram`). Open it and the
workflow is drawn the way n8n draws one: a canvas of nodes, left to right,
joined by wires.

- Each node is an **icon in a box with its name under it**. The icon is the
  service the node talks to — Notion, Telegram, WhatsApp, Monday.com, the
  AI model, a URL — so a line of nodes reads as "Notion → Telegram" before a
  single name is read. `{ }` is a step that only runs code.
- **Click a node** for everything else: the first sentence of the comment
  above it, what it does in words (`updates Notion`, `messages Telegram`,
  with the call behind each on hover), the condition as written for a check.
  On a phone the panel is a sheet from the bottom.
- The **trigger** is first, in words — `every 5 minutes`, and for a poll,
  *what* it polls (`Poll Notion`), read from the trigger's `fetch()`.
- An `if` is an **IF** node with a `true` and a `false` output. The side that
  carries on stays on the main line; a side that stops — `if (!page) {
  answer(); return }`, the guard clause — dips below it to its own **Done**
  or **Fail**, and the rest of the code carries on straight from the IF. A
  `switch` is a **Switch** node with one output per case.
- Two or more `if … throw` / `if … return` guards in a row — wrong
  credentials, nothing to do — are one **Filter** node (`3 checks`), with
  each check listed in its panel.
- A `for` is a **Loop** node: `loop` runs down into the nodes it repeats,
  a wire goes from their end back round to it, and `done` carries on.
- A `try … catch` is a red **on error** wire forking off to what the catch
  does.
- A helper function with steps of its own — `notify()` — has its nodes drawn
  **on the main line**, the same as any others, with a labelled frame behind
  them (`notify()`), the way you would put a sticky note behind a group of
  nodes in n8n. A `return` inside it is a **Skip the rest** node whose wire
  leaves the frame. A step whose callback has steps of its own —
  `ctx.step("cross-post", () => crossPost(ctx, …))` — is its node, then its
  inner steps in a frame labelled `inside "cross-post"`. Nothing is a box
  inside a box.
- A `ctx.run()` on its own is an **Execute workflow** node whose panel links
  to the workflow it starts (inside a step, the step's node says `runs …`), and the `onFailure` hook is a second line under the
  first, started by an **If the run fails** node.

Drag to move around, scroll or pinch to zoom, and **Fit** shows the whole
flow at once. A long flow opens at reading size at its trigger rather than
fitted too small to read. The canvas keeps its place and the open panel
through the page's background refresh. It stays closed until you open it,
and remembers that you did.

A workflow built by a factory in a `_` file draws the same way; the note
under the canvas says which files it was read from. A helper handed a URL
constant — `publish(ctx.http, GRAPH_TH, …)` — keeps the service's name three
helpers down, which is how the same `publish()` reads as Threads on one call
and Facebook on the next.

It is read from the **source**, not from any run. The runner parses the file
with the TypeScript compiler and walks `run()`, so the canvas is every path
the code can take. That is also why a step that no run has ever reached is
still on it.

A **run page** has the same canvas with that run laid over it, the way n8n
shows an execution: every node the run went through has a green tick — the
trigger, the IF and Filter nodes it passed, the Done it ended on — the step
it failed on has a red cross, the wires along its path are green, and the
steps it did not reach are dimmed; the panel says how long a step took.

Only a `ctx.step()` is recorded, so the rest is worked out from the wires: an
IF whose `false` side leads to a step that ran went `false`, and after the
last recorded step the run ended on the one Done (or Fail) it could still
reach without passing a step that did not run. Where two ends are both
possible — both sides of a check only return — the record cannot say which,
and neither is ticked. Steps are matched to the canvas by name, in the order
they ran, so the same step name in two places (`remember()` called from two
lines) is credited to the one the wires lead to from the step before. A step
named from a value (`{label}`) cannot be placed and is listed under the
canvas instead.

It is best effort, and it errs by leaving things out rather than inventing
them: a step whose name is computed at runtime shows as `{expr}`, a helper the
analyser cannot find is skipped, and a name it could not follow is listed in
the note. `GET /api/workflows/<name>/flow` returns the same graph as JSON —
every use carries its `verb` and `service` alongside the raw call, and `poll`
is what the trigger's `fetch()` touches.

### Pausing a workflow from the dashboard

Every row on the **Workflows** tab has an on/off switch, and the workflow page
has a **Pause** button that offers a one-line reason before it commits — click
Pause, optionally say why, click *Pause workflow*. Either way it takes effect
immediately, with **no redeploy and no restart**, and survives one: it is a row
in the database, not a variable in the process.

The reason is optional and only ever for you: it shows next to *Paused* on the
workflow page, so in two weeks you know why it is off instead of guessing. The
switch on the list skips it entirely — that one is the quick kill switch.

A paused workflow stops firing **by itself**. Its cron or poll timer is taken
down, so the *Next* column goes to `—` rather than showing a time it will not
honour. Its webhook route stops matching and answers 404. `ctx.run()` from
another workflow refuses it, and the caller sees why. A delivery it accepted but
never ran is dropped at the next boot instead of being replayed, and a
provider-side subscription it registered with `register` is deleted at the next
boot too, so a long pause does not leave a provider posting into a 404.

Two things it deliberately does **not** do:

- **Run now still works** — from the button, and from `bun run trigger`. "Off"
  means it stops firing on its own, not that you cannot test it before switching
  it back on. That is what `enabled: false` has always meant here, and pausing
  does not invent a second meaning. The run is recorded as `manual`, so nobody
  has to guess later.
- **Nothing is caught up when it comes back.** A cron that would have fired
  four times while it was paused fires once, next time it is due. There is no
  backlog and no queue; pausing drops those triggers rather than deferring them.
  A poll picks up whatever is new when it resumes, which for most sources means
  the items that arrived meanwhile are still there.

**The switch can only ever turn a workflow off.** A workflow whose file says
`enabled: false` shows as *Disabled*, and its switch is drawn in the off
position but is **not clickable** — hovering it says why. That answer belongs to
the code, and a dashboard that could overrule it would make the repo a lie about
what is running. Resuming does not override the file either; it removes the
pause and lets the file answer again. So the two states read differently on
purpose:

| On the row | What it means | How to change it |
|---|---|---|
| Switch on | Runs on its trigger | Click the switch to pause |
| `Paused` + switch off | An operator switched it off here | Click the switch to resume |
| `Disabled` + switch locked off | The file says `enabled: false` | Edit the file and deploy |

It is not gated behind `DASHBOARD_WRITE`. That flag decides whether a browser
may put a *credential* into the encrypted store; this stores no value and
configures nothing, and it is the same kind of control as Run now and Resume,
which have never been gated. If you do not want passers-by touching any of
them, set `DASHBOARD_USER` and `DASHBOARD_PASS` — that covers all three, and a
dashboard without them is public. Every pause and resume is logged, a pause is
warned about again at the next boot, and `/healthz` reports how many are in
effect, so one cannot be quietly forgotten.

`GET /api/workflows` reports all of it: `enabled` is what the file says,
`paused` and `pausedAt` and `pauseNote` are what an operator did, and `active`
is whether it fires on its own right now.

### When a workflow last changed

Each row on the **Workflows** tab carries an **Updated** time, and the workflow
page shows it alongside a `Version` — the first twelve characters of the
SHA-256 of the file. Both come from the same place: at boot the runner hashes
every workflow file and compares it to what it recorded last time, moving the
timestamp only for the ones whose bytes actually changed. Restarting the server
does not make everything look freshly edited, and `sha256sum` on your copy of
the file tells you whether the deploy shipped the edit you think it did.

The file's mtime deliberately isn't used. A deploy is a fresh `git clone`, so
every file carries the same checkout time and the column would report every
workflow as updated at the last deploy.

Two things it does not claim. The hash covers the workflow file alone, so a
workflow whose behaviour changed because `src/integrations/http.ts` changed
does not show as updated — the question being answered is "when was this
workflow last edited". And a workflow's first boot records it as added, so a
runner that already had workflows before this existed dates them all to the
deploy that introduced it, once.

`GET /api/workflows` carries the same three fields: `version`, `addedAt`,
`updatedAt`.

## Secrets

Secrets come from the environment. `.env` is mounted by Compose via
`env_file:`, never baked into the image.

Declare what each workflow needs:

```ts
const secrets = defineSecrets({
  SLACK_BOT_TOKEN: z.string().startsWith("xoxb-"),
  OPENAI_API_KEY: z.string().min(20),
});
```

### Several accounts for one service

`defineSecretGroup` collects every `PREFIX_*` variable into one typed object:

```bash
GITHUB_TOKEN_PERSONAL=ghp_…
GITHUB_TOKEN_WORK=ghp_…
GITHUB_TOKEN_CLIENT_ACME=ghp_…
```

```ts
const github = defineSecretGroup("GITHUB_TOKEN", z.string().min(10));
// → { personal: "ghp_…", work: "ghp_…", client_acme: "ghp_…" }

github.work                        // typed access to one account
for (const [name, token] of Object.entries(github)) { … }   // fan out over all
```

Each value is validated and registered for redaction individually. A bare
`GITHUB_TOKEN` with no suffix lands under `default`. Adding a fourth account is
an env var and a redeploy — no code change.

Two things this buys you:

1. **Boot-time failure.** Every workflow is imported at startup, so a missing
   or malformed key kills the process on deploy — not at 3am, halfway through
   the run that needed it.

   ```
   error [automator] secret GITHUB_TOKEN is not set
   error [automator] 1 problem(s) found while loading workflows
   ```

2. **Automatic redaction.** Every value that comes out of `defineSecrets` is
   registered with the logger, so a stray `ctx.log.info("config", cfg)` can't
   leak a token into stdout or the run history — it prints `«redacted»`.

   The credentials the built-in integrations read for themselves
   (`SLACK_BOT_TOKEN`, `ANTHROPIC_API_KEY`, `POSTGRES_URL`, …) are registered at
   boot too, so the guarantee doesn't depend on whether a workflow happened to
   declare them. A password is also registered separately from the connection
   URL it lives in, and the private key separately from the Google
   service-account blob — so a credential your code pulls apart by hand is still
   scrubbed.

   Redaction is applied at every point data reaches disk: log lines, step inputs
   and outputs, recorded HTTP URLs and bodies, workflow return values, and error
   messages. Request *headers* are never captured at all.

### Variables — configuration that is not a credential

Board ids, chat ids, sheet ids, phone numbers, thresholds. Things a workflow
needs to know that are not secrets, kept in the database so changing one is a
save rather than a redeploy.

```bash
bun run variable -- set STUDENTQR_BOARD_BADGES=1844357900 -m "7. JACKIE - BADGES"
bun run variable -- list
bun run variable -- rm STUDENTQR_BOARD_BADGES
```

There is a **Variables** tab on the dashboard that does the same, and
`GET/PUT/DELETE /api/variables`. A workflow reads one with a plain
`process.env.NAME` — the store mirrors into the environment the way the secret
store does, so nothing has to import anything.

**Why this is not just "a secret that isn't secret."** The secret store
registers every value it holds with the log redactor, because it cannot tell a
token from a hostname. That is a safety property, and it is also why a board id
does not belong there: it would be scrubbed out of every run page and log line,
and *which board did this come from* is the first question when a notification
goes to the wrong school.

**And why that cost is paid at the door.** This store's default is the opposite
one — nothing in it is protected, so a credential pasted into the wrong tab
would be rendered on every run page and written to disk in plaintext. Four
things stop that:

- **A name that reads like a credential is refused.** `*_TOKEN`, `*_KEY`,
  `*_SECRET`, `*_PASSWORD`, and `SIGNING`/`PRIVATE`/`CREDENTIAL` anywhere in
  the name. This is the one that matters, because the mistake people make is
  calling something `FOO_TOKEN` and not thinking about it again.
- **A value that is unmistakably a credential is refused** — a JWT, a PEM
  block, `sk-…`, `xox…`, `ghp_…`. Deliberately a short, high-confidence list:
  a heuristic that rejects real configuration is one people learn to work
  around.
- **A key that already exists as a secret is refused, and vice versa.** One key
  lives in one store. There is no precedence rule between them because there is
  never a contest — and both checks read the table directly rather than from
  memory, so they hold whichever store this process happens to have loaded.
- **A variable a workflow later declares with `defineSecrets` is warned about
  at every boot**, naming the two commands that move it. That one cannot be a
  refusal: the workflow is deployed after the variable was written.

Over the environment, and under nothing:

```
variable  →  environment value  →  missing
```

The store wins for the same reason the secret store does — if the environment
won, changing a value a deploy had already set would need another deploy.

### The secret store — changing a credential without a redeploy

Env vars are read once, at process start, so changing one is a restart at best
and an image rebuild at worst. The store is the layer above them: credentials
in the database, encrypted, editable while the server runs.

```bash
bun run secret -- list                      # names and when they changed
bun run secret -- set BREVO_API_KEY         # then paste the value, then Ctrl-D
bun run secret -- get BREVO_API_KEY         # masked; --reveal to see it
bun run secret -- rm  OLD_API_KEY
```

Set `SECRETS_ENCRYPTION_KEY` (`openssl rand -base64 32`) and nothing else
changes: no workflow file is edited, and `defineSecrets` keeps working exactly
as above.

**A stored value wins over the same name in the environment.** If it were the
other way round, changing a credential a deploy had already set would need
another deploy — which is the thing this exists to avoid. Deleting a stored
value puts the environment's back.

**A change is live on the next run, with no restart.** `defineSecrets` returns
an object that reads through to the store on every property access, so:

```ts
run: () => ctx.http.get(url, { headers: { key: secrets.API_KEY } })   // live
```

The one place that doesn't reach is a value captured at module scope, outside
`run()` — a closure holds the string from boot and nothing can update it.
Where a helper needs one at import time, pass a getter instead:

```ts
trigger: webhook("tally", { verify: tallySignature(() => secrets.SIGNING_SECRET) }),
```

**Deploy order stops being lockstep.** A workflow whose credentials aren't set
still stops the boot — but you can now set them on the running instance
*before* pushing the workflow, so the deploy that introduces it just works.
That is why `bun run secret` runs before the loader rather than after it.

**Values are AES-256-GCM encrypted with the same scheme as OAuth tokens**, so
`sqlite3` on the `secrets` table shows ciphertext and a `/data` backup isn't a
pile of live credentials. Losing the key costs the stored values, not access:
the store warns and falls through to the environment rather than failing the
boot.

| Where you write | When it takes effect |
| --- | --- |
| `PUT /api/secrets/:key` | immediately — the write lands in the running process |
| `bun run secret -- set` | within `SECRET_REFRESH_MS` (default 10s) |
| The environment | next process start |

The write API sits on `/api` behind the dashboard's basic auth, and the
dashboard itself stays read-only — there is no form to edit a credential in a
browser. `GET /api/secrets` lists names and timestamps; no route ever returns
a value.

**Writes are validated against the schema the workflow declared**, so
`secret set BREVO_API_KEY=oops` is rejected at the point you make the mistake
rather than at 3am. A key nothing declares is accepted with a warning.

### Credentials — several values that only work together

A secret is one value under one name. A credential is a platform: the fields it
wants, kept as one thing, with a button that proves they work.

```ts
import { defineCredential } from "../src/core/define.ts";

const smtp = defineCredential("smtp", "main");

// inside run() — every read resolves the current stored value
await ctx.http.post(url, { headers: { host: smtp.host } });
```

The fields are ordinary rows in the same encrypted store, under derived names
(`SMTP_MAIN_HOST`, `SMTP_MAIN_PASS`, …), so redaction, rotation and the
cross-process refresh all behave exactly as they do for a plain secret. Values
are always strings, because that is what an environment variable is —
`Number(smtp.port)` is your job.

Known platforms live in `src/core/providers.ts`: SMTP, Notion, Telegram, Slack,
Discord, Brevo. Each declares its fields and one cheap read-only call that
answers *are these credentials live*. Adding one is a few lines there. It is
code rather than a form on the dashboard on purpose — a request the server runs,
configured from a browser and stored in the database, is the shape this project
left n8n to avoid.

#### Connecting one

The Credentials tab groups credentials and loose secrets into folders, shows
what is connected, and tests on demand. Set `DASHBOARD_WRITE=1` to get the
buttons; without it the tab renders the same page read-only and every write
route answers 403.

That flag is worth turning on if you write workflows with an AI coding agent.
The agent writes the `defineCredential` line; you paste the value into the form.
Every other route into the store — `bun run secret`, `PUT /api/secrets/:key` —
means whoever is driving handles the raw value on the way past, and when that is
an agent, the credential ends up in a transcript. It is hygiene rather than a
security boundary: anything that can read `.env` can decrypt the store anyway.

#### A credential that isn't connected yet doesn't stop the boot

This is the one place the boot-time-validation rule bends, and it bends because
it has to. A missing `defineSecrets` key still kills the process on deploy. A
missing *credential* cannot: the dashboard is where you would go to connect it,
and a server that refused to start never serves that page.

So the server comes up, logs the warning, marks the workflow **Blocked** on the
dashboard, and refuses to start a run of it:

```
warn  credential notion:mantra is not connected — the-mantra/runway-alert.ts
      cannot run until it is (Credentials tab)
```

Nothing runs half-configured; you just get a server you can fix it from. A typo
in the *platform* name is still a boot failure, because no amount of dashboard
work will fix `defineCredential("notionn", …)`.

#### Feeding the built-in clients

`ctx.email` reads `SMTP_HOST` for itself, not `SMTP_MAIN_HOST`. Tick **use this
for the built-in client** and the credential fills those bare names at boot —
so connecting SMTP on the dashboard reaches `ctx.email` without any workflow
naming a credential. One credential per platform can claim it, and it wins over
the same name set in `.env`, which is what makes rotating a password a form
submission rather than a redeploy.

#### Over the API

```bash
curl localhost:3000/api/providers                       # fields each platform wants
curl localhost:3000/api/credentials                     # what is stored, never a value
curl -XPUT localhost:3000/api/credentials/smtp/main \
     -d '{"values":{"host":"smtp.example.com","user":"me","pass":"…"},"primary":true}'
curl -XPOST localhost:3000/api/credentials/smtp/main/test
```

`PUT` runs the test and returns its result. No route returns a stored value —
`fields` says which ones are set, and that is all it says.

### OAuth2 with refresh tokens

Some providers won't take a static key at all: Notion, HubSpot, Salesforce,
Xero, Google-as-a-person all issue an access token that dies in an hour and
expect you to refresh it. `defineOAuth` owns that lifecycle.

```ts
const notion = defineOAuth("notion", {
  tokenUrl: "https://api.notion.com/v1/oauth/token",
  auth: "basic",          // "body" (the default) puts the client id/secret in the form
});

// inside run() — refreshes first if this token is close to expiring
await ctx.http.get("https://api.notion.com/v1/users", {
  headers: { authorization: `Bearer ${await notion.accessToken()}` },
});
```

The provider's details live in the file; its credentials live in the
environment, named after the credential:

```bash
OAUTH_NOTION_CLIENT_ID=…
OAUTH_NOTION_CLIENT_SECRET=…
OAUTH_NOTION_REFRESH_TOKEN=…      # obtained once, by hand — see below
OAUTH_ENCRYPTION_KEY=…            # openssl rand -base64 32
```

All four are validated at boot like any other secret, so a missing one stops
the deploy. Two workflows may declare the same credential — they share one
stored token — but declaring one name against two different token URLs throws.

| Method | Notes |
|---|---|
| `accessToken()` | A usable token, refreshing first if it's within a minute of expiry (or half its life, whichever is sooner) |
| `refresh()` | Forces one, for the provider that 401s a token it said was good. Retry the call once; don't loop |
| `status()` | The stored expiry and last-refresh dates, and **no token** — so a workflow can report how long is left without holding the credential |

#### Long-lived tokens that refresh themselves

Meta's Threads and Instagram tokens are the other shape: no client secret, no
separate refresh token, and a life measured in weeks. You trade the token you
hold for a later-expiring copy of itself, and *that copy* is what you send next
time. `flow: "self"` speaks it:

```ts
const threads = defineOAuth("threads-huzaifah", {
  tokenUrl: "https://graph.threads.net/refresh_access_token",
  flow: "self",
  grantType: "th_refresh_token",   // "ig_refresh_token" for Instagram
  defaultTtlSeconds: 60 * 24 * 60 * 60,
});
```

Only `OAUTH_<NAME>_REFRESH_TOKEN` is read — it holds the long-lived token
itself — and no client id or secret is asked for, because the provider has no
concept of them. Storage, encryption, the refresh lock and the seed rule are
identical to the standard flow.

**These need a scheduled `refresh()`, and it is not optional.** A token good
for 60 days is never close enough to expiry for `accessToken()` to renew it on
the way past, so nothing keeps it alive by being used — and Meta kills a token
that goes its whole life without a refresh, permanently, with no recovery but a
manual re-auth. A weekly cron calling `refresh()` is the whole safety margin;
`status()` is how that workflow reports what is left of it. Threads also
refuses to refresh a token younger than 24 hours, so such a workflow should
check `status().refreshedAt` before asking. See
`workflows/the-mantra/threads-token-auto-refresh.ts`.

**There is no "Connect account" button, and there isn't meant to be one.** The
authorization-code flow needs a browser, a redirect URL, and a place to park
half-finished consent — all of it to be done once per credential, ever. You run
that flow yourself, out of band, and paste the refresh token into the
environment. Everything after that point is what this owns:

- refreshing before expiry, on the way into every call;
- keeping the **rotated** refresh token, since most providers kill the old one
  the moment it is used;
- one refresh per credential at a time. Twenty concurrent runs finding an
  expired token produce one refresh and share its result, because two refreshes
  would mean the second stores a token the provider has already invalidated.

**These rows are encrypted; the rest of `ctx.state` is not.** A cursor in the
clear is fine and keeps `sqlite3` useful for debugging. A dozen services' live
refresh tokens in a backup is not. Values under `@oauth:` are AES-256-GCM with
a key from `OAUTH_ENCRYPTION_KEY`; everything else in state is stored as given.
Losing that key costs the stored tokens, not access — the next call falls back
to the refresh token in the environment, with a warning.

**When a refresh token finally dies** — revoked, or spent by something else —
the provider says `invalid_grant` and the run fails naming the variable to
replace. Paste a new one into `OAUTH_<NAME>_REFRESH_TOKEN`: the stored chain is
recognised as stale (it was grown from a different seed) and abandoned on the
next call. The corollary is that the environment stays the source of truth —
reverting that variable to an older value discards the live chain too.

## Security

- **Dashboard**: set `DASHBOARD_USER` / `DASHBOARD_PASS`. Without them it's
  public, and the log says so on every boot.
- **Webhooks**: set `WEBHOOK_SECRET`. Required on every `/hooks/*` call as an
  `X-Automator-Secret` header, a Bearer token, or `?secret=`. Compared in
  constant time. Per-workflow overrides via `webhook(path, { secret })`.
- Webhook routes are **not** behind basic auth — callers use the secret. That
  separation is deliberate.
- **A provider that signs instead of echoing a token** gets `verify` — see
  [Webhooks that sign](#webhooks-that-sign) below.
- `/healthz` is open for container health checks and carries no useful data.
- **OAuth refresh tokens** are encrypted at rest with `OAUTH_ENCRYPTION_KEY`
  (32 bytes, base64 or hex). Everything else in `ctx.state` is not — see
  [OAuth2 with refresh tokens](#oauth2-with-refresh-tokens).

### Webhooks that sign

Most providers don't send your secret back. They keep it, HMAC the request
body with it, and send only the digest in a header — so the shared-secret
check can never match, and the call is a 401 no matter what you paste where.
`verify` authenticates those callers from the request itself:

```ts
trigger: webhook("pblsh/agreement-signed", {
  method: "POST",
  schema: payload,
  verify: tallySignature(secrets.TALLY_SIGNING_SECRET),
})
```

Anything else, via the four things providers differ on — which header, which
hash, base64 or hex, and whether the value carries a prefix:

```ts
verify: hmacSignature({
  header: "x-hub-signature-256",        // GitHub
  secret: secrets.GITHUB_WEBHOOK_SECRET,
  encoding: "hex",
  prefix: "sha256=",
})
```

Notion is the same shape with one wrinkle worth knowing about, so it has its
own helper:

```ts
verify: notionSignature(() => secrets.NOTION_WEBHOOK_TOKEN),
```

The key is a token Notion mints, POSTs once to the endpoint you are subscribing,
and never shows again. The route therefore has to be live before the key can
exist, which is why `notionSignature` lets the unsigned `{"verification_token":
"…"}` handshake through and fails everything else closed — including every real
event that arrives before the token has been stored. Declare the token
`.optional()` so a first deploy can boot without it, and pass a getter so
storing it later takes effect on the next delivery rather than the next restart.
See `workflows/the-mantra/notion-contents-update-notification.ts` for the whole
setup, including how the token reaches you without being written to the run
page.

Telegram is the odd one out: it signs nothing. It echoes back the
`secret_token` you gave `setWebhook`, in a header of its own — which is still
something the shared-secret check cannot read, because a bot cannot be told to
send `X-Automator-Secret`:

```ts
verify: telegramSecretToken(() => secrets.TELEGRAM_WEBHOOK_SECRET),
```

That value is yours, so unlike Notion's it can be stored before the route
exists and should be declared required. See
`workflows/the-mantra/notion-contents-telegram-commands.ts`, which also
registers the webhook — note that a bot has exactly one, so registering it
takes the bot's updates away from wherever they were going before.

Or a function, for a scheme that isn't an HMAC of the body at all:

```ts
verify: ({ body, headers }) => headers.get("x-tenant") === "acme" && body.length < 65_536,
```

**The body is the undecoded text.** An HMAC recomputed over a parsed and
re-serialised object won't match — a reordered key or a dropped space is a
different digest — so the raw string is what `verify` receives, and the
schema parse happens afterwards from that same string.

**`verify` runs before a run exists.** A forged call costs a warning in the
log and a 401; it never reaches the database or your workflow. A verifier that
throws is treated as a failed check, not a 500, and the reason is logged.

**`secret` and `verify` are alternatives.** Declaring both stops the boot,
naming the file. Which one was actually guarding the route would otherwise be
a guess, and the guess people make is "both".

### Webhooks that check the URL is really yours

Before a provider will send you anything, several of them send *one* request
asking the endpoint to prove it is the one you meant — and they want their own
value back at the top level, with nothing wrapped around it. Neither response
mode can do that: `respond: "async"` answers `{"accepted":true}` with a 202 and
`"sync"` answers `{"runId":…,"status":…,"result":…}`. `handshake` answers it
directly, and no run happens:

```ts
trigger: webhook("studentqr/whatsapp", {
  method: "POST",
  schema: inbound,
  handshake: metaVerification(() => secrets.WHATSAPP_VERIFY_TOKEN),
  verify: hmacSignature({
    header: "x-hub-signature-256",
    secret: () => secrets.WHATSAPP_APP_SECRET,
    encoding: "hex",
    prefix: "sha256=",
  }),
})
```

Monday.com's is the other shape — a `{"challenge":"…"}` POST wanting the same
object straight back — and has its own helper, `mondayChallenge()`.

**It composes with `secret` and `verify` rather than replacing them.** Both
still guard every real delivery. A handshake only ever claims the one request
that *is* a handshake; returning `undefined` means "this wasn't one" and the
request carries on through the normal checks.

**A handshake answers on any method on its path.** Meta verifies a callback URL
with a `GET` and then delivers events to the same URL with a `POST`, and one
workflow has one method. An exact method match always wins, so this can never
divert a real delivery — it only picks up what would otherwise have been a 404.

**It runs *before* the auth gate, so it must authenticate itself.** That is
what a handshake is: the request that arrives before the shared secret exists
on the far side. Meta's is a GET with no body, so `x-hub-signature-256` cannot
exist on it — `metaVerification` constant-time compares `hub.verify_token`
instead, and a wrong token falls through to a 404. Monday's needs no check at
all, because the only thing it can be made to do is echo back a string the
caller already had. Both helpers are strict about what counts as a handshake,
so a real event can never take this path and skip the route's checks. Write
your own the same way, or don't write one.

A string is returned as `text/plain` verbatim (Meta compares it byte for byte);
an object is returned as JSON.

## Operations

```bash
bun run list                        # every workflow and its trigger
bun run trigger -- send-signed-agreement   # run one now, exit non-zero on failure
docker compose logs -f automator
```

- Runs interrupted by a restart are marked failed at boot, not left `running`,
  and an async webhook that never finished is run again — see
  [The webhook inbox](#the-webhook-inbox).
- A cron tick that fell inside the restart window is recorded at boot as a
  `skipped` run saying how many were missed and when the latest was due. It is
  **not** run: a 09:00 daily report firing at 15:40 because that is when the
  deploy finished is a surprise for whoever receives it, and a crash-looping
  process would deliver it on every boot. Use **Run now** if you want it. Only
  the last 24 hours are considered, and only for workflows with a previous cron
  run to measure from — a fresh deployment reports nothing. Poll triggers are
  exempt: an unseen item stays unseen until a run succeeds, so a missed poll
  tick costs nothing.
- Any run with a recorded input can be replayed from its run page — see
  [Replay](#replay--the-other-button).
- Run history is pruned nightly (`RUN_RETENTION_DAYS`, default 14). A run
  older than that takes its logs, steps, HTTP calls, and settled inbox rows
  with it. `0` keeps everything forever; a value that is not a number logs an
  error and falls back to 14 rather than silently switching pruning off. Poll
  ticks are one overwritten row per workflow and never accumulate, so there is
  nothing there to age out. The same job sweeps expired `ctx.state` keys,
  whatever retention is set to — durable state is not run history and outlives
  it on purpose.
- `SIGTERM` stops the scheduler and waits up to `SHUTDOWN_TIMEOUT_MS` (20s) for
  in-flight runs before exiting. A run still queued when that starts is
  recorded as `skipped`, not silently dropped. Your container runtime gets the
  last word: Docker kills the process at its own grace period, 10s by default,
  so `docker-compose.yml` sets `stop_grace_period: 30s` to leave the 20s room
  to actually elapse. Raise one of the two and raise the other.
- At most `MAX_CONCURRENT_RUNS` runs execute at once across every workflow
  (default 10, `0` = unlimited). Runs past the cap **queue** — a webhook that
  arrives during a burst is slow, never lost. `/healthz` reports `running` and
  `queued`, which is the only way to see a queue that isn't draining.
- A workflow can be switched off from the dashboard without a deploy, and back
  on again — see [Pausing a workflow](#pausing-a-workflow-from-the-dashboard).
  `bun run list` marks the three states: `●` running, `◐` paused, `○` disabled
  in its file.
- Set `ALERT_CHANNEL` to be told when something breaks — see
  [Alerts](#alerts--being-told-when-something-breaks) just below.

### Alerts — being told when something breaks

A workflow that sends you a Telegram message is doing its job. This is the
other thing: the runner telling you when a workflow *couldn't* do its job. All
of them are problems that are otherwise invisible until you go looking at the
dashboard.

| What | When |
|---|---|
| A run failed | Every attempt was used up. A poll whose `fetch` threw counts. |
| A run was interrupted | It was still going when the process stopped. Found at the next boot — see below. |
| A run never started | It declares a credential that is not connected. |
| Boot | A workflow file would not load, a credential is unconnected, a webhook subscription failed to register. |
| A workflow change did not load | A changed file was refused, so the previous version is still running — see [Changing a workflow without a restart](#changing-a-workflow-without-a-restart). |
| A delivery was rejected | A webhook arrived with a bad secret or a failed signature — see [Rejected deliveries](#rejected-deliveries). |
| A delivery was ignored | A webhook arrived, passed every check, and the workflow's own `filter` found no work behind it — see [Deliveries with nothing behind them](#deliveries-with-nothing-behind-them). |
| A webhook went quiet | A route with `quietAfterMs` heard nothing for that long, and again when deliveries resume — see [Quiet webhooks](#quiet-webhooks). |

Set one env var:

```bash
ALERT_CHANNEL=telegram:the-mantra
```

The grammar is `<platform>` or `<platform>:<credential>[/<where>]`. The
credential is one you connected on the Credentials tab, so the token is in the
encrypted store rather than in this file:

```bash
ALERT_CHANNEL=telegram                    # whichever Telegram credential is primary
ALERT_CHANNEL=telegram:the-mantra         # that bot, the chat id it carries
ALERT_CHANNEL=telegram:the-mantra/-1001234567   # that bot, a specific chat
ALERT_CHANNEL=slack:ops/#alerts           # that bot token, that channel
ALERT_CHANNEL=slack:/#alerts              # the primary Slack token, that channel
ALERT_CHANNEL=discord:ops                 # that credential's incoming webhook
ALERT_CHANNEL=webhook:https://hooks.slack.com/services/…   # any incoming webhook
```

Naming a credential means only that credential is consulted. A named Telegram
credential with no chat id is an error rather than a quiet fall back to
`TELEGRAM_CHAT_ID`, because the failure mode of guessing is an alert arriving
in somebody else's chat.

Set `PUBLIC_URL` too and every alert links straight to the run page.

**An interrupted run is the one failure `onFailure` never sees.** A deploy or a
crash takes the process down mid-run; the run row is flipped to failed by the
next boot, but the workflow that would have explained itself was not running to
be asked. So the boot sends the message instead, one per orphaned run, on that
workflow's own channel:

```
🔁 the-mantra-cross-poster: was interrupted by a restart
The run was still going when the process stopped, so it never finished and
never ran onFailure. …
https://automator.example.com/runs/f335b905…
```

This matters most for a workflow that takes a lock — a row it flips to
`Posting` before publishing and back afterwards. A run that dies between those
two leaves the lock on, and *this* is the moment anything knows it happened.
Resume finishes the run; see [Checkpoints and resume](#checkpoints-and-resume).

**Every workflow is connected by default.** Opt one out, or send its alerts
somewhere else — which is what one server serving several brands needs:

```ts
export default defineWorkflow({
  name: "pblsh-agreement",
  alerts: { channel: "telegram:pblsh" },   // pblsh problems, pblsh chat
  …
});

export default defineWorkflow({
  name: "noisy-experiment",
  alerts: false,                            // never ping me about this one
  …
});
```

A typo in `alerts.channel` stops the boot — it is code. A typo in
`ALERT_CHANNEL` is a warning and no alerts — it is an operator's environment,
and an alerting mistake must not be the thing that stops the runner running.

**Repeats are throttled.** The same problem is reported once, then goes quiet
for `ALERT_COOLDOWN_MS` (default 30 minutes) and the next one that gets through
carries the count of what it stands for:

```
🚨 threads-poster: failed
Notion API returned 502
(11 more since the last alert about this)
https://automator.example.com/runs/0f9c…
```

A cron that runs every five minutes and fails every time is one message and a
number, not twelve an hour. The counters live in [`ctx.state`](#durable-state)
under a hashed `@alert:` key, so a crash-looping process doesn't re-send the
same boot failure on every restart. Set `ALERT_COOLDOWN_MS=0` to send
everything.

Nothing here can break a run: a broken alert channel is a warning in the log
and nothing else. `ALERT_WEBHOOK_URL` still works and means
`webhook:<that url>`.

### The webhook inbox

A deploy restarts the process, and an async webhook used to live only in the
closure a `queueMicrotask` was holding. A restart between the `202` and the run
therefore dropped work the caller had already been told was accepted — silently,
with nothing on the dashboard to say it happened.

So the payload is written to an `inbox` table *before* the 202 goes back, and
settled once the run it started reaches a decision. At boot, anything still
pending is run with its recorded input. Nothing to configure; `/healthz`
reports `inbox`, which is the number accepted and not yet finished — steady
state is `0`.

What it does and does not cover:

- **A run that was interrupted is run again from the top.** Recovery is a
  replay, not a [resume](#checkpoints-and-resume): a resume carries a
  checkpoint key and no `ctx.input`, so a workflow that reads its payload would
  get an empty object. That makes recovery **at-least-once** — the same
  guarantee polling gives — so a run killed half way through repeats the steps
  it had already done.
- **A repeat of the same delivery inside `INBOX_DEDUP_MS` (5 min) is treated
  as a retry** and answered `202 {"duplicate": true}` without running.
  Byte-identical payloads further apart are two real events, not one.
- **A provider that changes the body on a retry needs `dedupe`.** Notion stamps
  `attempt_number` into every retry, so attempt 3 of an event hashes
  differently from attempt 1 and used to run again. Name the event id instead,
  and give it a window as long as the provider keeps retrying:

  ```ts
  trigger: webhook("notion", {
    verify: notionSignature(() => secrets.NOTION_WEBHOOK_TOKEN),
    dedupe: {
      key: (e) => ("id" in e ? e.id : undefined),
      windowMs: 25 * 60 * 60 * 1000, // Notion retries for about a day
    },
  }),
  ```

  A delivery `key` cannot name — a handshake, a payload with no id, a `key`
  that throws — falls back to the body hash, so a missing id is never why a
  delivery is dropped. The long window is safe only because it is keyed on an
  id; the body hash keeps `INBOX_DEDUP_MS`. Async only: `dedupe` on a
  `respond: "sync"` hook stops the boot.
- **A run dropped by `onOverlap: "skip"` is finished, not resurrected.** Only a
  skip *the shutdown caused* stays pending.
- **`respond: "sync"` is deliberately not recorded.** That caller is still
  holding the connection: it sees the failure and decides for itself, and a
  delivery replayed after a restart would produce a result nobody is waiting
  for.
- **A payload larger than `CHECKPOINT_MAX_BYTES` runs but is not recorded**, and
  says so in the log. A truncated payload fed back into a workflow is worse
  than an honest gap — the same refusal [Replay](#replay--the-other-button)
  makes.
- **It cannot catch what arrives while the process is down.** Nothing in-process
  can; that window belongs to the provider's own retries. This closes the
  window where *we* said yes and then lost it.

Deliveries that can never run — the workflow no longer takes webhooks, or the
delivery is older than `INBOX_MAX_AGE_MS` (24h) — are recorded as `abandoned`
with a log line, rather than deleted or retried forever. Settled rows age out
with `RUN_RETENTION_DAYS`; pending ones are never pruned at any age.

### Backups

Workflows, tables and views are in git. The rows, the stored credentials and
everything in `ctx.state` are in one SQLite file, and `/data` is the only copy
unless you make another. `workflows/ops/database-backup.ts` makes one every
night: it copies the database, encrypts it, uploads it to a private bucket,
downloads it again and opens it. A green run means a backup that restores. The
newest 30 are kept.

To switch it on, connect an **S3 / Cloudflare R2** credential named `backups`:

- a bucket of its own with public access **off**, and a token limited to it;
- **Public bucket URL** left empty — the run refuses a bucket that has one;
- "use this for the built-in client" left **unticked**. That marks the bucket
  `ctx.s3` hosts media in, which has to be a public one.

**Keep `SECRETS_ENCRYPTION_KEY` somewhere that is not the server.** The backup
is encrypted with it and does not contain it. Without it, no backup opens.

Left out on purpose: chat messages, which are promised to expire; waiting
webhook deliveries, which a restore would run a second time; and the logs,
steps and HTTP calls of past runs.

#### Restoring one

Download the newest file from the bucket into the project folder, and make sure
`.env` holds the `SECRETS_ENCRYPTION_KEY` it was made with. Then:

```bash
chmod 644 <file>.db.enc            # the container does not run as you
docker compose stop automator
docker compose run --rm -v "$PWD:/in:ro" automator \
  bun src/cli/backup.ts restore /in/<file>.db.enc /data/restored.db
docker compose run --rm automator sh -c '
  test -f /data/restored.db && mkdir -p /data/before-restore &&
  { mv /data/automator.db* /data/before-restore/ 2>/dev/null; true; } &&
  mv /data/restored.db /data/automator.db'
docker compose up -d automator
```

The first `run` prints how many rows each table came back with, and refuses a
wrong key, a damaged file or a path that already exists. The second does nothing
unless the first worked, and moves the old database aside instead of deleting
it, `-wal` and `-shm` with it: left beside a different database, those would
corrupt it.

**A restored runner has forgotten everything since that night.** A poll may
handle again an item it had already finished, and anything reminded or posted
since may go out twice. Pause the workflows that write to people first if that
matters.

`bun run backup -- check <file>` opens a backup without writing anything.

### Changing a workflow without a restart

The runner watches `workflows/` and swaps in a changed file on its own. No
restart, no downtime, nothing in flight lost. Set `WORKFLOW_RELOAD=0` to switch
it off.

What makes it safe is that **a run holds the workflow object it started with**.
A run that is half way through when you save finishes on the code it started
with; the next trigger gets the new code. There is no such thing as a run that
is half old and half new.

```
info  Reloaded 3 workflow(s) without a restart — changed: studentqr-welcome-message
```

Adding a file, deleting one, and changing a webhook path or a cron expression
all work — routes are resolved per request and the scheduler is rebuilt on
every swap, so a new `/hooks/...` answers immediately and a removed one stops.

**A file that does not load changes nothing.** The whole set is validated
before anything is swapped, so a typo leaves the previous set running and says
so in the log and on your alert channel — a pushed file has nobody watching the
log, and one bad file holds back every change after it. Fix it and the next
save goes through. This is a real difference
from boot, where a broken workflow stops the process: there is a good version
already running here, and keeping it beats taking the runner down.

**A changed or deleted `_`-prefixed shared file switches reloading off until a
restart.** A relative import inside a workflow resolves without the
cache-busting the reloader adds, so a changed `_helper.ts` would stay the copy
already in memory — new workflow code running against a stale helper. That
mixed state is worse than not reloading, and invisible, so a shared change
refuses the swap outright and says what to do. A *new* shared file is not a
change: nothing in memory can be stale about a file the process has never
had, so a push that brings a new folder with its own helper reloads like any
other.

```
warn  _studentqr.ts is shared code, not a workflow — it cannot be swapped in on
      its own, so reloading is off until the next restart
```

**That one goes to your alert channel too.** It is the only refusal that a
better file does not fix: it stays off until somebody restarts, and until they
do, every later workflow change silently does not apply either.

**It only reaches `workflows/`.** A change under `src/`, a new dependency, or a
new environment variable is still a restart — the runner cannot rebuild itself
while it is running.

On the Compose deployment `workflows/` is bind-mounted from the host, so a
`git pull` on the server is a live workflow update. A `git push` is not: that
triggers a redeploy, which replaces the container, and a replaced container is
a restart no matter what this does. To make a push do it, see below.

### Making a push apply itself

`scripts/pull-workflows.sh` fast-forwards the checkout on the server, which is
all a push needs to become live — the container is already watching the files.
It runs on the host, not in the container: the mount is read-only and the image
has no git.

```bash
* * * * * /path/to/checkout/scripts/pull-workflows.sh >> /var/log/pull-workflows.log 2>&1
```

**On Coolify it needs a separate clean clone**, and this is forced rather than
tidiness. Coolify rewrites tracked files in the directory it deploys from — it
injects `ARG` lines into the `Dockerfile` and rebuilds `docker-compose.yml` —
so that checkout is permanently dirty and no git operation there is safe. Clone
the repo somewhere of its own, and point `AUTOMATOR_LIVE_DIR` at the deployed
directory:

```bash
git clone git@github.com:you/automator.git /opt/automator-sync
```

```bash
* * * * * AUTOMATOR_LIVE_DIR=/data/coolify/applications/<uuid> /opt/automator-sync/scripts/pull-workflows.sh >> /var/log/pull-workflows.log 2>&1
```

git then only ever runs in the clean clone, and the deployed directory is
touched in exactly one way: `workflows/` is rsynced into it. Coolify does not
modify `workflows/`, so nothing collides — and `--delete` means a workflow
removed upstream disappears there too.

The sync runs on **every** invocation, before any decision about pulling.
Whatever is checked out is what the container is meant to be running, and every
exit — a refusal, an unreachable remote, nothing to do — has to leave that
true. Syncing only after a successful pull meant a Coolify deploy that reset
the live directory stayed reset until the next workflow change, which behind a
pending `src/` refusal could be days.

**But first it catches up to the deploy.** For the minute after you deploy a
`src/` change, the clean clone is still on the older commit — it refused to
pull that change until the deploy happened. Syncing from there would copy
the *old* `workflows/` over the new one, and `--delete` would remove any
folder the deploy had just added. So before copying anything, the script
finds the newest commit whose runtime files match the deployed directory,
fast-forwards to it, and copies from there. It does that even when GitHub is
unreachable, from the last fetched ref, because "is this commit deployed?" is
answered by the files on disk, not by the network.

**Turn Coolify's automatic deploy off if you use this**, or a push starts a
redeploy and this pull at the same time and you get the restart anyway. It is
one or the other: automatic redeploy on every push, or automatic *reload* on
every push with deploys you trigger yourself when they are actually needed.

The script refuses more often than it acts, which is the point:

| What it sees | What it does |
| --- | --- |
| Nothing new | Nothing, silently |
| Only `workflows/` (and docs) changed | Fast-forwards; the runner reloads |
| `src/`, `package.json`, `bun.lock`, `Dockerfile`, compose or tsconfig changed | **Refuses.** That code is baked into the image, so pulling it would leave the checkout claiming to be something the container is not. Deploy instead |
| Those same changes, once the deploy has happened | Fast-forwards quietly. The refusal already did its job; only this checkout was left behind |
| Only docs changed | Fast-forwards quietly, so the server's checkout is not stale |
| Uncommitted changes, a detached HEAD, or a branch that is not a fast-forward | Refuses and says which |

It blocks on *what runs* rather than on "anything outside `workflows/`" because
nearly every commit here also touches `CHANGELOG.md`, and blocking on that
would block almost every push.

**A `git fetch` that cannot reach the remote is retried three times and then
exits silently.** Reaching GitHub is somebody else's network and does not have
to work on the first try — the next run is sixty seconds away. Treating a lossy
link as a fault would fill the log with failures and teach you to stop reading
it. It never falls through to the comparison below on a failed fetch, which
would otherwise be made against a stale `origin/<branch>` and could conclude
there was nothing to do.

**When it refuses for a `src/` change, it says so on your alert channel:**

```
⚠️ A deploy is waiting — 84a5b1b changes code the running container cannot
reload:
  src/core/runner.ts

Deploy it in Coolify.
```

**It stops once you deploy.** Nothing else moves this checkout — the refusal
above is what keeps it pinned — so left alone it would go on deciding, every
minute forever, that the same deploy is still waiting, and the cooldown would
turn that into the same message every half hour arriving at somebody who had
already deployed. Coolify's checkout *is* the commit it last deployed, so
before alerting the script asks it: does the deployed directory already hold
this commit's version of the files that changed? If it does, the deploy
happened and this clone fast-forwards to catch up. Nothing runs git over there
— the hashing happens in the clean clone, against paths in the other
directory — because that checkout is permanently dirty and no git operation in
it is safe.

It judges by every changed file it can trust rather than only the blocking
ones, so a commit that changes nothing but the `Dockerfile` is still answerable
as long as it carries anything else. `workflows/` is not evidence (this script
writes it), and neither are the three files Coolify rewrites in place: the
`Dockerfile`, `docker-compose.yml`, and `README.md`. When the diff holds
nothing but those — a change to `docker-compose.yml` alone — it reads the
commit Coolify wrote into the deployed directory instead: the
`<uuid>_<service>:<commit>` tag on the image in the compose file it rewrites,
or `SOURCE_COMMIT` in the `.env` beside it (one line, never printed). If
neither is there, the answer is "cannot tell" and it alerts — a deploy wrongly
asked for costs a message, one wrongly assumed done costs the deploy.

It sends that through the container (`docker exec … --alert`) rather
than holding a Telegram token on the host — the container already has one, and
a second copy on disk is a second thing to leak. The short sha is in the
message so a further push while the first is still undeployed is heard, while
the [alert cooldown](#alerts--being-told-when-something-breaks) collapses the
per-minute repeats of one. Delivery failures do not fail the run — a Telegram
outage must not turn "a deploy is waiting" into "the pull script is broken" —
but they are logged, because an alert that silently never sends is worse than
no alert at all. The container is found by name pattern
(`AUTOMATOR_CONTAINER`, default `^automator[-_]`), since Coolify appends a
per-deployment suffix that changes every time.

### Letting Claude read the runner

`POST /mcp` is an [MCP](https://modelcontextprotocol.io) endpoint, which is how
Claude — in the terminal, in the desktop app, on your phone — asks this runner
questions and gets answers back. "What broke overnight?", "why is the
cross-poster failing?", "show me what that webhook actually sent."

**Tokens are made on the MCP tab**, one per place you connect from — a
`laptop`, a `phone`, whatever. Each is read-only or full, each is deleted on
its own, and the token is shown exactly once when it is created — refreshing
that page shows it no more, and does not make another. Click a token's name
for its own page: the endpoint, the tables it reaches, the tools its client
sees, when it was last used and by what — and a form that changes its name,
its access or its tables in place, without a new token to paste:

```bash
claude mcp add --transport http automator-laptop https://<PUBLIC_URL>/mcp/<token id> --header "Authorization: Bearer <token>"
```

**Every token has its own URL, `/mcp/<token id>`**, and that's the one to give
a client. The server serves whatever the token is for there: what its grants
bring, or its agent's tools. Because each token's URL is different,
claude.ai can hold a separate connector for each one; it refuses two
connectors with the same URL. To add one in claude.ai, choose **Add custom
connector**, enter that URL, and add a request header `Authorization` with the
value `Bearer <token>`.

The id isn't a secret. It's the same id as the token's page on the dashboard,
so the URL is safe in a log or a screenshot. The token itself travels only in
the header, and it must be the token the URL names: a token sent to another
token's URL is refused. The shared paths `/mcp`, `/mcp/tables` and an
agent's `/mcp/<agent>` (`/mcp/assistant`) keep working for clients set up
before per-token URLs existed, and `MCP_TOKEN`, which has no id, uses the
first two. An agent's token is refused at `/mcp` and `/mcp/tables`, and
`MCP_TOKEN` at an agent's path: the way back in is the runner's, not an
agent's.

Only the digest is stored, so a copy of the database is not a set of working
keys and a lost token is replaced rather than recovered. Minting one needs
`DASHBOARD_WRITE=1` *and* a dashboard that actually authenticates — a form that
hands out credentials for an endpoint which can run production workflows is not
something to leave open on an unauthenticated port.

`MCP_TOKEN` in the environment still works, always at full scope. It is the
bootstrap and the way back in when every stored token has been deleted. With
neither, the endpoint answers 503 and says so at boot — stricter than the
dashboard, which only warns when `DASHBOARD_USER`/`DASHBOARD_PASS` are missing,
because this endpoint can start a run.

#### Read-only and full

A `read` token is refused the write tools **and never shown them**, which is
both safer and cheaper — a tool list is re-sent on every turn whether or not
anything calls it, so a read token's list is about a third smaller. Give the
phone a read token and the laptop a full one, and no amount of coaxing will get
the phone to replay a cross-post.

#### Knowing whether it is connected

There is nothing to be connected. MCP over HTTP is a request and a reply —
nothing stays open — so a green dot would be a lie about a socket that does not
exist. What the tab shows instead is the true statement underneath the
question: **which client used this token, how recently, and how many times.**
Claude Code sends its name on the handshake, so a working laptop token reads
`3m ago · claude-code 2.0.1`.

A token that says **never used** has never worked. That is the useful case: you
pasted it somewhere, and whatever you pasted it into is not reaching the
server, or is not sending the header. `/healthz` carries the same fact
unauthenticated, as `mcp.tokens` and `mcp.lastUsed`, and on Claude's side
`claude mcp list` reports reachability.

**Seventeen tools.** Eleven read — every token gets these — and six that act,
which a read token never sees.

| | |
|---|---|
| `overview` | the whole state in one call — start here |
| `workflows` | trigger, state, 7-day success rate, last outcome |
| `runs` | one line per run; `contains` searches errors and log lines |
| `run` | one run whole: steps, HTTP calls with bodies, logs |
| `failures` | what is failing and how often, grouped by cause |
| `rejections` | deliveries turned away at the door, and ones a filter declined |
| `hotspots` | slowest steps, slowest endpoints, wasted retries |
| `trend` | runs per day, and which workflows went quiet |
| `config` | secrets, variables and credentials — set? connected? last test? |
| `test_credential` | run a credential's connection test, report what came back |
| `inbox` | deliveries accepted but never finished |
| `trigger` | runs a workflow now, for real |
| `replay` | re-runs a past run on its input — every step happens again |
| `resume` | re-runs against the same checkpoints, skipping what worked |
| `set_paused` | stops or restarts a workflow's triggers |
| `set_variable` | sets configuration; refuses anything secret-shaped |
| `clear_rejections` | zeroes the counters once a cause is fixed |

**Three slash commands**, which MCP calls prompts. `/automator:triage` walks the
morning check, `/automator:diagnose <workflow>` works one failure end to end,
and `/automator:improve` reads the hotspots and the trend and ranks what is
worth fixing. Unlike a tool, a prompt costs nothing until it is run — which is
why a routine you repeat belongs in one rather than becoming an eighteenth
tool.

#### What a token can use: grants

A token gets exactly the tools of what you give it, called its **grants**:

| Grant | Tools | Limits |
|---|---|---|
| **Operations** (`ops`) | `overview`, `runs`, `failures`… and, with full access, `trigger`, `replay`… | none |
| **Data tables** (`tables`) | `tables`, `rows`, `totals`, and with full access `add_row`… | all tables, or the ones you tick |
| **Telegram** (`telegram_user`) | `telegram_chats`, `telegram_history`, `telegram_search`, `telegram_download`, and with full access `telegram_send` (to the same chats) | `folders` by name and/or `chats` by id; at least one |

One token can hold several, for example operations plus your Telegram, but
each one adds tools to every turn of the chat. A token for one job should
have one grant.

A grant for a platform names one of its credentials from the Credentials tab.
It has read or full access, and that platform's own limits.

For example: *my Telegram account, read, only the chats in the folder "Work"*.
That token sees `telegram_chats`, `telegram_history`, `telegram_search` and
`telegram_download` (a photo as an image, a PDF or text file as its text, held
in memory and never saved), and
nothing else. The server checks the limits on every call. A chat outside them
is refused by name, even if the client asks for it by id.

With **full** access the token also gets `telegram_send`: a plain-text message
as you, to a chat the same limits allow. It is for a client like Claude to send
a message you approved in the conversation. The same text to the same chat
within ten minutes is refused, so a retried call does not send twice.

On the MCP tab, choose **Create token**, tick what it can use, and fill in
the limits. A token's own page changes them later, and the token keeps
working. Over the API it looks like this:

```bash
curl -u user:pass -X POST https://<PUBLIC_URL>/api/mcp-tokens -H 'content-type: application/json' -d '{
  "name": "work-laptop", "audience": "connections", "scope": "read",
  "grants": [{ "connector": "ops" },
             { "connector": "telegram_user", "credential": "me", "limits": { "folders": ["Work"] } }]
}'
```

`"audience": "ops"` and `"audience": "tables"` still work as shorthand for a
token with just that one grant. Tokens made before grants existed keep
working as the grant they always were in effect. A token for an
[agent](#agents--a-projects-own-ai-agent) is
`{ "audience": "agent", "agent": "assistant" }` — and `"audience":
"assistant"`, from before agents, still means that agent.

**A folder is a live limit.** The grant stores the folder's name, not the chats
in it. When you move a chat into or out of the folder on your phone, what the
token can read changes within a minute. A folder built from rules ("all groups")
reaches whatever those rules match.

**Nothing read through a connection is stored.** It isn't in a run, a table or
a log line. Each connection's tools come from a file in `src/connectors/` (see
AGENTS.md, "Adding a connector").

#### Why it is shaped like this

The n8n MCP this replaces was unusable, and not for a subtle reason: asking it
anything cost thousands of tokens. Four causes, each answered here.

**It returned workflow graphs.** Node positions, `typeVersion`s, connection
maps — mostly canvas layout, none of it actionable. Nothing here returns a
workflow's definition at all. A workflow is a TypeScript file; an agent that
needs to read one reads the repository, where it is already better written than
any JSON summary of it.

**It returned whole executions.** Every node's input and output, in full, to
tell you about a 401. Here the list is one line per run and the detail is a
second, deliberate call — and even that has a byte ceiling (`MCP_MAX_BYTES`,
raisable per call) with a marker saying what was cut.

**Its tool list was enormous.** Forty tools with paragraph descriptions is a
fixed cost paid on *every* turn, before anything is called. Ten one-line
descriptions is about a tenth of that.

**It made the model do the counting.** "What's failing?" meant pulling two
hundred executions into the conversation and tallying them there. `failures`
groups by workflow and error signature in the server and returns eight lines.

The visible result is that results are compact text tables rather than JSON —
JSON repeats every key on every row, which on a twenty-row list is most of the
payload — with relative ages (`14m`, `2d`) instead of timestamps and run ids
abbreviated to eight characters, which every tool resolves back by prefix. A
typical "what is wrong" answer is under 300 tokens.

#### What it will and will not tell you

Captured payloads are returned **whole**: step inputs and outputs, and every
outbound HTTP request and response body. That is the setting that makes a
failure diagnosable without opening the dashboard, and it is the same data the
run page shows. It is redacted of secrets on the way into the database, so no
credential reaches an agent — but it is *not* redacted of customer data. A
StudentQR run carries the phone number it messaged. Bear that in mind about
what ends up in a conversation.

`trigger` and `replay` are the sharp ones. A replay re-runs every step against
a fresh checkpoint key, so a cross-poster run replayed is a second post to
Instagram, Facebook and Threads. Their descriptions say so, and Claude is asked
to confirm with you before calling them — but the tools are there, because
"re-run that failed delivery" is the thing you actually want at 9am. `resume`
is the safer neighbour: same checkpoints, so the steps that already worked are
reused rather than repeated. A read-only token cannot reach either.

Three things are deliberately absent. **Workflow source**, because a workflow
is a file and an agent that needs one reads the repository. **`ctx.state`**,
because it is durable and never displayed, and a tool would be displaying it.
And **`set_secret`** — a secret an agent types is a secret in a transcript,
which is the same reasoning that put the Credentials form in the browser in the
first place. `set_variable` exists because configuration is not a credential,
and `src/core/variables.ts` refuses anything that looks like one.


## Deploying

Any Docker host. The `Dockerfile` runs as a non-root user, reaps zombies
through tini so `SIGTERM` reaches the process, and health-checks itself on
`/healthz`. Whatever you deploy to, **persist `/data`** — that one SQLite file
is the whole of your run history, durable state, and OAuth refresh tokens. It is
also the only copy until you switch on [Backups](#backups).

### Docker Compose

`docker-compose.yml` is the whole deployment — see [Quick start](#quick-start).
`workflows/` is bind-mounted read-only from the host, so the running container
reads them from the checkout rather than from the image. Together with
[reloading](#changing-a-workflow-without-a-restart) that makes a `git pull` on
the server enough to apply a workflow change, with no build and no restart at
all.

The port is published by `compose.local.yml`, which is only ever loaded when
named. It is deliberately *not* called `docker-compose.override.yml`: Compose
auto-loads that name for a bare `docker compose up`, which is exactly how
Coolify starts the stack, and the server must not publish 3000.

```bash
bun run up                         # localhost:3000
HOST_PORT=3100 bun run up
bun run down
```

It also sets `NODE_ENV=development`, so a local container has its schedules off
like `bun run dev` does. `SCHEDULE=on bun run up` when the timers are what you
are testing.

### Coolify

Point a new resource at this repo:

| Field | Value |
| --- | --- |
| Build pack | **Docker Compose** |
| Compose file location | `/docker-compose.yml` |
| Base directory | `/` |

Not Railpack or Nixpacks. Both autodetect Bun and will boot something, but
they ignore what the Dockerfile sets up — the non-root user, tini, and
`DATABASE_PATH=/data/automator.db`.

**Why Compose over the Dockerfile build pack.** Both work, and — measured, not
assumed — **neither is meaningfully faster for a `git push` deploy**. Docker's
layer cache means a workflow-only change invalidates just the final `COPY
workflows` layer: 0.78s against a warm cache, versus 5.5s for a full cold
build. Coolify runs `docker compose up -d --build` either way, so Compose does
not skip the build.

What Compose actually buys is the deployment *config* — volume, health check,
log rotation, port exposure — living in the repo under review, instead of in
form fields in the Coolify UI. Plus one escape hatch: because `workflows/` is
bind-mounted, `git pull && docker compose restart` on the server applies a
workflow change in ~0.2s with no build at all. Useful in a hurry; not what a
normal push does.

If you are already on the Dockerfile build pack and it works, this is not worth
switching for — the two build packs use different volumes, and migrating costs
more than the difference is worth.

The compose file is written for this: no `container_name` and no fixed image
tag, both of which Coolify assigns per deployment and which collide if pinned;
`env_file` is marked optional, because the repo has no committed `.env` and
Coolify injects the environment itself; and the service uses `expose` rather
than `ports`, so the dashboard is reachable through Coolify's proxy and not
also on plain HTTP at `server-ip:3000`.

Assign the domain in Coolify's UI and point its health check at `/healthz`.

The compose file health-checks every 5s with a 3s start period, and those
numbers are the length of a deploy's unreachable window rather than a
monitoring preference: the proxy does not route to the container until the
check passes, so Docker's 30s default meant half a minute of 503 on a process
that had been answering since its first second.

**Persistent storage.** The compose file declares the `automator-data` volume
itself, so there is nothing to add in the UI. Everything lives there: run
history, `ctx.state`, OAuth refresh tokens, and the secret store.

> **Switching from the Dockerfile build pack? Back up first.** The two build
> packs use different volumes, so the new deployment starts on an empty
> database — including an empty secret store. Copy the file out before you
> switch:
>
> ```bash
> docker cp $(docker ps -qf name=automator):/data/automator.db ./automator-backup.db
> ```
>
> Then deploy once on Compose, stop it, and copy the old volume across:
>
> ```bash
> docker run --rm -v OLD_VOLUME:/from -v NEW_VOLUME:/to alpine sh -c "cp -a /from/. /to/"
> ```
>
> `docker volume ls` names both. Re-entering the secrets by hand is the other
> option, and for a small deployment it is often the faster one.

**Environment.** Before the first deploy:

```
TZ=Asia/Kuala_Lumpur
DASHBOARD_USER=admin
DASHBOARD_PASS=…
WEBHOOK_SECRET=…                  # openssl rand -hex 32
PUBLIC_URL=https://automator.example.com
```

Plus `SECRETS_ENCRYPTION_KEY` if you want the [secret
store](#the-secret-store--changing-a-credential-without-a-redeploy) — with it,
every other credential can go in the store instead of here, and changing one
stops being a Coolify redeploy.

Whichever you use, every key your workflows declare with `defineSecrets` has to
resolve — a missing one stops the boot rather than failing at 3am.
`enabled: false` does not exempt a workflow from that: `defineSecrets` runs when
the file is imported, before the loader looks at `enabled`. A workflow whose
credentials you don't have yet has to come out of `workflows/` altogether, or
have its credentials put in the store first.

Don't set `PORT` or `DATABASE_PATH` — the Dockerfile already has both right.

**Changing a workflow** is a push and a redeploy. The redeploy is fast because
of Docker's layer cache, not because of the build pack: only the final `COPY
workflows` layer re-runs, measured at 0.78s. Add Coolify's own overhead — clone,
image swap, health check — and expect a handful of seconds end to end, with the
app down for about two of them.

## The public demo

A second deployment of the same image that anyone may open — the way to show
somebody what this is without handing them your runner. Its workflows, tables
and views live in `demo/` (see [demo/README.md](demo/README.md)): 17
workflows on keyless public APIs — the ISS, earthquakes, real rocket launches,
space weather, weather in 35 cities, rising GitHub repos, a pretend launch pad
with Go / Scrub approval links, a deep-space uplink that fails on purpose —
seven views, and a `mission-control` agent. A seed (`DEMO_SEED`) fills the
Variables, Credentials and MCP tabs on every boot.

`DEMO=1` is what makes a deployment safe to open:

- **No password.** The dashboard is public; `DASHBOARD_USER`/`DASHBOARD_PASS`
  are ignored.
- **Writes are an allowlist**: Run now, Resume, Replay and webhooks. Everything
  else that is not a read — credentials, secrets, variables, pausing, table
  rows, share links, MCP tokens — answers 403, and the dashboard hides those
  buttons. An allowlist, so a route added later is refused until somebody
  decides otherwise.
- **Slack, Telegram and Discord are a sandbox**: the HTTP client answers them
  with the real reply shape and sends nothing, so the seeded (fake)
  credentials work and the run pages look real.
- **MCP answers only the published tokens** from the seed (a read-only one and
  the demo agent's), 60 calls a minute per address; every other id is 404.
- **Rate limits per address**: 8 runs and 20 webhook calls a minute, 90 runs a
  minute across everyone — the APIs behind the workflows rate-limit *us*.
- **A browser following a webhook lands on the dashboard**: on the run it
  started, or on the workflow page that explains why it was ignored or
  refused. Only in the demo — on a real runner the person clicking an approval
  link usually has no dashboard password.
- `DEMO=1` with `DASHBOARD_WRITE=1` refuses to boot.

A banner on every page says it is live and what a visitor can do;
`DEMO_START` (a path) is its "Start here" link and `DEMO_CTA_URL` /
`DEMO_CTA_LABEL` its button. Deploy it with `docker-compose.demo.yml`, which
has its own volume and no `env_file`, so nothing from the real runner's
environment can reach it.

## Trade-offs

Worth knowing before you commit:

- **Workflows live in the repo**, and a `src/` change means a restart — two
  overlapping processes would double-fire every cron and both write the same
  database, so a zero-downtime rolling deploy is not available here. The
  redeploy itself is cheap — Docker's layer cache reduces it to one small
  `COPY` layer — so the cost is a couple of seconds of downtime, not a long
  build. In exchange there is no code sandbox to secure. Two things are exempt
  and no longer pay any of this: credentials, through the
  [secret store](#the-secret-store--changing-a-credential-without-a-redeploy),
  and workflow files themselves, through
  [reloading without a restart](#changing-a-workflow-without-a-restart).
- **The dashboard is read-only about what a workflow *is*.** No workflow editor,
  no way to change what one does from a browser. There are two deliberate holes
  and they are different sizes. Credentials get a real form, closed again by
  `DASHBOARD_WRITE=0` — see
  [Credentials](#credentials--several-values-that-only-work-together). And any
  workflow can be **paused**, which changes nothing about what it does and only
  ever subtracts: the switch cannot start something the file turned off. See
  [Pausing a workflow](#pausing-a-workflow-from-the-dashboard).
- **Single process, no external queue.** Fine for hundreds of runs a day.
  Concurrency is capped in-process (`MAX_CONCURRENT_RUNS`) and the queue lives
  in memory, so a restart mid-burst loses what hadn't started — those runs are
  recorded as skipped. If you need horizontal scale or work that survives a
  crash mid-workflow, you want a durable execution engine (Temporal, Inngest),
  not this.
- **Checkpoints are memoised results, not deterministic replay.** Resume skips
  steps that already succeeded; it does not rewind side effects that happened
  *inside* a step before it threw. Keep each step to one logical action and
  that distinction stays invisible.
- **Nothing is caught up after downtime.** A cron tick due while the process
  was restarting is reported at the next boot and never re-run, and a webhook
  that arrived while it was down was never received at all — that window
  belongs to the sender's own retries. What *is* covered is the window where we
  said yes: see [The webhook inbox](#the-webhook-inbox).
- **No Wait node.** Nothing suspends a run and picks it up tomorrow. Approvals
  and other human-paced waits are two workflows joined by shared state — see
  [Approval gates](#approval-gates) for the pattern and what it costs.
- **No visual editor.** That's the entire 1.9GB you're not shipping. The
  Credentials tab is the only page with a form on it, and it edits credentials —
  never what a workflow does. The pause switch is the one other control that
  writes, and all it writes is "off".

## For AI agents

[AGENTS.md](AGENTS.md) has the working instructions — layout, how to add a
workflow, the invariants that have already caused bugs, and how to verify.
[CLAUDE.md](CLAUDE.md) points there.

## License

MIT.
