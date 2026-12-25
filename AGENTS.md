# AGENTS.md

Instructions for AI agents working in this repository. Human-facing docs are in
[README.md](README.md).

## What this is

A code-first automation runner — the lightweight replacement for a self-hosted
n8n. Workflows are TypeScript files in `workflows/`, discovered and validated at
boot. Runtime is **Bun**; the HTTP layer is **Hono**; all state is one SQLite
file. There is no build step and no bundler.

## Commands

```bash
bun install
bun run dev                      # watch mode
bun run check                    # tsc --noEmit — MUST pass before you finish
bun run test                     # what "Tests" below lists, nothing more — MUST pass
bun run list                     # every workflow and its trigger
bun run trigger -- <name>        # run one workflow, non-zero exit on failure
bun run try -- <name | file.ts>  # practice run: real reads, writes held back and printed
bun run backup -- check <file>   # open a database backup (README, "Backups")
docker compose up -d --build
```

## Tests

What `bun run test` covers:

- webhook payload shapes (see **Webhook samples** below);
- every workflow, table and view loads, in the repository and in `demo/`
  (`loads.test.ts`);
- a workflow file that does not load is alerted and changes nothing
  (`reload.test.ts`);
- the database backup, restored, against a stand-in bucket that checks
  signatures (`backup.test.ts`, `s3-stub.ts`);
- who a WhatsApp send is addressed to, the posters' source readers, the demo's
  sandbox and the chat log.

No test calls a workflow's `run()`. Everything else is verified by running the
thing (see **Verifying** below).

`.github/workflows/checks.yml` runs `check` and `test` on every push to `main`.
It reports and does not gate: a push to `workflows/` is live within a minute,
before it finishes. So run both yourself first.

## Webhook samples

`test/webhook-fixtures.test.ts` feeds hand-written payloads through each
webhook's `schema` and `filter` — the two pure things between a delivery and a
run, and the two that have broken: both fixes on 2026-09-28 were a real
payload shape the schema turned away. The samples for
`workflows/<folder>/<file>.ts` live in `workflows/<folder>/__fixtures__/<file>/`,
one JSON file per shape:

```json
{
  "expect": "run",
  "note": "A form sends null for an empty name box (fixed 248d971)",
  "body": { "phone_number_id": "60120000000", "name": null }
}
```

`expect` is `run`, `ignore` (the filter declines it — add `reason` to pin the
exact reason) or `reject` (the schema refuses it). The loader and the reload
watcher only read `.ts`, so the folders are invisible to them.

Three rules:

- **Made-up values only.** Copy a real payload's *structure* — the MCP `run`
  tool with `section: "input"` shows one — and never its names, phone numbers,
  message text or ids. A fixture is committed, and git history does not forget.
  Use `60120000000`-style numbers, `Cikgu Contoh`, zeroed UUIDs.
- **A schema fix comes with the sample that broke it.** A "rejected a delivery"
  alert names the fields that failed; the fix adds that shape as a `run`
  sample, with the commit in its `note`. That is what stops the next edit to
  the schema turning it away again.
- **Every webhook needs at least one `run` sample**, and a sample folder that
  names no workflow fails — a sample nobody runs reads as coverage.

The test sets a placeholder for every key a workflow declares with
`defineSecrets` and points `DATABASE_PATH` at a temporary file before it
imports anything, so it needs no `.env`, never sees a real secret and never
touches the real database. It does not test `run()`, authentication or
anything that reaches the network; reintroducing either 09-28 bug fails exactly
the sample written for it, which is the whole promise.

## Layout

```
src/core/          define · loader · runner · scheduler · poll · db · secrets
                   secret-store · credentials · providers · crypto · redact
                   capture · state · tables · pause · logger · alerts · types
                   quiet (alerts when a webhook's sender stops calling)
                   flow (the workflow page's node graph, read from source
                   with the TypeScript compiler — the one runtime use of it)
src/cli/           secrets — the write side of the store, run before the loader
                   backup — makes, checks and restores a copy of the database;
                   its own process, and it must not import `db.ts`, or a
                   restore would open the database it is replacing
src/integrations/  index (barrel + lazy ctx clients) · http · messaging
                   ai · email · sql · sheets · scrape · oauth
src/server/        app (webhooks + REST + dashboard routes) · views (HTML)
                   flow-layout (places the flow's nodes and wires on the
                   workflow page's n8n-style canvas — geometry only)
                   view-render (panels and charts — note the name collision:
                   `src/server/views.ts` is the dashboard's HTML, while
                   `src/core/views.ts` is the Views *feature*)
                   mcp (the endpoint an AI client connects to — one
                   router for every token, whatever its grants or agent)
                   mcp-tables (the data-table tools, the `tables` grant)
                   inspect (what app.ts and mcp.ts must not decide twice)
src/connectors/    the MCP tools a platform offers a "connections" token —
                   one file per platform, registered in index.ts. See
                   "Adding a connector" below.
src/core/agents.ts a project's own AI agent (`defineAgent`): its tools,
                   served over MCP and in-process. See "Adding an agent".
tables/            data tables — one file per table, `defineTable()` as the
                   default export, grouped by subdirectory the way workflows
                   are (`tables/personal-finance/expenses.ts`). Structure only;
                   the rows live in SQLite. See "Data tables" below.
views/             read-only pages — one file per view, `defineView()` as the
                   default export, grouped by subdirectory like the other two.
                   A view only reads, so it hot-reloads like a workflow. See
                   "Views" below. (Its share links may *write*, to the tables
                   its `entry` names — the server does that, never `load()`.)
demo/              the public demo's own workflows/, tables/ and views/
                   (demo/README.md) — loaded only by a DEMO=1 deployment
                   that points WORKFLOWS_DIR/TABLES_DIR/VIEWS_DIR at them.
                   src/server/demo.ts is what DEMO=1 changes; its writes
                   are an allowlist, so a new POST route is refused there
                   until it is added on purpose.
workflows/         user workflows — the only directory most changes touch
                   subdirectories just group them: workflows/pblsh/thing.ts
                   loads the same way, and names stay global and flat.
                   A project's agent lives here too, beside its workflows
                   (workflows/personal-assistant/agent.ts and its _tools.ts),
                   and so does project code its views share
                   (_scorecard.ts, read by views/personal-assistant/)
```

`src/core/define.ts` is the **public API surface** that workflow, view and
table files import from. Nothing in `workflows/`, `views/` or `tables/`
should reach deeper than that. The one other import a project file may make
is its own project's `_` files (below). `src/` names no project: code that
knows one project's tables, people or timetable lives in that project's
folder, and `src/` gains only the generic piece it needed (`moveChat` for
`_chat-link.ts`).

## The most common task: adding a workflow

Create one file in `workflows/`. Default-export `defineWorkflow`. Nothing else
needs editing — the loader finds it, subdirectories included. A file one level
down imports `../../src/core/define.ts`; that is the only thing a folder
changes.

A file whose basename starts with `_` is skipped by the loader — the one way to
put shared code inside `workflows/`, for a folder of related workflows that
needs it. Everything else there must default-export a workflow (or an agent,
`defineAgent` — see "Adding an agent"), and not doing so is an error rather
than a quiet skip, because that is what catches a typo'd
export. Keep `_` files to what one folder owns; the moment two folders want the
same helper it is an integration.

A view in `views/<project>/` may import `workflows/<project>/_*.ts` — the
same project's `_` files, never another's, and never a workflow file itself.
That is how `views/personal-assistant/maria-scorecard.ts` reads the same
`scorecard()` as the card and the tool. A `_` file a view imports must itself
import only from `define.ts` (and its own folder's `_` files): it is loaded
into the view's request, and a view only reads.

One wart to know about: a workflow's "updated" time is a hash of *its own*
source, so editing a `_` file it imports does not move any workflow's
`updated_at` on the dashboard. The code is live after the deploy either way;
only the timestamp is misleading.

```ts
import { z } from "zod";
import { cron, defineSecrets, defineWorkflow } from "../src/core/define.ts";

const secrets = defineSecrets({
  SOME_API_KEY: z.string().min(20),
});

export default defineWorkflow({
  name: "my-workflow",                   // lowercase, digits, dashes ONLY
  description: "One line, shown on the dashboard",
  trigger: cron("0 9 * * *", { tz: "Asia/Kuala_Lumpur" }),
  retries: 2,
  timeoutMs: 120_000,

  async run(ctx) {
    const data = await ctx.step(
      "fetch data",
      () => ctx.http.get("https://api.example.com/thing", {
        headers: { authorization: `Bearer ${secrets.SOME_API_KEY}` },
      }),
      { input: { endpoint: "thing" } },   // recorded for the run page
    );

    await ctx.step("notify", () => ctx.slack.send("#ops", `Got ${data.length}`));
    return { count: data.length };        // shown on the run page
  },
});
```

Every workflow is connected to the alert channel unless it says otherwise:
`alerts: false` opts out, `alerts: { channel: "telegram:pblsh" }` routes its
problems somewhere else. See README "Alerts".

Triggers: `cron(expr, { tz })`, `webhook(path, { method, schema, filter, dedupe, quietAfterMs, respond, secret, verify })`,
`poll(expr, { fetch, id })`, `manual()`. On `ctx`: `http` `slack` `telegram` `discord` `ai` `email` `sql`
`sheets` `scrape` `whatsapp` `evolution` `telegramUser`, plus `log` `step` `run` `state` `table` `chatLog` `signal` `input` `attempt` `runId`.
Multi-page GETs go through `ctx.http.paginate(url)` rather than a hand-rolled
loop — see README "Pagination".

## Rules that will bite you

**Never spread the integrations object.** `{ ...buildIntegrations(signal) }`
invokes every lazy getter and eagerly constructs clients — a Postgres pool for a
workflow that only makes an HTTP call. Copy property *descriptors* instead; see
`buildCtx` in `src/core/runner.ts`. This has already caused one bug.

**Re-export new public helpers from `src/core/define.ts`.** Adding a function to
`src/core/secrets.ts` is not enough — workflow files import only from
`define.ts`, and a missing re-export fails at boot. This has already caused one
bug.

**Redact at every storage boundary.** Anything written to SQLite that could
contain data — run results, error messages, step names, step inputs/outputs,
recorded HTTP URLs and bodies — goes through `redact()` or `capture()` first.
The invariant is: *no raw credential ever reaches disk or stdout.* If you add a
new column that holds workflow-controlled data, redact it.

**A credential read back from storage is unknown to the redactor.**
`registerSecret` builds a per-process set, from `defineSecrets` at import and
from live values as they are obtained. An OAuth token is registered when it is
exchanged **and again every time it is decrypted out of state**, because the
process reading it may never have done an exchange. Dropping that second
registration puts a live token on the run page after every restart — this is
not hypothetical, it was caught by running it, not by reading it.

**New integration env vars go in `INTEGRATION_SECRET_ENV`**
(`src/integrations/index.ts`). Integrations read their own credentials from the
environment, so the redactor only learns about them from that list.

**A Telegram user session is live in exactly one connection, and only the
pool opens one.** `src/integrations/telegram-user.ts`. Telegram revokes a
session used on two connections at once (`AUTH_KEY_DUPLICATED`), and the
account then needs a manual re-login. Runs, polls and the Credentials tab's
test all go through `withClient`, which keeps one connection per session in the
process — the provider's `test` borrows it rather than opening its own for
exactly this reason. The login CLI is the one exception, because it creates a
session, and it disconnects before its own test runs. Across processes nothing
can enforce it, which is why `telegram-login` never prints a session: there is
nothing to copy to a laptop. Do not add a `--print`, a reveal, or a route that
returns one. The client uses `MemoryStorage` and `updates: false` — the default
storage is a plaintext `client.session` SQLite file in the working directory,
and an update loop is a listener, which would start something in a process
that is not production.

**MTProto is not fetch, so its practice gate is in `index.ts`.**
`practiceTelegramUser` lists every method: reads pass through, sends are held.
It is a full object literal of `TelegramUserClient`, so a new method fails to
compile until it is sorted into one or the other — keep it that way rather
than spreading the real client into it. Evolution needs nothing of its own: it
is plain HTTP to a host `classify` has never heard of, so its POSTs are held.

**`evolutionEvent` drops `apikey`, and the inbox depends on it.** Evolution
puts the instance token in every delivery's body when
`AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES` is on, and a credential holding the
*global* key never registers that token with the redactor. The inbox, the run
input and replays store the schema's output, not the raw body, so the
`.transform` at the end of the schema is what keeps it off disk.

**Chat messages have exactly one copy, in the chat log.** `src/core/chat-log.ts`
is deliberately not a data table: it has no tab and no route, and it forgets
every message after `CHAT_LOG_RETENTION_DAYS` — his own after the longer
`CHAT_LOG_OWN_RETENTION_DAYS` — a prune that cannot be switched off.
`record` drops what is already past its window, so `chatLogKeeps` is the one
place that decides. Everything else that would keep a second copy has to be kept from doing
it: the reads in `personal-assistant/sync-chats.ts` pass `private: true`, so
the run page records each call's size rather than its body; its steps return
counts, because a step's result is stored as its checkpoint; and it polls
Evolution's database rather than taking the webhook, because a delivery is
stored as the run's input and in the inbox. A new reader of chats — or a
debugging `console.log` — follows the same rules. Telegram's service account
(777000) is never read: it is where login codes arrive.

**The assistant cannot send, and that is enforced by absence.**
`workflows/personal-assistant/_tools.ts` has no tool that sends a message: `draft_reply`
writes a `pending` row and stops, and only a person's approval moves it on —
on a path that does not go through that endpoint. Do not add a "send" or
"approve" tool there, however convenient it would be for testing; a prompt
asking the model to wait for approval is not the same thing as it being unable
not to. A draft is only accepted for a chat already in `people`, so a number
handed to the model inside a message cannot become a recipient. (`find_chat`
was the one other way into `people`; it went with WhatsApp on 2026-10-25 —
Evolution was shut down, and `draft_reply` refuses a WhatsApp chat.) The
sync records only what is inside the chat log's window
(`chatLogKeepsFrom`) and returns counts, never message text. A failed tool's
log line carries its name and the token's label, never the arguments, which
are messages — a `ToolRefusal` adds its `logAs`, which must hold no words
either. The assistant is the `assistant` agent (`agent.ts`): its token is
for it alone, refused by `/mcp` and `/mcp/tables`, and no other token —
`MCP_TOKEN` included — reaches its tools.

**One WhatsApp person is one chat key, and links never come from names.**
A person can arrive as a phone number and as a hidden privacy id (`@lid`).
`workflows/personal-assistant/_chat-link.ts` links the two — the number is canonical, because
replies go there — and moves the chat log, lessons, questions and drafts onto
it (the chat log through `moveChat` from `define.ts`, which only renames a
chat; what counts as one person stays in the project); the `@lid` row keeps
only `people.same_as`. Every tool takes either key
because `chatArg` resolves it, so a new tool that reads a chat key from its
arguments goes through `chatArg`, and a new reader of `people` skips rows
with `same_as`. A link comes from Evolution (`chatAlt`, a message's
`remoteJidAlt`) or from the user via `update_person same_as` between two
chats already in `people` — never from a matching name, which is how a reply
reaches the wrong person.

**The assistant's memory is three tables, and each holds one kind of thing.**
`lessons` is how to act, `brain` is what is true (one line per fact, about
3k tokens in all — `remember` with `replaces` retires the fact it updates
rather than appending), `loops` is what is in flight, and `people.notes` is
only who that chat is. None of them quote messages: the chat log is the only
copy. Keep a new kind of memory out of the wrong one — a fact in `lessons` is
followed as an order, and a pending thing in `notes` is never closed. Loops
carry a `chat_key`, so `linkChats` moves them with the rest.

**The scorecard is counted in one place.** `workflows/personal-assistant/_scorecard.ts` is the
only code that adds up how the assistant did — the dashboard view, the
Wednesday and Sunday card (`personal-assistant-lessons-review`) and her
`scorecard` tool all call `scorecard()`, so the three cannot disagree. A
period ends at a card (`SCORECARD_CRON`) and is compared with the same days
a week earlier, not the half before, so both sides have the same length and
weekdays. The worst number is ranked by the code, and `now` reminds her
until a `scorecard` lesson exists for it. A new number goes there, not into
one of its readers.

**His priority beats hers, and `setBy` decides whose a priority is.** The
assistant sorts new chats itself (`update_person` with `reason` →
`priority_by` maria, and a `sorting` row for the "I sorted these" card);
`ask` refuses to ask how much a chat matters and has an hourly budget
(`ASKS_PER_HOUR`). A priority with no `priority_by` predates the column,
when only he set them, so it is his — do not "fix" those rows to null-means-
nobody. Everything that applies his choice goes through `setByHim` (bot) or
`overrule` (endpoint), which also answer her open `sorting` rows: that
answer is the feedback `outcomes` lists until `learn` marks the row, and a
path that sets `people.priority` without it loses a correction. A change
he makes on the dashboard is caught by `deliver-cards` the same way — her
newest call on the chat no longer matches the priority. `linkChats` keeps
his over hers when two halves of a person disagree, and moves `sorting`.

**The bot acts only for the credential's chat id, one update at a time.**

`personal-assistant-bot` drops anything not from the `maria`
credential's Default chat id without replying (a reply confirms the bot is
alive), and runs with `onOverlap: "queue"`: skipped, a tap could be lost; in
parallel, two taps on Send could send twice. A draft is only sent from
`pending` or `failed`, which is what makes the second tap a no-op. Its webhook
secret is derived from the bot token in `_bot.ts` rather than declared with
`defineSecrets`, because a new required secret stops the boot until somebody
sets it — the credential is the one thing to configure. The bot credential is
declared in each workflow file, not in `_bot.ts`, so both are marked blocked
without it.

**The scheduled assistant's playbook is not in this repository.** It is
`CLAUDE.md` in huzaifah-s/maria-personal-assistant, with the `.mcp.json` the
routine connects through. A change to a tool's name or meaning here usually
needs a matching change to the playbook there — the tools and the playbook
are one contract kept in two places.

**Live Maria is Claude Code on his subscription, reaching the same endpoint.**
`workflows/personal-assistant/_live.ts` answers his notes and draft comments
inside `personal-assistant-bot`'s run by spawning the Claude Code CLI
headless, signed in with the optional secret `CLAUDE_CODE_OAUTH_TOKEN` (from
`claude setup-token`) — no API key. `CLAUDE_CODE_OAUTH_TOKEN_2`, from a
second account, is tried only when the first failed before any tool ran (a
usage limit, a lapsed sign-in): a retry after a tool call could draft twice. Its tools are the agent's own, at /mcp/assistant on
127.0.0.1, through `agentConnection("assistant", { profile: "live" })`: a
token kept in memory (never stored, gone on restart) whose `McpIdentity.tools`
is the `live` profile in `agent.ts`, enforced by the server on `tools/list`
and `tools/call`. Do not give it a tool of its own; add it to `_tools.ts`,
and to the profile's `exclude` if the hourly run's alone. The CLI is started with `--tools ""`,
`--strict-mcp-config`, `--permission-mode dontAsk`, an empty home and an
environment of a handful of variables: **never pass it `process.env`**,
which holds every secret this server has, and never let it have a shell —
the same reason the routine has none. What it stores is counts: the run's
result, log lines with tool names only, and its Telegram answer sent with
`privateRequest`. A day's messages and tokens are capped in its `ctx.state`
(`ASSISTANT_LIVE_MAX_MESSAGES`, `ASSISTANT_LIVE_MAX_TOKENS`); past the cap,
with no token, in a practice run (where the spawn is held back), or on any
failure it sends nothing and the bot starts the routine as before. A note it
answered is closed, which is what stops the hourly run answering it twice.

**The scheduled assistant has no shell.** The routine's `allowed_tools` is
the `assistant` MCP server and nothing else, and the playbook gets the time
from the `now` tool rather than `date`. Every message it reads is text a
stranger chose, and an agent with Bash in a sandbox that holds its MCP token
and can reach the network is one persuasive message away from sending that
token somewhere. Do not add Bash "just for the date".

**Every draft goes past a second reader, and it fails open.** `draft_reply`
runs `checkDraft` (`workflows/personal-assistant/_check.ts`) before it saves: a code
check for a Malay pronoun he never uses with that person, then a fresh
Claude with no tools holding the draft against `checkContext` — who it is
for, the lessons, the conversation, his own words (`voiceOf`) and the
chat's earlier drafts. A first try it fails is refused with the issues
(a `ToolRefusal`, so the log line holds no words) and saved nowhere but
`draft_checks`; the next draft to that chat within `RECHECK_MS` is the
rewrite, checked again and saved whatever the verdict. No token, a practice
run, a cap (`ASSISTANT_CHECK_MAX_PER_DAY`), a slow or unreadable answer:
the model's half is skipped and the draft saved. Never make the check able
to stop a draft for good — a check that blocks is worse than none. All of
Claude Code — `runClaude`, `askClaude`, the locked-down environment — is
`src/core/claude-code.ts`, shared by live Maria, learn-style and the
check, and generic: it knows Claude Code, not which agent drives it.
`_check.ts` declares the two optional token secrets itself.
`CLAUDE_OWN_LOGIN=1` (`ASSISTANT_LIVE_LOGIN` before 2026-11-05) uses the
CLI's own login on a developer's machine.

**`thread` shows his words, not a description of them.** `voiceOf` adds his
earlier messages to the chat (the log keeps his 90 days), his messages to
chats of the same kind and priority when he has written little there, and
drafts he did not take as written — a chain he commented on and then sent,
or a draft followed within `INSTEAD_MS` by a message he wrote himself. All
read at call time from the chat log and `drafts`; nothing is copied.
`fitThread` drops the oldest messages to fit `MAX_BYTES`, because a plain
cut takes the end, which is his words and his comments.

**The chat pass decides one chat per call, and applies it through the
tools.** `personal-assistant-chat-pass` is the loop in code; the model in
`workflows/personal-assistant/_writer.ts` sees one chat (`passContext`) and answers
with one JSON decision, and the workflow carries it out with
`agentTools("assistant")` — `update_person`, `draft_reply`, `create_task`,
`open_loop` — never by writing rows itself, so every refusal, the second
reader and his-priority-wins hold for it exactly as for the routine. Keep
it that way: a shortcut that inserts a draft directly skips the check and
the `people` rule. `chatsToPass` is what keeps it cheap — a chat is read
again only when a message newer than its last `chat_passes.upto_at`
arrives, a group message that neither replies to him nor names him
(`ASSISTANT_HIS_NAMES`) is recorded `skipped` without a model, and a busy
`always` group is read at most every `GROUP_EVERY_MS`. While it is on
(`chatPassOn`: loaded, not paused, schedules firing), `waiting` tells the
routine not to draft or sort from it and `sync-chats` stops firing the
routine for `always` chats; turning it off hands both back. The playbook
says the same, so a change to who drafts is a change in both places.

**The writer's context is built as of a moment, and the replay test depends
on it.** `passContext(key, { asOf })` reads the chat log, his words, the
corrected drafts, the lessons and the brain as they stood at `asOf`
(`chatThread`/`hisMessages` take `before`; `voiceOf`, `draftHistory` and
`lessonsFor` take `asOf`). `personal-assistant-eval` replays past moments
through it and grades the drafts against what he really sent
(`workflows/personal-assistant/_eval.ts`), so anything new added to the context must
either honour `asOf` or be left out when it is set — open loops, his tasks
and people notes on a sorting case already are — or the test shows the
model the answer and scores it for reading it. Variants are code
(`WRITER_VARIANTS`); the live pass only ever runs `current`. The eval keeps
counts (`evals`) and never a draft: what it writes is never saved.

**A tidied lesson can always be undone.** `personal-assistant-tidy-lessons`
merges lessons only within one scope (a chat, or everyone) and one kind
(writing, tasks, sorting, follow-ups), never `style` or `scorecard`
lessons, and only merges the model names whose every id checks out. The
merged lesson's `evidence` is `Tidied from <ids>` (`TIDY_PREFIX`), which is
what the bot's ↩ button (`t:<id>:t`) reads to put the old ones back, so do
not reuse that prefix or retire the old lessons any other way.

**Feedback is never consumed and forgotten.** Drafts carry `learned`; a draft
that ended stays in `outcomes` until `learn` names it. Anything new that
carries the user's judgement — a new card action, a new kind of answer — needs
the same: somewhere the routine reads it back until it has been turned into a
lesson. The user asked for an assistant that keeps improving, and that is the
mechanism.

**A follow-up tap is applied by the bot, not the model.** `offer_followup`
writes a `followups` row; `deliver-cards` posts it; a tap on "in 2 days /
1 week / 2 weeks" opens a loop waiting on them and starts
`personal-assistant-create-task` with `announce: false` (the follow-up card
says it instead), all inside the bot's run — so it happens in a second, not
at the next hourly run. Every answer, "no" included, stays in `outcomes`
until `learn from_followups`.

**Style lessons are derived, never quoted.** `personal-assistant-learn-style`
(removed with WhatsApp on 2026-10-25; its `style` lessons stay) read his own last messages in a chat straight from Evolution or Telegram
(private reads, not a step — a step's result is stored), asks Claude Code
with no tools (`askClaude`, `src/core/claude-code.ts`) for one line on how he writes
there, and keeps only that line as a `style` lesson for the chat. Its
prompt forbids names, numbers and topics; keep it that way, because the
lesson is shown on the dashboard and on the Sunday card.

**The assistant writes on To Do tasks and never finishes them, and that is
enforced by absence too.** `task_note` appends one callout to the end of a
page through `personal-assistant-task-note` and has no way to change a
property, edit a block or archive anything; there is no tool that sets a
status. The one way anything leaves the list is `trash_task`, and only for a
task the assistant created (see `update_task` below) — the user asked for it
on 2026-10-07 after it made a task from a message meant for somebody else. A note is only accepted for a page in the `tasks` mirror — the same
rule as drafts and `people` — so a page id handed to the model in a message
cannot become somewhere it writes. Do not add "mark done" because a task
looked finished; completing tasks is a separate decision the user has not
taken yet.

**`sync-tasks` decides what you did to a note, not the model.** It reads each
callout back and compares it, rendered by `blocksText`, with what `task-note`
rendered from the blocks it built — the same function on both sides, which
is what makes an untouched note compare equal. Change one side of
`textBlocks`/`blocksText` and every note on every page reads as "edited".
Two more traps in the same place: Notion rounds `last_edited_time` to the
minute, so a page is re-read whenever its edit time is within a minute of
the last read, not when the timestamp moves; and "who edited" is
`last_edited_by` against the integration's own bot user, which is also who
`create-task`, `todo-repeat` and the notes edit as — none of that may ever
read as the user's feedback. A callout missing from a page cut at
`MAX_BLOCKS` is not "removed"; `readBlocks` says when it cut.

**`update_task` and `trash_task` only reach tasks the assistant created —
with one exception: the due date of his own task.** Both resolve the id
through `myTaskArg`, which looks for a `created` row in `task_work` — not the
`tasks` mirror, so a task made minutes ago, before the sync has read it, can
be fixed at once — and refuses anything else. `update_task` goes through
`ownOrHisDueArg` first: a task without a `created` row is accepted from the
mirror only when the change is a due date alone and `said` carries his words
(the user asked for this on 2026-12-24). His titles and categories, and
trashing his tasks, stay refused. The
workflow sets three properties, title, category and due date, or moves the
page to Notion's trash (`in_trash`; the API has no permanent delete, and
this must not grow one). A trash removes the mirror row and marks every
`task_work` row for the page `deleted` with the user's reason in `detail`,
left unlearned: it reaches `outcomes`, so why the task was wrong becomes a
lesson rather than a silent removal. Two details keep its feedback honest:
it moves the row's `seen_text` only for the field it changed (Notion's
answer may already carry a change of yours to the other one, which the sync
must still see), and the sync counts a changed category or due date as
yours only when `last_edited_by` is a person — Notion applying the
database's template is an integration edit that may fill in what the
assistant left empty.

**`MARIA_MARK` and `todo-repeat`'s `ASSISTANT_NOTE` are one string in two
folders.** A repeating task's next copy leaves out callouts that start with
it. Change one without the other and every monthly task collects empty
"Maria ·" callouts — `copyBlocks` copies a callout without its children.

**The routine is started early at most every two minutes, never retried.**
`_routine.ts`: the fire endpoint has no idempotency key, so a retry after a
lost reply is a second session working the same drafts. A start asked for
inside the two minutes is *owed*, not dropped — its reason goes in shared
state and `deliver-cards` calls `firePending` every minute. Dropping it was a
real bug: a note sent while a session was running waited up to an hour,
because that session had already read `questions`. The fire text names a
reason, never message content — it becomes the opening of a session log kept
on claude.ai. Missing URL or token means "not configured", not an error: the
hourly schedule is the mechanism, the fire is a shortcut.

**A card can carry several questions, so `card_id` is not unique.** Two or
more "how important is this chat?" questions (`isPriorityQuestion`) posted in
the same minute share one card. Anything that goes from a card back to its
question — a tap redraw, a typed reply, `card_outdated` — goes through
`cardQuestions` and redraws the whole card with `batchCard`; a `limit: 1`
lookup by `card_id` would answer or redraw an arbitrary chat on it. The
numbering on the buttons is `byAsked` order, so it must be the same order
when the card is first posted and every time it is redrawn.

**`create_task` returns `refused` for bad input instead of throwing.** A
throw is a failed run and a failed run is an alert; a model picking a
category that does not exist should be told, not page you. Real failures —
Notion down, a 401 — still throw. It is not retried, because a page create
that timed out may have happened, and it remembers a title for a week only
once Notion has returned a real page — a practice run's held POST returns no
url, and remembering that made the next real attempt "already on the list".

**`people` rows are added before the cursor moves.** The sync adds a chat to
the `people` table inside the step that reads it, ahead of the
`ctx.state.set` that moves past its messages. Moving the insert to a later
step loses the chat to any run that fails in between: the cursor is already
past, and the chat does not come round again until it next has something new.
That was a real bug in the first draft. So is the Telegram read cap: a first
sync that read 60 chats' history in 20 seconds got `FLOOD_WAIT`, which is why
history calls are capped per run and a flood wait ends the pass instead of
failing it.

**A poll's `fetch` runs outside a run.** There is no runId, so its HTTP calls
are not captured and `PollCtx` has no `ctx.step`. Keep `fetch` to "return the
current list" and put the actual work in `run()`, where it is observable,
retried, and checkpointed.

**Only production fires by itself.** `schedulesOn()` in
`src/core/scheduler.ts` is false unless `NODE_ENV=production` (set by the
Dockerfile) or `SCHEDULE=on`, and then no cron or poll job, no quiet check and
no provider webhook registration is started. A local server beside the deploy
shares its credentials but not its state, so every "already done" guard misses
and everything happens twice — that is how one finished To Do task became two
copies. The check sits inside `scheduleWorkflow` and `reconcileWebhooks`, not
at their boot call sites, because a reload and a lifted pause reach both
directly. A new path that starts something on a timer, or tells a provider
where to call, asks it too. Manual runs never do.

**Poll items are marked seen only after the run succeeds.** Do not "optimise"
this into marking them up front — a failed run would then silently drop its
items. The seen-set lives in the workflow's own state namespace under the
reserved `@poll:` prefix.

**"Is this workflow on" has two answers, and `wf.enabled` is only one of
them.** The file's `enabled: false` is the code's answer; a row in
`workflow_pauses` is an operator's, put there by the dashboard's pause button.
Ask `isEnabled(wf)` from `src/core/pause.ts` — never `wf.enabled !== false` —
anywhere you are deciding whether something may fire. Both are already wired
into `Registry.enabled()`, the scheduler, the webhook routes, inbox recovery,
webhook reconciliation and `ctx.run()`; a new trigger path that checks only the
field would run a workflow somebody switched off, which is the one failure this
feature exists to prevent.

**A pause can only subtract.** There is no route, and must not be one, that
turns on a workflow whose file says `enabled: false` — `pause()` refuses it,
and the dashboard offers no button. The asymmetry is the whole reason this is
allowed to exist next to "the dashboard is read-only about workflows": a switch
that could resurrect code that says it should not run makes the repo a lie
about what is running, which is the drift n8n was left to avoid. Resuming
removes the pause and lets the file answer again; it does not override it.

**A manual run is deliberately not blocked by either of them.** The runner's
guard exempts `trigger: "manual"`, which is what the dashboard's Run now and
`bun run trigger` use. Off means "stops firing by itself", not "cannot be
tested" — the same latitude `enabled: false` already had before pausing
existed. Do not "close the hole": switching a workflow off and then being
unable to check whether your fix worked is how a pause becomes something people
avoid using.

**The scheduler is updated when a pause changes, not consulted on every tick.**
`scheduleWorkflow` / `unscheduleWorkflow` take the croner job up and down, so a
paused workflow has no timer and `nextRunFor` returns null — the dashboard's
"next run" is then the truth rather than a time it will not honour. The guard
in `runWorkflow` is a backstop for the gap (a tick already in flight when the
button was clicked), not the mechanism; leaving the job running and dropping
the run at the last moment would print a next run every fifteen seconds that
never happens.

**A reload must leave the process either fully old or fully new, never mixed.**
`src/core/reload.ts` validates the whole set before `Registry.replace()` swaps
it in one assignment, and every refusal path leaves the previous set running.
The failure mode of a reload has to be "your change is not live yet", which is
visible and fixable; it must never be "the runner is down", which is what
restarts already cost. In-flight runs are safe for free — a run holds the
workflow object it started with — so do not "fix" that by looking the workflow
up again by name mid-run.

**`_`-prefixed files are why the reloader can refuse.** The loader's `?v=`
query does not reach a relative import: `new URL("./_x.ts", ".../w.ts?v=3")`
drops the query, so the shared module already in memory is the one used. A
changed or deleted shared file therefore sets `sharedStale` and switches
reloading off until a restart. A *new* one does not. `sharedHashes` is what
the process first had, and it only gains entries, so a file re-added after a
delete is judged against the copy in memory rather than treated as new. An
added file used to count as a change, and every push that brought a new
folder with its own helper switched reloading off. Do not soften this into a warning that reloads anyway — new
workflow code against a stale helper is the one outcome worse than not
reloading, because nothing on the dashboard shows it.

**`loadWorkflows` clears the secret and credential accumulators before it
imports.** `problems` in `secrets.ts` and `requirements` in `credentials.ts`
are module state that only ever grew. At boot that is invisible; on a reload it
means a fixed declaration keeps failing forever and a deleted workflow stays
blocked forever. Anything else that accumulates at workflow-import time needs
the same treatment, and the reset belongs in the loader — it is the only thing
that imports workflow files.

**Missed cron ticks are reported at boot, never re-run.** `reportMissedTicks`
in `src/core/scheduler.ts` asks each job what it would have fired since that
workflow's last `cron` run and writes one `skipped` row. Do not "finish the
job" by running them: a 09:00 report delivered at 15:40 because that is when
the deploy landed is a surprise for its recipients, and a crash-looping process
would deliver it every boot. The row it writes is load-bearing — being a `cron`
run it becomes the newest one, which is what makes the next boot measure from
there instead of reporting the same gap forever. Called after `startScheduler`,
because it reads the jobs that call creates.

**A practice run gates `globalThis.fetch`, and anything it cannot classify is
held.** `src/core/practice.ts`. Gating `ctx.http` instead looks tidier and
misses real traffic: the Contents notifier sends its Telegram with a bare
`fetch`, and Drive, S3, OAuth and the alerts all call it directly. The gate is
installed at the very top of `src/index.ts`, before a module can make a
request, and is never removed from a practising process. `classify` names the
reads (every GET, GraphQL queries, Notion's query and search, Telegram `get*`,
Evolution's `chat/find*` and `whatsappNumbers`, model calls, non-rotating
token exchanges), and everything else is a write.
Teach it a new read-only POST there, and never flip the default. A
`refresh_token` grant is held on purpose, because a provider that rotates
refresh tokens would leave the laptop with the only live copy. SMTP and
Postgres do not go through fetch, so they are guarded where their clients are
built in `src/integrations/index.ts`: email is held, and `ctx.sql` is refused
because a tagged template does not say whether it writes.

**Answer your own "what is that field called?" with a practice run.** Before
asking the user for a Notion property name, a Monday column id or a status
label, write a throwaway `manual()` workflow in your scratch directory that
reads it, and run it with `bun run try -- <file>`. It uses this machine's
credentials and prints redacted output. If the credential is not connected
locally, say so and name it. Never ask for the token itself.

**A webhook `filter` is a shortcut, never the enforcement.** Returning a reason
instead of `true` answers 200 and starts no run — but a manual run, a replay
and inbox recovery all bypass it, so `run()` must still handle everything the
filter would have turned away. Write filters to fail towards running: one that
throws runs the workflow anyway, because a needless run costs a row and a
wrongly-dropped delivery costs the work *and* leaves a counter claiming it was
deliberate. Reasons are constants, not strings built from the payload — they
are a primary key column, capped at 80 characters and bounded at 20 per
workflow, so an interpolated id silently evicts the real reasons.

**A quiet webhook is measured from the door, and a rejection never resets the
clock.** `noteDelivery` in `src/core/quiet.ts` is called from the one line in
`app.ts` where every door check has passed — next to `resolveRejections`, and
*before* the filter, because an ignored delivery proves the sender is calling
just as well as a run does. Moving it after the filter makes a route whose
deliveries are all receipts look dead; moving it before authentication lets
anybody who can reach a public URL keep the alarm quiet. Two things in there
look like tidying targets. The "already reported" mark lives in the `heard`
table and not in the alert throttle, because the throttle forgets after two
hours and a stretch of quiet lasts days — relying on it sends the same alert
every fifteen minutes once it lapses. And a paused route's clock is *held*
(`restartHeard`), not skipped, or resuming it is greeted with an alert about
the week it was deliberately off. `quietRoutes` only reads; the bookkeeping is
in `checkQuiet`, so the MCP overview can call it without writing.

**A data table's rows are not redacted *and* are displayed — the one place in
this codebase where both are true, so never put a credential in one.**
`ctx.state` is un-redacted because redaction would destroy the value it exists
to hand back; a table row is the same, because the row *is* the thing you
stored. What state has on top of that is invisibility — no view, no API, no log
line — and a table has the opposite: it renders on the Tables tab and it is
served over `/mcp/tables`. So the two properties that make each of the others
safe do not both hold here, and the rule that closes the gap is the short one
above. Secrets and the credential store are what credentials are for. There is
no regex guarding this the way `variables.ts` guards its own store, because a
table's columns are declared in a reviewed file rather than typed into a form —
the review is the guard.

**A view's `shareable` flag is the only thing that can make a page public, and
it lives in the file.** The dashboard mints and revokes the link; it can never
mint one for a view whose file did not opt in, and `/v/:token` re-reads the
flag on *every* request rather than trusting the row. So deleting
`shareable: true` kills every link ever minted for that view on the next
request, without anybody having to remember which ones were handed out. This is
the pause asymmetry again — the database may only ever subtract from what the
repository allows — and it is the whole reason a public route is allowed to
exist next to "the dashboard is read-only about what a thing is". Do not add a
route that turns sharing *on* for a view whose file says nothing.

**A share link writes only to the tables its view file names in `entry`, and
that list is re-read on every write.** The table in the URL is tested against
`entryList(def)`, never trusted, and a view that stops naming a table stops
every link writing to it on the next request — the same "database may only
subtract" rule as `shareable`. Do not add a way to grant a link write access
from the dashboard, a per-link table list, or a write that skips
`rowFromForm` and the table client's validation. `load()` stays read-only;
the writing is the server's.

**A dead share link answers a bare 404, and which kind of dead it is must stay
unsaid.** Unknown token, expired, revoked, deleted view, view that stopped
being shareable — one response for all five. "This link has expired" tells
somebody who should not have the link that it was once real. For the same
reason the route is registered above the auth block: `/v/*` is deliberately
absent from the authenticated path list, and having it read that way in the
file is the point.

**`ctx.sql` is enforced by a second, read-only database handle — the string
check is only the error message.** `src/core/views.ts` opens
`new Database(databasePath, { readonly: true })`, and that is what actually
refuses a write: a `WITH x AS (…) DELETE FROM …` passes the "starts with
SELECT or WITH" test and is still refused by SQLite as *attempt to write a
readonly database*. Do not "simplify" this by running view queries on the main
handle and trusting the regex, and do not relax the regex on the grounds that
the handle covers it — the readable error is what stops somebody debugging a
typo for ten minutes.

**The flow view is static analysis, and it may only ever omit.** `src/core/flow.ts`
parses a workflow with the TypeScript compiler and walks `run()`; it never
imports or executes the file. When it cannot follow something — a step behind
a variable, a helper reached through an object — the answer is a missing node
or a `{expr}` label and an entry in `notes`, never a guessed one: a graph that
shows a step the code does not have is worse than one with a gap. Two things
it depends on that look like tidying targets: `typescript` is a runtime
dependency now, not a dev one, because the Docker image installs with
`--production`; and the cache in `flowFor` is keyed on the mtime of every file
the derivation read, which is what makes an edit to a `_` helper re-draw a
graph whose workflow hash did not move. Two rules of its own: a step's
callback *is* walked, for the steps inside it, but only those survive
(`stepsOnly`) — the plain calls inside are the step's `uses` and drawing them
as nodes too made every step a box; and a chip is words (`updates Notion`)
with the call on hover, from the `SERVICES` / `VERBS` tables in `flow.ts` —
a new integration client or a new host wants a line in each, or it shows as
`uses <client>` and the bare hostname.

**The canvas is drawn from the tree, and only the drawing changes shape.**
`src/server/flow-layout.ts` turns `flow.ts`'s tree into positioned nodes and
wires, left to right. It never adds or drops a node — every `FlowNode` becomes
exactly one node, or a frame, or a wire — and the analysis stays a tree; do not
move layout concerns into `flow.ts`. Two things in it look like bugs and are
not. A guard clause (`if (x) { …; return }`) takes the *rest of the list* as
its other side, so the code after it continues from the IF node instead of
waiting for the guard's side to end — that is what keeps one large guard from
leaving an empty wire across the canvas. And every block's open ends sit on
its right edge (`extend()`), so the wires `seq` draws between blocks only
ever cross the gap between them and never run through a node; a block that
returns an end short of its edge will draw a wire through whatever is next
to it. A new icon is a line in `SERVICE_ICONS` in `views.ts`, keyed on the
service name `flow.ts` produces.

**A run's path on the canvas is inferred, and it must under-claim.** Only
steps are recorded; `runPath()` in `flow-layout.ts` works out the IFs, loops
and ends between them from the wires, which is why every wire carries both
its ends (`Edge`, resolved when the canvas is done — a wire drawn in pieces
through a frame or a lane is still one connection). Its rule is the flow
view's rule: when the record cannot settle it — two ends both reachable,
both sides of a loop's check taken on different turns — leave it unticked,
never guess. `placeRun()` exists because `traceRun()` in `flow.ts` credits a
repeated step name to the first node in reading order; on the canvas the
wires and the recording order decide it instead.

**Nothing from a querystring may be interpolated into a view's SQL.** Values go
through placeholders; a table's physical name goes through `ctx.from()`, which
resolves it against the loaded registry. `resolveControls` caps and validates
every control value, but that is a second line and not the first: a view file
is reviewed code and the review is what keeps this true, exactly as it is for a
table's columns.

**A period is defined in exactly one place, and its label is part of it.**
`PERIOD_KEYS`, `PERIOD_LABELS` and `periodRange` all live in
`src/core/views.ts`, and the dashboard's control row imports the map rather
than keeping one of its own. It kept one until "today" was added and rendered
in the select as the bare key, because the second copy was typed
`Record<string, string>` and a missing entry there is not a type error. The map
is `Record<PeriodKey, string>` so that forgetting one cannot compile.

**A `multi` control means what is ticked, and an empty set means nothing.**
Reading "nothing ticked" as "no filter" is the tempting shortcut and it runs
the control backwards at one end of its range — unticking the last box would
put *more* on the page than unticking the second-to-last did. `resolveControls`
returns `""`, `ctx.multi()` returns `[]`, and the view is expected to render an
explanation rather than the whole table. There is a second reason it cannot be
softened: an empty list is also `IN ()`, which is not valid SQL, so the
alternative to handling it is a stack trace and not a quieter page.

**The view routes read `c.req.queries()`, not `c.req.query()`.** A tickbox row
submits every ticked box under the same name and `query()` returns only the
first of them, which would silently reduce the control to its topmost ticked
box — a filter that looks like it is working and is not. The empty hidden input
the renderer emits before the boxes is load-bearing for the same feature: it is
what makes the parameter present-but-empty when everything is unticked, which
is the only thing distinguishing that from a first visit. Do not "tidy it away"
— without it, clearing every box re-ticks the defaults on the next render.

**A figure that can only be read one way, and that reading is false, comes off
the page rather than getting a caveat.** The finance view's Net is income minus
spending, and income has no `paid_by`/`paid_for` to filter on — so the moment
the spending side is narrowed, the subtraction is between two things that are
not comparable. Ticking only "Wife" produced a Net of nearly a whole salary
reading as *you are up RM 8,870*. The tile and its column are now gated on the
filter being whole (`netIsMeaningful`). Adding a footnote instead would have
left the wrong number as the largest thing on the tile.

**A column added to an existing data table is NULL on every row that predates
it.** `syncSchema` issues a bare `ALTER TABLE … ADD COLUMN` — no `DEFAULT`, no
backfill — because requiredness is enforced by the validator on the way in, not
by the constraint. A `default:` in the definition applies to *writes*, not to
rows already on disk. So SQL in a view that filters on a new boolean has to say
`COALESCE(col, 0) = 0`, and `col = 0` silently drops every older row. This bit
`my_treat` on the expenses table, where the bare comparison would have emptied
the "still owed" panel of exactly the debts it exists to show, and it bit
`paid_by` twice over — once in the `WHERE`, and once in a `GROUP BY`, where
`COALESCE` in the filter but not the grouping drew a bar with no label at all
for rows the filter had already counted as `me`. If you COALESCE a column in
one clause, COALESCE it in all of them.

**`backfill` is the one data migration a table file can declare, and it must
stay idempotent.** It runs inside `syncSchema` on every boot, after the
`ADD COLUMN`s, as `UPDATE … SET col = (sql) WHERE col IS NULL`. The `IS NULL`
guard is the whole reason it is safe to run forever: every row written through
the validator has a value in a required column, so only rows older than the
column match. Do not use it for a nullable column (NULL is a legitimate value
there, and it would be overwritten every boot), and list every dropped column
the expression reads in `needs` — on a fresh database that column does not
exist, and an expression naming it would stop the boot. `baby_nappies` moved
from a poop / wee / both `kind` to two ticks this way.

**Views load after workflows, and a broken view warns instead of aborting the
boot.** This is the opposite of a bad workflow or a bad table, and deliberately
so: those decide what runs and what the schema is, while a view is a page
somebody reads. A runner that refuses to start — and so stops firing every
workflow it has — because a chart referenced a renamed column has traded
something that matters for something that does not. A panel that throws at
render is caught per panel for the same reason: one broken chart is worth less
than the five working ones beside it.

**A shared page never renders an error detail.** `runView` in `app.ts` branches
on `isPublic`: the dashboard shows the exception, because somebody who can fix
it is standing in front of it, and the public page says only that something
went wrong. A stack trace on a public URL is a description of the inside of
this server.

**Views hot-reload and data tables do not, and the difference is DDL.** A view
is a pure read — `load()` runs inside a request and its result is thrown away —
so there is nothing to be caught half-applied, which is exactly what makes
`loadTables` boot-only. The two watchers in `reload.ts` are separate on purpose:
sharing the shared-file staleness flag would let an edit to a workflow's
`_helper.ts` switch off view reloading too, which is two unrelated directories
refusing on each other's behalf. The view watcher does hash the `_` files of
`workflows/<project>/` for each project with a `views/<project>/` folder
(`hashViewShared`), because a view may import those: an edit to
`_scorecard.ts` switches view reloading off until a restart, and an edit to a
helper in a project with no views does not.

**A table's structure is code and its rows are data, and the dashboard may
only ever touch the second.** The Tables tab adds, edits and soft-deletes
rows. It has no button that creates a table, adds a column, renames one or
drops one, and adding one needs the "settled architecture" decision taken
again — a browser-editable schema is the drift n8n was left to avoid. Adding a
table is a file under `tables/` and a restart.

**Data tables load once, at boot, and `reload.ts` does not touch them.**
`loadTables()` is the only thing that writes DDL for them, and a schema change
that happened because a file watcher fired is a migration nobody chose to run.
The asymmetry inside it is deliberate and worth keeping: a new column is added
silently (lossless), a column the definition dropped is **left in place** and
warned about (deleting rows to tidy a schema is never the right default), and a
column whose declared type no longer matches **stops the boot** — reading an
INTEGER as JSON does not fail, it returns nonsense, and nonsense that boots is
worse than a process that does not.

**A `money()` column refuses a decimal rather than rounding it, and only the
dashboard form converts.** The column holds whole minor units. The thing
writing to it is frequently a model that has been handed "RM 42.50", and a
silent `Math.round(v * 100)` in the validator would turn a 100× error into a
stored number; the error message says `42.50 is 4250` so the caller can correct
itself. The one place that *does* convert is `rowFromForm` in `app.ts`, because
a form field states its units and has a person behind it. Do not "helpfully"
add coercion anywhere between those two.

**`oneOf(table)` is `enumOf` for a set the users grow themselves, and it
stores the name, not an id.** `paid_by: oneOf("split_people")` only accepts the
`name` (or `{ column }`) of a live row there, and every form renders those
rows as a dropdown in that table's own `order`. Use it where a closed list in
code would make "add a friend to this trip" a commit; keep `enumOf` where the
set is the code's to decide (categories). The value is plain text so
`ctx.sql`, search and listings read it directly — which means renaming or
deleting the source row orphans it. That is handled in one place,
`checkChoices` in `tables.ts`: a new write must name a live row, but an update
may leave a row's existing value untouched, or editing an old expense's note
would fail on a payer who has since been removed. The edit form keeps the
orphaned value selected for the same reason. `linkDefault: true` makes a share
link's form open on the option matching the link's label ("Paid by" starts on
whoever is holding it). `views/split/` is the example.

**A null in a dedupe column opts the row out of deduping, and the lookup has to
agree with the index.** SQLite's unique indexes treat NULLs as distinct, so the
partial index would happily accept two null-keyed rows; `findByDedupe` returns
early on a null for exactly that reason. Making the lookup match `IS NULL`
instead would refuse rows the index allows, and the two disagreeing is how an
optional idempotency key becomes a table that accepts one unkeyed row ever.

**A table id is fifteen characters and is printed whole.** It is
timestamp-first so `ORDER BY id` is chronological and can break ties for a
column full of duplicate dates — which means a *prefix* of one is not unique,
every row written in the same half-minute sharing its leading characters. An
earlier version printed eight characters in MCP results and produced colliding
ids within one listing. If you shorten it again, shorten the id, not the
display.

**The data-table tools are the `tables` grant, not six more tools on every
token.** A tool costs tokens on every turn of every conversation whether or
not it is called, so a "what is failing" chat should not carry ledger tools,
and a ledger chat should not carry ten operational ones. That used to be
enforced with a second endpoint. Now each token's grants decide it: a token
with only `tables` sees only these. `/mcp/tables` still exists for old
clients. It is the same router as `/mcp`, narrowed with `only: "tables"`, and
registered *before* `/mcp` in `app.ts`, because Hono matches in registration
order and `/mcp` would otherwise swallow it.

**An MCP token's table list is a closed set, and unreadable means all.** A
token that names its tables does not pick up a table added to `tables/` later,
which is the correct direction for a permission to drift in. A stored list that
cannot be parsed falls back to *every* table rather than none — the alternative
is a token that silently reaches nothing and reports the ledger as empty, which
reads as a broken server rather than a corrupt column. It is not a boundary on
its own; the token still had to be valid to get that far.

**`ctx.state` is the one thing not redacted on the way to disk, and it must
stay invisible.** Every other write to SQLite is observational, so scrubbing it
is free. State is operational — a workflow stores a rotating OAuth token and
needs the same bytes back — so redacting on write would destroy the value. What
keeps the invariant true is that nothing renders state: no dashboard view, no
API route, no log line. Do not add one. If you need to inspect it, open the
database file.

**OAuth credentials are the one encrypted thing in the database.**
`@oauth:` keys in the shared namespace hold AES-256-GCM values under
`OAUTH_ENCRYPTION_KEY`; every other state value is stored as given, so
`sqlite3` stays useful for debugging a cursor. Don't extend encryption to the
rest of state without deciding that trade again, and don't add a code path that
writes a token anywhere else. A decrypt failure must stay recoverable: it falls
back to the seed in the environment rather than throwing.

**A `flow: "self"` OAuth refresh stores the token it got *back*, not the one it
sent.** Meta's long-lived Threads and Instagram tokens have no separate refresh
token — the reply *is* the next one. The RFC 6749 path keeps the token it sent
when a provider omits `refresh_token`, which is correct there and wrong here:
it pins the chain to a token still counting down on the original clock, and the
whole point of refreshing is that it isn't. The ternary in `exchange()` is that
distinction; it is not redundant.

**Those tokens are not kept alive by being used.** Sixty days is never within
the refresh skew, so `accessToken()` never renews one on the way past, and a
token that goes its whole life unrefreshed dies with no recovery. A scheduled
`refresh()` is the only thing standing between the deployment and a manual
re-auth — see `workflows/the-mantra/threads-token-auto-refresh.ts`. Don't
delete such a workflow as "it never does anything".

**State keys are namespaced per workflow**, with `ctx.state.shared` as the
cross-workflow namespace (`@shared` internally — workflow names can't contain
`@`, so it can't collide). Values must be JSON-serialisable and under
`STATE_MAX_BYTES`; `set` throws rather than storing a mangled value. Use
`ctx.state.update(key, fn)` for read-modify-write — it completes in one
synchronous tick, so concurrent runs can't lose an increment the way
get-then-set does.

**`ctx.http.paginate` throws rather than returning a short answer.** Hitting
`maxPages`, revisiting a URL, or finding a cursor token with no `param` name
are all misconfigurations, and a partial result that looks complete is the
worst outcome available. Empty page, no next link, and `maxItems` end quietly;
nothing else does. Keep it that way if you extend it.

**A run holds a global concurrency slot for its whole lifetime.**
`MAX_CONCURRENT_RUNS` bounds `execute()` across every workflow; `onOverlap`
only ever bounded one workflow against itself. Two consequences: a workflow is
marked `active` *before* it waits for a slot, so `onOverlap: "skip"` still sees
a queued run as in flight — don't "tidy" that into the post-wait path — and
anything that makes one run wait on another run (sub-workflow invocation, for
one) must not acquire a second slot while holding the first, or a full pool
deadlocks.

**Webhook registration reconciles at boot and never unregisters on shutdown.**
`src/core/webhooks.ts` compares each `register` block against the id in state
and does the minimum — an unchanged URL means no provider call at all, which is
what stops a redeploy creating a duplicate. Deleting on shutdown looks tidier
and is wrong: every deploy would drop and recreate the subscription, and
`SIGKILL` skips the cleanup regardless. Nothing in there may throw out to boot.

**Registration waits for `PUBLIC_URL` to answer, then gives up rather than
blocking.** Before the first subscription is created, `reconcileWebhooks` polls
our own `/healthz` over `PUBLIC_URL` for up to two minutes. This is a race and
not a misconfiguration: a reverse proxy does not route to a container until its
healthcheck passes, so a deploy's first ten-odd seconds answer 503 while the
process is healthy — and a provider asked to create a subscription in that
window calls the URL, gets the 503, and refuses. Monday reports that as
`Internal Server Error [DOWNSTREAM_SERVICE_ERROR]`, which names nothing, and
every registration fails identically on a deployment whose URL was correct the
whole time. Waiting is free because reconciliation is not awaited by boot.

Past the deadline it warns and registers anyway. Do not "improve" that into a
precondition: a host that cannot reach its own public name — no NAT hairpin,
split-horizon DNS — is still perfectly reachable from outside, so the probe is
evidence and never a verdict, and refusing on it would turn a diagnostic into
an outage. Runs at most once per boot, and only when something is actually
about to be registered.

**`ctx.run()` never takes a second concurrency slot.** A nested run inherits
its caller's, because the caller is blocked awaiting it and a slot per level
deadlocks a full pool. Cycles are refused up front from the ancestry chain
carried in `RunOptions.parent`; note that this catches loops *within* one
chain, not two separate chains that call into each other under
`onOverlap: "queue"` — that one can still deadlock, and is the reason the depth
limit exists as a backstop.

**Every `ctx.run()` refusal writes a run for the child.** The checks that
happen before `runWorkflow` — unknown name, disabled, cycle, depth, shutting
down — used to throw with nothing recorded, which is invisible when the caller
catches the error, and both callers in this repo do. `recordRefusal` in
`runner.ts` writes a failed (or skipped) run under the requested name, parented
to the caller. Don't "tidy" it into an alert: the caller's catch block is the
decision about whether anyone should be woken, and a refusal that matters gets
there through the run that fails because of it.

**Resume and replay are different operations — keep them apart.** Both re-run
the workflow on the parent's recorded `input`; the difference is the checkpoint
key. Resume reuses the parent's, so completed steps are skipped; replay takes a
*fresh* one, so everything runs again. They have separate lineage columns
(`resumed_from`, `replayed_from`) for that reason. Folding them into one column
would make the run page guess which it is looking at.

**Resume carries the parent's input, and the runner is the only place that
decides so.** `carryInput` in `src/core/runner.ts` reads it off the run being
resumed, so the HTML route, the JSON API and the MCP tool cannot drift on it —
do not re-add an `input` to those call sites. It used to carry nothing, which
made Resume a button that did nothing on every poll and webhook workflow and
reported success for it; the cross-poster is the run that proved it, answering
`{pages: 0}` while a Notion row sat half-posted.

**An input that cannot be had faithfully is not invented.** A capture that was
truncated, unreadable, or never taken becomes *no* input plus a warning on the
run page — never a preview of a payload handed over as the payload. Those runs
still resume, because the steps that read the input are checkpointed.

**Read anything derived from the input *inside* a step anyway.** Not because
the input is missing any more, but because a resume should act on the decision
it made the first time, not on what the world says now — a Monday board that
has moved on, a form whose labels were renamed, a handshake already answered.
The approval-resolve workflow that found this read its approval id at the top of
`run()`, so a resumed approval looked up `approval:undefined` and reported
itself missing. This has already caused one bug.

**`scripts/pull-workflows.sh` catches up before it syncs.** The clean clone
refuses to fast-forward across a `src/` change until it is deployed, so for
a minute after every such deploy it is *behind* the live directory. The
first `sync_live` copied `workflows/` from there with `--delete`, which
deleted a folder the deploy had just added. On 2026-09-29 that briefly
removed `personal/`, and with a second push waiting it would have stayed
removed. `catch_up()` fast-forwards to the newest commit whose runtime files
match the live directory, and runs before the sync. Do not move the sync
back above it. A change to the script is tested with a fixture harness: a
bare origin, a clean clone behind it, a directory standing in for Coolify's
checkout and a `docker` stub, covering deployed, deployed-with-another-push-
waiting, not deployed, workflow-only, fetch failure and reset-underneath.

**`markOrphans` returns the runs it flipped, and each one is alerted.** A run
interrupted by a restart is the only failure that never reaches `onFailure` —
the process that would have run it is what went away — so `src/index.ts` sends
one alert per orphan on that workflow's own channel. Do not reduce it back to a
count: a workflow that takes a lock before doing work (the cross-poster flips a
Notion row to `Posting`) leaves that lock on, and boot is the only moment
anything knows. This was silent until a row sat half-posted for a day.

**A poster locks before it publishes, whichever source the post came from.**
`workflows/social/` splits the LinkedIn and Threads posters into sources
(Notion, the `social_posts` table) and publishers. A new source must give the
run loop the same four things — list what is due, lock one, load its posts,
record the result — and its lock must take the item out of what "due" returns
*before* anything is published, so a run that dies after publishing can never
post it twice. The table's lock (`lockRow`) reads and writes with no `await`
between them; keep it that way. A publish that may have gone through is an
`AmbiguousFailure` and is never retried. `growth-outbox` re-queues a failed
Growth post only after the failure was committed into its file — do not loosen
that to "the file says approved", or an AMBIGUOUS failure the write-back missed
gets posted twice.

**Step names must be stable and unique within a run.** They are the checkpoint
key. `ctx.step("send email")` inside a loop collides across iterations — use
`` ctx.step(`send email ${user.id}`) ``.

**Step results must be JSON-serialisable and under 256KB** to be checkpointable.
Larger or unserialisable results still display but re-run on resume.

**`verify` gets the raw body, and `secret` and `verify` are mutually
exclusive.** An HMAC recomputed over a parsed and re-serialised payload does
not match, so `src/server/app.ts` reads the body as text once and both the
verifier and the schema parse work from that string — don't reintroduce a
parse-before-verify. Declaring both `secret` and `verify` stops the boot,
because otherwise which one guards the route is a guess.

**Webhooks default to `respond: "async"`.** Most providers retry on a slow
reply. Only use `"sync"` when the caller genuinely needs the result.

**An async webhook is written to the `inbox` table before its 202, and only
settled when the run reaches a decision.** `src/core/inbox.ts`. Three things in
there are load-bearing and look like tidying opportunities. The lookup and
insert live in *one synchronous* `store.recordDelivery` — bun:sqlite is
synchronous and nothing between them awaits, which is the only reason two
identical requests arriving together cannot both pass the dedup check; put an
await between them and duplicates get through. A `skipped` outcome is settled
or left pending depending on `isShuttingDown()`, because the two kinds of skip
mean opposite things: one the shutdown caused has to survive the restart, one
`onOverlap` decided must not be resurrected. And recovery is a **replay, not a
resume** — the inbox row is what records the delivery, and a pending one often
has no run behind it to resume. The cost is that recovery is at-least-once;
that is the trade, not an oversight. A webhook's `dedupe` swaps the body hash
for the provider's event id and may widen the window — only ever with an id
behind it, since a day-long window on a body hash would swallow a genuine
second event that repeats the first.

**The inbox stores regardless of `CAPTURE_DATA`.** It uses `capture()`'s
`force` and the checkpoint ceiling, like step outputs, because it is functional
data — something fed back into a workflow — not observational. Wiring it to
`CAPTURE_DATA` would let a disk-space setting quietly switch durability off.
A payload that does not fit is *not* recorded at all rather than recorded
truncated, and the run still happens.

**Nothing in `src/core/alerts.ts` may throw out.** It is called from a run's
last breath, from the middle of a boot, and from a webhook handler that owes a
caller a 401 — a broken alert channel turning any of those into an exception
would make the alerting the outage. Every path ends in a `log.warn`. For the
same reason a bad `ALERT_CHANNEL` is a warning and no alerts rather than a dead
boot, while a bad `alerts: { channel }` in a workflow file *does* stop the boot:
that one is a typo in code, like an unknown credential platform.

**An alert is composed by the runner and sent out of the process, so it is
redacted on the way.** This is the same category as a workflow relaying a
provider error into Telegram — the error message that reaches an alert is very
often the URL that produced it, and Telegram puts the bot token in the URL. The
`redact()` call in `send()` is the last thing between an error string and a chat.

**The alert cooldown is stamped before delivery is attempted.** A channel that
is down therefore costs that one alert, not thirty minutes of retries against
it. That is the trade, not an oversight — and the counters live in shared state
under a *hashed* `@alert:` key because state is the one thing not redacted on
the way to disk, and a counter row has no reason to hold an error message.

**Boot alerts fire on the server path only** (`isServerBoot` in
`src/index.ts`). `loadWorkflows()` also runs for `bun run list` and
`bun run trigger`, and a person at a terminal watching an error scroll past does
not also need it in a chat.

**Pass `ctx.signal` into `fetch` and other cancellable calls.** The runner can
stop *waiting* on work that ignores it, but it cannot *cancel* it.

**`defineSecrets` returns a live proxy, not a snapshot.** Every property read
resolves the current value through the secret store, which is what makes a
rotated credential reach a running workflow. Two consequences. A value captured
at *module* scope — `const key = secrets.X`, or `tallySignature(secrets.X)` in
a trigger — is frozen in a closure at import and this cannot reach it; pass a
getter (`() => secrets.X`) for anything evaluated at import. And a value that
stops matching its schema does not throw: the proxy warns once and keeps the
last good one, because breaking a run over an operator's typo is worse than
running on the previous credential.

**A variable is not a secret, and the difference is redaction, not intent.**
`src/core/variables.ts` is a second store over the same environment base, for
configuration — board ids, chat ids, phone numbers. It exists because the
secret store registers everything it holds with the redactor (it cannot tell a
token from a hostname), so a board id kept there is scrubbed off every run page.
The cost is that this store's default is "not protected", and the compensation
is entirely at the write: a credential-shaped **name** is refused, a
credential-shaped **value** is refused, and a key that exists in the other store
is refused — in both directions. Both collision checks read their table
directly rather than through the in-memory map, because the CLI runs before
`loadSecretStore()` and an in-memory check there silently passed everything.
That was a real bug in the first version of this, caught by running it.

The one case that cannot be refused is a variable that a workflow *later*
declares with `defineSecrets`. `warnAboutSecretLookalikes()` runs after the
loader and says so every boot; don't make it an abort, because the deployment
is already running on that value and refusing to start would not un-store it.

**Variables load before secrets in `src/index.ts`.** They cannot collide, but
if one ever did — a row written before the guard existed, or by hand — the
encrypted, redacted value is the one that should be left standing in
`process.env`.

**Stored secrets are mirrored into `process.env`.** Integrations read their own
credentials from `process.env` inside their factories, so the store would only
cover workflow-declared keys otherwise. `loadSecretStore()` therefore has to
run in `src/index.ts` **before the loader imports a single workflow** — move it
after and a key that lives only in the store fails boot validation for a
credential that is actually present.

**The secret CLI runs before the loader, on purpose.** Setting a credential for
a workflow you have not deployed yet is the main thing the store buys you, and
`loadWorkflows()` would abort on that workflow's missing key first. It pays for
this by having no schemas — those are registered by `defineSecrets` at import —
so it does a tolerant import pass of its own that swallows every failure. Don't
"fix" that into the real loader.

**A credential is never returned by an HTTP route.** `GET /api/secrets` lists
names and timestamps; there is no read-the-value route, and adding one is not a
small convenience. `secret get` in the CLI masks by default and needs
`--reveal`.

**The encryption wire format in `src/core/crypto.ts` is load-bearing.** It is
base64(iv ‖ ciphertext) with a 12-byte iv, and OAuth tokens already in the
field were written that way before the file existed. Changing it needs a
version byte and a migration, not an edit.

**Losing the master key must not stop the boot.** Both the store and OAuth warn
and fall back to the environment on an undecryptable value. A deployment that
rotated its key and now cannot start is worse than one running on env vars.

**A workflow's "updated" time comes from a content hash, not the filesystem.**
`loadWorkflows()` hashes each file's source; `src/index.ts` records it in
`workflow_versions` and moves `updated_at` only when the hash changes. Do not
"simplify" this to `statSync().mtime` — a deploy is a fresh git clone, every
file gets the same checkout time, and the dashboard would report every workflow
as edited at the last deploy. The write lives in `index.ts` rather than in the
loader on purpose: loading workflows is a read, and `bun run secret` must be
able to run before any of it.

**Workflow names must match `/^[a-z0-9][a-z0-9-]*$/`** — they appear in URLs.

**A credential is stored secrets plus a grouping row — never a second store.**
Each field of `defineCredential("smtp", "main")` is an ordinary row in the
encrypted `secrets` table under a derived name (`SMTP_MAIN_PASS`), and the
`credentials` table holds only provider, folder, primary flag and last test
result. That is what makes redaction, rotation, the master key and the
cross-process refresh apply to credentials without being re-proven. Don't add a
second encrypted table; don't put a value in the `credentials` table.

**An unconnected credential warns, a missing secret aborts.** `defineSecrets`
still stops the boot. `defineCredential` cannot, and the reason is a chicken and
egg: the dashboard is where you connect it, and a server that refused to start
never serves that page. The compensation is in two places — the loader logs it,
and `runWorkflow` refuses the run with a clear error before anything executes.
Do not "restore consistency" by making it abort; do not remove the runner check,
which is the thing that keeps nothing running half-configured. An unknown
*platform* still aborts, because that is a typo in code.

**A provider's `secret: false` fields must not reach the redactor.**
`src/core/secret-store.ts` registers every stored value by default because it
cannot tell a token from a hostname. `src/core/credentials.ts` installs a
redaction policy **at module import** — before `loadSecretStore()` applies the
first value — that exempts fields a provider declared as configuration. Move
that installation into `initCredentials()` and it runs too late: the store is
already loaded, and a hostname registered once cannot be taken back out. The
index is also rebuilt inside `saveCredential` *before* the field writes, for the
same reason on the first save of a new credential.

**A connection test's message is redacted before it is stored or shown.** This
is not belt-and-braces. Telegram puts the bot token in the URL, so an
unredacted fetch failure prints the credential onto the dashboard and into the
database. `record()` in credentials.ts is the only path that writes
`test_detail`; keep it that way. A provider's `test` must also stay read-only,
free and fast — it answers "are these live", it does not exercise the client.

**Only one credential per platform is primary, and it overwrites env vars.**
A primary credential mirrors its fields into the bare names the built-in
integration reads (`SMTP_HOST`, not `SMTP_MAIN_HOST`), because that is what
makes connecting a platform on the dashboard reach `ctx.email`. The mapping is
recomputed from scratch in `syncPrimaryEnv()` rather than tracked incrementally,
and it remembers what the environment held so clearing the flag puts it back.
A stored value under the same name loses to the credential — deliberately, and
it is logged once when it happens.

**Nothing outside `saveCredential` may write a credential's field.** The CLI,
`PUT /api/secrets/:key` and the loose-secret form all refuse a key whose `owner`
column is set, and `DELETE` refuses too. Writing one directly goes around the
bundle's validation and leaves its "connected" state claiming something that is
no longer true.

**The dashboard renders a non-secret field's value and never a secret one.**
The rule is narrower than "no value ever comes back", because an edit form you
cannot read is not an edit form. A field the provider declared `secret: false`
is configuration and is rendered; a field that is a credential is never sent to
the browser in any view, and is never echoed back into a form after a failed
submit. `GET /api/credentials` reports which fields are *set*, never what they
hold.

**An empty field means clear it; an absent field means leave it.** That is what
makes "leave the password box blank to keep it" work — `src/server/app.ts`
drops empty *secret* fields before calling `saveCredential`, rather than
`saveCredential` treating empty as unchanged. Fold the two meanings together
and clearing an optional value becomes impossible.

## Adding a view

One file under `views/`, default-exporting `defineView()`. The loader finds it,
subdirectories included, and the watcher swaps it in without a restart — a view
only reads, so there is nothing to be caught half-applied.

It imports from `define.ts`. When it needs numbers its project already
computes elsewhere (a card, an agent's tool), it imports that project's `_`
file rather than a copy of the maths, or a new helper in `src/` that names the
project: `views/<project>/x.ts` may import `../../workflows/<project>/_y.ts`.
Only the same project's, and only `_` files.

```ts
import { bars, defineView, formatMoney, stats } from "../src/core/define.ts";

export default defineView({
  name: "spend",                 // lowercase, digits, dashes — it is a URL
  title: "Spending",
  description: "One line, shown on the Views tab",
  shareable: false,              // the default; see the invariant above
  refresh: 120,                  // seconds between background refreshes
  controls: { period: { kind: "period", default: "this-month" } },

  async load(ctx) {
    const period = ctx.period("period");
    const rows = ctx.sql<{ category: string; spent: number }>(
      `SELECT category, SUM(amount_cents - reimbursed_cents) AS spent
         FROM ${ctx.from("expenses")}
        WHERE deleted_at IS NULL AND occurred_on >= ?
        GROUP BY category ORDER BY spent DESC`,
      period.from ?? "0000-01-01",
    );
    return [
      stats([{ label: "Categories", value: String(rows.length) }]),
      bars({
        title: "By category",
        rows: rows.map((r) => ({
          label: r.category,
          value: r.spent / 100,                       // charts plot display units
          display: formatMoney(r.spent, "RM"),
        })),
      }),
    ];
  },
});
```

Panels: `stats` `bars` `series` `rows` `note`. On `ctx`: `table` `tables` `sql`
`from` `runs` `control` `period` `controls` `now` `isPublic` `link`
`shareLinks`. `link` is the share link serving the render (`{ label,
createdAt, lastUsedAt }`, null on the dashboard); `shareLinks()` is the view's
live links, labels only — a token is never readable after it is minted. Controls are
`period`, `select` and `search`, resolved from the querystring — which is what
makes a view bookmarkable and lets a share link carry the slice its sender was
looking at.

**Entry through a share link.** `entry: ["table", { table, label }]` on a
`shareable` view lets its links add, edit and soft-delete rows in exactly those
tables — the link page grows a tab and a form per table above the panels, and
rows are stamped `written_by: link:<label>`. The routes are
`POST /v/:token/rows/:table[/:id[/delete]]` in `app.ts`, registered beside
`GET /v/:token` above the auth block. Every one re-checks the link, the view,
`shareable`, *and* that `entryList(def)` still names the table, and answers a
bare 404 otherwise. They write through `rowFromForm` and the table client like
the Tables tab, never through anything the view file supplies. `views/baby/` is
the example.

**An app instead of the link page.** `app: { script: "./app.mjs", data(ctx) }`
on a shareable view makes its links open the view's own page instead of the
panels and generic forms — for a job those forms do badly (`views/split/`:
ticking who is in a bill, a live "RM 10.50 left to assign"). The dashboard
still shows `load()`'s panels. The server serves a shell with the theme
colours only (`THEME_CSS` — the dashboard's components would restyle the
app's own `.pill`s and `label`s), `window.VIEW = { base, label, title }`, and
the script inlined; the script reads `GET <base>/data` (`app.data()` with the
same read-only ctx as `load()`) and writes JSON to
`POST <base>/api/rows/:table[/:id[/delete]]`. Those three take the same
`entryTarget` checks as the form routes — link, view, `shareable`, `entry` —
and the same table client, in API units (cents, not "42.50"), answering
`{ row }` or `{ error }`. The script ends in `.mjs` on purpose: the view loader
and reload watcher read only `.ts`/`.js`, so it is neither taken for a view
nor counted as shared code, and it is read from disk per request. Render
anything a person typed through text nodes, never `innerHTML` — a group name
is typed by whoever holds a link. A view with an app gets **no** form routes:
`formTarget` answers 404 for it, because their error path redraws `load()`'s
panels — the dashboard's page — for whoever holds the link. That leaked a
household's bills to a trip friend's link before it was closed.

**`canWrite(ctx, change)` narrows what a link may write.** Asked by
`refusal()` in `app.ts` on every link write, form or JSON, after
`entryTarget`: `change` is `{ table, op, row, values }` (the live row for an
update or delete), `ctx.link` is set, and a returned sentence refuses with 403
(a throw refuses too, with the detail logged). It can only subtract — a table
outside `entry` never reaches it, and an allowed write still validates like
the Tables tab. Use it when a view's links are *people* who should touch only
their own part: `views/split/` refuses a write to a group its holder is not
in. Narrowing only in `app.data()` is not enough — the JSON routes take any
row id a script sends.

A `money()` column holds whole cents and a chart plots display units, so
convert before you build a point: pass ringgit to `value` and the formatted
string to `display`. An axis reading "120k" for a twelve-hundred-ringgit month
is the failure this avoids.

## Adding an integration

1. New file in `src/integrations/`, exporting a `createX(...)` factory and its
   interface.
2. Add it to the `Integrations` interface in `src/integrations/index.ts` and
   expose it as a **lazy getter** (`get x() { return (x ??= createX(http)); }`)
   so it costs nothing when unused.
3. Read credentials from `process.env` inside the factory, throwing a clear
   `"X is not set"` error, and add those names to `INTEGRATION_SECRET_ENV`.
4. Document the env vars in `.env.example` and the client on `ctx` in README.

Prefer `fetch` or the service's official SDK over heavy vendor packages —
image size is a core goal. Google Sheets deliberately signs its own JWT with
WebCrypto rather than pulling in `googleapis`.

## Adding a connector

A connector is one set of MCP tools a token can be granted. The runner's
own are built in: `ops` (`opsConnector` in `server/mcp.ts`) and `tables`
(`tablesConnector` in `server/mcp-tables.ts`). They need no credential, keep
their bare tool names, and are registered at boot in `app.ts`. A platform's
connector is the MCP side of a Credentials-tab entry. The entry says how to
log in; the connector says which tools a client gets with that login, and
how a grant can limit them.

A token carries **grants**: connector + credential (for a platform's) +
`read`/`full` + the connector's limits (`McpGrant` in
`src/core/mcp-tokens.ts`). It gets exactly the tools its grants bring, at
`/mcp/<id>`. A token minted before grants existed is read as the grant its
kind implied (`tokenGrants()`): an operations token as `ops`, a data-table
token as `tables` with its table list. So it keeps working unchanged, and
editing it on its page turns it into a grants token. Stored grants from before
the built-ins existed say `provider` instead of `connector`, and are read the
same way. The form, validation and tool list are all derived from the
connectors.

1. Write `src/connectors/<platform>.ts`, exporting a `Connector`
   (`src/connectors/types.ts`), and register it in `index.ts`. Its
   `provider` must be a key of `PROVIDERS`.
2. Write `limits.schema` as a strict zod object of lists. It must refuse an
   empty grant, unless "everything" is really what a grant on that platform
   should mean. Telegram requires a folder or a chat.
3. Tools are named `<prefix>_<name>`. If a token has two grants on the same
   platform, the credential's name goes in the middle
   (`telegram_work_history`).
4. **Enforce the limits inside each tool, before the call goes out.** Never
   fetch everything and filter it afterwards. Resolve whatever the model
   passed against the allowed set, and refuse anything outside it by name.
5. Pass `private: true` on every read. Return compact text under the transport
   byte ceiling. A failed connection tool logs only its name and the token's
   label, because the arguments can carry a chat name or a search phrase.
6. A `write` tool is only listed for a `full` grant. Adding one that sends as
   somebody's account is a decision of its own. The personal assistant's
   agent deliberately cannot send at all.

Credentials are read on every call (`credentialValues`), so a re-login on the
Credentials tab takes effect without a restart. A grant whose limits no longer
parse after a deploy brings no tools and logs a warning; it is never read
loosely.

**Every stored token has its own URL, `/mcp/<id>`** (`tokenPath()`). The
route in `app.ts` checks that the header is the token the path names, then
hands the request unchanged to the endpoint the token is for. That endpoint
checks the token again as usual. The id is not secret. The token never goes
in a URL: URLs end up in proxy logs, the debug request log and claude.ai's
organization connector list. The shared paths stay for existing clients and
for `MCP_TOKEN`, which has no id.

## Adding an agent

An agent is a project's own AI agent: a set of tools with its rules inside
them, and the instructions a client is handed with them. It is not a
connector. A connector is something the runner *offers* and a token picks
among; an agent is something a project *builds*, usually on top of its
tables, workflows and the chat log. So it lives in the project's folder, not
in `src/`, and a token is *for* an agent rather than given it beside other
things.

1. A file under `workflows/<project>/` whose default export is
   `defineAgent({ name, label, description, instructions, tools, profiles })`
   (`src/core/agents.ts`). The loader collects it with the workflows and
   swaps it on a reload; the Agents tab and the MCP tab's token form list it.
   Put the tools in a `_` file beside it. Like every workflow file, both import
   only from `define.ts`.
2. A tool is `{ name, description, access, inputSchema, run(args, caller) }`.
   Names are bare and must stay stable — a client's prompt names them.
   `caller.label` is who wrote a row; `caller.log` is the agent's logger.
   With no `ctx`, a tool uses `table(name)`, `startWorkflow(name, input)`,
   `workflowLoaded`, `workflowRuns` and `workflowIsLive` from `define.ts`.
3. **The rules go in the tool.** Refuse a recipient that is not already
   known, an id that did not come from your own tables, a write the agent
   should never make. A prompt asking the model to behave is not a rule.
4. **Logs name the tool, never its arguments.** A tool error is logged as
   `MCP tool <name> failed (token "<label>")`; throw a `ToolRefusal` to add a
   `logAs` that holds no words.
5. `profiles` names subsets for the things that drive it — `{ exclude: [...] }`
   or a list. `agentConnection(name, { label, profile })` hands a CLI a URL on
   127.0.0.1 and an in-memory token limited to that profile, enforced by the
   server; `agentTools(name, { label, profile })` is the same in-process.

Served at a token's own `/mcp/<id>` and at `/mcp/<name>`. A token for an
agent holds exactly one grant, the agent's (`validateGrants` refuses mixing
it with anything), and is refused at `/mcp` and `/mcp/tables`. `MCP_TOKEN`
does not reach an agent. A token minted with `audience: "assistant"` before
agents existed is read as a grant on the agent named `assistant`
(`tokenGrants`), so do not rename that one.

## Adding a platform to the Credentials tab

One entry in `PROVIDERS` in `src/core/providers.ts`. Everything else — the
form, the folder view, validation, the test button, the API — is derived from
it.

```ts
shopee: {
  label: "Shopee",
  blurb: "One line, shown under the name when you pick it",
  docs: "https://…",                       // optional link on the form
  fields: {
    partner_id:  { label: "Partner ID",  schema: z.string().min(1), secret: false },
    partner_key: { label: "Partner key", schema: z.string().min(20) },
  },
  envMap: { partner_key: "SHOPEE_PARTNER_KEY" },   // only if an integration reads it
  async test(v, signal) {
    const me = await probe(url, { headers: … }, signal, "Shopee");
    return `Authenticated as ${me.shop_name}`;     // shown on the dashboard
  },
},
```

Four things that are easy to get wrong:

- **`secret: false` is a claim about redaction, not just masking.** Mark a
  hostname, a port, an account id — anything you would want to read in a log —
  and leave it off anything that authenticates.
- **`test` must be read-only, free and fast.** It answers "are these
  credentials live". It is not a smoke test of the integration, and it must not
  send anything.
- **Check the failure body, not just the status.** Slack answers `200` with
  `ok:false` for a dead token.
- **Import heavy dependencies inside `test`.** SMTP does `await
  import("nodemailer")` so a dashboard that never tests SMTP never pays for it.

A field name that collides with another credential's derived key is refused at
save time; you do not need to reason about it, but don't remove the check.

## Settled architecture — do not drift

These were decided deliberately. Raise a trade-off before changing any of them:

- **Workflows live in the repo as files**, never rows in the database. This is
  why there is no code sandbox to secure.
- **The dashboard is read-only about what a workflow *is*.** No browser-based
  workflow editor — that is the weight we left n8n to avoid. There are exactly
  two exceptions and neither may grow into one. Credentials get a real form,
  added deliberately and gated behind `DASHBOARD_WRITE`; see the entry below.
  And any workflow can be **paused** from the list or its own page, which is a
  narrower hole than it first looks: it stores no configuration, changes
  nothing about what the workflow does, and can only ever subtract — the switch
  cannot start something whose file says `enabled: false`. So the file stays
  the authority on what a workflow is and whether it may run at all; the
  database only ever says "not right now". Adding a way to *turn one on* from
  the browser, or any other form on these pages, needs this decision taken
  again.

  The pause switch is not behind `DASHBOARD_WRITE` on purpose. That flag is
  about whether a browser may put a credential into the encrypted store; this
  is the same category as Run now, Resume and Replay, which have never been
  gated. `DASHBOARD_USER`/`DASHBOARD_PASS` is what covers all of them, and the
  compensation for an unauthenticated dashboard is that a pause is loud: warned
  on the way in, warned again at every boot, and counted on `/healthz`.
- **Single process, SQLite only.** No Redis, no external queue, no worker pool.
  The webhook inbox is a table, not a broker, and deliberately does not try to
  be one: it makes an *accepted* webhook survive a restart. Catching what
  arrives while the process is down needs a separate always-up receiver in
  front, which was considered and refused — it doubles what has to stay alive,
  breaks `respond: "sync"`, and held deliveries fail the freshness window
  Slack and Stripe put on their signatures. Provider retries cover that gap.
- **Checkpoints are memoised step results**, not deterministic replay.
- **`ctx.state` is durable and never displayed.** It survives run pruning on
  purpose; it is not part of run history.
- **Polling is at-least-once.** Items are marked seen after a successful run,
  never before, and a quiet poll creates no run record at all.
- **Secrets come from the environment, with the store layered over it.** The
  environment is still the base and still the only place the master key can
  live; `src/core/secret-store.ts` is an encrypted table that overrides it, so
  rotating a credential is a write rather than a deploy. A stored value beats
  an env value deliberately — the other order would make every rotation a
  redeploy again. The database also holds the *rotated* half of an OAuth
  credential, which by definition cannot live in an immutable env var.
- **The store's write surface is the CLI, `/api`, and — behind a flag — the
  Credentials tab.** This reverses an earlier decision, on purpose. The old rule
  was that a browser must not be able to break production, and a credential
  editor is exactly what would end that. What changed is who does the typing:
  when workflows are written by an AI coding agent, every other route into the
  store makes the agent handle the raw credential, and it lands in a transcript.
  The form is the only path where the value goes from a person straight into the
  encrypted store. `DASHBOARD_WRITE` keeps the old behaviour available as a
  deployment choice rather than deleting it — unset, every write route on the
  dashboard answers 403 and the tab is a read-only view. This is hygiene, not a
  boundary: anything that can read `.env` can decrypt the store regardless, and
  the flag should not be described as if it were access control.
- **No OAuth consent flow.** A refresh token is obtained by hand, once, and
  pasted into the environment or the Credentials tab. Building a browser
  redirect flow means sessions, a callback route, and parked half-finished
  consent — for a once-per-credential action. The connection test is not the
  thin end of this: it makes one read-only call with credentials that already
  exist, and never redirects anywhere.
- **Data tables: structure in code, rows in the database.** A table is a file
  under `tables/`; the Tables tab and `/mcp/tables` edit its rows and can never
  change its shape. This is the same decision as "workflows live in the repo as
  files", applied to the one kind of state that has columns — and it is the
  line that stops this becoming n8n's Data Tables, where the schema is rows in
  a database and the columns are edited in a browser. The cost is that adding a
  column is a commit and a restart; the benefit is that it is reviewable,
  revertable, and visible to whoever reads the repo.
- **Views: pages in code, sharing in the database.** A view is a file under
  `views/`; what it draws, what it reads and whether it may ever be public are
  all decided there. The database holds exactly one thing about it — the
  digests of the links that are live right now — and that is a decision that
  has to be revocable in seconds and therefore cannot be a commit. This is the
  same split as data tables (structure in code, rows in the database) and the
  same asymmetry as pausing (the database may only subtract). A browser-built
  dashboard, with panels and queries stored as rows, is the n8n shape this
  project exists to avoid, and it is what the Views tab must not become.

  **Entry (2026-11-14)** is the one widening, taken deliberately: a shareable
  view may name tables in `entry`, and its links may then add, edit and
  soft-delete rows in them. It was added so a family member can log a baby's
  feeds from a phone without the dashboard password, which also unlocks
  credentials and workflows. It stays inside this decision rather than
  beside it: *which* tables is code, the links are still the only thing in the
  database, and nothing about a table's shape is reachable. A link never
  touches a table its view does not name, and the dashboard cannot widen the
  list.

  **Apps (2026-11-16)** are the second widening, also deliberate: a
  shareable view may ship a browser script (`app`) that its links open in
  place of the panels. It was added because splitting a bill — tick who is
  in, type each share, see what is left — cannot be made out of a generic
  form a field at a time. It stays inside the decision the same way entry
  does: the script is a file in the repo, it reads only what the view's
  `data()` hands it, and it writes only through routes that re-check the link
  and `entry` and validate like the Tables tab. Nothing about it is stored in
  the database. An app is not a way round the panel set for the *dashboard*,
  which still renders `load()`.

  **`canWrite` (2026-11-17)** is not a widening: it lets a view *refuse* a
  link's write that `entry` would allow, and nothing else. It is code in the
  view file, asked per request, like `entry` itself.

  The panel set is closed — stats, bars, series, rows, note — for the same
  reason the MCP tool list is: every addition is weight carried by everything.
  A new panel kind has to be a shape the existing five genuinely cannot make,
  not a variant of one of them. And no panel field may be a function, because
  `GET /api/views/:name` serves the same panels as JSON; a formatter on a
  panel would fork the page and the API into two code paths that drift.

- **The MCP endpoint answers about runs, never about workflows.** `src/server/mcp.ts`
  serves operational data — what failed, what a run did, what a hook rejected —
  and deliberately has no tool that returns a workflow's definition. That is the
  n8n shape again: its MCP shipped workflow graphs, and reading one cost
  thousands of tokens of canvas layout to learn nothing a file would not say
  better. A workflow here is a TypeScript file, so an agent that needs to read
  one reads the repository.

  Every tool result is a compact text table under a byte ceiling, and the
  aggregates (`failures`, `hotspots`, `trend`) exist so nobody answers "what is
  broken" by pulling two hundred rows into a context window. Adding a tool means
  adding to a cost paid on every turn of every conversation, whether or not it is
  called — so the bar is a question asked often that cannot be answered by
  combining the ones already there. A routine that is just a *sequence* of
  existing calls is a **prompt**, not a tool: prompts are fetched only when run.
  Search is an argument on `runs` and not its own tool for exactly this reason.

- **An MCP token is a row, scoped, and stored only as a digest.** `read` tokens
  are filtered out of `tools/list` as well as refused at the call, so a token
  that cannot use a tool never pays for its description. Minting one needs
  `DASHBOARD_WRITE=1` *and* `DASHBOARD_USER`/`DASHBOARD_PASS` — stricter than
  the Credentials tab, because this form emits a credential rather than
  consuming one. Nothing anywhere returns a token's plaintext after the moment
  it is created, and nothing should start. Creating redirects like every other
  form — answering the POST with the page made each refresh mint another token
  (three from one create, 2026-11-05) — and the plaintext reaches that one GET
  through `handoffs` in `app.ts`: in memory, under a random handle in the URL,
  taken out by the first read and dropped after five minutes. Never put the
  token itself in the URL or the database to "fix" a lost hand-off; a lost
  one is a new token. The name is only a label (`renameMcpToken`); it is also
  `caller.label`, so rows written before a rename keep the old one.

  The dashboard reports **last used**, not "connected", and that wording is
  load-bearing: MCP over HTTP holds nothing open, so there is no connection to
  observe and a status dot would be inventing one. `set_secret` is deliberately
  absent for the same reason the Credentials form exists — see the store entry
  below.

- **One endpoint; a token's grants decide its tools.** A connections token
  gets only the tools its grants bring, so a chat about one account doesn't
  carry tools for every other platform. That is the same goal that once
  justified a separate path per surface, met by the token instead of the
  URL. A grant only *picks* among what a connector offers in code:
  this credential, this access, these limits. It never describes a call the
  server should make. Folder names and chat ids live in the token row, never
  in the repo.

- **An agent is the project's, and a token for one is for it alone.** The
  core knows "a project can define an agent" and nothing about any one of
  them: an agent's tools live in its project's folder, and nothing under
  `src/` names one (the one exception is `tokenGrants` reading old
  `assistant` rows). Mixing an agent with operations or an account in one
  token is refused, because an agent is an application with its own rules,
  not a capability — and its bare tool names would collide. The loop that
  drives an agent is never the runner's: there is no agent runtime here,
  only tools, and a CLI or a workflow's own code decides what to call.

- **A platform's fields and its test live in code.** `src/core/providers.ts`,
  not a browser form and not a database row. A test request the server executes,
  configured from a browser and stored as data, is configuration-as-code in the
  database — the n8n shape this project exists to avoid. Adding a platform is a
  few lines and a deploy, and that cost is the point.

## Verifying before you finish

1. `bun run check` and `bun run test` pass. `check` compiles all four loaded
   directories — `src`, `workflows`, `views` and `tables` — and `test/`. It did not always: `views/` and `tables/`
   sat outside `tsconfig.json` until a view read two fields off a query that
   never selected them and shipped a column of `NaNms` to the dashboard. If you
   add a fifth directory the loader reads, add it to `include` in the same
   commit.
2. `bun run list` shows the workflow you expect (this also proves it boots and
   that every declared secret is present). For a view, boot the server and open
   `/views` — a view that failed to load warns rather than aborting, so the log
   and that tab are the only places it shows.
3. Start the server and exercise the actual path — trigger the workflow, POST
   the webhook, open `/runs/<id>` and confirm steps and HTTP calls rendered.
   For a workflow that talks to real services, `bun run try -- <name>` first:
   it shows what the run reads and what it *would* write, without sending it.
4. If you touched anything storage-related, grep the API output and stdout for a
   known secret value and confirm zero occurrences. For the secret store that
   means `strings data/automator.db | grep <value>` as well — the table holds
   ciphertext, and a plaintext hit there is the whole failure. Check the `-wal`
   file too. For credentials, sweep every page and every `/api` route, and
   confirm a `secret: false` field is *not* redacted while its neighbours are.
5. If you touched the Dockerfile, `docker build` and run the container.
6. If you touched views, check both themes and a phone width — the charts are
   hand-rolled SVG, so a collided axis label or a table overflowing the page is
   only visible by looking. Mint a share link, open it with no credentials,
   then delete `shareable: true` and confirm the same URL answers 404.

Report what you actually ran. Do not claim a behaviour works because the types
compile.
