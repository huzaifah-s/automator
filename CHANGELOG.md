# Changelog

What changed, why, and what was traded away. Newest first.

Entries record the *reasoning*, not just the diff — `git log` already has the
diff. If a change settled a question, say what was settled and what the losing
option was, so nobody relitigates it from scratch.

## 2026-12-25

### The database is backed up every night, and each backup is opened again

Every row, stored credential and `ctx.state` value was one SQLite file on one
server with no copy we could find. `ops/database-backup` now encrypts a copy,
uploads it to a private bucket, downloads it and opens it. README "Backups" has
the restore steps.

**Encrypted with `SECRETS_ENCRYPTION_KEY`, not a key of its own.** The stored
credentials inside need that key anyway, so a second one would be one more
thing to lose without protecting anything more. The cost: the key must be kept
off the server, because the backup does not contain it.

**In a child process.** Copying and encrypting the file inside the server would
hold up every webhook meanwhile.

**Read back, not only sent.** A backup that uploads and does not open is the
usual way to find out there is none. It costs one download a night.

**Four things are left out:** chat messages, whose retention is a promise a
30-day-old copy would break; waiting webhook deliveries, which a restore would
run twice; and logs, steps and HTTP calls, which are history nobody restores for.

**Old backups go by count, not age,** so a month of failed nights cannot delete
the last good ones. Rejected: a lifecycle rule on the bucket, which works by age.

Rejected: Bun's own `S3Client`. It does not go through `fetch`, which is where a
practice run holds writes back. Rejected: the bucket we have, `r2:the-mantra`.
It is publicly readable, because Meta fetches media from it.

`public_url` on an R2 credential is now optional, since a private bucket has
none. `ctx.s3.put` still requires it.

### A workflow change that does not load is alerted, not only logged

The runner keeps the previous version when a changed file is refused, and said
so only in the container log, on the reasoning that whoever saved the file is
watching. On the server nobody is: the file came from a push, through a cron
job. One bad file also holds back every push after it, so this could last until
somebody wondered why their change did nothing.

### GitHub runs the type check and the tests on every push

They had to be remembered. Two tests are new: every workflow, table and view
loads, and a refused file is alerted.

**It reports, and does not gate the deploy.** Holding a push back until the
checks pass would turn a one-minute push into a several-minute one and make
going live depend on GitHub, which this server often cannot reach. The runner
already refuses a file that does not load.

## 2026-12-24

### Telegram connector: `telegram_send`, for a full grant, to the same chats

A client such as Claude can now send a message the user approved in the
conversation, as the account, to a chat the grant can already read. It is a
`write` tool, so only a `full` grant lists it; every read token is unchanged.

**Same boundary as the reads.** The chat goes through `needChat`, so a folder
grant sends only to chats in that folder, and anything else is refused by name.
Rejected: a separate send-only list, which would be a second boundary to keep
in step with the first.

**The same text to the same chat inside ten minutes is refused.** A client that
retries a call it thinks timed out would otherwise send it twice. The key is a
hash of the text, held in memory; nothing about the message is stored or logged.

**Plain text, no link preview, no media.** The text is sent exactly as written.
Maria's agent still cannot send: this is a token's connector, not her tool.

## 2026-12-19

### StudentQR relay: support can answer a sender who has no number

A swipe-reply now reaches a sender known only by their business-scoped
`user_id`, sent in Meta's `recipient` field instead of `to`. Closes the "not
built" line in the two entries below.

**In `ctx.whatsapp` an id is `{ userId }`, not a string.** Numbers are stripped
to digits before sending, and `MY.1349…` stripped to digits is somebody else's
phone number. Rejected: spotting an id by its shape inside the string, which
makes every caller's typo a guess about who gets the message.

**The id is kept in `ctx.state`, not on the Monday board.** The board maps a
message to a phone number and there is none. The record already existed for the
template fallback and lasts 7 days; Meta allows a free-form reply for 24 hours.
The cost is that these senders do not show on the board.

**The fallback template can be swipe-replied to** for these senders, because
its wa.me link is dead for them and it would otherwise be a dead end.

Meta's page does not say which Graph API version this needs; we send on v21.0
by default. The first real reply is what proves that part.

### StudentQR relay: a sender with no number gets the template fallback too

The 2026-12-17 change returned early for a sender with no number, before the
forwarded message was remembered. When support's own 24-hour window was closed,
`handOff()` found no record, sent no template, and the run failed (131047) with
the message reaching nobody. The record is now written first. The template's
wa.me link is dead for such a sender; the message still arrives, and a second
approved template without the link was not worth it for that.

**Correction to the entry below.** It says the 42 rejections were teachers'
messages. Rejected payloads are not kept, so that was a guess, and probably
wrong: both no-number messages accepted since came from "Meta BSUID Pinger",
Meta's own test sender, which asks for a reply to its `user_id` and says its
notices stop after that. Replying to a `user_id` is still not built.

## 2026-12-17

### StudentQR relay: a sender's phone number is optional

The relay's schema required `contacts[0].wa_id`. Meta has started sending
inbound messages without it (or with it as null). This matches the
WhatsApp-usernames rollout, where a sender can be known only by a
business-scoped `user_id`. Each such delivery got a 422 at the door, Meta
redelivered it for a day, and the teacher's message never reached support:
42 rejections by 2026-12-17, which showed up as repeated Telegram alerts.

Settled: every sender field in the relay schema is `nullish`, and a sender with
no number is still forwarded to support, with a line saying a reply cannot be
relayed back. No Monday item is made for them, since there is no number for a
reply to go to. Rejected: dropping messages that have no number, which loses a
person's message silently. Also not done yet: replying to a username-only
sender through Meta's `user_id` recipient. Nothing has needed it so far
(see the build-on-demand rule), so it waits until support actually hits one.

The 16 failed runs on 2026-12-14 (card status, badges, relay) were Meta's own
outage (`131000 Something went wrong`, `#2 Service temporarily unavailable`,
`is_transient: true`) and needed no change.

## 2026-12-10

### The demo, filled in: a sandbox, a seed, public MCP tokens and more to see

The first demo left the Agents, Credentials, Variables and MCP tabs empty —
the parts that most set this apart from a cron box — and had two
views. Now: eight more workflows (real rocket launches, space weather, 35-city
weather fanned out to child runs, rising GitHub repos, today in history, a
deep-space uplink that fails on purpose, a daily briefing), five more views,
and a `mission-control` agent.

**Chat platforms are a sandbox at the HTTP client** (`src/integrations/sandbox.ts`).
With `DEMO=1`, a request to slack.com, api.telegram.org or discord.com is
answered with the platform's reply shape and never sent; so is the credential
Test button's call. Rejected: a fake integration per platform, which would
miss `ctx.http` written by hand and every integration added later; and
leaving messaging out, which would hide credentials, the one thing the demo
most needs to show. Workflows keep their own copy in an `outbox` table rather
than the sandbox recording what it answered — the sandbox stays stateless, and
the copy is ordinary workflow code a reader can follow.

**Configuration is a seed rebuilt every boot** (`DEMO_SEED`, `demo/seed.ts`):
credentials and secrets are wiped and re-saved, variables set, MCP tokens
created with fixed values (`createMcpToken`'s `fixed` option, demo only).
Rejected: seeding once into the volume, which lets anything a crash or a bug
leaves behind live forever on a public box.

**MCP is partly open.** It was 404 because a token is a key to the runner.
Now the two tokens the seed publishes answer — one read-only over ops and
tables, one for the demo agent — at 60 calls a minute per address, and every
other id is still 404. What a visitor can reach with them is what the
dashboard already shows them, plus the agent's two writes, which run the same
workflows a click on the page runs. `config` lists credential names and
never values.

Sources rejected for the demo: Bluesky trending and Wikipedia's most-read
list (whatever is trending on a given day can be violent or political, on a
page selling a product), and open-notify's people-in-space (stale for months).

### A public demo: a second deployment anyone may open

To show somebody what automator does without handing them the real runner.
`demo/` holds its own workflows, tables and views: an ISS tracker, an
earthquake poll, a crypto swing alarm, a Hacker News radar, a guestbook form
and a pretend launch pad whose Go / Scrub links resume a run, all on keyless
public APIs and all feeding a Mission control view with a live map. The same
image runs it with `DEMO=1` and `WORKFLOWS_DIR`/`TABLES_DIR`/`VIEWS_DIR`
pointed at `demo/` (`docker-compose.demo.yml`).

Rejected: per-visitor copies, the way Close's demo works. Close demos a data
app, where each visitor needs their own inbox to play with. Here the point is
watching scheduled workflows do real work, and a copy per visitor would start
empty and run nothing; one shared runner that has been ticking for days shows
far more. Also rejected: demo workflows inside the real runner. One public
route would sit beside the real credentials, and one mistake in the guard
would expose them.

`DEMO=1` (src/server/demo.ts) is what makes the deployment safe to open: no
password, writes are an allowlist (Run now, Resume, Replay, webhooks), MCP
answers 404, and runs and hooks are rate-limited per IP. An allowlist and not a
denylist, so a route added later is refused until somebody decides otherwise.
It refuses to boot with `DASHBOARD_WRITE=1`. The compose file has no
`env_file`, so the real `.env` can never reach it.

In demo mode a browser that opens a webhook URL (a form, a Go link) is sent on
to the run it started, or to the workflow page when the hook rejected or
ignored the request, instead of being shown raw JSON. Only in demo mode: a real
caller of a real hook is a program and wants the JSON.

### Views: `map`, `form`, and links in tables

Built for the demo, but plain panel builders any view may use.

`map` draws points and tracks over a dotted world. The land mask is committed
(src/server/world-dots.ts, Natural Earth on a 2.5° grid, 3 KB) rather than
fetched from a tile server, so a view needs no network and no third party sees
who opened it.

`form` may only point at `/hooks/<path>` on the same runner, so a form is just
another webhook caller and the hook's `schema` and `filter` judge it. Rejected:
forms that write a table row directly. That would be a second write path that
skips validation.

A `rows` column with `href` links its cell, and only to a path on the runner or
an `https://` URL, so a `javascript:` URL in a row a stranger wrote prints as
text.

## 2026-12-04

### Ops: a daily check on the origin certificates, after they expired unnoticed

run.aidi.vision and books.aidi.vision went down on 2026-12-03 (Cloudflare 502)
because the Let's Encrypt certificate on the origin expired. Since 2026-09-24
those sites, and app.themantra.co, sit behind the Cloudflare Tunnel
`ai-division-coolify` (it was added because Cloudflare's US edge could not
reach the Contabo origin, which broke claude.ai connectors). The tunnel sends
everything to https://localhost:443, so Traefik's HTTP-01 renewal check never
reached port 80 and failed for weeks. The only trace was a line in the proxy
log, buried among renewal errors for long-dead names.

Fixed outside this repo: each tunnel site now has a route for
`^/\.well-known/acme-challenge/` to http://localhost:80, above its main route,
and all three certificates renewed.

`cert-expiry-alert` (workflows/ops) makes the next one visible. Every morning
it opens TLS to the origin for each site, the way Cloudflare and the tunnel do,
and sends a Telegram message on telegram:ai-division when a certificate has 14
days or fewer left, does not cover its name, or cannot be read. Traefik renews
at 30, so 14 means renewal has been failing for a fortnight. Silent otherwise.

It checks the origin, not the public name: through Cloudflare you only ever see
Cloudflare's own edge certificate, which is valid while the origin's is dead.
Rejected: discovering the sites from Coolify. That needs a Coolify API token
this runner does not have, so the list is in the file and a new site has to be
added there.

### Baby: Enfalac, and the formulas say which age they are for

Enfalac joins Nestlé NAN and Dutch Baby as a milk on `baby_feeds`. The three
formulas now read with their age range on the phone form and the view —
"Enfalac (0-12m)" — so once the baby passes twelve months the log still says
which stage of formula a bottle was.

Settled: **a new stage of formula is a new value, not a relabel.** When the
baby moves to a 1-3 year formula it gets its own value beside the 0-12m one.
Renaming `nestle_nan`'s label to "(1-3y)" instead would silently rewrite what
every earlier row meant.

The label lives in a new `valueLabels` option on `enumOf`, read by the
share-link form and its recent-rows list. Rejected: putting the range in the
stored value (`nestle_nan_0_12m`) — every row already logged would have
needed converting, for what is only a change in how the value reads. The
baby view keeps its own copy of the labels, as its header explains, so an
edit to `tables/baby/_shared.ts` does not stop the view hot-reloading.

Same day, a fix: the fourth milk broke the "Milk per day" chart, which drew
one series per milk and the series palette refuses a fourth (three colours
that stay apart under colour-blindness, by design). The chart is now two
series, **Breast milk** and **Formula** with every brand summed. Rejected:
raising the palette to four, which the palette's own note rules out, and
keeping brands as series by folding the rarer ones into "other", which
changes meaning as usage shifts. The brand stays on every feed row.

Then a second chart, because he wants to see the brands: **Formula by
brand** sits under it, one series per brand actually given in the last 14
days, biggest first. Only brands used are drawn, so three formulas fit the
palette exactly; if a fourth is ever used in the same fortnight, the
smallest fold into "Other formula" rather than the chart erroring again.

## 2026-12-02

### Posting without Notion: the posters read a queue table too, and the Growth repo feeds it

The LinkedIn and Threads posters only ever read approved rows from Notion, so
every post had to become a Notion row first — written by Claude from the
Growth repo, with images uploaded to Notion by hand-run curl. Posting now
does not depend on Notion.

Each poster is split into **sources** and a **publisher**
(`workflows/social/`, the two posters moved there with their names unchanged):

- `_notion.ts` — the Notion source, unchanged in behaviour.
- `_post.ts` — the new `social_posts` table (`tables/social/posts.ts`) as a
  source: due approved rows, a lock that is approved → posting in one
  synchronous SQLite stretch, and the write-back.
- `_linkedin.ts`, `_threads.ts` — the publishing code, moved out of the
  workflow files untouched apart from a `dryRun` option.

Anything can write a row: an agent over MCP (`add_row`), a script through
`social-post-intake` (`POST /hooks/social-post`, which checks the limits so a
bad post is a 422 now rather than an alert later), or `growth-outbox`, which
reads approved, due post files from huzaifah-s/growth, copies their images to
R2 (the repo is private and Threads fetches by URL), and commits the result
back into the file. A Notion outage no longer holds up queued posts: the poll
returns the queue's rows and logs the Notion error, and only throws it when
the queue is empty too.

Settled along the way:

- **Braintree files need `outbox: true` as well as `approved`.** Braintree's
  rule is that Huzaifah posts its posts himself unless he asks, and an
  approved Braintree file has meant "ready for me to post by hand". The flag
  is the ask; `brands/me/` needs none.
- **The Growth sync queues a file only once it is due**, not on approval. Edits
  before post time then need nothing, and images sit on the public bucket for
  minutes, not days. The losing option kept a row in step with the file from
  approval onwards, which needed cancel and update paths for every edit.
- **A failure the file has not been told about is never re-queued.** A failed
  Growth row is queued again only after its failure was committed into the
  file and the file was then set back to approved — an AMBIGUOUS failure that
  the write-back missed would otherwise be posted twice.
- **The webhook takes image URLs, not uploaded bytes.** A delivery's body is
  stored as the run input and in the inbox; base64 images do not belong in
  either.
- **A queue row's poll id carries its `updated_at`**, so a failed row set back
  to approved is new to the seen-set. Notion items keep the bare page id they
  always had — changing it would re-emit every remembered row once — which
  means a Notion row re-approved after failing still waits until its id ages
  out of the last 500. Not fixed here.
- New `github` platform on the Credentials tab (fine-grained token).

## 2026-11-17

### Split bills: a share link is a person, and sees only their groups

The first cut kept share links and People as two lists joined by spelling: a
link labelled "Zahidah" opened as the person named Zahidah, if somebody had
typed her in by hand. Making a group meant adding people who already had
links, and a link whose label did not match anyone ("Abang") opened as
nobody, so its holder picked themselves on every bill. And every link saw
every group, so a trip friend's link showed the household's groceries.

Now a link is a person. It opens as the person whose **Share link** column
(`split_people.link`, new) names its label, or else whose name matches it. A
link that is nobody yet adds its holder to People on first open; if People
has somebody no link opens as yet (links made before this change), it asks
"Who are you?" once and writes the label onto the person picked. A link may
only claim somebody no other link opens as. Links nobody has opened are
offered in "Who's in it" — but only while everyone on People has a link,
because until then "Abang" may be Huzaifah, and offering both would split
bills with him twice.

A link sees only groups its holder is a member of or has money in, and the
bills, payments and balances inside them; the dashboard still sees all. That
is enforced on writes too, through a new generic hook:

- **`canWrite(ctx, change)` on a view** — asked on every share-link write,
  after the `entry` checks, with `ctx.link` set. It returns a sentence to
  refuse. It can only subtract.
- **`ctx.link` and `ctx.shareLinks()`** — which link is viewing, and the
  view's live links, by label. Never a token.
- **A view with an app has no HTML form routes** (404). Their error path
  redraws `load()`'s panels for the link holder, and testing this showed that
  page listing the household's bills to a trip friend whose write had just
  been refused.

A group with nobody ticked still counts everyone, as before, but is now
flagged under "Needs fixing": since every link adds its holder to People,
"everyone" now includes every friend ever given a link.

*Settled:* the identity is the link's **label**, not its id. A re-minted link
with the same label is still the same person, and the Share link column is
readable and editable on the Tables tab. Claiming happens from the link
itself — no link can set another link's person — so a friend's link cannot
make "Abang" open as someone else.

### Split bills, and two widenings it needed

`views/split/` is a Splitwise for the household and trips: groups with
members and a usual split, expenses split equally / by % / by RM among ticked
people, "pay someone back", and settle-up suggestions that use the fewest
payments. Its share links open a phone app (`views/split/app.mjs`) rather
than the generic entry forms.

Two generic pieces came with it:

- **`oneOf(table)` columns** — a dropdown of another table's live rows, so
  people and groups are added from the phone rather than by commit. Stored as
  the name, not an id: readable in SQL, at the cost that a renamed row orphans
  its old values (accepted on an update that leaves them alone, refused on a
  new write). `linkDefault` opens the form on the link holder.
- **View apps** (`app` on a view) — a browser script a share link opens in
  place of the panels. The generic forms were tried first, with the split
  typed as text ("Huzaifah 70%, Zahidah 30%"); it was correct and nobody could
  use it. The app reads only what the view's `data()` returns and writes only
  through JSON routes with the same checks as the form routes. See AGENTS.md,
  "Settled architecture".

*Settled:* Home's "who owes whom" adds up each group's own settle-up list per
pair, rather than simplifying across all groups at once. The global version
can route a debt through a third person in another group, so the number on
Home was not what settling the groups costs (RM 10 shown, RM 30 needed).

## 2026-11-14

### LinkedIn: a poster and a token reminder

`linkedin-poster` is the Threads poster's twin for Huzaifah's own LinkedIn,
through the official self-serve Posts API (Share on LinkedIn + OpenID
Connect). It works the same way: a Notion database of Approved rows, the row
locked before anything publishes, and an ambiguous publish never retried. The
page body is one post rather than a chain, images are uploaded through the
Images API rather than linked, and the text is escaped because `commentary`
is "little text", where a stray bracket can cut the post short.

The token goes in a new `linkedin` credential, not `defineOAuth`. Self-serve
apps get a 60-day token and no refresh token, so there is nothing to refresh:
a person makes a new one and pastes it in. `linkedin-token-alert` asks
LinkedIn when the token expires (it needs the optional client id and secret)
and sends a Telegram nudge at 7, 3 and 1 day(s) left. *Considered:* Unipile or
other cookie-based APIs. They give DMs too, but cost about €49 a month for one
account and risk LinkedIn flagging the profile. Posting is all this needs.

## 2026-11-05

### One create is one token, and a token can be renamed

Creating an MCP token answered the POST with the page, because that response
was the only place the plaintext could be shown. Refreshing it posted again,
so one create on the dashboard became three tokens, two of them never used.
It now redirects like every other form, and the plaintext crosses to that
GET through a one-time in-memory hand-off under a random handle — taken by
the first read, dropped after five minutes, never in the URL or SQLite. The
create form also ignores a second submit. *Considered:* an idempotency key
on the form — it stops the duplicate, but the refresh would still need the
plaintext it cannot have.

A token's page now has a **Name** field beside its access. Only the label
changes; the secret and URL stay, so nothing needs pasting again.

### The last of the assistant leaves `src/`

`src/core/scorecard.ts` and `src/core/chat-link.ts` were the personal
assistant's, through and through — its tables, its targets, its Wednesday and
Sunday card, WhatsApp's `@lid`s — and sat in the core only because a view
reached the scorecard through `define.ts`. They are now
`workflows/personal-assistant/_scorecard.ts` and `_chat-link.ts`, and nothing
under `src/` names the assistant except the legacy `assistant` token audience.

- **A view may import its own project's `_` files.** `views/<project>/` can
  import `workflows/<project>/_*.ts`, so the scorecard view, the card and the
  tool still call one `scorecard()`. *Considered:* keeping the period and
  headline maths as a generic core helper and having the project register its
  measures for the view to look up by agent name — it keeps "views import only
  `define.ts`", but adds a mechanism one project uses, and the view would still
  depend on the project, just by a string. The view watcher now hashes those
  project `_` files too (`hashViewShared`), so an edit to `_scorecard.ts` stops
  view reloading until a restart instead of serving new view code on the old
  copy; a project with no views is left out, so its helpers do not.
- **`moveChat`** (`define.ts`) is the one generic piece `_chat-link.ts`
  needed: it refiles one chat's messages under another, dropping duplicates.
  What counts as one person stays in the project.
- **`claude-code.ts` is generic.** Its comments no longer describe live Maria,
  a tool name's `mcp__<server>__` prefix is stripped whatever the server is
  called, `askClaude`'s empty home is `claude-ask` (was `maria-ask`; nothing
  is kept in it, so an old one in the temp dir is just left behind), and the
  developer-only own-login switch is `CLAUDE_OWN_LOGIN=1` — **rename
  `ASSISTANT_LIVE_LOGIN` in any local launch config**; it is never set on the
  server.

### Agents: a project's own AI agent, out of the core

The personal assistant's MCP tools — about 3,000 lines written for one
person's assistant — lived in `src/server/mcp-assistant.ts`, with a JSON-RPC
router of their own at `/mcp/assistant`. That is the shape rejected earlier
for a `/mcp/reka`: the core encoding one setup. They now live in
`workflows/personal-assistant/`, declared with `defineAgent` (`agent.ts`,
tools in `_tools.ts`), and `src/core/agents.ts` knows only that a project
can define an agent. The writer, the second reader and the replay test moved
with them, since they import the tools.

- **An agent, not a grant box.** The first plan served the assistant as one
  more grant, ticked beside Operations, Data tables and Telegram. Those are
  what the runner *offers*; the assistant is something *built on* things like
  them, with its own rules in its tools (no send tool, drafts only to known
  chats). So a token is *for* an agent — one grant, never mixed — and the
  dashboard has an **Agents** tab listing each one, its tools, profiles,
  tokens and in-process connections. *Considered:* giving the model the raw
  tables and Telegram instead of the tools — it deletes every rule that makes
  the assistant safe.
- **No agent runtime.** The loop stays whatever connects: Claude Code spawned
  by a workflow (`agentConnection`, an in-memory token limited to a profile),
  a workflow's own code (`agentTools`), or an MCP client. *Considered:* an
  in-process loop on an SDK — it needs an API key and per-token billing where
  Claude Code runs on the subscription, and adds dependencies.
- **Nothing for existing clients changes.** One router serves agents at a
  token's `/mcp/<id>` and at `/mcp/<agent>`, so `/mcp/assistant` is an alias.
  Tokens stored as `assistant` with no grants are read as a grant on the
  `assistant` agent; the tool lists, read and full, are byte-identical to
  before, and live Maria's 27 tools too. *Traded:* `MCP_TOKEN` no longer
  reaches the assistant — the way back in is the runner's, not an agent's —
  and a failed assistant tool's log line no longer carries the refusal text,
  which could hold a chat key, unless the tool throws a `ToolRefusal`.

## 2026-10-28

### A compose-only commit stops asking for a deploy that already happened

81876f5 and 539370b changed `docker-compose.yml` and nothing else, and both
were deployed — yet "A deploy is waiting — 539370b" kept arriving every half
hour. `pull-workflows.sh` proves a deploy by hashing the changed files against
the deployed directory, and Coolify rewrites `docker-compose.yml` there, so a
commit with no other file left it nothing to check. "Cannot tell" alerts by
design, and nothing ever moved the clean clone past the commit, so it said
the same thing forever.

- **Coolify's own record answers it.** A Compose deploy tags the image it
  builds `<uuid>_<service>:<commit>` in the compose file it writes, and puts
  `SOURCE_COMMIT` in the `.env` beside it. When the diff has no file to hash,
  the script reads that commit, and the deploy counts as done if the waiting
  commit is that one or an ancestor of it. Neither record there still means
  "cannot tell" and an alert. *Considered:* comparing the container's creation
  time with when this clone fetched the commit — it needs no Coolify detail,
  but a deploy that was already building when the push landed would count as
  having carried it. *Traded:* it relies on a Coolify detail that an upgrade
  could change, and if that happens it falls back to the old alert, not to a
  silent pass.
- Only as a last resort: the file hashing that already worked stays first, so
  every commit it could answer before is answered the same way.

## 2026-10-25

### Maria stops nagging, and WhatsApp leaves her

He wanted the reminders, digests and scheduled cards gone, and WhatsApp off
Evolution API: he is building Close, his own tool for WhatsApp, and will use
that instead.

- **Nothing on a schedule but the copying.** `personal-assistant-chat-pass`,
  `-lessons-review`, `-tidy-lessons` and `-eval` say `enabled: false`; the
  hourly routine (digests, questions, follow-up offers) is switched off at
  claude.ai, since it runs on his other account. Live Maria still answers
  when he messages the bot, and her drafts and tasks still come as cards.
  *Considered:* retiring Maria whole — he chose to keep her on Telegram and
  Notion. *Traded:* nobody watches his chats for him any more.
- **No WhatsApp.** `sync-chats` reads Telegram only; `find-chat`,
  `learn-style` and `_whatsapp.ts` are deleted (they only read Evolution);
  the `find_chat` tool is gone; `draft_reply` refuses a WhatsApp chat and a
  Send on an old WhatsApp card fails with a reason instead of trying. The
  WhatsApp rows in `people` and the messages in the chat log stay until the
  log's own retention drops them. `ctx.evolution` itself stays in
  `src/integrations/` — it is a general integration, not Maria's.

## 2026-10-08

### The server reads his chats one at a time; "smarter" is a number; lessons are tidied nightly

The review of how Maria is built found the hourly routine doing eight jobs
in one long session — a 640-line playbook, 36 tools, every lesson, then
dozens of tool results — so a draft got a sliver of its attention; that
nothing could say whether a change made her better before it shipped; and
that lessons only piled up (three said "no kau/aku with work contacts").

- **The chat pass.** `personal-assistant-chat-pass`, every five minutes,
  gives each chat where somebody wrote last one Claude call with only that
  chat in front of it (`src/server/assistant-writer.ts`) and applies the
  JSON decision through the assistant's own tools, second reader included.
  It also revises drafts live Maria did not get to. Group messages that
  neither reply to him nor name him are skipped by code. While it is on,
  `waiting` tells the routine to leave drafting and sorting alone, and the
  playbook skips steps 4–5. *Considered:* moving the whole routine into
  automator — not yet; learning, notes, To Do work and digests stay with
  the routine until the replay test can grade them too. *Traded:* more
  Claude calls on his plan (capped at 200 a day) for drafts that arrive
  within minutes instead of at the top of the hour.
- **The replay test.** `personal-assistant-eval` replays past moments —
  drafts he corrected or took, messages he answered himself, group
  messages he let pass, chats he re-sorted — through the writer as things
  stood then, and a fresh Claude grades each draft against what he really
  sent. `baseline` is what she actually did, so a change is held against
  the system that produced the corrections. On made-up chats: baseline
  20%, the new writer 50%. A courtesy reply of his ("ok thanks") left
  undrafted is not a miss. Variants are code; nothing written is kept.
- **The nightly tidy.** `personal-assistant-tidy-lessons` merges lessons
  that say the same thing (within one chat or everyone, one kind; never
  style or scorecard), retires the old ones and sends a card with ↩ per
  merge. Contradictions come as a card for him to settle. *Considered:*
  gating each tidy on the replay test — refused for now as ~60 calls a
  night; the undo button is the safety net.

### Maria keeps every correction on a draft, and his own messages for 90 days

He had to say the same thing three times in ten minutes (Haziq, Telegram;
Arief, WhatsApp): "no kau/aku", "no AI Division", "too short".

- **A revision sees every version and every comment.** `thread` now ends
  with the chat's drafts from the last three days, oldest first, each with
  what he said about it. Before, a revision saw only the comment that
  started it; "too short, like before" brought back the first version,
  with both things he had struck out. Live Maria's "last exchanges" also
  include drafts and his comments on their cards, which are not notes and
  were missing.
- **She learns from a comment at once.** Learning from draft comments was
  the hourly run's, so "no kau/aku" said on Haziq's draft did not reach
  Arief's draft a minute later. Live Maria now `learn`s a comment about how
  he writes (source comment, from_drafts), for everyone unless it is about
  one person. *Traded:* more lessons, some of them narrower than the hourly
  run would have made them; the Sunday review prunes.
- **His own messages are kept 90 days** (`CHAT_LOG_OWN_RETENTION_DAYS`),
  theirs still 14. This reverses the "refused" above: he chose it, because
  a draft copies how he writes and a chat he last wrote in weeks ago had
  none of his left. `record` drops anything past its window, so a reader
  cannot keep more by accident.
- **`find_chat older: true`** reads a 1:1 WhatsApp chat already in
  `people` again, for messages the sync never saw (it only takes what is
  new since its last look) — the way history from a WhatsApp re-link with
  Evolution's "Sync Full History" reaches the log. `thread` suggests it
  when it holds fewer than three of his messages. Arief's chat had one
  message, his from 25 Sept, because Evolution only has what arrived after
  it was linked.

### Live Maria is always Opus; she learns how he writes; she offers follow-ups

- **Opus for every live answer.** Sonnet took the short ones a few seconds
  faster, and answered "can you read things there?" without checking
  anything. He chose the slower, smarter answer (~10–15 s). *Traded:* speed
  and more of his plan's usage per note.
- **Style lessons.** `personal-assistant-learn-style` (hourly 09:25–22:25,
  four chats a run, `always` first) reads his own last messages in a chat
  from WhatsApp or Telegram — months back, not just the 14-day log — and
  has Claude Code (no tools, his subscription) write one line on how he
  writes there, kept as a `style` lesson that `thread` shows above the
  chat. Relearned after 30 days. For Faiz: casual Malay mixed with
  English, "salam En. Faiz, apa khabar?", "tq en faiz!", lowercase, no
  emoji. *Considered:* keeping older messages in the log — refused, the
  log's promise is that it forgets after 14 days; a derived line is not a
  message.
- **Follow-up offers.** `awaiting` lists chats where he wrote last and
  nobody answered; `offer_followup` puts a card to him (2 days / 1 week /
  2 weeks / no need). The tap is applied by the bot at once: a loop
  waiting on them, due that day, and a To Do task for the same day
  (`create-task` with `announce: false`). He asked to be asked, not to have
  them made. Once per chat per 14 days, three an hour; "no" and the times
  he picks go to `outcomes` to learn from.

### Maria can find a chat she has not seen, and remembers the conversation

His 20 minutes trying to get a draft to Faiz (8 Oct) showed three gaps.
The sync only knows chats with a message since it started, so somebody he
last wrote to weeks ago did not exist for her, and Evolution has no address
book, so "I added his contact" changed nothing. When he then wrote to Faiz
himself, the chat arrived as a bare number and her search for "Faiz" found
nothing. And with only her last 8 lines of the conversation, cut at 400
characters, she contradicted what she had said minutes before.

- **`find_chat`** pages through every chat Evolution holds (348 today, not
  the ~100 the sync looks at) by name or number, and brings the match into
  `people` with its last 14 days of messages, a hidden id kept under its
  number like the sync does. *Considered:* drafting to any number the model
  passes — refused, because a number in somebody's message must never
  become a recipient. A number he never chatted with is accepted only when
  it is written in one of his own notes, which the endpoint checks.
- **An empty `people` search lists the unnamed chats**, newest first with
  their newest line — the person he means is usually the one he just wrote
  to — and live Maria's prompt says to look there, name the chat, and say
  plainly what she can and cannot see.
- **Live Maria gets the whole day's exchange**, up to 30 lines and 14k
  characters, her answers nearly whole (they carry the drafts he reacts
  to). Asking her to text, tell, ask or send somebody now goes to Opus, like
  "draft" always did.

### Maria decides, and asks only what she can't work out

In the 24 hours to 8 Oct she sent about 30 "Is X important?" cards. Most
were obvious from the chat — family groups, alumni groups, broadcasts,
promos — and about 60% came back "ignore". Two "who is this hidden number?"
cards showed nothing he could recognise.

- **She sorts chats herself.** `update_person` with a priority and a
  one-line `reason` is her call: `people.priority_by` maria, and a row in the
  new `sorting` table. A priority from him cites the question or note he
  said it in (`answer`), so she cannot pass her guess off as his. Hers is
  refused on any chat he set — and a priority with no `priority_by`, from
  before the column, counts as his.
- **One "🗂 I sorted these" card per run**, sent once the run has logged its
  end (or ten minutes after its last call), with her choice, her reason, a
  quote for a person she could not place, and a row of buttons per chat (✓
  on hers). No tap: her choice stands. Past ten chats the rest are named in
  a line. *Considered:* sending it as soon as she sorts — calls a few
  minutes apart arrived as several cards, the thing this replaces.
- **His changes are feedback.** A tap that changes her call, a priority he
  gives in words, or a change on the dashboard (her newest call no longer
  matches the priority — `deliver-cards` checks every minute) sets
  `sorting.answer`; `outcomes` lists it until `learn from_sorting`. A tap
  that agrees makes the priority his and is not a correction.
- **`ask` won't ask how important a chat is at all**, refuses an automated
  sender (every message a business template) and a person nobody has a
  note on who has written no words — the hidden-number rule, widened.
- **A question budget: two an hour about chats (and anything else), two
  about To Do tasks.** She runs hourly and sorts chats herself, so a
  question is for what only he knows; two fit on one card a run, and a
  separate budget for tasks keeps one kind from crowding out the other.
  *Considered:* a daily cap — an hourly one is what keeps a single bad run
  from becoming a screen of cards, which is what he complained about.
- `linkChats` keeps his priority over hers and moves `sorting`; `run_log`
  counts chats sorted; `questions` shows a note's quote in full, so a reply
  to a card of ten chats lists all ten.

### Maria has a brain: facts and loops, kept apart from lessons


On 7 Oct she asked who his account manager was, who a client's product owner
was and who his business partner was — some of which he had already told
her. Lessons say how to act, not what is true, and `people.notes` mixed "who
this is" with "what is pending", so facts drifted and loose ends scrolled out
of the 14-day window.

- **Three memories, one job each.** `lessons` (how to act) stays; `brain` is
  what is true — one line per fact, topic me / work / project / person /
  preference — and `loops` is what is in flight, waiting on him or on them,
  with its chat or task and due date. `people.notes` shrinks to who the chat
  is. A fact in `lessons` would be followed as an order, and a pending thing
  in `notes` was never closed; that is why they are separate tables rather
  than more columns.
- **Replace, don't append.** `remember` takes `replaces` and retires the old
  fact with the reason, and `brain` says when it passes ~12k characters
  (~3k tokens, read every run). *Considered:* a free-text profile document.
  One row per fact is what lets `/brain` show it, a reply correct one line,
  and a correction leave a trail.
- **Loops know when to nudge.** `loops` marks overdue ones and ones waiting
  on them for two days; `update_loop nudged` holds the next nudge for two
  more days, so the same chase is not drafted every hour. `now` counts the
  ones due for the digest, which has an "Open loops" section, and `/now`
  lists the ones he owes. Loops move with `linkChats`.
- **`/brain`** shows him everything she believes, grouped by topic and split
  across messages past one screen. A reply is a note marked as a correction
  to the brain (the card is longer than a quote, and she has it whole).
- `run_log` counts facts, loops opened and loops closed, measured by the
  server like the rest, for the scorecard.

## 2026-10-07

### Everything Maria sends is laid out for a phone

The user's verdict on the night digest: "not structured, hard to see on
Telegram" — and it was one block of nine run-on lines. Then, asked who two
hidden numbers were with nothing but "Hidden number" on the card: "at least
attach some texts from them". Both are formatting the model was left to
improvise, so both moved into code.

- **A few marks, rendered once.** Everything the assistant writes to him —
  briefs, digests, question cards, task cards — goes through `rich()` in
  `_bot.ts`: `# heading`, `- bullet`, `> quote`, `*bold*`, `_italic_`, and
  `[[Task title]]`, which becomes a link to the task's Notion page. Escaped
  first, so the text can only gain those tags. *Considered:* letting the model
  write Telegram HTML. One unbalanced tag and Telegram refuses the message.
- **`digest` is its own tool.** The model passes items per section; the
  endpoint writes the title, the headings and the bullets, keeps five per
  section ("+N more"), and drops empty sections, so every digest looks the
  same. It also owns "already sent today", which `brief` used to rely on the
  model to prefix. `brief` refuses a digest.
- **Cards quote the chat.** `ask` about a chat and `draft_reply` store their
  latest messages (two at most, one line each) in a `quote` column, and the
  card shows them. `ask` about a `@lid` chat with no words at all is refused
  — there is nothing he could recognise. *Considered:* reading the chat log
  from `deliver-cards`. The log is deliberately not on `ctx`; two lines on a
  row the assistant already writes is the smaller leak.
- **Business messages have words.** WhatsApp template, interactive, button
  and list messages were stored as an empty "[template]", which is why those
  two numbers had nothing to show. The title and body are now the text.
- **`withdraw_draft`.** A draft he said was not his ("Hariz is asking Amin")
  sat in `revise` for seven hours and was listed in the digest, because the
  only way out of `revise` was a new version. Withdrawn drafts say so on the
  card and lose their Send; his comment still reaches `outcomes`.
- **Closing an open question drops it**, and its card says it is no longer
  needed, instead of waiting for an answer forever.

Then four more he agreed to the same night:

- **Questions expire after two days.** `deliver-cards` closes them with
  `expired_at`; the card says so, and the next digest lists them once.
  *Considered:* reminding him instead. A question nobody answered in two days
  was not worth his attention, and a reminder makes it two cards.
- **Sunday lessons card** (`personal-assistant-lessons-review`). The
  assistant turned "show me their texts" into "say nothing about hidden
  numbers" — a lesson it would have followed forever, visible only in the
  table. Each lesson now gets a 🗑 (↩ to undo). The card carries its lesson
  ids in its own buttons, so the bot redraws it without storing which card
  showed what.
- **"Open chat" on a draft**, where a link works: wa.me for a number, t.me/c
  for a Telegram supergroup. `tg://user` was left out — Telegram refuses the
  whole message when the person's privacy settings refuse the button.
- **`/now`** answers from the tables at once. *Considered:* firing the
  assistant for it. A run takes a minute or two and can say more, but "what
  needs me" is in the tables already; the instant answer is the point.
- A reply to a card with no row behind it (the lessons card) now quotes that
  card's text in the note, so the assistant knows what it is about.

### Maria can fix and trash her own tasks, starts on time, and sorts chats on one card

All four came from one afternoon of messages to the bot. Maria made a task, and
drafted a reply as the user, from a group message that asked somebody else
(Amin) to look at a server error. She then could not remove the task. Five of
the user's notes waited for the next hourly run, one of them 25 minutes. And
about ten "is this chat important?" questions arrived as ten cards.

- **`trash_task`, and `update_task` takes a title.** Both reach only tasks
  with a `created` row in `task_work`, and they find the task through that
  row rather than the mirror, so a task made two minutes ago can be fixed
  straight away. Trash is Notion's (30 days, restorable), never a delete. The
  reason the user gave is put in `outcomes` as a `deleted` outcome, so it
  becomes a lesson. *Considered:* letting her trash any task he asks about.
  Declined for now, for the same reason she cannot mark tasks Done: his own
  tasks stay his until he decides otherwise.
- **An early start asked for during the two-minute cooldown is owed, not
  dropped.** `deliver-cards` already runs every minute, so it makes the owed
  start once the cooldown is over, with every queued reason in one fire.
  *Considered:* waiting until the running session calls `log_run`. That is
  safer against two sessions overlapping, but a session that dies without
  logging would hold every note until the hour.
- **Replies say who they answer.** `waiting` gains a "replies to" column and
  `thread` prints `↩ me` or `↩ <name>`, looked up in the chat log. The
  playbook rule is to draft or make a task in a group only when the message
  is to him. *Considered:* Telegram's own "mentioned" flag. That needs a
  chat-log column and only works on one of the two apps. Replies are recorded
  on both.
- **Chats to sort share one card.** Two or more priority questions from the
  same minute go on one card with numbered button rows, up to eight. This made
  `card_id` non-unique; see AGENTS.md for what that means for lookups.

## 2026-09-30

### A local server no longer runs workflows on a timer

A finished "Test repeat task" got two next copies. Production and a local
dev server on port 3100 polled the To Do database in the same second, and
each created one. The guard that allows one copy per finished task is a key
in the runner's own SQLite state, and the laptop's database could not see
production's. Any second process on the same credentials repeats every timed
workflow: the 09:00 cross-post alert would have gone out twice, and the Threads
token refresh would have run on both.

Cron and poll timers, the quiet-webhook check and provider webhook registration
now start only where `NODE_ENV=production`, which the Dockerfile sets and
Coolify does not override. `SCHEDULE=on` or `off` overrides it either way.
`compose.local.yml` sets `NODE_ENV=development`, so `bun run up` counts as
local. Registration is included because a local `PUBLIC_URL` would point
Telegram's single webhook for the bot at the laptop. Manual runs, `bun run
try` and webhook routes are unchanged.

- **Considered: a dashboard "listen for one event" mode, like n8n's.** It was
  dropped for two reasons. No provider can reach a laptop without a tunnel, so
  the webhook half would have had nothing to hear. The poll and cron half is
  already `bun run try` and Run now.
- **Considered: keying on "no alert channel" or on the database path.** Both
  describe today's laptop rather than the thing that matters. `NODE_ENV` is
  set by the image, so a deploy cannot forget it.
- **The cost:** a deploy that somehow lost `NODE_ENV=production` would run
  nothing on a timer. It says so at boot on every start, and sends an alert
  when an alert channel is set, as it is in production.

### A deploy's new workflow folder is no longer deleted by the sync behind it

The deploy of the To Do workflow ran 19 workflows instead of 20, and warned
that reloading was off because `personal/_repeat.ts` was shared code. Two
bugs caused it, and each was enough on its own.

- **The pull script synced from a clone that was behind the deploy.** It
  refuses to fast-forward across a `src/` change until the change is
  deployed, so for the minute after a deploy its HEAD is the older commit. Its
  first step copied that commit's `workflows/` with `--delete`, which removed
  `personal/` from the running deployment. The same run then saw the deploy,
  fast-forwarded and copied `personal/` back. With a second `src/` push
  waiting, the refusal exited before the copy-back, and the folder stayed
  deleted. It now finds the newest commit whose runtime files match the
  deployed directory, catches up to it, and only then syncs.
- **The reloader treated a new shared file as a changed one.** A file the
  process never had cannot be stale in the module cache, so it now loads live.
  Editing or deleting one still switches reloading off, because that case is
  the real hazard. The memory of what was loaded only ever grows, so a file
  deleted and re-added with different content is still caught.

Verified:
- The pull script against a fixture: a bare origin, a clean clone, a
  directory standing in for Coolify, and a `docker` stub. The old script
  deleted and recreated the folder in the plain case, and left it deleted
  with a push waiting and with GitHub unreachable. The new one leaves the
  file untouched in all three, alerts only for the commit still waiting, still
  refuses an undeployed push, still applies a workflow-only push, still
  repairs a reset directory, and stays silent with nothing to do.
- The reloader on a live server. A new folder with its own helper loaded
  without a restart (1 → 2 workflows), and editing that helper afterwards
  switched reloading off as before.

## 2026-09-29

### Practice runs: `bun run try`

There was no way to see what a workflow would do before deploying it. The
fixture test checks payload shapes, and `bun run trigger` sends everything for
real. n8n's "execute node" is the missing piece: run it, see the real data,
publish later.

`bun run try -- <workflow | file.ts>` runs on the laptop against the real
services. Reads go out, and writes are held back and printed. A poll runs its
own `fetch()` first, a webhook uses its first `run` sample, and `--input`
takes a payload or a fixture file. `--live` removes the gate.

Settled along the way:

- **The gate is `globalThis.fetch`, not `ctx.http`.** The Contents notifier's
  Telegram, Drive, S3, OAuth and the alerts all call `fetch` directly, so a
  gate on the client would have been a promise about some connections only.
  SMTP is held and `ctx.sql` refused where their clients are built.
- **Unclassified means held.** Reads are listed (GET, GraphQL queries, Notion
  query and search, Telegram `get*`, model calls, non-rotating token
  exchanges), and everything else is a write. A `refresh_token` grant is held
  because a rotating provider would leave the server's copy dead.
- **Test boards were the losing option.** Pointing a workflow at a copy of a
  Monday board works for Monday and for nothing else.
- **Credentials stay per machine.** A practice run uses the laptop's
  credentials. A route that lent the server's credentials to a laptop would
  make every MCP token a credential proxy.
- **Scratch workflows are the lookup tool.** A throwaway `manual()` file
  outside `workflows/` is how an agent reads a database's columns itself
  instead of asking. AGENTS.md now says to do that first.

Verified:
- On a scratch workflow against public APIs: a GET and a GraphQL query returned
  real data. A `ctx.http` POST, a Monday mutation, a bare `fetch` PATCH and an
  email were all held, and all four were listed.
- A webhook with no `--input` picked up its fixture.
- An unconnected credential stops `try` before a poll's fetch can fail on a
  401.

### Repeating tasks in the personal To Do database

`workflows/personal/todo-repeat.ts`. When a task with a Repeat value is marked
Done, the workflow creates its next copy: same properties and body, Status back
to the first not-started option, and Due Date on the next occurrence. The goal
is to stop creating a year of monthly invoice reminders up front.

- **Polling, not Notion's webhook.** Notion switched the Contents subscription
  off for four days this month without anything noticing. A five-minute
  filtered query cannot go quiet that way.
- **Two dates: Due Date and Next Due.** Due Date is when this task is due, and
  it moves freely. Next Due is when the next copy will be, and it becomes that
  copy's Due Date. A task for the 24th pushed to the 29th is still followed by
  the 24th, and typing 27 Feb into Next Due moves the series to the 27th. The
  workflow fills Next Due in within a poll of Repeat being set, so the column
  always says what will happen and can be corrected before it does.

  Two options lost. Keeping the intended date hidden in `ctx.state` could not
  tell "I'm late" from "move the series", and nobody could see it from Notion.
  A "Repeat on" column holding this task's own intended date worked, but it
  read as a duplicate of Due Date, and moving the series meant working out
  which month to edit. State now keeps only the day of the month, so
  31 Jan → 28 Feb → 31 Mar.
- **Catch up, for every interval.** Daily and weekly skipping ahead to the
  next future date was offered and declined, so one rule covers them all.
- **A late finish still produces the missed occurrence** rather than skipping
  to the next future one. Each month's request is its own piece of work.
- **One copy per finished task.** The new page's id is stored in the same step
  as the create, and a task with one recorded is skipped.

Verified against an in-memory Notion, in ten cases:

- A first task pushed to the 27th had Next Due filled as 27 Oct. Corrected to
  24 Oct and marked Done, it gave a copy due 24 Oct with Next Due 24 Nov.
- A second tick created nothing.
- A copy pushed to the 29th was still followed by the 24th.
- Editing Next Due to 27 Dec moved the series to the 27th.
- 31 Jan went to 28 Feb, then 31 Mar.
- Every 2 weeks from Thursday 24 Sep filled in 8 Oct.

Month-end, leap-year and "every N" dates were checked
separately. The real database (Notion / huzaifah-notion) now has Repeat and
Next Due, and a practice run of the workflow queried it cleanly. No task in it
repeats yet.

### Webhook payloads get samples, and the repo gets its first test

Both fixes on 09-28 were a webhook turning away a real payload shape. A form
sent `"name": null`, and Monday sent `label.text: null` for a cleared
status. Each was a 422 on a delivery that should have run, and nothing
would stop the next schema edit bringing either back.

Each webhook now keeps samples of the shapes it must handle in
`workflows/<folder>/__fixtures__/<file>/*.json`. `bun run test` runs every
sample through the route's schema and filter. There are 39 samples over the 13
webhooks.

Settled along the way:

- **"No test suite" is now "one test, for one thing."** The project's rule was
  to verify by running the thing, and that still holds for everything
  else. Schemas and filters are the exception because they are pure, they have
  broken, and running the server does not exercise an old payload shape
  nobody thought to send. `run()`, authentication and anything that touches
  the network stay out.
- **Hand-written values, not recorded deliveries.** Real StudentQR and WhatsApp
  payloads carry teachers' names, phone numbers and messages, and a committed
  fixture stays in git history for good. Samples copy a real delivery's
  structure, checked against production inputs through the MCP `run` tool,
  and use made-up values.
- **Next to the workflow, not in `test/`.** The person editing a schema is
  looking at that folder. The loader and the reload watcher read only `.ts`,
  so JSON there is inert.
- **No `.env` needed.** Signature checkers refuse to build without their
  secret at import, which is right for the server. The test gives every
  `defineSecrets` key a placeholder, overriding the local `.env`, and points
  `DATABASE_PATH` at a temporary file first. It runs the same on a fresh clone,
  and a real secret never enters the process.
- **Coverage is enforced lightly.** Every webhook must have one `run` sample,
  and a sample folder that names no workflow fails, because a sample that
  runs against nothing reads as coverage.

Verified:
- 40 of 40 pass: 39 samples and the coverage check.
- It passes with an empty environment.
- It fails on the matching samples, and only those, when each old bug is put
  back: `label.text` back to `.optional()`, `name` back to `.optional()`, and
  the relay filter no longer letting failed deliveries through.
- A misspelled sample folder fails with the path it expected.
- `bun run check` now covers `test/`.

### A webhook whose sender stops calling is reported

Notion switched the Contents subscription off on 09-24 and nothing here
noticed for four days. No run failed and nothing was rejected; the route just
went idle, and idle is what a healthy route looks like on a slow week. The
MCP `trend` tool could see the drop, but only for someone who thought to ask.

`webhook()` now takes `quietAfterMs`. Past it, the workflow's alert channel is
told once, and told again when a delivery arrives. The Notion route has two
days: the fortnight before had at least two deliveries every day, weekends
included. The MCP `overview` lists quiet routes too.

Settled along the way:

- **Heard means through the door, before the filter.** A duplicate and an
  ignored delivery count, because they prove the sender is calling. A
  rejection does not. Otherwise anyone probing a public URL could keep the
  alarm quiet. When deliveries were rejected during the quiet, the alert says
  so, because a sender failing a check here needs a different fix from a
  subscription that was switched off.
- **A table of its own (`heard`)**, one row per workflow, rather than derived
  from runs and ignored counts. Runs miss duplicates, run history is pruned,
  and a derived answer has nowhere to record that an alert already went out.
  The alert throttle was the other candidate for that record and was refused:
  it forgets after two hours, and a quiet lasts days.
- **Opt-in per route, with no default.** A route that is legitimately silent
  for a week, like a monthly report hook, would alert every week under any
  default short enough to be useful. The author knows the traffic; the runner
  does not.
- **Every fifteen minutes, with at least an hour allowed.** A string such as
  `"2d"` or a number under an hour stops the boot. A value that compares
  false against everything would load and never fire, and that is the silence
  this exists to end.
- **First sight measures from the last delivery on record**, so a route that
  was already dead when the option was added is reported on the first pass. A
  paused route's clock is held at the present rather than skipped, so resuming
  it does not raise an alert about the week it was deliberately off.

Verified against a scratch database with a local alert receiver:
- An ignored delivery stamps the clock, and a rejected one does not.
- A two-hour quiet on a one-hour limit alerts once, and the next check stays
  silent.
- The alert names the rejections in its window.
- A delivery clears the quiet and sends the "receiving again" message.
- Pausing holds the clock, and resuming does not alert.
- First sight after deploy alerts at once when the last run is older than the
  limit, and watches from now when there is no history.
- `60_000`, `"2d"` and `NaN` each stop the boot.
- The MCP overview lists the route.

### Instagram's fetch timeout is retried, for the same reason Facebook's 324 is

Two of the three failed runs in the thirty days to 09-28 were the same thing
from two sides: Meta's fetcher timing out on our R2 URL. Facebook's was code
324, fixed on 09-23. Instagram's arrived on 09-26 creating the container for
image 2 of a carousel, a 400 after 10.8 seconds:
`code -2 / subcode 2207003`, "It takes too long to download the media".
Facebook fetched the same URL 2.5 seconds later without trouble. The post was
never lost, because the next tick retries an unticked platform. The cost was
the Telegram alert, which reads like a broken image a person has to fix.

Container creation now retries on subcode 2207003 — three attempts, fifteen
seconds apart, logged as a warning each time. The 324 retry and this one share
`withFetchRetry`, each keyed on one exact code.

Settled along the way:

- **The subcode is the key, not the code.** `-2` is Graph's catch-all and
  covers failures that are nothing to do with a fetch.
- **Graph's `is_transient: false` is ignored.** It said so on an error that
  cleared seconds later on a sibling API. A flag that is wrong on the one
  error it describes cannot decide anything.
- **Only codes that have been seen.** Instagram has other fetch-shaped
  subcodes (2207052, "media could not be fetched") that are just as safe to
  retry at this call. They were left out because none has happened here, and a
  guessed code is how a retry list grows into "retry every 400".
- **The publish call is untouched.** `media_publish` keeps `retries: 0` on
  every error, 2207003 included; only container creation, which publishes
  nothing, repeats. Verified against a stubbed Graph: a timeout that clears on
  the third try publishes, one that never clears fails with the same message
  as before, 2207052 is not retried, the 324 path is unchanged, and a 2207003
  on `media_publish` is not retried.

## 2026-09-28

### A Notion retry is the same event, not a second one

The inbox recognised a retry by hashing the raw body. Notion writes
`attempt_number` into every delivery, so a retry never hashed the same as
the attempt before it. When Notion missed our 202 — which it did often
between 09-14 and 09-24, for reasons in front of the runner rather than in
it — the retry ran again. On 09-22, attempts 1 and 3 of the same status change
ran 12 seconds apart and Jenny got the Telegram twice.

`webhook()` now takes `dedupe: { key, windowMs }`. `key` names the provider's
event id; the Notion route uses the payload's `id` with a 25-hour window,
because Notion keeps retrying for about a day.

Settled along the way:

- **The long window needs an id.** Widening the body-hash window instead
  would have fixed nothing here, since the bodies differ. It would also swallow
  a genuine second event whose bytes repeat the first. `INBOX_DEDUP_MS` still
  governs the body hash.
- **A delivery without an id falls back to the body hash, and so does a `key`
  that throws.** The alternative was to key those on something constant, which
  would have deduplicated every id-less delivery into the first one. The
  Notion handshake has no id, and "Resend token" has to get through.
- **`dedupe` on a sync hook stops the boot.** Sync hooks never reach the
  inbox, so the option would have loaded and done nothing.

### A Notion retry says so

The subscription was switched off on 09-24 without one failed run or one
rejection here. Notion counted failures we never saw: a try that never reached
us, and a 202 that never reached Notion. The only trace was `attempt_number`
on the deliveries that did get through, and nothing read it.

The notifier now logs a warning whenever a run starts from an attempt above 1,
so a run search for "Notion retried" shows it building up. It is a warning,
not an alert, because a stray retry is Notion working as designed. A retry
whose earlier attempt did arrive is dropped as a duplicate before any run, so
it shows only as the process log's "Duplicate webhook" line.

Cloudflare was ruled out as the cause: there were no firewall events on the
path for 09-14 to 09-24, and Bot Fight Mode is off. The free plan keeps no
per-path status codes that far back, so whether the lost tries were a 5xx at
the edge or a dropped connection to the origin is not recoverable.

## 2026-09-23

### A run's path on the canvas no longer breaks at every IF

On a run page only the steps a run recorded were ticked, and a wire was green
only when it ran into one of them. Nothing but a `ctx.step()` is recorded, so
the green line broke at every IF, frame edge and Done, and a run that stopped
early — `order-created` returning at "If no stage" after one step — lit one
node and looked broken. It also sometimes lit the wrong line: the same step
name on two nodes (`remember what we sent`, from `remember()` called in two
places) was credited to the first in reading order, whichever line the run
took.

Now every wire knows both of its ends, and the path is worked out from them
(`runPath()`): a node between the trigger and a step that ran, on a route that
passes no step that did not, is on the path; after the last record, the one
end still reachable is too. Out of an IF only the side taken is green. Steps
are placed in the order they ran, so a repeated name goes to the node the
wires lead to from the previous step (`placeRun()`).

The rule is to under-claim. Where the record cannot settle it — both sides of
a check only return, or a check inside a loop went both ways on different
turns — the node stays unticked rather than guessed. Run pages with no
recorded step now show the canvas too, with only the trigger ticked.

### The Flow is an n8n canvas now, left to right, instead of a column of boxes

The Flow section drew a workflow top to bottom, with a loop, a check and a
helper each as a box around the nodes inside it. It was accurate and hard to
read: a helper called inside a step inside a loop was three boxes deep, and
following one path meant reading down through boxes that belonged to other
paths. The ask was "like n8n, but simpler" — n8n's canvas is the thing the
reader already knows how to read.

So the same tree from `flow.ts` is now laid out by `src/server/flow-layout.ts`
as a canvas: each node an icon in a box with its name under it, wires between
them, IF / Switch / Filter / Loop nodes with labelled outputs, pan and zoom,
and a click opening a panel with what the old column printed inline. Nothing
in the analysis changed; `flow.ts` and the JSON endpoint are untouched.

What was settled, and what lost:

- **Helpers are flattened onto the main line, with a frame behind them.**
  n8n has no nesting at all — reusable logic is a sub-workflow you open
  separately. Considered: a helper as one node you click into (n8n's Execute
  Workflow), and plain flattening with no trace of the helper. Chosen:
  flattened, with a labelled frame (n8n's sticky note), because the steps
  should be seen on the line and the reader should still know where in the
  code they live.
- **A guard clause lets the rest of the code carry on from the IF node.**
  Laid out plainly, the line waited for the longest side of every check, and
  one big `if (…) { …; return }` in `whatsapp-relay` left a wire 2,000px
  long with nothing on it. The rest of the list is now the check's other side
  and the side that stops is packed in underneath against what is above it.
  The cost is that the code after a guard is drawn as *inside* the IF's false
  side, which it semantically is.
- **Details moved behind a click.** The column showed each step's comment and
  chips inline; the canvas shows an icon, a name and one line, and the rest is
  in the panel. That is what makes it scannable, and it is the trade.
- **Step numbers are gone.** A left-to-right canvas with wires already says
  the order; numbering a branching graph in reading order was only meaningful
  in a single column.
- **Any run of two or more stopping guards is one Filter node**, not only the
  ones at the very top of `run()` — they are the same shape wherever they are.
- **On a run page, only steps dim.** Dimming a whole box the run did not enter
  was right for boxes; an IF node the run reached but whose sides hold no
  recorded step (a side that only returns) was still decided, and dimming it
  said the opposite.

### Facebook error 324 is a failed fetch, not a failed post, and was being treated as fatal

A row published to Instagram and Threads and failed on Facebook with
`Missing or invalid image file [code 324/2069019]`. The image was fine: the
same R2 URL had been fetched successfully by Instagram seventeen seconds
earlier, and the identical Facebook call on the next five-minute tick
published it in seven seconds. The failing attempt took **29.6 seconds** —
Facebook's own fetch of the URL timing out, reported back as if we had handed
it a broken file.

The cost was not the retry itself; the poll re-offers a failed row and it went
out five minutes later. The cost was the alert. A transient fetch failure sent
a Telegram message that reads exactly like a content problem a human has to go
and fix, and nothing in the message distinguishes the two.

`POST /{page-id}/photos?url=…` carried `retries: 0`, and that rule was right in
general: a photo call that dies after the request leaves may already be a live
post, and this workflow's one unforgivable outcome is posting twice. **Code 324
is the exception, and it is exact.** It is Facebook saying its fetcher came
back with nothing usable — a statement about a request that never reached the
publish, so repeating it cannot produce two posts. It is now retried up to
three times, fifteen seconds apart, and only for that code; every other error
keeps `retries: 0` untouched.

The carousel path got the same treatment for a duller reason: those uploads are
already retried, but by the http client, which only knows about 429s and 5xx.
A failed image fetch arrives as an ordinary 400 and walked straight past it.

The alternative was widening the http client's retry set to include 400s with
particular Graph codes. Rejected — the client knows nothing about Meta, and
teaching it would put "which 400s are safe to repeat" in the one place that
cannot see whether the call it is repeating publishes anything.

## 2026-09-13

### `views/` and `tables/` were never typechecked, and the Slowest steps panel proved it

`tsconfig.json` included `src` and `workflows`. The other two loaded
directories were outside it, so nothing in `views/` or `tables/` was ever
compiled by `bun run check` — which is the command AGENTS.md calls the gate.

The runner-health page had been reading `s.avg_ms` and `s.retried` off
`stepHotspots()`, which selects neither. `undefined` through `Math.round` is
`NaN`, so the Average column read **`NaNms` on every row**, and Retried — a
column for a number the steps table does not record at all — read as an em
dash on every row. A page about how healthy the runner is had two columns of
nothing, and the typo that caused it was the kind a compiler catches in
milliseconds.

**`include` is now `["src", "workflows", "views", "tables"]`.** Adding them
surfaced exactly those three errors and nothing else, which is the happiest
possible version of this discovery.

The panel now shows what the query actually returns: Runs, Total, Average
(derived as total ÷ runs — `COUNT(*)` in a `GROUP BY` is never zero), Slowest,
and Failed. Total is new and was arguably the omission underneath the bug: the
panel is *ordered* by total and its note describes total, while the total was
the one figure not on screen.

*Also:* `formatDuration` moved into `src/core/views.ts` and is exported from
`define.ts`, so a view spells a duration the way the run pages already do —
`src/server/views.ts`'s `dur()` now calls it. One spelling of `90000` for the
whole dashboard.

### The ledger shows what a purchase cost; the totals stay net

Every figure on the finance page is `amount_cents - reimbursed_cents`, which is
right for a total and wrong for a log. "Latest rows" is a log, and a lunch the
wife had already paid back rendered as **`− RM 0.00`** — a row with a date, a
merchant and an account claiming nothing was spent. Two of them in a row read
as a duplicate to go and delete rather than as a settled debt.

**That one panel now shows the amount charged**, with `Paid back` as its own
column and `For` — who the money went on — beside `Paid by`. Both new columns
follow the rule the "Paid by" column already followed: they appear only when
they can vary, so a page filtered to one person does not grow a column
restating the filter, and somebody who is never reimbursed never sees a column
of em dashes.

*What was settled: net is a property of totals, not of rows.* The alternative
was keeping the panel net and explaining the zeroes in the note, which asks the
reader to distrust the number in front of them. Every total above it is
untouched and still net — checked against the same ledger: RM 168.40 out of
pocket from RM 250 of purchases with RM 81.50 back.

### The view control bar was three different widgets

`Period` was a bare `<select>`, so the OS drew it: its own chevron, its own
radius, and a couple of pixels shorter than the tickbox groups next to it. The
Apply button was the dashboard's `.btn`, sized for a toolbar — shorter again
and a different radius. Three controls on one row, three shapes.

**One height (`--vh: 34px`) for every control on the bar**, and the select gets
`appearance: none` with the chevron we draw ourselves — the same `.pick`
treatment the dashboard's own selects have had all along. The tickbox group
keeps it as a *minimum* height, because it has to grow when the boxes wrap on a
narrow screen.


### `paid_by` — whose money left, which is not who it was for

The ledger had two axes for an expense: `account`, which instrument carried it,
and `paid_for`, who benefited. A company paying its owner's RM18 internet bill
fits neither, and the only place to put it was `paid_for: company` — which
means *"I fronted this and they owe me"*. So the "still owed" panel reported an
RM18 debt the company did not owe, from a row where nothing had left the
owner's pocket at all. Seven months of "who owes me" would have been wrong in
the same direction, quietly, for every bill the company settled.

**A third column, `paid_by` (`me` | `company`), and the three now decompose
cleanly:** `account` is the instrument, `paid_by` is whose money, `paid_for` is
who benefited. All four combinations of the last two mean something, and the
internet bill is `account: company_rhb`, `paid_by: company`, `paid_for: me`.
`company_swipey`, `company_rhb` and `company_mbb` join the accounts set, named
individually for the reason the personal cards already were — "which account is
this on" is a question a generic `company` cannot answer.

*What was settled: a company-paid row is not a debt in either direction.* The
obvious completion is to book the last combination — the company paying for
something personal — as money the owner owes the company, which is what an
accountant means by a director's drawing. Rejected: it is a one-person company,
the money is the same money either way, and the cost is a second debt direction
in every panel that currently has one. The dashboard shows what the company
paid for and stops there. Owing *you* still requires `paid_by: me`, which is
now the first term of the "still owed" query rather than an afterthought.

### `kind: "multi"` — a row of tickboxes, and the two rows the finance page hangs off it

Views had `period`, `select` and `search`: one value each. Asking "what did I
spend on my wife *and* family" meant a curated option for every combination
somebody might want, or a `select` per person and a page that could only ever
answer one at a time.

**`multi` is any subset of a closed set**, resolved to a comma-joined list in
the declared option order — so the same boxes are the same URL whatever order
they were clicked, which is what makes a share link stable. `ctx.multi(name)`
hands the view a `string[]` of values it declared.

*What was settled: nothing ticked means nothing, not everything.* Reading an
empty set as "no filter" is the shortcut that keeps a page from ever looking
broken, and it runs the control backwards at one end of its range — unticking
the last box would put *more* on the page than unticking the second-to-last
did. Empty renders an empty page whose explanation is the row of empty boxes
directly above it. It is also `IN ()`, which is not valid SQL, so the
alternative was never a quieter page — it was a stack trace.

*What this cost:* the view routes now read `c.req.queries()` rather than
`c.req.query()`, because every ticked box submits under the same name and
`query()` returns only the first — a filter that looks like it is working and
is not. And an unticked checkbox submits nothing at all, indistinguishable from
a first visit, so the renderer emits an empty hidden input before the boxes to
keep the parameter present once the form has been submitted. Without it,
clearing every box re-ticks the defaults on the next render.

### The finance page grew two tickbox rows and lost a number

*Whose money* and *For*, both opening fully ticked — the whole picture is the
right first thing to see, and the split is already visible in the tiles. Plus a
"Who it was for" breakdown, which answers the wife-and-family question without
touching a control.

*What was settled: Net comes off the page when the "For" row is narrowed.*
Income has no `paid_by` or `paid_for` to filter on, so a narrowed spending side
makes Net a subtraction between two things that are not comparable. Ticking
only *Wife* produced a Net of nearly a whole salary, reading as *you are up
RM 8,870*, when all it said was that little was spent on one person. The losing
option was a footnote: it would have left the wrong number as the largest thing
on the tile and asked the reader to notice. A figure that invites exactly one
reading, and that reading is false, is worse than no figure.

Two panels deliberately do not honour the tickboxes and say so on themselves:
income (it has neither column), and "still owed to you", which is always
`paid_by: me` because a debt to you can only arise from your own money.

*Caught by running it, not by reading it:* `COALESCE(paid_for, 'me')` in the
`WHERE` but a bare `paid_for` in the `GROUP BY` drew a bar with no label at all
for pre-column rows the filter had already counted as `me` — the same
`ALTER TABLE ADD COLUMN` hazard as `my_treat`, one clause further along. The
invariant in AGENTS.md now says to COALESCE in every clause, not just the
filter.

**Deploying this needs a real deploy, not a workflow sync.** `src/` and
`tables/` both changed, and a data table's schema is applied at boot — so
`scripts/pull-workflows.sh` will refuse and alert, which is exactly its job.

## 2026-09-12

### Views — read-only pages, private by default, shareable by an unguessable link

Data tables made the runner hold things worth asking "how much" about. Reading
the answer back still meant the Tables tab (a row list) or an MCP client (a
chat). Neither is what you want when the question is "how did this month go" —
that one wants a page.

**A view is now a file under `views/` that default-exports `defineView()`**,
found at boot like workflows and tables, rendering a closed set of panels —
`stats`, `bars`, `series`, `rows`, `note` — from `ctx.table()`, `ctx.runs` and
`ctx.sql`. `views/personal-finance/overview.ts` is the worked example: money in
and out by month, spending by category and by account, what is still owed and
what needs checking, all scoped by one period control.
`views/ops/runner-health.ts` is the second, deliberately unshareable, one.

*What was settled: views hot-reload, unlike tables.* The obvious reading of
"structure is code" is that a view, like a table, waits for a restart. It does
not, and the difference is DDL: a table's schema is applied at boot and a
definition that merely appears on disk is one nothing acted on, while a view is
a pure read whose `load()` runs inside a request and whose result is thrown
away. There is nothing that can be caught half-applied, so a view change goes
live within the minute — which is what makes "add me a page for X" a thing that
happens without a deploy. `scripts/pull-workflows.sh` therefore syncs `views/`
alongside `workflows/` and does not block on it.

*What was settled: the file decides whether a page may ever be public; the
database only decides whether it is right now.* A view is private like every
other tab. One that says `shareable: true` can also be given an unguessable
`/v/<token>` link — 48 hex characters, shown once, stored only as a digest,
revocable, optionally expiring, and minted only with `DASHBOARD_WRITE=1` *and*
a dashboard password, the same bar as an MCP token because the form emits a
credential rather than consuming one. The route re-reads the flag on every
request, so deleting `shareable: true` kills every link ever minted for that
view immediately, with no need to remember which were handed out. This is the
pause asymmetry applied to reading: the database may only subtract from what
the repository allows.

The losing option was a named public path (`/public/finance`). Simpler to share
and guessable, which for a page rendering somebody's ledger is the wrong trade;
and it would have had no revocation story at all short of editing code.

*What was settled: SQL is allowed, and a second handle is what makes it safe.*
`aggregate()` sums a column, and almost every figure worth charting is a sum of
an *expression* or a group by a `substr` of a date. So `ctx.sql` exists — over
a **separate read-only SQLite handle**, one statement, `SELECT`/`WITH` only,
capped at 5,000 rows. The string check is the error message; the handle is the
enforcement, which is not a theoretical distinction: `WITH x AS (…) DELETE FROM
…` passes the former and is refused by the latter as *attempt to write a
readonly database*. The rule that does not have a mechanism behind it is the
one that matters most — never interpolate a control value into a query — and
it is held up by the same thing a table's columns are: the file is reviewed.

*What was traded.* A public URL is new attack surface this project did not have
— mitigated by being opt-in per view in code, off by default, revocable from
two directions, `noindex`/`no-store`, and answering one indistinguishable 404
for every kind of dead link. Charts are hand-rolled inline SVG rather than a
library, so they cost nothing at runtime and have to be looked at to be
verified; `series` carries at most three colour-separated series and refuses a
fourth rather than inventing a hue nobody can distinguish. And a broken view
warns instead of aborting the boot, which is the opposite of how a broken
workflow or table is treated: a page nobody can read is not a reason to stop
firing every workflow in the deployment.

### Data tables — rows with columns, and a second MCP endpoint to ask about them

`ctx.state` could already remember things between runs, but only as key/value.
That is the wrong shape for anything you would ask "how much" about: answering
"what did I spend on groceries in March" from a key/value store means pulling
every value into memory and counting there, which is the exact failure
`server/mcp.ts` was written to avoid for run history.

**A table is now a file under `tables/` that default-exports `defineTable()`**,
discovered at boot the way workflows are, with its rows in the same SQLite
file. `ctx.table("expenses")` gives insert/update/query/aggregate; a Tables tab
renders and edits rows; and `/mcp/tables` serves them to an agent.

*What was settled: structure is code, data is data.* n8n grew a Data Tables
feature where the schema is rows in a database and the columns are edited in a
browser, and that is the drift this project left n8n to avoid. The losing
option was a "New table" button — genuinely more convenient, and it would have
made the repo stop being the answer to "what does this server store". So the
dashboard adds, edits and soft-deletes *rows* and has no control that changes a
table's shape. The cost is that a new column is a commit and a restart.

*What was settled: a second MCP endpoint rather than more tools on the first.*
Six table tools on `/mcp` would be six tool descriptions in the context of
every operational conversation forever, and ten operational ones in every
ledger conversation. `/mcp/tables` has its own tool list and its own tokens,
and a token can be scoped to named tables — it then sees only those, including
not in its tool list, and does not pick up tables added later.

*What was traded.* Table rows are the first thing in this codebase that is both
un-redacted (redaction would destroy the value, as with `ctx.state`) and
displayed (unlike `ctx.state`, which nothing renders). The two properties that
make each of those safe do not both hold, so the invariant is stated instead:
never put a credential in a data table. The alternative considered was a
`variables.ts`-style regex refusing credential-shaped values, and it was
dropped because a table's columns are declared in a reviewed file rather than
typed into a form — the review is the guard, and a heuristic that rejects
legitimate data is one people work around.

Three refusals are load-bearing rather than strict-for-its-own-sake. A
`money()` column holds whole minor units and **refuses a decimal** instead of
rounding it: the thing writing to it is often a model handed "RM 42.50", and a
silent `* 100` turns a 100× error into a stored number, where an error saying
`42.50 is 4250` gets corrected on the retry. An `enumOf` column refuses an
unlisted value, which is what stops a category column collecting four spellings
and quietly answering every later question about a third of the rows. And an
unrecognised field is an error, not a value that never arrives.

Deduping is opt-in per row: a null in the `dedupe` column opts out, matching
what SQLite's unique indexes already do with NULLs. That is what lets an
`entry_key` be optional — supply one and a retried write is a no-op, leave it
out and two identical RM 5 coffees on the same day are two rows.

Caught by running it: table ids were timestamp-first *and* abbreviated to eight
characters in MCP results, so every row written in the same half-minute printed
the same id. Ids are now fifteen characters and printed whole.

Also closed while nearby: `/variables` was missing from the dashboard's
basic-auth path list, so the Variables tab and its write routes were reachable
without the dashboard password. It is in the list now, along with `/tables`.

### Tables tab: a design pass

Reported from a phone, and each one was a real defect rather than a taste
difference.

**The tile descriptions were unreadable.** A table's `description` is written
for an agent — the expenses one carries the rules about what is and is not a
row — and pasting it whole onto a card buried the thing you opened the page to
see. The tile now leads with counts (rows, how many need review, when it last
changed) and the description is a two-line clamped tail.

**The long explanation on a table's page is a `details.note`** like the ones on
Variables and MCP, rather than a wall of text above the rows. The summary line
is its first sentence; the body has the rest plus where the file lives.

**"personal-finance FOLDER" was a stat tile,** which is the component for a
number you compare and not for a directory name. It is gone; the file path
moved into the note, and the fourth stat is now "last change", which is
something you actually read.

**The Deleted filter read as a state chip** sitting next to a button, which is
two controls that look like different kinds of thing doing the same kind of
thing. It is a quiet button that says what it does — Show deleted / Hide
deleted.

**Half the form labels were sentence case and half were raw column names.**
`columnLabel` now falls back to sentence-casing the column name, so
`needs_review` renders "Needs review" beside "Merchant" instead of beside it in
a different casing. The raw name has not been thrown away — it is on the
field's help line and in the header's tooltip, because that is the name a query
or an agent needs, and the rule at the top of `views.ts` already says stored
text renders verbatim.

### An MCP token is for one endpoint, not for the server

A token minted to write expense rows could also call `/mcp` and trigger,
replay or pause a production workflow. The table list narrowed what it saw on
`/mcp/tables` and said nothing at all about the other endpoint, so "scope this
token to the finance tables" bought less than it looked like it bought.

Tokens now carry an **audience** — `ops` or `tables` — chosen when the token is
minted, and each endpoint refuses the other's tokens outright rather than
letting them in with a narrower tool list. The environment's `MCP_TOKEN` gets
both, being the documented way back in when every stored token is gone.

Audience and scope are orthogonal, and the form now says so, because "full"
reads like it covers both and does not:

    audience — which server this token may talk to at all
    scope    — whether it may change anything once it is there

So a finance token is `tables` + `full`: it adds and corrects rows in its own
tables and cannot reach a workflow.

Tokens minted before the split read as `ops`. They were created when `/mcp` was
the only endpoint, so reading a NULL as "both" would hand out an access nobody
chose — the migration widens nothing.

### The deployment never got tables/

The Tables tab shipped, rendered correctly, and said "No tables yet" on a
server whose repository had three table files in it. Nothing was broken; the
directory simply was not there. `tables/` was a new top level in the repo and
three places that enumerate top levels were never told about it:

- **`Dockerfile`** copied `src` and `workflows` and nothing else, so the image
  had no `tables/` at all.
- **`docker-compose.yml`** bind-mounted `./workflows` from the checkout, so on
  the Coolify path a table change would not have reached a running container
  even with the image fixed.
- **`scripts/pull-workflows.sh`** classified `tables/` as neither a runtime
  path nor a workflow, which put it in the "documentation only" branch: a
  commit touching only tables would fast-forward the checkout silently and
  never ask for the deploy it needs. It is in `RUNTIME_PATHS` now, which is the
  correct half of that decision — a table's schema is reconciled at boot and
  nowhere else, so a definition that merely appears on disk is one the running
  process will never read.

The diagnostic was the real failure. `loadTables` returned `[]` for a missing
directory without a word, where `loadWorkflows` has always warned, so the only
symptom was an empty tab that reads as "you haven't written one yet" rather
than "the files never arrived". It warns now.

Worth stating for the next new top-level directory: `tables/` is bind-mounted
like `workflows/` but is **not** hot-reloaded, and those two facts together are
why it blocks on a deploy instead of being rsynced into place.

### Reimbursements, payment methods, and what a ledger row is not

Three things the expenses table could not say, each of which produced a wrong
number rather than a missing one.

**A row is a purchase, never the settling of one.** RM300 of shoes on Atome
over three instalments, or a RM50 lunch on a credit card, was ambiguous: log
the purchase, the payments, or both? Both double-counts everything, and it is
the mistake that makes a ledger stop being worth reading. The rule is now
stated in the table's `description` — one row on the day you bought it, and
card bills, BNPL instalments and transfers between your own accounts are not
rows at all. `account` records which card or wallet carried the purchase and
nothing about how that balance was later cleared.

*Rejected:* tracking outstanding BNPL and card balances here. That is a debt
ledger, it needs every settlement logged to stay correct, and Atome's own app
already answers it. Marking the purchase is enough to know what is still being
paid off.

**Money fronted for someone else is not spending, and their payback is not
income.** A RM200 family dinner with RM150 coming back, recorded as an expense
plus an income row, inflates both sides from one event. `paid_for` and
`reimbursed_cents` (plus `reimbursed_on`) keep it as one row: net spend is the
subtraction, and what is still owed is every row where `paid_for` is not `me`
and the two differ. `company` is in that set for expense claims, which are the
same shape with a several-month wait — `reimbursed_on` is what makes "how long
has this been outstanding" a query.

*Rejected:* a separate `reimbursements` table with one row per payback. More
correct, and it buys an audit trail nobody was asking for; a running total and
a date answer every question actually being asked.

**`account` is an enum now, not free text** — `cash bank debit_cimb credit_rhb
credit_pbb atome shopeepay tng grabpay wise other`. Same reasoning as the
categories: free text collects "Shopee Pay", "shopeepay" and "SPay" inside a
month. The cards are named individually because "which card is this on" is a
question a generic `credit_card` cannot answer.

**`totals` takes several columns to sum.** Gross and reimbursed side by side in
one result, rather than two calls and a subtraction done from memory. One sum
keeps the alias `total`; several are named after their columns, because the
single-column case is the common one and renaming it for consistency with the
rare case would make every ordinary answer worse.

Worth noting where these rules live: in the tables' `description` strings, not
in the file comments above them. The `tables` MCP tool serves the description
and the per-column help, and nothing else — a rule written only as a comment
reaches no agent at all.

## 2026-09-11

### Resume finishes the run it was given, instead of starting an empty one

A restart landed on the cross-poster mid-publish. Instagram and Facebook had
gone out and been ticked; Threads was four polls into waiting on a video
container. The process came back, `markOrphans` flipped the run to failed, and
the Notion row stayed on `Posting` — which is the lock working, and also the
state nothing ever picks up again. Resume was pressed, and answered
`{pages: 0, posted: 0, failed: 0}` in sixty milliseconds. Green tick, nothing
posted.

Resume passed a checkpoint key and nothing else, so `ctx.input` was `{}` the
second time through. For a cron workflow that is invisible. For every poll and
every webhook — which is to say, everything that has rows to work on — it made
Resume a button that reliably did nothing and reported success for doing it.
The workaround had already been absorbed as a house rule ("read the input
inside a step, a resumed run has no `ctx.input`"), which is how a missing
payload came to look like a style preference.

**A resumed run now gets the input the run it is resuming was given.**
`carryInput` in `src/core/runner.ts` reads it off the parent, so the HTML
route, the JSON API and the MCP tool all get it without any of them knowing —
one place to be right, and no way for three call sites to drift.

*What was traded.* Resume and replay now differ in exactly one thing instead of
two: both run the workflow on the same input, and only the checkpoint key
differs — resume reuses the parent's and skips completed steps, replay takes a
fresh one and redoes them. That is a narrower distinction than before and a
truer one; the alternative on the table was to make resume re-derive its own
rows, which would have turned "finish the run that half-posted" into "post
whatever is due now" against step names belonging to different rows.

*What is deliberately not faked.* An input that was truncated by
`CAPTURE_MAX_BYTES`, never recorded (`CAPTURE_DATA=false`), or no longer parses
is **not** carried: the run resumes with an empty `ctx.input` and a warning on
its page saying which of the three happened. Handing a workflow a preview of
its own payload would be a worse version of the bug being fixed. Those runs
still resume cleanly, because the steps that read the input are checkpointed —
which is what the house rule was always actually buying.

The reason to keep reading the input inside a step is now the honest one: a
resume should act on the decision it made the first time, not on what Monday,
Notion or a renamed form field says now.

### Publishing and ticking are two steps, not one

The cross-poster published to a platform and ticked its Notion box inside a
single step, so the third of a second between the two was uncheckpointed. Lose
the process in that gap — which is exactly how the restart landed — and the
tick box still says pending while the post exists. A resume read the box,
believed it, and posted the reel again.

As its own step the publish is durable the moment it returns, saved before the
tick is attempted, so a resume inside the checkpoint TTL hands back the post id
instead of making a second post. Verified by killing the process in the gap:
one post, not two.

Past the TTL the tick box is the only record left and the window is open again.
That is an argument for a TTL generous enough to cover a deploy, not for
folding the two back together.

### A run killed by a restart says so

The same incident, the other half. `Interrupted by restart` was written by an
`UPDATE` at boot and went nowhere near `onFailure` — the process that would
have run it is the thing that went away. So the one failure mode that can leave
a lock on was also the only one that sent nothing. A row sat on `Posting` for a
day, and the first thing that would have noticed was the daily stale sweep.

`store.markOrphans()` now returns the runs it flipped, and boot sends one alert
per run on that workflow's own channel, linking to the run page. Async webhook
deliveries already had the inbox to recover them; polls had nothing, and this is
what they get.

### A relay that is refused can now hand the conversation back to a human

A teacher wrote in, the relay tried to forward it to support, and Meta refused
with 131047 — more than 24 hours since the recipient last replied. The run
retried twice against a decision Meta had already made, failed, and alerted. The
teacher was never answered.

The direction is the part worth writing down, because it read backwards to
everyone who looked at it. 131047 names the *recipient's* window, and the
recipient here was `601114356132` — the support number itself. WhatsApp treats
the StudentQR support team as just another customer of the bot number, so a
support team that has not messaged the bot in a day cannot be forwarded anything.
The failing send was inbound-shaped and the lapsed window belonged to the people
running the service, not to a school.

An approved template is the only message Meta will still carry to a number in
that state, so `notification_message_undelivered` now goes to whoever could not
be reached, carrying who was writing, what they said, and a `wa.me` link to
answer on. Three parameters and nothing StudentQR-specific in the fixed text:
the same template serves both directions, and a second one would be a second
approval queue for the same sentence.

The template's last line asks them to reply to it, and that is the actual repair
rather than the notification — a reply reopens the 24-hour window and the relay
resumes on its own.

**A failed send now has to be traceable to what it said.** The status callback
carries the id of the message that failed and nothing else, and the workflow was
discarding it, which is why the failure could only ever report a code. Every
relayed message is now written to `ctx.state` under its own id for seven days —
recipient, sender, display name, body. The Monday board already maps a forwarded
message to a teacher's number, but not to the text, and a "someone messaged you"
with no message is a notification nobody can act on. The board also only covers
one of the two directions.

**Handed off is handled.** When the template lands, the run succeeds with a
warning instead of failing: a human has the message and the link to answer it,
there is nothing an alert would ask anyone to do, and nothing a retry could
improve. The failure is still on the run page with its code and recipient. A
failure that could *not* be handed off — any other error code, an id we have no
record of, or the template send itself failing — throws exactly as before and
reaches the alert channel. That last case is the rollout: while the template sits
in review at Meta every attempt fails, is caught, and falls straight back to the
old behaviour, so this is inert until approval and needs no deploy to switch on.

Scoped to 131047 deliberately. A number that is not on WhatsApp (131026) or a
paused template would refuse the handoff too, and dressing those up as handled
would hide a real account-level problem behind a message nobody receives.

## 2026-09-08

### The refusal path can now explain itself

Three defects in `pull-workflows.sh`, all in the branch that refuses to pull and
asks for a deploy — the one path that cannot repair itself, and the one that had
never been exercised anywhere but production.

**`already_deployed()` judged the wrong set of files.** It compared *every*
changed file outside `UNSPOKEN_FOR` against the deployed directory, including
`CHANGELOG.md`. So a documentation commit landing between a runtime push and its
deploy made a witness mismatch and reported live code as undeployed. It now
judges the files that actually block. The whole-diff rule is kept as a fallback
for the case it was written for and was right about — a change to files Coolify
rewrites, where the blocking files cannot answer for themselves and the rest of
the diff is the only evidence of which commit is deployed.

**The alert blamed a commit for files it did not contain.** It named
`git rev-parse --short "$target"` — the tip — while listing runtime files from
the *whole* gap between the stale checkout and that tip. A docs commit therefore
arrived on Telegram as the apparent author of `src/` changes hours older. It now
says the sha *is the tip* rather than implying authorship. This is not cosmetic:
it sent the last diagnosis down the wrong path twice before the real cause was
found.

**The refusal now says when the script itself is out of date.** This is the one
that mattered. `d87fe11` fixed a false "deploy is waiting" and could not reach
the machine that needed it, because installing it required the fast-forward that
the unfixed script was refusing to do. Six hours of alerts that nobody could act
on, ended by a `git merge --ff-only` typed by hand. The refusal path now compares
this file against the tip and, when they differ, says so and prints the exact
recovery command. It cannot fix itself — nothing here can — but "the script is
stale, fast-forward by hand" is a different instruction from "deploy in Coolify",
and it is the true one.

**Verified in a sandbox, because there is nowhere else to verify it.** A fake
origin, a fake cron clone, a fake deployed directory, and a stub `docker` that
captures what would have been sent to Telegram. Eight scenarios: nothing to do,
docs-only, workflow-only, a runtime change pending, the same change once
deployed, the docs-after-deploy false positive, a stale script refusing, and a
workflow push still going live afterwards. Two alerts fire across all eight, both
correct; before these changes the docs-after-deploy case fired a third that was
wrong. This file has now had three bugs in three attempts while being the single
component that can lock a person out of fixing it, and reasoning about shell
control flow by reading it is what produced the previous two.

### The sync script locked itself out, and took workflow deploys with it

`scripts/pull-workflows.sh` runs from cron out of a clean clone at
`/opt/automator-sync`. That clone sat at `9cf9c1c` for six hours, refusing to
move, alerting once every half hour that a deploy was waiting for code that had
already been deployed.

**The fix for this was already written and could not reach the machine.**
`already_deployed()` arrived in `d87fe11`, which is *after* `9cf9c1c`. So the
script cron was executing had no such function — it was the older version, the
one that assumes forever that the deploy it asked for has not happened. The
only thing that installs a new version of the script is the script
fast-forwarding its own clone, and it refuses to fast-forward while it believes
a deploy is pending. It believed that because it lacked the check that would
have told it otherwise. A fix that cannot be delivered by the mechanism it
fixes is not delivered at all.

Recovery was one `git merge --ff-only origin/main` on the host, by hand. There
is no version of this the script could have done for itself.

**The half that was not noisy is the half that mattered.** `sync_live` runs
*before* the refusal — line 120 in the stranded version — so every minute it
copied `workflows/` out of the pinned clone and into the deployed directory. A
workflow pushed during those six hours would have been reverted to its
`9cf9c1c` content once a minute: no error, no alert, no failed run. Editing a
workflow and watching nothing happen, on the one path this project exists to
make instant. Nothing was actually lost, and only because the stranded range
happened to contain no `workflows/` changes at all. That is luck, not a
property of the design.

**What this says about the arrangement.** The clone is updated by nothing but
the script inside it. Coolify updates its own deploy directory and never
touches this one, which is deliberate — `dad7d43` moved git out of the
directory Coolify rewrites for good reasons that still hold. But the
consequence is that a bad version of the script is self-sustaining, and its
blast radius is not "alerts are wrong", it is "pushes to `workflows/` silently
do not land". The alert being wrong is what you see; the workflow revert is
what costs you.

**Two real problems found while diagnosing this, neither of which caused it.**
Recorded so they are not re-derived. First, the alert names
`git rev-parse --short "$target"` — origin/main's tip — while listing the
runtime files from the *whole* gap between the stale checkout and that tip. A
documentation commit therefore gets blamed by name for `src/` files from
commits hours older, which is what sent this diagnosis down the wrong path
twice. Second, `already_deployed()` judges by every changed file outside
`UNSPOKEN_FOR`, and that includes `CHANGELOG.md`. A docs commit landing between
a runtime push and its deploy makes a trusted witness mismatch and reports the
runtime files as undeployed when they are live. Both are worth fixing; neither
is what happened here.

**Still open.** The script cannot tell when it is itself out of date. It has
`origin/$branch` fetched and its own path on disk, so noticing that
`scripts/pull-workflows.sh` differs from the tip is available to it — and "the
script is stale, fast-forward by hand" is a different instruction from "deploy
in Coolify", which is the one it kept giving while being unable to act on it.

### The chat id alerts go to is configuration, not a credential

`TELEGRAM_CHAT_ID_HUZAIFAH` moved out of the secret store and into Variables.
It is the destination for nine alerts across the-mantra and pblsh, it
authenticates nothing on its own, and while it sat in Secrets it was registered
with the log redactor — so "which chat did this alert go to" read `••••` on
every run page that could have answered it.

**This was already settled; it just had not been done.** The entry that split
the Telegram bots into credentials decided that the bot is a credential and the
recipient is not, and said the chat id would be read straight from the
environment for exactly this reason. It ended up in the secret store anyway,
which is the outcome that entry was written to avoid.

**Nothing in the code changed, and nothing had to.** All nine call sites are
bare `process.env.TELEGRAM_CHAT_ID_HUZAIFAH` reads; none declares it with
`defineSecrets`, so there was no schema, no boot check and no lookalike warning
to update. Both stores mirror into `process.env` identically — `apply()` in
variables.ts and `setSecret()` in secret-store.ts do the same assignment and the
same baseline restore on delete — so the read path is byte-identical either side
of the move. The stored value is deliberately the same `443332004` that
notion-contents-update-notification.ts already carries as its literal fallback,
so the two agree rather than quietly disagreeing.

**What it buys beyond being readable: the dashboard can see the name now.** That
same earlier entry recorded as an accepted cost that a bare env read is
invisible to everything — the wanted list on Credentials is built from
`defineCredential`, the boot check from `defineSecrets`, and a loose
`process.env` read is neither, so nothing knew the name existed to report it
missing. As a variable it is a row with a note saying what it is for.

**The risk, now carried in the open.** Every call site falls back — eight to the
workflow's own Telegram credential chat id, one to the literal. A deleted or
mistyped value therefore does not fail; it silently redirects alerts to whichever
chat each bot defaults to. That was already true. Moving the value into a store
whose whole point is that you can read it makes it likelier somebody notices
before it matters.

**Nothing else in the store is a candidate, recorded so the audit is not
redone.** The other loose secrets are all keys, tokens or HMAC secrets. The
twelve `field of …` rows cannot move at all: a credential is several values that
are only meaningful together, there is no second store, and the provider's test
probe needs them together. But the ones among them that are not credentials —
`R2_*_BUCKET`, `_ENDPOINT`, `_PUBLIC_URL`, `META_*_PAGE_ID`, `_IG_USER_ID`,
`WHATSAPP_*_PHONE_NUMBER_ID`, `TELEGRAM_AI_DIVISION_CHAT_ID` — are already
`secret: false` in providers.ts and already excluded from the redactor, so they
read in plain text where it matters without leaving the bundle.
`WHATSAPP_VERIFY_TOKEN` was the one genuine near-miss and stays put: it is a
shared handshake secret, and the variable store's name guard refuses a `_TOKEN`
suffix regardless.

### Variables and MCP now look like the rest of the dashboard

Both tabs were built form-first: a wall of explanation, then an always-open
form, then the table you actually came to read, pushed below the fold. Their
rows used a different set of controls from every other table here — `.tag`
buttons where Credentials uses `.btn`, a raw `onsubmit="return confirm(...)"`
where the shell already delegates `data-confirm`, an empty state that was not
in a card. Two tabs written at different times had drifted into two designs.

**Credentials is the shape, because it is the one that was designed.** Both
pages now open with a stats strip, keep the explanation to a `.note` with real
paragraphs instead of stacked `<br><br>`, and put the table directly under a
toolbar that carries the same filter box Credentials has. Delete goes through
the shell's `data-confirm`, so all three tabs ask in the same voice.

**The form is a button until you want it.** A checkbox and a CSS sibling rule —
the trick `.pauser` already uses on the workflow bar — rather than script, so
there is nothing to rebind. It unfolds itself for the three cases where the
form *is* the page: an edit, a refusal you have to correct, and a store with
nothing in it yet.

**Two columns stopped disappearing at the wrong width.** The `.vr` and `.mr`
grids were never given a narrow-screen variant, so between 560px and 880px the
header dropped cells the rows still rendered — a value column with no name over
it. Both now collapse deliberately, and MCP's *Last used* survives, since that
column is the whole argument the page makes about what "connected" means.

**The explanation collapsed to one line.** Both tabs opened with four or five
lines of prose that you read once and then scrolled past on every visit after.
It is now a `<details>`: the summary carries the half you would be punished for
not knowing — *these are stored in plaintext and never redacted*, *nothing here
is "connected"* — and the reasoning is one click below it. Open by default only
when the tab is empty, which is the one visit where the explanation is the
content. Deleting the prose was the other option and was not taken: it is the
paragraph that stops somebody putting an API key in Variables.

**A token row on a phone is two lines instead of four.** It had the scope pill
on one line, *last used* on the next and Delete alone on a fourth, furthest
from the name it belongs to. Now the name has the first line and everything
else shares the second — scope, when it was last used, and the button at the
end of it. Delete is deliberately not up beside the name: it is the loudest
control on the row and the one that cannot be undone, and the first thing your
eye lands on should be which token this is.

The fix that was not obvious: *last used* needs `flex-basis: 0`, not `auto`.
Flex decides where a line breaks from each item's content width **before** it
shrinks anything, so with `auto` a long client name still pushed Delete onto a
line of its own. At `0` it claims no width for that decision and then grows
into whatever the pill and the button leave, ellipsising instead of wrapping.
The call count stays behind `hide-sm` — it fits on neither line at 375px, and
the stats strip above already carries the total.

**MCP's scope pill now marks the token that can do damage.** Full scope reads
yellow and read-only reads muted; it was the other way around, which put the
warning colour on the harmless one.


### The deploy-waiting alert now stops when you deploy

`scripts/pull-workflows.sh` refuses to fast-forward a commit that touches
`src/` and says so on Telegram, because that code is baked into the image. What
it never had was a way to learn that the deploy it asked for had happened. Its
own HEAD is the only thing it consults, the refusal is the only thing that
holds HEAD still, and a deploy moves neither — so one `src/` push produced an
identical alert every minute for as long as the server ran, collapsed by the
half-hour cooldown into a message that said "go and deploy" to somebody who
had. Thirty of them in an afternoon, all about a commit that went live in the
first hour.

**Coolify's checkout is the answer, so it is now asked.** Before alerting, the
script compares the deployed directory's copy of each changed file against that
commit's blob. If they match, the deploy already happened and this clone
fast-forwards to catch up — which is also what makes the *next* refusal
truthful, since it is then measured from the commit the container is running
rather than from one that went live hours ago.

**Reading those files is not a git operation in that directory.** The rule that
no git command may run in Coolify's checkout stands: `git hash-object` runs in
the clean clone against a path over there, and that checkout's own dirt — the
injected `ARG` lines, the rebuilt compose file, the overwritten `README.md` —
is never consulted, because those three files are excluded from the comparison.
So is `workflows/`, which this script writes itself and which would therefore
only ever report its own HEAD back to it.

**Judged on every trustworthy changed file, not just the blocking ones.** A
commit touching nothing but the `Dockerfile` is still answerable through its
`CHANGELOG.md` line. When a diff leaves nothing trustworthy at all, the honest
answer is "cannot tell" and it alerts: a deploy wrongly asked for costs one
message, a deploy wrongly assumed done costs the deploy.

## 2026-09-07

### MCP tokens are made on the dashboard, and carry their own scope

The endpoint shipped reading a single `MCP_TOKEN` from the environment, which
made connecting a second machine a redeploy and revoking one a redeploy for
everybody. Tokens are now rows: minted on the MCP tab, named for where they
live, deleted individually.

**Only the sha256 is stored.** The plaintext is rendered once, on the response
to the POST that created it — which is also why that route answers with a page
instead of redirecting the way every other form here does. The value cannot go
in a query string and is not in the database to be fetched on the next request.
A lost token is replaced, not recovered, and a copy of `automator.db` is not a
set of working keys.

**Scope is per token: `read` or `full`.** The point of having several is that
they are not equally trusted — the phone can look, the laptop can replay. A
read token is not merely refused the write tools, it is never shown them:
`tools/list` is filtered by scope, which is safer *and* cheaper, since a tool
list is re-sent on every turn whether or not anything calls it (978 tokens
read-only against 1503 full). The call is still refused separately, because a
client could be holding a list cached from a different token.

**Minting needs `DASHBOARD_WRITE=1` and a dashboard that authenticates.** That
is a stricter bar than the Credentials tab and deliberately so. The argument
for that form was that a credential typed into it never passes through a
transcript, and the flag lets a deployment decline the trade. This form is the
mirror image — it *emits* a credential for an endpoint that can trigger and
replay production workflows — so on an unauthenticated dashboard it would be a
public "give me an API key" button.

**"Connected" is not a thing that can be reported, and the tab says so.** MCP
over HTTP is a request and a reply; nothing stays open. A green dot would be a
lie about a socket that does not exist. What is recorded instead is the true
statement underneath the question: which client used this token, how recently,
how many times — the client name taken from the `clientInfo` on the handshake,
which is the only message that carries one. The useful state is **never
used**, which is the honest answer to "I pasted it in and nothing happened".
`/healthz` carries the same fact for an uptime check.

`MCP_TOKEN` still works and is always full scope. It is the bootstrap — the
form that mints the first stored token is only reachable if you can already get
in — and the way back after deleting every token.

### Seven more MCP tools, and three prompts

`hotspots` (slowest steps, slowest endpoints, wasted retries), `trend` (runs
per day, and which workflows went quiet), `config` (secrets, variables and
credentials: set, connected, last test — never values), `test_credential`,
`inbox`, `set_variable` and `clear_rejections`. Search became a `contains`
argument on `runs` rather than an eighteenth tool: a search is a run list with
one more condition, and a separate tool would be a second description charged
on every turn to say the same thing.

**`trend`'s reason for existing is the DROPPED OFF section.** A workflow that
stops being called does not fail, does not alert, and appears nowhere else —
quiet is indistinguishable from healthy in every other view here. Comparing the
two halves of the window is the only thing that catches it.

**`hotspots` orders by total time, not by average.** The step worth looking at
is the one the runner spends its life in, which is usually a merely-slowish
step called constantly rather than the rare outlier a max would surface. It
also reports retries, which are invisible in the run list: a run that failed
twice and then succeeded is one green row.

**Prompts, rather than more tools.** `/automator:triage`, `/automator:diagnose`
and `/automator:improve` are canned questions the client turns into slash
commands. A prompt is fetched only when it is run, where a tool description is
re-sent every turn — so a routine worth writing down belongs in a prompt, and
that is now the rule for anything that is a sequence of existing calls rather
than a new question.

**`set_secret` was refused.** A secret an agent types is a secret in a
transcript, which is the reasoning already written into the Credentials tab.
`set_variable` is fine because a variable is explicitly not a credential, and
`src/core/variables.ts` refuses anything shaped like one at the door — that
guard is what makes the tool safe to have.

**A silent bug worth recording:** the first cut of `contains` escaped `%` and
`_` in the LIKE pattern but the statement had no `ESCAPE` clause, so SQLite
read the backslash literally and a search for `MONDAY_API_TOKEN` matched
nothing at all — no error, just an empty list that looked like an answer.

### Claude can read the runner directly, over MCP

`POST /mcp` — ten tools over the run history, behind its own `MCP_TOKEN`. Six
read (`overview`, `workflows`, `runs`, `run`, `failures`, `rejections`), four
act (`trigger`, `replay`, `resume`, `set_paused`).

**The whole design constraint was tokens, and the reference point was n8n's
MCP, which was too expensive to use.** Four causes, each settled here:

1. **No tool returns a workflow definition.** n8n's returned node graphs —
   positions, `typeVersion`s, connection maps — thousands of tokens of canvas
   layout per workflow. A workflow here is a TypeScript file, so an agent that
   wants to read one reads the repository. This is the settled one: a
   `get_workflow_source` tool was considered and refused, because in Claude
   Code the repo is already open and duplicating it into a tool result is
   paying twice for the same bytes.
2. **The list and the detail are different calls.** n8n returned every node's
   input and output to report a 401. `runs` is one line per run; `run` is the
   only expensive call, and it carries a byte ceiling (`MCP_MAX_BYTES`,
   default 24k ≈ 6k tokens) with a marker naming what was cut and how to get
   it.
3. **Ten tools, one-line descriptions.** A tool list is a fixed cost paid on
   every turn of every conversation, called or not. Forty tools with paragraph
   descriptions is most of a context window before anything happens.
4. **The server aggregates.** `failures` groups failed runs by workflow and by
   a normalised error signature and returns eight lines, rather than handing
   over two hundred rows for the model to count. Ids and long numbers are
   collapsed so one recurring fault is one group; three-digit HTTP statuses
   survive, because a 429 and a 500 are not the same problem.

Results are compact text tables, not JSON — JSON repeats every key on every
row, which on a twenty-row list is most of the payload. Ages are relative
(`14m`, `2d`), and run ids print as eight characters, resolved back by prefix
through `store.resolveRunId` (which refuses an ambiguous prefix rather than
guessing, since one caller is about to replay it).

**Captured bodies are returned whole**, step payloads and HTTP request/response
alike. Chosen deliberately over shape-only summaries: a failure you cannot
diagnose without opening the dashboard defeats the point. The trade is that
those bodies carry customer data — they are redacted of *secrets* on the way
into the database, never of PII — so a StudentQR run puts a real phone number
in a conversation. Documented rather than prevented.

**Write tools are included, replay included.** The alternative was read-only,
and it was rejected: "re-run that failed delivery" is the thing you actually
want from an agent at 9am. The compensation is that the risk is stated in the
tool description the model reads (`SIDE EFFECTS: … it posts or sends again`)
and in the server's `initialize` instructions, which ask for confirmation
before either is called.

**No SDK.** MCP over HTTP is JSON-RPC in a POST body, and stateless — no
sessions, no SSE — is about eighty lines. A dependency would buy server-
initiated messages, which a query surface has no use for.

**`MCP_TOKEN` unset closes the endpoint, rather than warning and opening it.**
This deliberately breaks symmetry with `DASHBOARD_USER`/`DASHBOARD_PASS`, which
warn and stay public. The dashboard is read-only about what a workflow *is*;
this endpoint can start one. The failure mode of leaving it open is not a
disclosure, it is somebody else's Instagram post.

`planReplay` and the blocked-credential scan moved to `src/server/inspect.ts`.
Both now have three callers — HTML, JSON, MCP — and a third copy of "why a
replay is refused" is how one of them quietly starts lying.


### The two things that need a person now say so on the alert channel

Reloading turned most pushes into no-ops for the operator. The two cases that
still need somebody were both a line in a container log, which is not a place
anybody looks — so the automation quietly stopped working and looked exactly
like it working.

**A shared `_` file switching reloading off** now alerts. It is the only
refusal that does not fix itself: a file that will not load is retried on the
next save, with the person who saved it watching. This one stays off until a
restart, and until then every *later* workflow change silently does not apply
either — which is the compounding failure worth a message.

**`pull-workflows.sh` refusing a `src/` change** now alerts too, naming the
short sha and the blocking files. Without it the script's whole design — refuse
rather than half-apply — degrades into changes that silently never ship.

**The script sends through the container, not from the host.** New `--alert`
flag on `src/index.ts`, reached with `docker compose exec`. The host has no
Telegram token and no reason to grow one; the container already holds it. The
flag sits after the stores load and before the loader, for the same reason
`--secret` does: telling somebody a deploy is waiting must not depend on the
current code being loadable, which is frequently the exact situation.

**The short sha is in the message deliberately.** It makes each waiting commit
its own alert, so a second push while the first is undeployed is heard, while
the existing 30-minute cooldown collapses the per-minute repeats of one. A
reminder every half hour that a deploy is pending is the correct amount of
nagging.

**Every alert failure is swallowed on both paths.** A Telegram outage must not
turn "a deploy is waiting" into "the pull script is broken", and must not make
a cron job report a failure its real work did not have.

### The deploy alert never sent, and said nothing about it

Caught on the live deployment: the `src/` refusal fired correctly and wrote its
log lines, and the Telegram message never arrived.

`notify()` used `docker compose exec`, which resolves a project from the working
directory. Once `AUTOMATOR_LIVE_DIR` moved the git work into a clean clone, the
working directory became a checkout that has a compose file and no running
containers — so every alert went to a project that was not there. It now finds
the container by name pattern and uses `docker exec`, which does not care where
it is run from. `AUTOMATOR_CONTAINER` overrides the pattern; the default
`^automator[-_]` handles Coolify's per-deployment name suffix.

**The second bug is the one worth remembering: `|| true` with the output
discarded.** Not failing the cron run was right; leaving no trace was not. A
broken alert is invisible by construction — you find out when it fails to warn
you about something real. It now prints a line saying it could not alert, and
still exits successfully.

### Coolify's checkout is not a place git can be run

Measured on the live deployment: Coolify rewrites tracked files in the
directory it deploys from. It injects eight `ARG` lines into the `Dockerfile`
and rebuilds `docker-compose.yml` with its own labels and networks. `git
status` there is permanently dirty, so `pull-workflows.sh` — which refuses on a
dirty checkout, correctly — could never have run on that deployment at all.

So git stops running there. `AUTOMATOR_LIVE_DIR` points at the deployed
directory, a separate clean clone does all the git work, and the deployed
directory is touched in exactly one way: `workflows/` is rsynced into it.
Coolify does not modify `workflows/`, so the two never collide.

**Relaxing the dirty check instead was the obvious alternative and is wrong.**
The files Coolify rewrites are tracked, so a fast-forward that touched any of
them would either fail or silently discard Coolify's build configuration. An
ignore-list of "files Coolify is allowed to have modified" would be a guess
about another tool's internals, revised every time it changed.

**The sync runs on every invocation, before any decision about pulling.** It
was written to run only after a successful pull, and testing found the hole:
with a `src/` change pending — so every run refuses — a Coolify deploy that
reset the live directory would stay reset until somebody deployed. Whatever is
checked out is what the container is meant to be running, and every exit path
has to leave that true.

**`rsync --delete`, and it is safe because `workflows/` is ours.** A workflow
deleted upstream has to disappear from the running deployment too, and nothing
else puts files in that directory. rsync writes nothing when the files already
match, so the every-run sync costs nothing and cannot wake the file watcher
spuriously.

### The pull script shrugs at a network that drops connections

Measured on the deployment host: about 30% of TCP connections to GitHub never
open at all, on the host and inside Docker alike, while the ones that do
connect in five milliseconds. Coolify's deploy opens several connections for a
full clone and so fails most of the time; a `git ls-remote` opens one and
usually works. That is somebody else's network, and this script has to live
with it rather than report it.

So the fetch is retried three times and a total failure exits 0 silently. The
next run is sixty seconds away and a fetch that fails now and succeeds then has
cost nothing; treating it as a fault would fill the log with failures and teach
whoever reads it to stop.

**What it must never do is fall through.** A failed fetch reaching the
comparison below would compare against a stale `origin/<branch>` and could
conclude there was nothing to do — which looks identical to being up to date
and is not.

### And a push can now apply itself, without becoming a deploy

Reloading made a `git pull` on the server a live workflow update. This closes
the last gap: `scripts/pull-workflows.sh` on a minute's cron turns a `git push`
into one, with no redeploy and no restart.

**A shell script on the host, not a workflow.** The obvious-looking version —
a cron workflow inside automator that pulls its own repo — cannot work and
should not: `workflows/` is mounted read-only, the image has no git, and code
that rewrites the source it is running from is a hole, not a feature.

**It blocks on what the container actually runs, not on "anything outside
`workflows/`".** `src/`, `package.json`, `bun.lock`, the Dockerfile, the
compose files and tsconfig are baked into the image; pulling a change to any of
them would leave the checkout claiming to be a version the container is not,
and `git log` on the server would then lie about what is deployed. The obvious
rule — refuse unless only `workflows/` changed — was tried and is wrong here:
nearly every commit in this repo also touches `CHANGELOG.md`, so it would block
almost every push.

**Docs-only pushes fast-forward silently** rather than being refused. Nothing
for the container to notice, but a stale README on the server is its own small
trap.

**It refuses a dirty checkout, a detached HEAD, and a non-fast-forward** and
says which. Each of those means somebody has been working on the server, and a
script that quietly resolved it would be destroying work to save a restart.

**Coolify's automatic deploy has to come off to use this**, and the README says
so where the cron line is: otherwise a push starts a redeploy and this pull at
the same time and the restart happens anyway. It is a choice between automatic
redeploy on every push, and automatic reload on every push with deploys
triggered when they are actually needed.

### A workflow change no longer costs a restart

Everything above shortens the restart. This removes it for the case that
actually happens daily.

Workflow files are leaves — nothing in `src/` imports them — so a changed one
can be imported again and swapped into the registry while the process keeps
running. `src/core/reload.ts` watches `workflows/`, waits a second for the
filesystem to go quiet, revalidates the whole set, and replaces it in one
assignment. Runs in flight, the queue, the cron timers, the open sockets and
the SQLite handle are all untouched.

**A run holds the workflow object it started with, and that is the whole safety
argument.** A run half way through when you save finishes on the code it
started with; the next trigger gets the new code. There is no run that is half
old and half new, and this falls out of how JavaScript modules work rather than
being something the reloader has to arrange.

**A file that does not load changes nothing.** Validation happens before the
swap, so a typo leaves the previous set running with an error in the log — the
opposite of boot, which stops the process. Both are right: at boot there is no
good version to keep, and here there is. A reload's failure mode has to be
"your change is not live yet" and never "the runner is down".

**`_`-prefixed shared files switch reloading off until a restart, rather than
reloading anyway.** The cache-busting query the loader appends does not reach a
relative import — `new URL("./_x.ts", ".../w.ts?v=3")` drops it — so a changed
helper would stay the copy already in memory while the workflows around it went
new. That mixed state is worse than not reloading and, unlike a refusal,
invisible. The warning names the file and says a restart is needed, which is
what you were going to do anyway.

**`loadWorkflows` now clears the secret and credential accumulators first.**
`problems` and `requirements` are module-level arrays that only ever grew,
which is invisible at boot and wrong on a reload: a declaration that was broken
and has since been fixed would keep failing every future reload, and a deleted
workflow would stay reported as blocked forever. The loader is the only thing
that imports workflow files, so it is the only place that can honestly reset
them.

**The scheduler is rebuilt wholesale rather than diffed.** Cron expressions are
absolute — croner computes the next 09:00 from the expression, not from when
the timer was made — so a job taken down and put straight back up fires at the
same moment it would have. Diffing would buy nothing and would add a second
place for "is this scheduled" to disagree with the registry.

**On by default, `WORKFLOW_RELOAD=0` to switch off.** A flag you have to
remember defeats the point, and the watcher is inert on a deployment whose
files only change when the container is replaced anyway.

**What it does not reach:** `src/`, dependencies, and environment variables.
Those are still a restart, and a `git push` is still a restart too — that
triggers a redeploy, and a replaced container is a restart whatever this does.
What it buys is that a `git pull` on the server is now a live workflow update.

### The 503 after a deploy was our own health check, not the proxy

A redeploy left the public URL answering 503 for about thirty seconds, and the
container restart is two of them. The other twenty-eight were spent waiting for
Docker to run its *first* health check: at `interval: 30s` nothing is asked
until thirty seconds in, the container is not marked healthy until it answers,
and a reverse proxy does not route to a container that is not healthy. The app
was up and answering roughly a second after boot the whole time.

`interval: 5s`, `start_period: 3s` in both `docker-compose.yml` and the
`Dockerfile`. The unreachable window goes from ~32s to ~5s, which is the
difference between a deploy that drops a webhook and one that probably does
not.

**`retries` went up, 3 → 5, at the same time.** Shortening the interval also
shortens the time to *unhealthy* — 3 × 30s was 90s of grace, and 3 × 5s would
have been 15s. The runner is a single process, and a heavy synchronous moment
holding the event loop should not be able to flap it out of the proxy. 5 × 5s
puts it back to a defensible 25s while keeping the fast half fast.

**This does not close the window, it shrinks it.** A webhook that arrives while
nothing is listening is one we never received, and nothing in-process can
recover what it never saw — that part belongs to the sender's own retries. What
this buys is six times less of it.

### A cron tick that lands in a deploy leaves a mark now

A deploy takes a few seconds and a cron expression does not care. Croner
schedules forward from process start and has no memory across restarts, so a
job due at 09:00 on a deploy that landed at 08:59:30 simply never fired — no
run row, no log line, and a workflow page whose newest run is yesterday's.
That page looks identical to one whose scheduler has quietly died, which is the
expensive part: the failure you cannot see is the one you find out about from
somebody else.

`reportMissedTicks()` runs at boot, asks each cron job what it would have done
since that workflow's last cron run, and writes one `skipped` run row saying
how many were missed and when the latest was due.

**It reports and does not catch up, and that is the whole decision.** Running
them was the obvious alternative and it is wrong twice over: a 09:00 daily
report delivered at 15:40 because that is when the deploy finished is a
surprise for its recipients, and a crash-looping process would re-deliver it on
every boot. "Run now" is already one click away, and the person clicking it
knows what time it is. If some workflow ever really wants catch-up, that is an
opt-in on its own trigger, added when something concrete asks for it.

**The row it writes is also what stops it repeating.** Being a `cron` run, it
becomes the workflow's newest one, so the next boot measures from there and the
same gap is reported once rather than on every restart of a crash loop.

**Bounded to 24 hours and 50 ticks.** A workflow that was off for a fortnight
coming back with a fortnight of missed ticks is noise, not news — the same
judgement, and the same number, the inbox already makes about a delivery older
than a day. Past 50 it says "at least 50", because the exact figure for a
per-minute cron is worth nothing next to the fact that it happened.

**A workflow with no previous cron run reports nothing.** `lastRunAt` returns
null both for "never ran" and for "ran, but that run has been pruned", and the
caller cannot tell them apart — so it treats null as no point to measure from
rather than inventing one, and a fresh deployment stays quiet.

**Poll triggers are left out.** A missed poll tick costs nothing: the seen-set
only advances after a successful run, so the next tick refetches and delivers
whatever it had not delivered. Cron is the only trigger where a skipped tick is
work that never happens.

**No alert.** Every deploy that lands near a scheduled time produces one of
these, which is exactly the traffic the alert cooldown exists to suppress —
and unlike a failure there is nothing in it to act on.

### The shutdown grace period was half a promise

`SHUTDOWN_TIMEOUT_MS` is 20s and the README said so, but nothing told Docker
about it. Docker's own grace period defaults to 10s, and it is the shorter of
the two that decides: SIGKILL landed while `index.ts` was still counting down,
so a run that would have finished at second 15 was killed anyway. The drain
loop, its log lines, and the documented number were all describing a window
that did not exist.

`docker-compose.yml` now sets `stop_grace_period: 30s`. Coolify starts the
stack with `docker compose up -d --build`, so the compose path and the Coolify
path both pick it up — there is no second place to set this.

**30s rather than exactly 20s**, so the two numbers are not tied together by
coincidence. The runner's timeout is the one that should decide when to give
up; the container's job is to be comfortably out of the way while it does.
Setting them equal makes every future rise in `SHUTDOWN_TIMEOUT_MS` silently
ineffective again, which is the bug this entry is about.

**Not fixed here, and worth knowing they exist:** a cron tick due during the
restart window is still never caught up, and webhook recovery is still
at-least-once, so a run killed mid-way repeats the steps it had already done.
Both are documented behaviour rather than accidents, and neither is what this
change was about.

### The issue board's phone column was renamed out from under us

Every technical-issue notification since the "BORANG MASALAH TEKNIKAL" form was
rebuilt went to support and to nobody else. The run was green, the message was
sent, and the teacher who reported the problem never heard back. The run page
said "the board has no phone number for this teacher", which was true of the
column the code was reading and false of the board.

The rebuild moved the number from a plain text column, `short_text8`, to a real
Monday phone column, `phone50au8vfa`, and deleted the old one. `issue` and
`info` already carried newest-first fallbacks for exactly this rebuild; `phone`
was missed, and unlike those two it also changed *type*, so it now reads
through `f.phone` — a phone column's display text carries whatever Monday
appends for the country, and the number lives in the value JSON.

**`short_text8` is not kept as a fallback, and that breaks the pattern the
other two follow.** `status5` and `short_text3` are still on the board, so
items raised before the rebuild still populate them and reading them still
returns something. `short_text8` was deleted outright: no item has it, historic
ones included, so listing it would be a fallback that can never fire.

The wider point is that this class of bug is invisible from a run page. A
missing column and an empty cell are the same `undefined`, and `notify()` is
right to treat an absent number as "tell support only" rather than an error —
a teacher who genuinely left the field blank is not a failure. What that costs
is that a renamed column looks exactly like a board full of people who did not
give their number, and it goes on looking like that until somebody tests with
their own phone.

## 2026-09-06

### A switch that can only ever be flicked down

Turning a workflow off meant editing its file and redeploying. That is the
right cost for changing what a workflow *does* and the wrong one for "this is
posting nonsense, stop it now" — the moment you actually want it, a redeploy is
the slowest tool in the room, and the workaround people reach for instead is
deleting a credential, which breaks four other workflows and leaves a run
history full of red that means nothing.

So the Workflows tab has a pause button on every row, and the workflow page has
one with a box for the reason. It is a row in `workflow_pauses`, so it takes
effect immediately and survives a restart. Paused means the cron or poll timer
is taken down, the webhook route stops matching, `ctx.run()` from another
workflow is refused with a reason, an accepted-but-unrun delivery is dropped at
the next boot rather than replayed, and a `register`ed provider subscription is
deleted at the next boot too.

**The switch can only ever turn a workflow off.** A file that says
`enabled: false` shows as *Disabled*, gets no button, and cannot be started
from the browser; resuming removes the pause and lets the file answer again
rather than overriding it. The symmetrical version — a database column that
wins in both directions — was the obvious design and it is the one that makes
the repo a lie: two deployments running the same commit and doing different
things, with the difference visible only in SQLite. That is precisely the drift
this project left n8n to avoid, and a kill switch is the half of the feature
that is actually wanted at 2am. The cost is one asymmetry to explain, and the
two words on the dashboard carry it: **Disabled** means change the file,
**Paused** means click Resume.

**Run now still works while paused**, from the button and from `bun run
trigger`. Off means "stops firing by itself", not "cannot be tested" — which is
what `enabled: false` had always meant here, since the dashboard would happily
run one of those. Closing that would make switching a workflow off something
people avoid doing, because they could no longer check whether the fix worked
before switching it back on.

**The scheduler is edited when a pause changes, not consulted on every tick.**
`scheduleWorkflow` / `unscheduleWorkflow` take the croner job up and down, so a
paused workflow's *Next* column reads `—` instead of a time it will not honour.
The check in `runWorkflow` stays as a backstop for the tick that was already in
flight when the button was clicked; it is not the mechanism. Nothing is caught
up on resume: four missed cron firings do not become four runs, they become
none.

**Not gated behind `DASHBOARD_WRITE`.** That flag is about whether a browser may
put a credential into the encrypted store; this writes no value and configures
nothing, and it is the same category as Run now, Resume and Replay, none of
which have ever been gated. `DASHBOARD_USER`/`DASHBOARD_PASS` is the control
that covers all of them. The compensation for a public dashboard is that a
pause is loud rather than silent: warned when it happens, warned again at every
boot, counted on `/healthz`, and marked `◐` by `bun run list`.

The control is a switch showing the current state, not a pair of action
buttons, and that is the second attempt. Resume was first a play triangle
inside a ring, which at 11px is a dot sitting next to the Run now triangle it
shares a row with — two different acts (start it once now; let it start itself
again) that looked like one button. A switch cannot be confused with a play
button at any size, and it answers "is this thing on" without being clicked.
On is a filled track and off is an outlined one, because a knob moving 12px is
a difference you have to go looking for.

It is sized to the control beside it — 28×16 in a box the same height as the
Run now button, sharing its centre line. The first attempt was 20×11, which
next to a 23px button is a chip floating beside a control rather than half of
a matched pair, and looked exactly as unconsidered as it was.

The switch lives on the list rows only. A row cell has no space for a label,
so it needs a glyph; the workflow page's bar has the room, and there an icon
beside the word it duplicates is decoration to look past — so those buttons
are words alone, Run now included.

The reason box is revealed by the Pause button rather than sitting on the bar:
click Pause, optionally say why, click *Pause workflow*. Permanently visible,
it was a field asking a question nobody had while they were reading the page.
It is a checkbox and two CSS rules rather than script, because that bar is
inside the region the 15s refresh replaces wholesale — a listener bound to the
old button would go with it, where CSS state comes back with the markup. The
refresh also treats an open box as busy, the same way it already steps around
an open menu, so it cannot fold away what somebody was typing.

A workflow its file disabled gets the switch too, drawn off and **not
clickable**, with a title saying which file to edit. Rendering nothing there
was the first cut and it is the worse answer: a row that shows a state with no
control is a dead end, and "where do I click" is exactly the question it
leaves you with.

The note field is operator-typed text rendered on a web page, so it goes
through `redact()` and a 200-character cap at the storage boundary like every
other observational string.

### The caption was there; nobody went looking for it

The cross-poster failed a row — "Femme fatale - video" — with *Caption section
is empty*, on a page whose caption is plainly visible in Notion. Both were
telling the truth. The page's caption sits in two paragraphs **nested under**
the quote block, and the quote itself holds nothing; `parsePage` read only the
page's own children, saw an empty quote, and refused the row. Notion nests like
this whenever an author presses Enter inside a quote instead of shift-Enter, so
this was never about one page: every row written or edited that way would fail
the same way, and the alert would keep pointing at the one place the caption
already was.

The page body is now read depth-first to two levels — the same
`fetchNestedBlocks` walk the Telegram bot's page reader has always done — and
each block keeps the depth it was found at.

**The Caption section takes text from every block under it, nested children
included.** Matching `/caption` in the bot exactly was the point: the author
checks a caption there and expects that to be what goes out, and the two
readers disagreeing is what this bug *was*. The stricter alternative — accept
the quote's own text plus anything nested beneath a quote — fixes this page and
still fails the next author who typed a caption as a plain paragraph, for a
rule nobody can see from inside Notion.

**Media links and the Postings checklist stay top-level.** That is what the
kept depth is for. Nesting is not neutral there: File(s) carries an
instructional callout, and the content skill deliberately hides reference
Drive links inside quote blocks under Image Prompt(s) *because* the parser
ignores them. Following children everywhere would publish a note as a post
asset and let a nested to-do stand in for a platform.

**Headings only mark sections at depth 0.** A heading inside a toggle or a
column is something an author wrote, not a new section — reading it as one
would silently end the section it appears in.

Costs about four extra Notion reads per row, sequential, well inside the
API's rate limit and the row's timeout.

### A receipt is not an execution

The StudentQR relay's run list was mostly nothing. One Meta callback URL
receives a teacher's WhatsApp message *and* a `sent`, `delivered` and `read`
receipt for every notification that number sends — orders, issues, card status,
badges, welcome, all of which go out through the same number — so the receipts
outnumbered the real traffic several to one, and each was a full run: a row, an
inbox entry, log lines, and a concurrency slot. Because the relay is
`onOverlap: "queue"`, a burst of read receipts also took its turn in the queue
*ahead of* a teacher waiting on support. The workflow already knew they were
nothing; it just knew too late, returning `relayed: false` after the
bookkeeping was done.

So a webhook trigger can now decline a delivery before any of that:
`filter: (body) => true | "why not"`. A reason answers the caller 200, is
counted in a new `ignored` table, and starts nothing.

**Filtered at the door rather than recorded as a `noop` run.** A new run status
was the obvious alternative and only fixes the list view — it still pays for
the inbox row, the log lines, the slot, and the place in the queue, which was
the half that was actually hurting. The whole value is in not starting.

**No `false`, only `true` or a reason.** A delivery that vanishes without a run
has to say why, because the counter is the only trace it leaves. It also means
a predicate that accidentally returns a string cannot mean "yes" — the type
fails towards recording rather than towards silence.

**A filter that throws runs the workflow anyway.** The two ways of being wrong
are not symmetrical: a needless run costs one row, and a delivery dropped on a
broken predicate costs the work and leaves a counter claiming it was deliberate.
Same stance as the reachability probe — a diagnostic that decides things is
worse than the fault it diagnoses.

**What was traded away:** the payload. An ignored delivery leaves a count and a
reason and nothing else, so a filter that is wrong shows up as a number going
up with nothing to inspect. That is why `run()` keeps every guard the filter
duplicates — a manual run, a replay and inbox recovery all bypass the filter —
and why the relay counts "a message with no text" separately from "a delivery
receipt": a teacher sending a photo and getting no answer is a person being
silently ignored, and burying it inside the receipt volume would hide it.

The reason is workflow-authored text in a primary key, so it is redacted,
capped at 80 characters, and bounded at 20 distinct reasons per workflow —
pruned least-recently-seen, and only when a new reason first appears, so the
high-volume path stays one upsert.

Verified against a running server with signed Meta payloads: three receipts and
a sticker were ignored with two distinct reasons and zero runs; a `failed`
status still produced a failed run carrying `Message undeliverable (131026)`,
which is the alert path and the expensive thing to lose; a real text message
still ran. A probe workflow confirmed a throwing filter runs anyway, that 30
distinct reasons prune to 20, and that a 300-character reason is cut to 80.

### Webhook registration was losing a race with the reverse proxy

Every Monday subscription failed on a deployment whose URL was correct the
entire time. The reachability probe added an hour earlier is what found it:
one second after boot, `https://…/healthz` answered **503**, and from outside
a few minutes later it answered `200 {"ok":true}` with a valid certificate.

Coolify's proxy does not route to a container until its Docker healthcheck
passes, and `docker-compose.yml` gives that a ten second start period. Webhook
reconciliation runs immediately after the server starts listening, so the
registrations went out three to sixteen seconds in — inside the window where
the public URL is a 503 from the proxy and the process behind it is perfectly
healthy. Monday verifies a new subscription by calling the URL, got the 503,
and refused, reporting it as `Internal Server Error [DOWNSTREAM_SERVICE_ERROR]`
— an error about Monday's own plumbing that is identical whatever is wrong.

So reconciliation now waits for `PUBLIC_URL` to answer before creating the
first subscription, polling every two seconds for up to two minutes. Waiting
costs nothing: reconciliation is deliberately not awaited by boot, so the
server is already listening and answering while this polls — including
answering the very healthcheck it is waiting on.

Past the deadline it warns and registers anyway, which is the same trade as
before and made for the same reason: a host that cannot reach its own public
name is still reachable from outside, so the probe stays evidence rather than a
verdict. This supersedes the entry below, which described the probe as
warn-only.

Verified by pointing the server at a stub proxy that 503s for fourteen seconds
and then serves a healthy `/healthz`: it logged the wait, re-probed, and
registered at fourteen seconds. The give-up path was verified separately
against a domain that does not resolve.

### The deploy now says when PUBLIC_URL cannot reach it

Monday refuses every webhook registration with `Internal Server Error
[DOWNSTREAM_SERVICE_ERROR]`, and means by it that *it* failed calling *us*. The
error describes Monday's plumbing rather than the endpoint, and it is identical
for a bad event name, a malformed config and a domain that does not resolve —
so it cannot be used to tell those apart. Two rounds of debugging went into a
cause the provider was never going to name.

`reconcileWebhooks` now fetches our own `/healthz` over `PUBLIC_URL` before the
first subscription is created, and warns with what happened: the DNS error, the
TLS error, the timeout, the wrong status. `/healthz` rather than a hook path —
it is unauthenticated, purpose-built for the question, and its body is a
contract rather than an error string somebody might reword. The body is checked
for `ok: true` and not just the status, which is what catches the case that
looks healthiest and is worst: a stale deployment still holding the domain.

It warns and does not block, and that is the whole design. A container
frequently cannot reach its own public hostname — no NAT hairpin,
split-horizon DNS — so a failed probe is evidence, not a verdict, and the
provider may well get through where we did not. A diagnostic that refused to
register would be worse than the fault it diagnoses. The message says so, so
nobody reads a false negative as a diagnosis.

Verified against all four outcomes: a domain that does not resolve, a domain
answering 404, a domain answering 200 with somebody else's JSON, and a URL that
reaches this process. One warning per boot, before the failures rather than
after them.

The same round of blind debugging also fixed the failure log itself, which
named the provider's message but not the URL it had been given — the success
line printed it and the failure line did not, which is exactly backwards.

### Monday's webhook registration was wrong in two ways, and silent about one

Setting the six board variables turned self-registration on for the first time,
and all seven subscriptions failed at boot. Two separate causes.

The two create-item subscriptions were refused outright: `create_pulse` is not
in `WebhookEventType`. Monday has two names for one event — you subscribe with
`create_item`, and the payload that arrives says `"type": "create_pulse"`. The
old name is all through Monday's own sample payloads, and this port read the
receiving side from a captured delivery and reused the string for the
subscription. Only the subscription side changed; `mondayEvent` still documents
`create_pulse`, because that is still what is sent.

The five `change_specific_column_value` subscriptions failed with `Internal
Server Error` on five different boards with five different column ids, which
is the call rather than the boards. `config` is Monday's `JSON` scalar: passing
it as a declared variable validates fine and then dies inside their resolver.
Every example Monday publishes inlines it as a string literal. This file had
already hit exactly this with `compare_value` in `itemsByName` and solved it the
same way — the lesson did not generalise the first time, so it is written down
here now: **Monday's custom scalars are not reliably variable-safe, and the
documented inline form is the one to copy.**

Stated plainly, the second fix is the best-supported explanation rather than a
confirmed one. The other candidate was Monday failing the URL challenge it
sends when a subscription is created; our side of that is verified — posting
`{"challenge":"…"}` at four of the paths echoes it back before the auth gate —
so if the 500s survive, the remaining suspect is whether `PUBLIC_URL` is
reachable from Monday, not the handler.

What made both of these cost more than they should have is that the client threw
away the error code. Monday answers a rejected `create_webhook` with `Internal
Server Error` twice and an `extensions.code` beside it naming the real
complaint, and only the sentence reached the log. Both error shapes now carry
the code.

### A sub-workflow call that is refused now leaves a run behind

`ctx.run()` decides everything that can go wrong before it starts anything — an
unknown name, a disabled workflow, a cycle, the depth limit — and each of those
threw before `runWorkflow` was reached, so no run row was ever written. That is
fine when the caller lets the error through: the caller's own run fails and
carries the reason. It is not fine when the caller catches it, and the two
places that call a sub-workflow in this repo both do, deliberately —
`notify()` and `welcome-message` downgrade a failed contact write to a warning
so a bookkeeping row cannot mark a delivered WhatsApp message as failed.

The result was a workflow that had genuinely been called reporting that it had
never run. `studentqr-add-contact` showed no runs at all while every
notification went out green, and the only trace was one `warn` line on the
caller's page. "Never called" and "called and refused" are different facts and
the dashboard was stating the wrong one.

A refusal is now recorded as a failed run of the child, parented to the caller,
with the input it was called with — so it appears on the runs list, on the
child's own page, and under "Workflows it ran" on the caller's run. An unknown
name is recorded under the name that was asked for, even though no page answers
to that link: the typo is the thing you need to see. The shutdown skip, which
also returned without writing anything, is recorded as `skipped` for the same
reason.

Deliberately no alert from this path. A refusal that matters already reaches
the alert channel through whichever run finally fails because of it, and a
caller that swallows one has decided it is not worth waking anyone — alerting
anyway would put a Telegram message behind every catch block. The cost is that
a swallowed refusal is a red run nobody is paged about, which is the same
bargain the rest of the dashboard makes.

### Five-piece and magnetic badges stay unconfirmed, as they were in n8n

The port routed PRODUCT indices 2 ("Lencana QR (5 Keping)") and 7 ("Lencana QR
Magnetik") to the badges branch, on the reading that n8n's `[0,1] / [3,4,5] /
6` mapping had simply missed two live options — index 5 does not exist on that
board, and five-piece is one of the commonest choices on the form. That was
raised as the one behavioural change in the port worth signing off, and the
answer is no: the silence was intended. Both entries are gone and the two
products fall through to the unrouted branch again.

What is not restored is the *manner* of the silence. n8n's fall-through was an
unhandled branch and looked identical to a successful run; here it warns on the
run page, naming the product and its index. So the outcome matches n8n — no
message to the school — while the reason is visible to whoever goes looking.
The cost is that a genuinely unmapped new board option now looks the same as
these two deliberate ones; the comment on `FAMILY` is what tells them apart.

### A WhatsApp message that fails to send is now an alert, not a silence

Meta reports the fate of every message the StudentQR number sends to the same
callback URL the relay already listens on. The relay read `messages` and
ignored everything else, so `"status": "failed"` payloads — a number that is
not on WhatsApp, a paused template, an unpaid bill — were accepted, counted as
"not a text message", and dropped. n8n did the same. A school simply never
heard back, and nobody found out until it asked.

Failed statuses now fail the run, which puts them on the runner's alert
channel with the reason, Meta's own resolution link, and a link to the run.
Failing the run was chosen over sending a Telegram message from inside the
workflow: the alert channel already carries the 🚨 format, the run link, and
the 30-minute cooldown, and a delivery that never arrived *is* a failure. What
it costs is the two retries this workflow declares, which cannot fix a
rejection Meta has already made — roughly six seconds of the relay's queue per
failed message.

The alert names the reason but not the recipient, and that is deliberate. The
cooldown keys on the exact text sent, so putting the school in it would turn
an account-level problem — a lapsed bill fails *every* send — into one Telegram
message per school. The reason is what repeats; every recipient is logged on
the run, one click away.

### The tab row scrolls sideways instead of wrapping onto two lines

Adding Variables made four tabs, and four labels with their badges want about
400px where a phone has 347. The even split that carried three tabs clipped
"Credentials" and pushed the last tab off the screen, so they were wrapped
onto two rows of two — which kept every label whole at the cost of a second
line of vertical space on the one screen that has none to spare, directly
under a sticky bar.

They are one row that scrolls horizontally now. That is the trade: the tabs
you are not on may be off-screen, where wrapping showed all four at once. Two
things pay it back. The strip runs to the screen edges rather than stopping at
the 14px gutter, so an off-screen tab is cut by the edge — a row that ends
neatly reads as a row that has ended. And the current tab is scrolled into
view on load, because a tab bar whose highlighted tab you cannot see is worse
than either layout.

The offset is carried across the dashboard's background refresh. That refresh
replaces `.wrap`, the tab strip is inside it, and a replaced element starts
scrolled to the left — on the executions tab that would have dragged the row
back under the reader's thumb every fifteen seconds.

### StudentQR — ten workflows off n8n, and three things the port had to fix

Four n8n exports, rebuilt. The "StudentQR" canvas was never one workflow: it
was seven independent flows sharing a drawing surface, joined only by having
been dragged onto the same page. They are seven files now, plus the contact
upsert, the two-way WhatsApp relay, and the monthly report.

Two integrations carry the mechanics — `ctx.monday` (GraphQL, column readers,
the webhook payload's schema) and `ctx.whatsapp` (approved templates, free-form
text inside the 24-hour window). Two Credentials-tab providers, `monday` and
`whatsapp`, so the tokens go from a person into the encrypted store without
passing through an agent's transcript.

Three things were wrong in the graph and are not wrong here.

**One notification told every school its courier was its tracking number.**
`notification_delivering` was sent from six nodes. Five passed
`(status, tracking, courier)`; the teacher-facing badges node passed
`(status, courier, tracking)`. A template's placeholders are positional, so
that school read "Tracking Number: J&T, Courier: MY43206650254". Nothing on a
canvas shows you that. There is now one line that says what order that template
takes its parameters in, in `workflows/studentqr/_studentqr.ts`, and six
callers that cannot disagree with it.

**Two of the seven product options were never confirmed to anyone.** The
"order received" switch routed status indices `[0,1]`, `[3,4,5]` and `6`. On
that board index 5 does not exist, and 2 ("Lencana QR (5 Keping)") and 7
("magnetic") do — so a school ordering five-piece badges, one of the commonest
options on the form, fell through every branch in silence. Both are badges by
label and are routed as badges now. That is the one deliberate behavioural
change in the port; it is commented as such in `order-created.ts` and reverts
by deleting two lines.

**The monthly report could feed itself.** It sets the row's status when it
sends, and it fires on a status change. n8n survived that only because the
Monday recipe happened to be narrowed to one label — a property of a dropdown
in somebody's browser, not of the automation. The workflow now ignores the two
statuses it writes itself. It also picks the report by matching the asset id in
the Report column rather than taking `assets[0]`, which was whichever file
Monday listed first across every file column on the row.

Smaller: the order-created flow copies support before checking for a phone
number, like the other five already did, so an order submitted without one is
no longer invisible to everyone; and `ctx.run()` replaces the HTTP calls each
flow made back into its own webhook to record a contact.

**A fourth thing was wrong, and it was ours.** The relay finds out who a
support reply belongs to by looking up a board item whose *name* is the
forwarded message's WhatsApp id. The first cut of that used
`items_page_by_column_values`, copying what the n8n node did — and that query
does not accept `name`, only real columns. n8n got away with it because the
older `items_by_column_values` did, and Monday has since removed it. Caught by
reading Monday's docs rather than by running anything, because the API rejects
an unauthenticated request before it validates the query: a wrong query shape
is indistinguishable from a wrong token until a live token exists. It now uses
`items_page` with a `name` rule, filters the result for an exact match
client-side (the rule's matching is not documented as exact, and a prefix match
on a message id would hand one school's conversation to another), and inlines
`compare_value` as Monday's own example does rather than declaring a variable
of a scalar type whose name the docs do not pin down.

**Two things that succeed are no longer allowed to report failure.** Recording
a contact is bookkeeping that happens after both WhatsApp messages have gone,
and the contacts sheet is the only piece of this needing a Google service
account — so a deployment that skipped that would have seen every notification
run fail while every message arrived, retrying only the part that did not
matter. The monthly report had the same shape with worse consequences: its
support copy is a receipt sent after the school already has the PDF, and
letting it fail meant `onFailure` marked a delivered report Failed, inviting
the next person who read the board to send it again. Both are caught, logged,
and reported in the run's result instead.

**Not ported, deliberately.** Every Google Sheets "Messages" node in the
StudentQR canvas was already orphaned — nothing connected into them — and the
"Zahra AI - Functions" OpenAI assistant is referenced by nothing now that a
human answers the relay. Both were left out rather than resurrected. The
Contacts sheet, which *is* live, is ported; its two formula columns still read
the Messages tab and still render empty, which is what they did before.

### Variables — a second store, for the things that must stay readable

Configuration that is not a credential had nowhere to live but `.env`, which
made every board id a redeploy. Putting one in the secret store instead is
worse, not better: that store registers everything it holds with the log
redactor, because it cannot tell a token from a hostname — so a board id kept
there is scrubbed out of every run page, and *which board did this come from*
becomes unanswerable exactly when a notification has gone to the wrong school.

So: a `variables` table, plaintext, mirrored into `process.env`, with a CLI
(`bun run variable`), an API, and a dashboard tab that renders values in full.
The precedence is the secret store's — variable over environment — for the same
reason: if the environment won, changing a value a deploy had set would need
another deploy.

**The objection to this was that it inverts a safety default**, and it does. The
secret store protects by default; this one does not. That is answered at the
write rather than accepted:

- a **name** that reads like a credential is refused (`*_TOKEN`, `*_KEY`,
  `SIGNING`, `PRIVATE`, …), because the mistake people actually make is naming
  something `FOO_TOKEN` and not thinking about it again;
- a **value** that is unmistakably one is refused — JWT, PEM block, `sk-…`,
  `xox…` — from a short, high-confidence list, because a heuristic that rejects
  real configuration is one people route around;
- a key that exists in the **other** store is refused, in both directions, so
  there is no precedence rule between the two stores to get wrong;
- and a variable that a workflow *later* declares with `defineSecrets` is
  warned about every boot, naming the two commands that move it. That one
  cannot be a refusal — the workflow is deployed after the variable was
  written, and refusing to boot would not un-store the value.

The cross-store guard was wrong first time and shipped only because it was
tested: it asked `storedSecretKeys()`, which answers from memory and is empty
until `loadSecretStore()` has run — and the CLI is precisely the caller that
had not run it, so the guard passed everything. Both checks read their table
directly now.

Rejected: making this "a secret with a `redact: false` flag". One store with
two safety defaults is one store where the safe one can be turned off by
typing, and the flag would have had to be trusted on every read rather than
checked once at the write.

### Monday boards subscribe themselves

`mondayWebhook()` is a `register` block for a Monday board, so the six
StudentQR webhooks are created by the deploy instead of pasted into Monday's
integration centre six times. It returns `undefined` when the board's variable
is unset, so a board nobody has filled in yet simply does not self-register —
"not configured" should not be a boot alert on every restart.

It subscribes to `change_specific_column_value` on the status column rather
than `change_column_value`. The n8n recipes fired on every column, so a
corrected address or an added note woke a workflow that fetched the item and
did nothing; that traffic is now gone.

This is only possible because of `handshake` above: `create_webhook` sends a
`{"challenge":"…"}` POST that must be echoed, and before that existed there was
no way to answer it.

One caveat, documented rather than solved: the subscription URL carries
`WEBHOOK_SECRET` in the query string, because Monday has nowhere to put a
header, and reconciliation compares the bare URL. Rotating that secret does not
re-register anything, and Monday keeps sending the old one until the
subscription is cleared from the workflow's state.

### One board described once, and three boards sharing one workflow

Two kinds of repetition across the StudentQR files, only one of which was a
problem.

`issue-received.ts` and `issue-solved.ts` each hard-coded the column ids of
**the same board**. That is one fact stored twice, and the failure mode has no
error in it: the form gets rebuilt, somebody updates the file they had open,
and from then on half the messages carry a blank school name. Not hypothetical
— that form has already been rebuilt once, which is why `issue` and `info` each
carry a new column id and an old one. It lives in `_studentqr.ts` now.

The three order-status workflows were the other kind: ~60 identical lines each,
differing only in a column map and which labels that board uses. They are now
`orderStatusWorkflow({ columns, stages })` calls, so each file is nothing but
what makes it that board — 34, 36 and 49 lines. The reason to do it is the same
reason the template catalogue exists: the bug this port inherited was one copy
of a call disagreeing with five others, and it was invisible because you had to
read all six to know.

The cost is real and worth stating: `badges-status.ts` no longer shows you what
it *does*. It shows you what is true about that board, and the steps are in
`_studentqr.ts`. That trade is only worth taking where the files are genuinely
the same workflow — order-created, the relay, the monthly report and the
contact upsert look similar in outline and do different things, so they stay
written out.

### `handshake` on a webhook, for the request that proves the URL is yours

Meta will not send a WhatsApp message to a callback URL until it has GET'd it
with a `hub.challenge` and been handed **the bare string** back. Monday.com
POSTs `{"challenge":"…"}` and wants the same object. Neither response mode
could answer either: async returns `{"accepted":true}` with a 202, sync returns
`{"runId":…,"status":…,"result":…}`, and both providers compare at the top
level.

`handshake` answers directly and starts no run. `metaVerification()` and
`mondayChallenge()` cover the two shapes.

Three decisions worth keeping:

**It runs before the auth gate, and so authenticates itself.** That is what a
handshake *is* — the request that arrives before the shared secret exists on
the far side. Meta's is a GET with no body, so `x-hub-signature-256` cannot
exist on it. The alternative was a route-level exemption, which would have been
a hole with nobody responsible for it; instead each helper is strict about what
it will treat as a handshake, and one of them does a constant-time token
compare. `mondayChallenge` needs no check because the only thing it can be made
to do is echo back a string the caller already had.

**It answers on any method on its path.** Meta verifies with GET and delivers
with POST, to one URL, and a workflow has one method. An exact method match
always wins, so this only ever picks up what would have been a 404 — it cannot
divert a real delivery. The rejected alternative was a second workflow on the
same path whose `run()` was unreachable, which would have put a workflow on the
dashboard that never runs.

**It composes with `secret` and `verify` instead of replacing them**, unlike
those two, which are mutually exclusive. Returning `undefined` means "not a
handshake" and the request carries on through the normal checks, so a route
does not become less guarded by gaining one.

Verified by curl against a running server: the Monday challenge echoes as JSON,
Meta's GET returns the bare challenge as `text/plain`, a wrong verify token is
a 404, an unsigned POST is a 401, a tampered signature is a 401, and a
correctly signed delivery runs.

### `_`-prefixed files in `workflows/` are not workflows

Every file under `workflows/` had to default-export one, and failing to was an
error rather than a silent skip — which is the right guard, because a typo'd
export should not vanish. But it left a folder of related workflows with
nowhere to put code they share, and `src/` is for what the whole runner uses,
not one client's message catalogue.

A leading underscore is the explicit opt-out. Explicit, rather than "skip
anything with no default export", so the guard survives.

The thing it bought immediately: `workflows/studentqr/_studentqr.ts` holds the
WhatsApp template catalogue, which is why the parameter-order bug above cannot
recur. The boundary is that `_` files are for what one folder owns — the moment
two folders want the same helper, it is an integration.


### The filter bar on a phone, fixed where a phone is what found it

Five things the desktop layout hid, all of them in the executions toolbar.

**A date field committed on the first tap.** Both inputs carried
`data-autosubmit`, and a native date picker fires `change` the moment it opens
— so touching an empty "from" field navigated away with today's date before
you had chosen anything. A range needs two values, so it now waits for an
**Apply dates** button. That button existed already but only inside
`<noscript>`, which is to say only where it was never seen.

**An empty date field paints nothing at all on a phone.** The menu ended in
two blank boxes and an arrow between them, which reads as a broken panel
rather than as a range. Each field has a FROM / TO label above it now; the
`aria-label` that was there was doing this job for screen readers only.

**"All time" is gone.** With `RUN_RETENTION_DAYS` pruning at 14 days the
widest chip already covers every run that exists, so the chip promised
something it could not deliver and cost a second concept to carry — the key
`all` existed only because an absent `?range=` had come to mean the default.
The workflow page's "All executions →" link points at the widest window, which
is the same set of runs.

**The closed menus put their value in the middle of the bar.** Full-width and
`space-between`, a label, a value and a chevron spread themselves evenly, so
"7 days" sat centred and looked like a centring that had failed. An auto
margin sends the value and its chevron to the right edge together.

**The workflow picker was a control from another page.** A native `<select>`
brings its own font and its own arrow, and next to two custom `<details>`
menus that is exactly what it looked like. It cannot carry a pseudo-element,
so the chevron moved to a wrapper and is now the same corner the menus draw —
which also means it follows the theme, where a background image could not. The
three controls are one type size on a phone, and it is 16px because that is
what stops a browser zooming the page when a field takes focus.

The tab row also gets a bottom margin. Without one it sat directly on the
sticky bar's border and read as part of it.

### The dashboard opens on a week, and every number counts the same week

The executions tab used to open on **all time** and print counts above the
list that were also all time — but the tab badge beside "Executions" was
hard-wired to the last 24 hours, and so were the two stat cards on the
workflows tab. Three numbers on one screen, each counting a different span,
none of them saying which. Picking a window moved one of them.

**The default window is 7 days, everywhere.** A runner that has been up for a
month opens on the runs from this week, not on every run it has ever recorded.
The tabs with no chips of their own — workflows, credentials — count over the
same seven days, so the red badge means the same thing on whichever tab you
are looking at, and the "runs · 24h" card is now "runs · 7 days".

**The badge follows every filter on the page.** The old comment said the
badge did not follow the chips *because* it had to mean the same thing on
every page. That was solving the wrong half: a red `3` sitting above a list
showing 24 hours of runs had no way to say it was counting a different
fortnight. It is now drawn from the same counts as the cards — the window and
the workflow or folder — so a number on screen can always be traced to rows on
the page it is sitting on.

The losing option was a badge that followed only the window and stayed
runner-wide across workflows, on the argument that it answers "is anything
wrong" and a workflow filter emptying it would hide failures you filtered away
from. That was rejected: a red count you cannot reach from the list under it is
a number you cannot act on, and the workflows tab already carries the
runner-wide figure. The status chip stays excluded either way — filtering to
"success" must not claim nothing failed.

**"All time" had to be given a name.** With an absent `?range=` now meaning
the default, the empty string could no longer stand for everything — asking
for all time and not asking at all were the same URL. The chip carries
`range=all`, and the workflow page's "All executions →" link carries it too,
rather than promising all and landing on a week.

An unparseable `?range=` now lands on the default rather than widening to all
of time. The old rule was that a filter should never narrow into an empty tab
you cannot explain; the default window is not that failure, because it is the
same thing you see when you open the tab fresh.

### Run history is kept for two weeks, and the 30-day chip goes with it

`RUN_RETENTION_DAYS` defaults to **14**. Thirty days was chosen before the
executions tab had windows; a month of rows was mostly history nothing on the
dashboard was going to ask for. Pruning a run still takes its logs, steps, HTTP
calls and settled inbox rows with it, `0` still means keep everything, and the
poll table was never in scope — it is one overwritten row per workflow and does
not grow.

**The 30-day chip is removed, because it would have lied.** With pruning at 14
days it could only ever return the same rows as the 14-day chip, while implying
there were older runs it was reaching for. The widest window the dashboard
offers and the point at which history is deleted are now the same number, which
is the property worth keeping: raising retention is what earns a wider chip,
not the other way round. A bookmarked `?range=30d` is an unknown key now and
lands on the default, like any other.

**A bad value is loud now.** `Number("abc")` is `NaN`, `NaN > 0` is false, and
the nightly prune therefore did nothing at all — a typo in one environment
variable silently switched retention off, which you discover a month later
from the disk graph. A value that is not a non-negative number logs an error
and falls back to 14.

### The dashboard reads on a phone, and the rows stop being columns

Below 560px every `.row` grid becomes a wrapping flex line: the name takes the
first line to itself and everything still worth showing wraps under it. The
880px layout narrows the same grids instead, and on a 375px screen that is
what the columns were eating — the credentials tab rendered rows whose name
was squeezed to nothing while a 210px button column kept its width, so the
page said `● Brevo Primary` and never said *which* credential.

**A stacked row shows more, not less.** Three cells that the 880px grid drops
come back on the second line — a run's start time, a credential's connection
pill, a secret's last update — marked `keep-sm`. The tablet grid still hides
them because it has nowhere to put them; a stacked row has a whole line spare.

**The tabs take a line of their own.** Brand, three tabs and their badges have
never fitted across a phone: "Credentials" was cut off at the right edge, and
the breadcrumb that follows them was off-screen entirely, so a run page
arrived with nothing on it naming the run. The tabs now split a second row
evenly and the breadcrumb sits beside the brand on the first.

**A filter menu opens the width of the toolbar.** The two date fields inside
the window menu were 55px each in a popover sized to its own list of links.
Full-width also means the panel cannot hang off whichever edge it opened near,
which the folder menu did.

Text inputs go to 16px on a phone, because anything smaller makes the browser
zoom the page in when the field takes focus and leaves it there. Log lines put
the timestamp and level on one line and give the message the full width — held
to a 110px column, a JSON payload was a stripe of punctuation.

### Content cross-posts itself, and three more graphs became one

`workflows/the-mantra/cross-poster.ts` replaces the n8n "Cross-post Checker",
"Cross-post (IG, FB & Threads)" and "Cross-post Error Handler". The collapse is
the same one the Threads poster made and for the same two reasons — `poll()`
files no run on a quiet tick, so the checker has nothing left to do, and
`onFailure` is a property of the workflow that failed, so the error handler
cannot be wired to the wrong graph.

**The Postings checklist is the design, and it is kept as-is.** Three platforms
are three independent chances to fail, and a row that reached Instagram must not
restart at Instagram. Each platform is ticked in the Notion page the moment it
lands, the row is released back to `Posted` if anything failed, and the next
tick re-posts only what is still unticked. It was the best idea in the n8n
version and it is ported unchanged.

**A failed row now makes the run red.** n8n caught everything and returned a
status string, so the execution went green and only Telegram knew. That also
buys the retry for free: a poll marks its items seen only after a *successful*
run, so a red run is what puts the row back in the queue.

**The window stayed as it was, and the rows it drops are now reported.** It only
sees rows whose TikTok post date is 3–10 days old. Widening it would have
silently back-posted a pile of old content on the first deploy, so the fix went
the other way — see the stale alert below.

**The Facebook page token was in the workflow.** n8n had it pasted literally
into two HTTP nodes, which put it in its database, in every execution record and
in the exported JSON. It is now a `meta` credential. The old token has to be
treated as compromised and rotated by hand — nothing in this repo can do that.

### Content that will never post no longer says nothing about it

`workflows/the-mantra/cross-post-stale-alert.ts` reports the two ways a row goes
quietly missing: **aged out** past the cross-poster's ten-day ceiling, and
**stuck on `Posting`** after a run died holding the lock. Neither is retried by
anything and neither surfaces anywhere, which made "it just never posted" a
thing you found out about weeks later, by noticing.

**A separate workflow, not part of the cross-poster.** The cross-poster polls
every five minutes; answering this there would be a second Notion query 288
times a day to report something that changes once a day. And the natural place
for it — the poll's `fetch` — is the one place that cannot alert, because it
runs outside a run.

**The query is the exact complement of the cross-poster's, not "old rows".**
Its floor is `on_or_after`; this uses `before` on the same instant. The two
partition the set cleanly, so a row is either still due or reported here, never
both and never neither. A looser filter would report rows merely waiting out the
three-day stagger, and an alert that cries wolf about healthy content is worse
than the silence it replaced.

**It does not nag, and that is a correctness property.** A list nobody has dealt
with, re-sent every morning, is how an alert stops being read — and an unread
alert is the same silence. So: a message when something new appears, then quiet,
then one reminder a week while anything is outstanding. The remembered set is
refreshed even on the quiet mornings, so a row that goes stale, gets fixed, and
goes stale again is reported the second time; and `lastSentAt` is deliberately
*not* refreshed then, or the weekly reminder would reset every quiet day and
never fire. A hand-started run always speaks, which is how you test it.

**Stuck rows are found by the row's own last-edited time**, which the lock write
sets — so it measures "untouched since it was claimed" rather than "claimed long
ago", and a run legitimately in flight is never flagged.

### ctx.drive and ctx.s3, because media has to be somewhere Meta can fetch it

Instagram, Facebook and Threads all publish by URL: you hand Meta a link and it
fetches the bytes itself. The source media is in Google Drive, which cannot
serve a link Meta can reliably fetch — the interstitial on large files is the
end of that idea — so the cross-poster stages each file in an S3 bucket, hands
over the public URL, and deletes it again.

**R2 was kept rather than replaced.** Serving the media from this runner's own
Hono server was the obvious alternative and would have avoided the signing code
entirely. It was rejected: it makes a public unauthenticated route part of every
publish, and puts the runner's uptime and bandwidth in the path of a post. The
bucket already existed and was already proven against Meta.

**SigV4 is ~120 lines instead of `@aws-sdk/*`.** Same trade `sheets.ts` made
against `googleapis`: image size is a core goal. It is verified against AWS's
published S3 "GET Object" test vector rather than against a live bucket.

**Neither client goes through `ctx.http`.** That client JSON-encodes anything
that is not a string, retries, and records request and response bodies onto the
run page — all correct for an API call and all wrong for a 200MB video. They use
`fetch` directly and let the step record the outcome.

**The Google service-account JWT moved to `google-auth.ts`.** It was private to
`sheets.ts` with the spreadsheets scope hard-coded into the claim. Drive needs a
different scope against the same key, and the cache is keyed by scope — one
cache would hand a Sheets token to Drive, and the 403 that follows says nothing
about why.

### The brand Threads token has a refresher, 60 days late

`threads-token-auto-refresh.ts` now refreshes both accounts — the founder's and
The Mantra's — in one weekly run, a step each. The n8n cross-post graph never
had one and admitted it in a sticky note: *"Threads token expires in 60 days -
no refresh workflow yet."* A Threads token that goes 60 days unrefreshed dies
permanently, and the only recovery is a full manual re-auth.

**One workflow, not two.** A second file differing only in a credential name
would be 240 lines maintained in parallel, and the failure mode of forgetting to
add an account is silent for 59 days. Accounts are rows in one array; adding a
third is a `defineOAuth` and one entry.


### A quiet poll and a dead one no longer look the same

`poll()` starts no run when nothing is new — the property the whole trigger
exists for. The cost of it only shows up on the dashboard: a workflow whose last
run was an hour ago is either polling happily with nothing due, or has not
polled since the process died, and the runs list is identical either way. Every
tick now stamps a `polls` row, and the workflow page shows it as **last polled**
with what the fetch saw.

**It is a table of its own, not `ctx.state`.** State is where a poll's other
bookkeeping already lives, so putting it there was the small change. It is
also the one table written *unredacted* on purpose — a rotating OAuth token has
to come back byte for byte — and the invariant that keeps that safe is that
state is never displayed. A fetch's thrown error is workflow-authored text
headed for a web page, so it belongs in a table that redacts and caps on the
way in like every other observational column.

**One row per workflow, overwritten.** Keeping tick history would be 360 rows a
day per poll to answer a question the newest row already answers, and the ticks
that did find something are already runs.

**No "overdue" colouring.** Comparing the stamp against the cron interval was
the obvious next step and is wrong here: croner runs these jobs with
`protect: true`, so a fifteen-minute poll run legitimately suppresses three
ticks, and the workflow doing the most work would be the one flagged red. The
stat goes red only when the last fetch actually threw. The timestamp is stated;
whether it is too old is the reader's call.

## 2026-09-05

### The runner tells you when a workflow can't run, and you choose where

`ALERT_WEBHOOK_URL` did one thing: post to a Slack- or Discord-shaped incoming
webhook when a run exhausted its retries. It is now `ALERT_CHANNEL`, which
names a platform and a *connected credential* — `telegram:the-mantra`,
`slack:ops/#alerts`, `discord:ops`, or `webhook:<url>` for the old behaviour,
which still works unchanged.

**The channel is chosen in the environment, not in the database.** A
Credentials-tab-style Alerts form was the obvious alternative and was rejected:
it would be the first piece of runner configuration living as rows, and the
thing the credential system buys — the token in the encrypted store, rotatable
without a redeploy — is already had by naming a credential from an env var. The
env var carries the *choice*; the store carries the secret.

**Naming a credential means only that credential is consulted.** A named
Telegram credential with no chat id is an error, not a fall back to
`TELEGRAM_CHAT_ID`. The convenience of guessing is not worth its failure mode,
which is an alert about a brand arriving in another brand's chat.

**Three new things alert, and all three were previously invisible.** A run
refused because a credential is not connected (it was recorded as a failed run
and logged, and nobody reads either); a boot problem — workflows that would not
load, credentials nothing can run without, a webhook subscription that failed to
register, which means the provider is calling nobody and the workflow simply
never fires; and a rejected webhook delivery, where a provider calling with the
wrong secret is otherwise indistinguishable from silence.

Boot alerts fire on the server path only. `bun run list` failing is already on
the screen of the person who ran it.

**Every workflow is connected by default, and can opt out or route elsewhere.**
`alerts: false`, or `alerts: { channel: "telegram:pblsh" }`. Default-on was the
decision worth making deliberately: the whole point is problems you did not
think to look for, and an opt-in list only ever contains the workflows you were
already worried about. Per-workflow routing exists because this server already
sends as three different bots.

**A bad channel in a workflow file stops the boot; a bad `ALERT_CHANNEL` does
not.** The first is a typo in code, like an unknown credential platform. The
second is an operator's environment, and a mistake in the alerting must never be
the thing that stops the runner from running. Same reason a broken channel is a
log line and never an exception: nothing in `src/core/alerts.ts` may throw out
into a run, a boot, or a webhook response.

**Repeats are throttled to one per problem per `ALERT_COOLDOWN_MS`** (30
minutes), and the next alert that gets through carries the count it stands for.
Without it a five-minute cron that fails every time is twelve messages an hour
and the alerts stop being read, which is the same outcome as not sending them.
The counters live in shared `ctx.state` under a hashed `@alert:` key rather than
in memory, so a crash-looping process does not re-send the same boot failure on
every restart — hashed because state is the one thing not redacted on its way to
disk, and a counter row has no reason to hold an error message. The trade: the
cooldown is stamped before delivery is attempted, so a channel that is down
costs that alert rather than thirty minutes of retries against it.


### Threads posts itself, and three n8n graphs became one workflow

Ported the n8n graphs "The Mantra - Threads - Checker", "The Mantra - Notion
(Threads) - Founder's Contents" and its "- Error Handler" into a single file,
`workflows/the-mantra/threads-poster.ts`. Every four minutes it takes the
Approved rows whose Post Date has arrived, turns each Notion page into a chain
of Threads posts, and writes Status, Log and Thread URL back to the row.

**Three graphs became one because all three splits were n8n mechanics.** The
checker existed so the poster's execution list stayed readable — n8n records a
run per trigger, and 360 empty runs a day buries it. That is what `poll()`
already is: its `fetch` runs outside a run, and a tick that finds nothing due
creates no run record. The "do the Notion query exactly once" property the
checker's sticky note was proud of stops being a convention two graphs have to
honour and becomes structural. The error handler was `errorTrigger`, which has
no equivalent here because `onFailure` is a property of the workflow that
failed — it cannot be wired to the wrong graph or left unwired in Settings.

The alternative was a faithful three-workflow port with `ctx.run()` in place of
Execute Workflow. Rejected: it would have reproduced n8n's shape and n8n's
sharpest edge with it — the poster had no query of its own, so pressing play on
it threw, and the two files had to agree about a database id neither of them
owned.

**A failed row makes the run red.** n8n's Code node caught everything and
returned a status string, so the execution went green and the whole story lived
in a Telegram message. This throws at the end of the batch, after every row has
been attempted and alerted individually. The error carries a flag so
`onFailure` knows not to send a second, vaguer message about the same failures;
`onFailure` therefore only ever speaks about a genuine crash.

**And therefore `retries: 0`, which is the one setting worth arguing about.**
Everything worth retrying is already retried closer to the failure: the http
client retries a 429 or a 5xx, the chain retries a container three times, and a
row this run never claimed is still Approved and comes back in four minutes.
What a whole-run retry would add is the one outcome nobody wants — re-running a
run that posted half a thread. The run going red is the alert, not the trigger
for another go.

**The lock changed jobs.** In n8n, flipping the row to Posting before
publishing was the only thing preventing a double post, because two executions
could overlap freely. Here `onOverlap: "skip"` and the poll's seen-set already
make that nearly impossible — but the lock is still load-bearing, for a better
reason: the poll's filter is `Status = Approved`, so flipping the row is what
takes it out of the query. A run that dies after publishing leaves the row on
Posting, and a row on Posting is never picked up again. That is the whole
no-double-post guarantee, verified by running two polls against a Notion mock
that honours the writes: the second found nothing and published nothing.

**A backlog no longer becomes one enormous run.** n8n handed over every due row
and worked the lot in a single execution — thirty overdue threads is well over
half an hour of API sleeps under one timeout. The query is capped at five rows,
oldest first, so a backlog drains a few per tick. The cap lives in the *query*
rather than in a slice afterwards, and that is not a detail: `poll` marks
everything it emitted as seen, so a row trimmed after emission would never be
offered again.

**No rollback, still.** The token has no `threads_delete` scope, so a chain that
breaks half way leaves what is already live. Asking for delete scope so an
automation can remove published posts unattended is a much larger blast radius
than a half thread somebody deletes by hand. The row goes Failed, the Log lists
the ids, and the Telegram alert carries the permalink.

**The token never reaches the run record.** n8n kept it in a data table and
passed it downstream as item data, so it sat in plain text in every execution.
It is read from `defineOAuth` outside any step — a step result is checkpointed
to disk — and reaches the run page only as the `access_token` query parameter
of the captured Threads calls, where the redactor scrubs it. Verified: after a
full run, `strings` over the database and its `-wal` found zero plaintext hits
for the Threads token, the Notion token or the bot token.

`defineOAuth("threads-huzaifah", …)` is declared a second time here rather than
imported from the refresher, which `defineOAuth` supports on purpose and which
is the lesser of two evils. A shared module cannot live under `workflows/` —
the loader imports every `.ts` there and fails one with no `defineWorkflow`
default export — and importing the refresher's module from this file would run
its `defineCredential` calls while the loader thinks it is loading *this* one,
attributing its Telegram credential here and leaving the refresher recorded as
needing nothing. An unconnected credential would then stop blocking it.

Seven other things the n8n version got wrong, fixed rather than reproduced:

- A publish that answered `200` with no id was retried. It should not have
  been: Threads answered, so it almost certainly published. It is now treated
  the same as a 5xx — ambiguous, not retried, and said so in the Log.
- The title was read as `properties.Name.title[0]`, so renaming that column in
  Notion would have quietly turned every alert into "Untitled". It is found by
  property *type* now.
- A Telegram outage could take the batch down. n8n needed
  `onError: continueRegularOutput` for the same reason; here the send is caught
  and logged, so the message is what is lost, not the rows still to post.
- Running the poster by hand threw "No pages were passed in". There is nothing
  to press play on now, and a *resume* from the dashboard — which carries no
  input — does nothing rather than re-posting.
- `HttpError` is re-exported from `define.ts`, because a Graph API error's
  status and body are the answer rather than the noise: the code, subcode and
  `fbtrace_id` go into the Log, and the status is what tells a definitive 4xx
  from an ambiguous 5xx on a call that must not be retried.
- `firstRun: "emit"` rather than the default. Baselining would mark every
  already-overdue row as seen without posting it, and those rows would then sit
  there until they aged out of the remembered window hours later and posted all
  at once — worse than either outcome.
- The image-processing poll, the settle waits and the container retries all
  respect `ctx.signal` now, so a run that times out unwinds instead of sleeping
  through it.

**Deploying this while the n8n checker is still active posts everything
twice.** Unlike the Telegram bot, which physically cannot deliver to two
places, this reads Notion on a timer. Deactivate the n8n workflow first.


### The Mantra's Telegram bot answers /content_id

Ported the n8n graph "Notion - Get contents from Telegram commands" —
`workflows/the-mantra/notion-contents-telegram-commands.ts`. Ask the bot for a
Contents page id and it replies with the properties, the Hook / Script /
Caption written in the page body, the unresolved comments, the post dates and
the two links.

**One bot has one webhook, so this is a migration and not an addition.**
`setWebhook` overwrites whatever was there. The moment this deploys, The Mantra
bot stops delivering to n8n and starts delivering here; nothing warns you and
there is no way to run both. The alternative was to leave the route unregistered
and have somebody paste a `setWebhook` URL by hand — rejected, because a
credential in a shell command is exactly what `register` exists to avoid, and a
webhook nothing reconciles is one that quietly points at a dead PUBLIC_URL after
the next move.

**Telegram's `secret_token`, not `WEBHOOK_SECRET`.** A bot cannot be told to
send `X-Automator-Secret`, so the shared-secret path could not guard this route
at all — n8n's answer was an unguessable path and nothing else. `verify` takes
it instead, through a new `telegramSecretToken()` alongside the Notion and Tally
verifiers. It is a constant-time string compare and is not dressed up as a
signature, because Telegram signs nothing.

The secret is *required*, unlike `NOTION_WEBHOOK_TOKEN` next door, and the
difference is worth stating: that one is minted by Notion after the route
exists, so requiring it would make the deploy that creates the endpoint the
deploy that cannot boot. This one we choose and store first, so a missing value
is an operator's omission — and the failure it would otherwise cause is a bot
that registers a webhook and then rejects every delivery from it, which from
Telegram is indistinguishable from a bot nobody is running.

**`/content_today` and `/content_date` are still not built.** They were not
built in n8n either — both Switch outputs went nowhere, so typing either got
silence. They now answer "not built yet", which is the same functionality and
less confusion. Building them means guessing a database query nobody has
specified; ask for them when they are wanted.

Six things the n8n version got wrong, fixed here rather than reproduced:

- A reply over 4096 characters failed to send. It is now split across numbered
  messages, broken only where no HTML tag is open — a script plus a caption
  plus a comment thread passes that ceiling regularly.
- The "(Posted ✅)" marks read `$json`, which at that node held the Code node's
  output, an object that has never had either key. They could not appear no
  matter what Notion said.
- A page with no post date threw on `.start` and lost the whole reply.
- A date-only property was formatted `dd/MM/yyyy hh:mm a`, inventing a time
  Notion does not hold and that shifted with the reader's zone.
- Nothing was HTML-escaped, so a script containing "Q&A" took the message down.
- `/content_id@TheMantraFragranceBot` — what Telegram sends in a group — missed
  the exact-match Switch entirely.

Two smaller changes of behaviour. The reply goes to the *chat*, not to
`message.from.id`: a command asked in a group is answered in that group, where
n8n sent a private message that fails outright if the asker never started the
bot. And a failed run tells the asker so in the chat through `onFailure`,
because a person is waiting on this one and the dashboard is not where they are
looking.

Verified by driving the real `run()` against a stubbed Notion — the full reply,
a 60-block script splitting into four messages, escaping, nested blocks, an
unrecognised heading closing a section, a date-only vs a timed property, a
loosely-spelled property name, and every ignore branch — then booting the server
and exercising the route: no token and a wrong token 401, the right one 202, the
run recorded with its steps and checkpoint reuse, the rejections shown and then
marked resolved. Swept every API route, both dashboard pages, stdout and the
database file for the test credentials: zero hits.


### A fixed webhook stops looking broken

Rejection counters shipped as a running total cleared by hand, which traded a
false alarm for a kept record: a route that was broken and is now working read
red until somebody pressed the button. That trade was stated at the time and it
was the wrong one — the first person to hit it asked why the panel was still up
after the fix, which is the question a dashboard should never provoke.

A `resolved_at` column now records when a delivery last got all the way
through. A row whose `resolved_at` is at or after its `last_at` is history: the
box turns from a red flash into a grey line, the row is tagged `resolved`, and
the workflows-list badge counts unresolved rows only. Both halves are kept —
the record survives for the morning-after question, the alarm does not survive
the fix. A fresh rejection puts `last_at` past `resolved_at` and it alarms
again, with no extra bookkeeping.

Stamped in the webhook route at the point where every door check has passed,
rather than derived at read time from the last accepted delivery. Deriving it
was the first design and it is wrong twice over: only the async branch writes to
the inbox, so a `respond: "sync"` hook would have alarmed forever, and the
inbox is pruned, so an old resolved rejection would have started alarming again
the day its evidence aged out. The `UPDATE` is narrowed to rows that are not
already settled, so the common case — a healthy hook — matches nothing and
writes nothing.

Existing databases get the column by migration, with their rows starting
unresolved, which is what they were.

Verified end to end: three unresolved rejections badge the list, a successful
delivery clears the badge and flips the panel to history while leaving another
workflow's counters alone, a still-broken workflow keeps its alarm, a new
rejection after resolution alarms again, and Clear still removes everything.
Migration checked against a database that already had rows. Full routing matrix
re-run clean afterwards.


### Webhook deliveries turned away at the door now show on the dashboard

A webhook rejected before a run exists — bad secret, failed signature,
unparseable body, schema refusal — left nothing behind but a warn line on
stdout. The dashboard showed a workflow that looked as though it had simply
never been called, which is the most misleading thing it could have said: the
one case where you go looking is the case where the runs you expected are
missing.

Found the hard way. A Notion subscription accumulated seven failed deliveries
against a route that was 401ing because its verification token had not been
stored yet, and the only way to learn that was the container log — on a
deployment whose whole point is that a teammate without SSH can operate it.

Counted per `(workflow, path, reason)` rather than logged per attempt. A public
endpoint is precisely what gets hammered, so a row per rejection is a way to
fill a disk from outside; the key bounds the table at a handful of rows. A path
no workflow claims records nothing at all — a 404, as before — or a scanner
walking URLs would write a row per guess.

The request body is never stored, and that is not a size decision. A rejected
call is by definition one nobody authenticated, so its body is whatever a
stranger chose to send, and a wrong secret is still somebody's guess at a
secret. What is kept is the reason, plus the verifier's own message where there
is one — which is the entire diagnostic, because "the token is not set" and
"that signature is wrong" are the same 401 to the caller and completely
different problems to the operator.

Shown on the workflow page above the run table, badged on the workflows list,
cleared by a button, and mirrored at `GET /api/workflows/<name>/rejections`.
The clear button is not behind `DASHBOARD_WRITE`: this is observational data
like a run record, not a credential, and the alternative is a route that reads
red forever after it was fixed.

Verified against all five reasons — bad secret, no secret supplied, failed
verification, unparseable body, validation failed — including that five
requests to unclaimed paths wrote no rows, that a wrong secret's value appears
nowhere in the database, that clearing one workflow leaves another's counters
alone, and that a successful delivery adds nothing.


### notionSignature trims its key

The verification token travels through a chat message and is pasted into a web
form that stores exactly what it is given — `PUT /api/secrets/:key` does not
trim, deliberately, because an empty value has a meaning there and trimming is
not the store's call to make for every credential.

For an HMAC key that is the wrong trade. A trailing newline off the end of a
copy produces a wrong digest, which is indistinguishable from a forged request:
a 401 at the door, no run created, nothing on the dashboard, and Notion showing
a growing pile of failed deliveries with no reason attached. Whitespace around
an HMAC key is never intentional, so the verifier trims.

Narrow on purpose — `notionSignature` only, not `hmacSignature` and not the
store. This is the one credential in the system whose delivery path is a human
copying out of a chat window.

Verified: a token stored with a trailing newline now verifies and its event
routes; a genuinely wrong token still 401s.

Also worth writing down, because it cost time: the two ways this route can
reject differ in the log and can be told apart from a browser. "Verifier …
threw — token is not set" plus no `NOTION_WEBHOOK_TOKEN` in the Secrets tab
means step 4 of the setup was never done. Only "failed verification", with the
key listed as present, means the stored value is wrong.


### The Notion verification token is handed over on Telegram, not through a shell

Setting this webhook up used to end with a `docker compose exec … bun -e …`
one-liner in a chat message, because the token could not go in the message
itself: `ctx.telegram.send` goes through the captured HTTP client, and a token
arriving for the very first time is one the redactor has never heard of, so the
message body would have written it verbatim onto the run page.

That reasoning was right and the conclusion was wrong. The handshake nudge now
carries the token and posts it with a plain `fetch` instead of `ctx.telegram`.
Nothing captures a bare fetch, so the only copy on disk is still the one in
`ctx.state`, which nothing renders — the invariant is unchanged and the setup
is now a Telegram message, Notion's modal, and one dashboard form.

The losing options were both worse. Rendering state on the dashboard breaks a
settled rule for one screen. Having the workflow write `NOTION_WEBHOOK_TOKEN`
into the secret store itself adds a fourth write surface to the store — also
settled — and would not have helped anyway, since Notion requires a human to
paste the token into its modal regardless.

What it costs: that one call does not appear on the run page, so a failed
handoff shows up as the step's error and nothing else. Worth it. The people who
will run this setup next are not the people with SSH, and an instruction only
one person can follow is an instruction that comes back to that person every
time.

Verified by triggering a real handshake and sweeping: the token appears in
exactly one database row (`state`), zero times in stdout, and zero times across
every dashboard and API route — while an ordinary event still captures all four
of its HTTP calls with the bot token redacted in the URL.


### A step's error message is redacted on the way into SQLite

`recordRun` redacted its error. `saveStep` did not — it redacted the step's
*name* and passed the message straight through. Both write to the same database
and both end up on the same run page, so the asymmetry was an oversight rather
than a decision.

It is not theoretical, and it is the same failure the credentials work already
called out: Telegram puts the bot token in the URL path, so a 401 from
`ctx.telegram.send` produces the message
`HTTP 401 https://api.telegram.org/bot<TOKEN>/sendMessage — …`. The logger
redacted it on the way to stdout; nothing redacted it on the way to disk. Found
by running the new Contents notifier against a deliberately dead bot token and
grepping the database file, which is exactly the sweep AGENTS.md asks for and
exactly what reading the code would not have shown.

Fixed at the storage boundary in `db.ts` rather than at the call site in
`runner.ts`, for the reason the rest of the file already works that way: a
caller that has to remember is a caller that eventually forgets, and `input`
and `output` are only safe today because `capture()` redacts them regardless of
who called it.

### The Mantra — Notion (Contents) — Update Notification on Telegram

Ported from n8n. A Status change in the Contents database reassigns the page to
whoever owns that status and tells them on Telegram, with the page's unresolved
comments attached when the work is Jenny's.
`workflows/the-mantra/notion-contents-update-notification.ts`.

**Two n8n graphs became one file.** n8n split "Notion - Webhook Subscriptions"
from the notifier because a Notion subscription delivers to a single URL for the
whole integration, and the first graph was the shared front door. It fans out to
exactly one consumer, so the split bought nothing and cost a second run page per
event; the database filter that made it meaningful now lives in the notifier as
one comparison. The losing option was keeping the split and wiring it with
`ctx.run()` — worth revisiting the day a second database wants its own notifier,
and not before.

**The route authenticates by signature, and the token bootstraps itself.**
n8n's endpoint was an unguessable path and nothing else, on a webhook that
mutates a database. `notionSignature()` (new, in `src/core/verify.ts`) is the
Notion shape of the existing `hmacSignature` — hex, `sha256=`,
`x-notion-signature` — with one deliberate hole: the unsigned
`{"verification_token": "…"}` handshake is accepted, because Notion sends the
key exactly once, to the endpoint being subscribed, and rejecting that delivery
would mean never having a key at all. The hole is bounded to a body that is
nothing but a token, and every real event before the token is stored fails
closed. `WEBHOOK_SECRET` in the query string was the simpler alternative and
lost on a fact nobody could confirm: Notion's docs do not say query strings on a
subscription URL survive, and a webhook that silently stops being delivered is
the worst failure available here.

**The verification token is never written where it can be read back.** It is a
live credential arriving for the first time, so the redactor has never heard of
it — meaning the inbox row, the captured input and the run page would all have
held it in plaintext. The webhook schema strips it in a transform, which is the
last boundary before any of that, and parks it in memory for the run to file
into `ctx.state` — the one store nothing renders. The Telegram nudge says where
to read it rather than carrying it, because a message body is a captured HTTP
request. Verified by grepping the database: the token appears in exactly one
row, in `state`. The cost is that a crash between the 202 and the run loses it,
which is one click on Notion's "Resend token".

**Four n8n bugs did not survive the port.** It read `changes[0]` and filtered on
it, so the pinned example — a save that touched a checkbox *and* the status —
notified nobody depending on the order Notion listed the ids in; the status
change is now found wherever it is. It wrote the same assignee back for Approved
and Posted, and each of those writes generated another
`page.properties_updated` delivery: the loop was one filter condition away from
being a cycle, and the write is now skipped when it would change nothing. It
fetched every page in the workspace before discovering it only cared about one
database. And it interpolated page titles into HTML unescaped, so "Tan & Sons"
broke the whole message.

Verified end to end against the graph's own pinned payloads with Notion and
Telegram stubbed at `fetch`: In Review reassigns and tells Huzaifah, To Fix
reassigns and tells Jenny with comments, Posted with the status listed second
still routes, a checkbox-only change costs no API call at all, an unrouted
status warns instead of going quiet, a cleared status sends nothing, and an
already-correct assignee produces no write. Plus the auth matrix — unsigned 401,
bad signature 401, handshake 202, handshake-with-an-extra-key 401 — and a sweep
of the database, the WAL, stdout and every dashboard route for all three
credentials.


### defineOAuth honours the encryption-key fallback the docs already promised

`.env.example` has said since the secret store landed that `OAUTH_ENCRYPTION_KEY`
"falls back to SECRETS_ENCRYPTION_KEY's counterpart: set either, or both to
separate them". The secret store did that. `defineOAuth` did not — it built its
cipher from `OAUTH_ENCRYPTION_KEY` alone and declared that exact name as a
required secret.

For as long as no workflow declared an OAuth credential, nothing noticed. The
Threads token refresh is the first one that does, and it took the deployment
down on the next redeploy: a server told it had set enough keys aborted its boot
over one it had been told was optional. A missing secret stopping the boot is
correct and stays; being wrong about *which* secrets are missing is not.

The cipher now reads `OAUTH_ENCRYPTION_KEY` then `SECRETS_ENCRYPTION_KEY`, and
the boot check declares whichever is actually usable, so it agrees with the
cipher instead of demanding a name. Order is load-bearing: a deployment that
deliberately separated the two still decrypts tokens written under its own key.
With neither set the error still names `OAUTH_ENCRYPTION_KEY`, the one an
operator would expect to be told about.

Verified across all three shapes: SECRETS only boots, both-set-and-different
boots and prefers OAUTH, neither aborts naming OAUTH_ENCRYPTION_KEY.

### The Mantra — Threads — Token Auto-Refresh

Ported from n8n. A Threads token that goes 60 days without a refresh dies
permanently — there is no recovery, only a full manual re-auth — so a weekly
cron trades it for a later-expiring copy of itself and alerts Telegram when
that fails. `workflows/the-mantra/threads-token-auto-refresh.ts`.

**The token is a `defineOAuth` credential, not a row somewhere.** n8n kept it
in a data table and refreshed it in a Code node. The two alternatives
considered here were writing it back into the secret store (re-exporting
`setSecret` for workflow code) and giving Threads a Credentials-tab provider —
both lose, because both add a *fourth* write surface to the store, and the
settled rule is that only the CLI, `/api` and the Credentials tab write it.
`defineOAuth` already owns exactly this problem: encrypted at rest, one refresh
per credential at a time, re-registered with the redactor on every decrypt, and
a seed rule that abandons a stored chain when you paste a new token. Nothing
new had to be proven.

The port also fixes three things the n8n graph got wrong. Its Code node caught
every failure and returned `ok: false`, so the execution went green and only
Telegram knew — here the run goes red, retries, and `onFailure` sends the
message once rather than once per attempt. Two overlapping executions would
each read the same row and write over each other; refreshes are serialised. And
the token reached the run page as item data; nothing in this workflow ever
holds it, because `status()` returns dates and `refresh()`'s return value is
dropped on purpose.

**The failure alert carries days-to-expiry and attempts-remaining.** "It
failed" is not actionable at a weekly cadence — eight quiet failures look
identical to one. "59 days left, about 8 more weekly attempts before then" is.

**Weekly at 03:00 Monday KL**, matching n8n's rule rather than the daily check
that would pin expiry further out. Eight attempts of margin was judged enough,
and the alert says when it stops being enough.

### defineOAuth speaks Meta's self-refreshing long-lived tokens

`flow: "self"` in `src/integrations/oauth.ts`. Threads and Instagram have no
client secret and no separate refresh token: you GET the endpoint with the
token you hold and receive a later-expiring replacement. Storage, encryption,
the refresh lock and the seed rule are shared with the standard flow — only the
exchange differs, and `defaultTtlSeconds` exists because a 3600-second default
on a 60-day token would make every report of its expiry a lie.

The load-bearing line is that a `self` refresh stores the **returned** token as
the next refresh token. Keeping the one we sent — which is what the RFC 6749
path correctly does when a provider omits `refresh_token` — would pin the chain
to a token still counting down on the original clock, and the whole point of
refreshing is that it isn't. Verified against a local stand-in for the Threads
endpoint: the second refresh sends the rotated token, not the seed.

`status()` was added alongside, returning the stored dates and no token, so a
keep-alive workflow can report how much life is left without ever holding the
credential.

### A shared credential now blocks every workflow that declares it

Found while verifying the above, and fixed separately.
`defineCredential` recorded a requirement once per credential, keeping only the
*first* file that declared it. `loadWorkflows()` fills `wf.credentials` by
matching on the file, so the second workflow to share a credential got an empty
list: it was not marked blocked, and it ran with an unconnected credential
instead of refusing. The token refresh would have failed silently — its alert
is the one thing it exists to send, and it sends it through the same Telegram
credential the runway alert uses. Requirements are recorded per file now. The
dashboard's "Used by" already accumulated several files per credential, which
is what it had been waiting for.

### The workflow picker no longer hangs off the side of a phone

A `<select>` is as wide as its widest option, and the widest option here is
a workflow name. On a narrow screen the picker decided the toolbar's width
and the toolbar overflowed the page, so the control you were reaching for sat
half off the screen. It is bounded to its container now, which truncates the
name in the closed control and leaves the open list — where the full name
actually needs to be readable — alone.

### Executions are grouped and filtered by folder

Every workflow name is global and flat, so a list of runs said nothing about
which project it belonged to — `threads-content-runway-alert` and
`send-signed-agreement` read as one undifferentiated pile. Each row now carries
its folder in front of the name, `?folder=` filters the list to one folder, and
the workflow select groups its options under `workflows/<folder>/`.

**The window and folder filters are menus, not chip rows.** Five windows plus
two date fields, and one chip per folder, came to three rows of controls above
a list of runs — the filters were louder than the thing being filtered. Each is
now a `<details>` that reads as its own value when closed (`Window · 7 days`,
`📁 pblsh`) and opens its options on click, so the whole filter area is one
row. They are native `<details>`, so opening one costs no script; the two
lines of script they did need keep an open menu from being swallowed by the
background refresh, and close one when you click elsewhere. The dates live
inside the window menu and still decide on their own what a custom window is —
there is no `range=custom` state for them to disagree with, which was already
settled when the chips were added.

**The status chips stay flat, above the list and below the cards.** They are
five short words, and the cards *are* the statuses — putting the same four
numbers behind a click would hide the page's summary to save nothing. The
window and folder rows moved above the cards instead, because both change every
number in them, and a control that rewrites the cards from underneath reads as
unrelated to what it just changed.

**The folder is looked up from the registry, not stored on the run.** A run
records a workflow name and nothing else, and adding a `folder` column would
have made it a second source of truth that drifts: move a file between folders
and the old rows would keep claiming the old project forever. The cost of
reading it live is the opposite skew — old runs show where the file lives
*now* — which is the one people can reason about, because the dashboard and
the repo always agree. A run whose file has since been deleted simply shows no
folder, exactly like a top-level one.

**So the folder filter is a set of names, passed as JSON.** `RunFilter` grew a
`workflows` list that the query matches with
`workflow IN (SELECT value FROM json_each(?))`, which keeps one prepared
statement instead of a generated `IN` list per folder size. `''` means "not
filtering by folder" and `'[]'` is a folder with nothing left in it, which
correctly matches nothing.

**A folder and a workflow that disagree resolve to the folder.** Picking a
folder clears the workflow in every chip link, and the route drops a workflow
that is not inside the chosen folder rather than running the impossible query —
an empty page reads as broken, not as two filters contradicting each other. An
unknown `?folder=` widens to everything, the same as an unknown `?status=`.

### An accepted webhook now survives a deploy

Every push redeploys, and a redeploy restarts the process. An async webhook
lived only in the closure a `queueMicrotask` was holding, so a restart between
the `202` and the run dropped work the caller had already been told was
accepted — silently, with no run record, nothing on the dashboard, and no
reason for the provider to send it again. That is the worst shape a loss can
take: everyone involved believes it succeeded.

Payloads are now written to an `inbox` table *before* the 202 goes back and
settled when the run they start reaches a decision; anything still pending at
boot is run with its recorded input. `/healthz` reports the pending count.

**Recovery is a replay, not a resume, and therefore at-least-once.** A resume
carries a checkpoint key and no `ctx.input` — a workflow that reads its payload
would get `{}`, which is the bug the approval-resolve workflow already found
once. So a run interrupted half way through repeats the steps it had already
done. Polling makes the same trade for the same reason: doing something twice
is recoverable, and never doing it is not.

**Two kinds of `skipped` mean opposite things.** A run the shutdown skipped has
not happened and stays pending; a run `onOverlap: "skip"` dropped *has* been
decided, and leaving it pending would resurrect a webhook the workflow
deliberately refused. The runner grew an `isShuttingDown()` to tell them apart,
rather than the delivery path matching on an error string.

**`respond: "sync"` is deliberately not recorded.** That caller is still
holding the connection, so it sees the failure and can decide for itself —
nobody was misled, which is the entire problem being fixed. A sync delivery
replayed after a restart would also produce a result nobody is waiting for.

**The inbox ignores `CAPTURE_DATA`.** It stores through `capture()`'s `force`
and against `CHECKPOINT_MAX_BYTES`, the same as step outputs, because it is
functional data rather than observational. The alternative — reusing the
capture switch — would let a disk-space setting quietly turn durability off. A
payload that does not fit is not recorded at all rather than recorded
truncated; the run still happens and the log says it will not survive a
restart.

Duplicates are judged inside a window (`INBOX_DEDUP_MS`, 5 min) rather than by
a unique index on the fingerprint, because two byte-identical payloads an hour
apart are two real events — a unique index would swallow the second "ping"
forever. The window only has to outlast a caller's retry. The fingerprint is a
sha256 of method, path and raw body: a digest of the payload, which is why it
is the one column here that needs no redaction. The stored `input` is the
parsed value and goes through `capture()` like everything else.

**What was refused: a separate receiver in front.** It is the only thing that
could catch a webhook arriving while the process is *down*, and it costs a
second always-up service that must be deployed separately to be worth
anything, becomes a single point of failure ahead of everything, breaks
`respond: "sync"`, and cannot hold a delivery long anyway — Slack and Stripe
reject signatures older than about five minutes. Provider retries cover the
down window; this covers the window where we said yes and then lost it. If the
inbox's pending count shows real losses over time, revisit with numbers.

### The executions tab can be pointed at a window of time

The **Executions** tab grew a second chip row — All time, 24 hours, 7 days,
14 days, 30 days — plus two date fields for anything else. `?range=` carries
the chip; `?from=` / `?to=` carry the dates. Every filter now cross-carries:
picking a range keeps the workflow and the status, and picking a status keeps
the dates.

**The dates win over the chip, and their presence *is* the custom range.**
There is no "Custom" chip to select first and no mode to be in — filling a date
field puts the page in a custom window, and clicking any range chip clears both
fields on the way out. A separate `range=custom` state would have meant two
places that can disagree about what window you are looking at, and a chip that
does nothing until you also fill something in.

**The date fields are UTC days, not local ones.** Every timestamp on these
pages is printed with `toISOString()`, so the day you type has to mean the day
you can read in the table. The zone the server happens to run in is not on the
screen anywhere, and a workflow's own `tz` is per-workflow — neither is a
defensible thing to silently reinterpret the input against.

**The counts above the list now follow the window instead of being fixed at
24h.** Four cards reading "· 24h" over a 30-day list is two facts that look
like a contradiction. The status *filter* is deliberately left out of them —
the cards are the statuses — so they answer "what happened in this window",
and the tab badge stays at 24h because it means the same thing on every page.

Bad input widens rather than narrows, matching what an unknown `?status=`
already did: an unparseable date is ignored, and a backwards range is swapped
rather than answered with nothing. An empty table you cannot explain is the
worse failure. The row cap stays at 100, but a capped list now says so and
gives the total it is truncating — a partial answer that looks complete is the
thing this codebase refuses everywhere else.

Not done, because nothing asked for it: `/api/runs` still takes only `limit`.

### The background refresh no longer wipes a control you are in the middle of

The 10-second poll replaces the whole `.wrap` element, and it only ever held
off for the workflows search box, matched by `id === "filter"`. Every other
control was fair game: a half-made choice in a `<select>`, or a date being
typed, would vanish under the cursor on the next tick. The guard now covers any
focused `input`, `select` or `textarea`.

Guarding by focus rather than by id is the point. Naming the controls to skip
means the list is wrong again the next time one is added — which is exactly how
this surfaced, while adding date fields to the executions tab. Focus is the
property that actually answers "is the user using this right now".

### Moving a secret between folders no longer costs you the value

The loose-secret form dropped `required` from the Value box when editing, and
`POST /secrets` now reads an empty box on an existing key as "keep it" and
writes only the folder. Creating a secret still requires a value; blank on a
name that does not exist yet is still refused.

**A blank box means "unchanged", not "clear it".** The credential form had
settled this already — its password fields are optional once filled, and the
route skips any secret field submitted empty. The loose-secret form was the
odd one out, so a folder change meant a round trip to the password manager to
retype something that was not changing. That is not just friction: retyping a
value you did not intend to touch is how it ends up mistyped, or pasted from
the wrong entry. Folders are metadata, and metadata edits should not put the
value in play at all. `updated_at` is deliberately left alone on a move for the
same reason — nothing about the value changed.

The one thing lost is the ability to blank a loose secret from this form, which
was never available anyway: `setSecret` has always refused an empty value with
"delete it instead", and Delete is the button for that.

### A credential now takes its own field rows with it when it moves

`saveCredential` applies the folder to every secret it owns, not just the
fields the submission carried values for. A folder-only credential edit sends
no values — the password boxes come back blank on purpose — so the credential
row moved and the rows holding its actual fields stayed behind in the old
folder. Nothing broke, because lookup is by owner and never by folder, but the
Credentials tab builds its folder list from both tables, so the old folder
lingered with invisible members in it. `setCredentialFolder` had the right
behaviour; `saveCredential` just was not doing the same thing.

### Each brand pings from its own Telegram bot

`ctx.telegram.send` takes a `token` override, the way `ctx.discord.send`
already took `webhookUrl`. The two workflows now name their own bot —
`defineCredential("telegram", "the-mantra")` and `("telegram", "pblsh")` — and
`MANTRA_TELEGRAM_CHAT_ID` is gone.

**The bot is a credential; the recipient is not.** This was the question worth
settling. A bot token is a secret with a Test button and a rotation story, so it
belongs in a credential. A chat id is neither: declaring it would register it
with the redactor and blank the destination out of every run page, which is
exactly the line you want to read when checking where an alert went. So the
recipient stays `TELEGRAM_CHAT_ID_HUZAIFAH`, read straight from the environment
and shared by both workflows, because both alerts go to the same person.

The cost is the one the credentials rule already documented, and it is heavier
here than it was for Notion: an unconnected credential blocks the **whole
workflow**, and for pblsh the Telegram ping shares a run with the creator's
agreement email. Until Telegram / "pblsh" is connected, a Tally submission is
refused at the door and nobody gets a PDF. Connect both credentials before
deploying, not after.

**Why the dashboard was silent about the old variable.** `process.env.X` read
inline is invisible to everything — the "wanted" list on the Credentials tab is
built from `defineCredential`, and the boot check from `defineSecrets`. A bare
env read is neither, so nothing knew the name existed to report it missing. That
is still true of `TELEGRAM_CHAT_ID_HUZAIFAH` and is the accepted price of
keeping it readable; the compensation is that it now falls back to the chat id
stored on the workflow's own Telegram credential, which *is* shown on the
dashboard in plain text, rather than to whichever bot happens to be primary.
Pairing one brand's token with another brand's default chat was a real way to
send from the wrong bot, and it can no longer happen quietly.

`PBLSH_TELEGRAM_CHAT_ID` was documented in `.env.example` and read by nothing;
it is deleted rather than wired up.

### The Mantra's Notion token is a credential, not an env var

First workflow moved onto `defineCredential`. `NOTION_API_KEY` is gone from the
environment; the alert now reads Notion through the credential named **mantra**,
connected on the Credentials tab.

The reason to move this one and not the others is what it buys: a Test button
for the token the alert actually uses, and rotation without touching `.env` or
redeploying. `BREVO_API_KEY` and `TALLY_SIGNING_SECRET` stay as `defineSecrets`
— Brevo could have become a credential, but the pblsh workflow reads it through
`defineSecrets` and a primary Brevo credential already satisfies that name
without any code change, so editing a working production workflow would have
bought nothing.

**The reference is a name you chose, not an id the database made up.** This was
the question worth settling: `defineCredential("notion", "mantra")` names a
*slot*. Revoke the integration in Notion and paste a new token into the same
credential and the file is untouched; delete the credential entirely and create
another called "mantra" and it reconnects on its own. A UUID would have inverted
that — every delete-and-recreate would mean editing the workflow to chase a new
id, which is exactly the coupling the store exists to remove. Names can collide
where uuids cannot; that is handled by refusing a colliding name at save time,
which is a better trade than making every reference opaque.

**What it costs.** This alert no longer stops the boot when its token is
missing — that is the documented credential rule, not a regression, and the
compensation is that the workflow is marked blocked and its runs are refused
rather than sending an alert computed from a failed Notion call. Deploy order
matters: connect the credential first, then deploy, or the alert sits blocked
until you do.

### Credentials, folders, and a dashboard that writes

A credential is now a first-class thing: several fields for one platform, kept
together, filed in a folder, and testable. `defineCredential("smtp", "main")`
returns a live view of it in a workflow, the Credentials tab creates and
connects one in the browser, and a **Test** button asks the platform whether the
values are live. Loose secrets got folders too, in the same tree.

This reverses two settled decisions and bends a third. All three were decided
deliberately, so here is what changed and what was traded.

**The dashboard is no longer read-only, and that was the point of the
exercise.** The old rule — no write surface in the browser, so a browser cannot
break production — was written for a person with a terminal. It reads
differently once workflows are written by an AI coding agent: `bun run secret`
means the agent runs a command with the key in it, `PUT /api/secrets/:key` means
it sends the key in a request body, and either way a live credential lands in a
chat transcript. The form is the only route where the value goes from a person
straight into the encrypted store, and the agent never sees it. That is the
whole argument for it.

The losing option was "read-only tab, copy-paste the CLI command", which keeps
the guarantee intact and does not solve the problem it was kept for.

What survives is `DASHBOARD_WRITE`. Unset, the tab renders the same page with no
buttons and every write route answers 403 — the old behaviour, kept as a
deployment choice rather than deleted from the codebase. Be honest about what
the flag is: hygiene, not access control. Anything that can read `.env` can
decrypt the store regardless, so it stops credentials passing through
conversations; it does not stop an agent with shell access.

**A platform's fields and its test live in code, not in the database.** The
tempting version is a free-form credential where you name the fields and
configure a test request in the browser — any platform, no deploy. That is a
request the server executes, configured from a form and stored as a row, which
is configuration-as-code in the database and the exact n8n shape this project
exists to avoid. `src/core/providers.ts` costs a few lines and a deploy per
platform, and that cost is what keeps the database free of anything executable.
SMTP, Notion, Telegram, Slack, Discord and Brevo ship with it.

**An unconnected credential warns instead of aborting the boot.** This bends
"boot-time secret validation — n8n failed at 3am, we fail on deploy", and only
for credentials. A missing `defineSecrets` key still kills the process. A
missing credential cannot, because of a chicken and egg: the dashboard is where
you connect it, and a server that refused to start never serves that page.
Aborting would make the one workflow that needs connecting unfixable without a
redeploy, which is the thing this feature exists to end.

Nothing runs half-configured in exchange. The loader logs the warning, the
workflow is marked **Blocked** on the dashboard, and `runWorkflow` refuses the
run — recorded as a failed run rather than dropped, because a cron trigger that
quietly does nothing is indistinguishable from a scheduler that stopped. A typo
in the *platform* name still aborts, since no amount of dashboard work fixes
`defineCredential("notionn", …)`.

**There is still one encrypted store.** A credential's fields are ordinary rows
in the `secrets` table under derived names — `SMTP_MAIN_PASS` — and the new
`credentials` table holds only the grouping: platform, folder, primary flag,
last test result. That was the cheapest correct option by a distance: redaction,
rotation, the master key, the env mirror and the cross-process refresh all apply
without being re-established, and there is no second thing that can hold a
credential. The alternative — a separate encrypted table with its own read path
— would have doubled the surface where the no-raw-credential-on-disk invariant
has to hold.

Two consequences worth knowing. Nothing outside `saveCredential` may write a
field, so the CLI, the loose-secret form and `/api/secrets` all refuse a key
whose `owner` is set — writing one directly goes around the bundle's validation
and leaves "connected" claiming something untrue. And `secret-store.ts` had to
learn that not every stored value is a credential: it registers everything with
the redactor by default because it cannot tell a token from a hostname, so
credentials.ts installs a redaction policy exempting fields a provider declared
`secret: false`. Without it the connection test reported *Connected to
«redacted»:2525* — caught by running it, not by reading it. The policy is
installed at module import, because `loadSecretStore()` has already applied
every value by the time `initCredentials()` runs and a hostname registered once
cannot be taken back out.

**A primary credential fills the bare env names.** `ctx.email` reads
`SMTP_HOST`, not `SMTP_MAIN_HOST`, so without this, connecting SMTP on the
dashboard would test green and change nothing about what `ctx.email` sends
with — the worst kind of working. One credential per platform can claim it, and
it beats an env var of the same name, which is what makes rotating an SMTP
password a form submission rather than a redeploy.

**The value rule got narrower rather than weaker.** "A credential is never
returned by an HTTP route" becomes: a field the provider declared `secret: false`
is configuration and is rendered into the edit form, because an edit form you
cannot read is not one; a field that is a credential is never sent to the
browser in any view, is never echoed back after a failed submit, and `GET
/api/credentials` reports only which fields are set.

### The Mantra — Threads — Content Runway Alert

Ported from n8n. Reads the Approved buffer in the Threads Notion database
twice a day and pings Telegram when there is not enough dated, approved
content left to keep posting 15/day with two days in hand.
`workflows/the-mantra/threads-content-runway-alert.ts`, and the folder is the
second one under `workflows/`.

Three things the port fixed rather than reproduced:

- **A manual run now always sends.** The n8n sticky note promised this as the
  way to test the alert, but the Code node read the flag off a `Time gate`
  node that was not in the graph — the lookup threw, the `try` swallowed it,
  and `manual` was permanently false. So a manual run with a healthy buffer
  sent nothing, silently, which is exactly the case you press the button to
  check. Here it is `ctx.triggeredBy`, which is not a guess.

- **A row dated today with no time counts as still due.** n8n compared it
  against KL midnight, so it was always in the past and never appeared in
  "still due to post today". Nothing in Notion says when an undated-time row
  would fire, so it counts all day.

- **`alwaysOutputData` is gone.** n8n injected one empty item when the filter
  matched nothing, and the Code node had to filter it back out to avoid
  reporting a buffer of 1 when it was 0. An empty array is an empty array.

**Notion goes through `ctx.http`, not a new integration.** One workflow reading
one database does not justify a client, and `ctx.http.paginate` does not fit
either — Notion's query endpoint is a POST with the cursor in the body. The
hand-rolled loop keeps the `maxPages`-throws discipline: running past the
ceiling raises rather than returning a short count, because a short count
under-reports the buffer and sends a nudge that is not warranted.

**`checkpointTtlHours: 1`.** The entire value of the run is that its reading is
current. An hour-old checkpoint is worth reusing across a retry; a day-old one,
resumed by hand from the dashboard, would report yesterday's buffer as today's.

The chat id is `MANTRA_TELEGRAM_CHAT_ID` — configuration, read from the
environment, so it is not blanked out of every run page the way a declared
secret would be. `NOTION_API_KEY` is declared with `defineSecrets`, so a
deploy without it stops at boot.


### A workflow's "updated" time is a content hash, not a file mtime

The dashboard could say when a workflow last *ran* and never when it last
*changed*, which is the question you actually have when a deploy lands and you
want to know what moved. The **Workflows** tab now has an **Updated** column,
the workflow page has `Updated` and `Version` rows, and `/api/workflows`
carries `version`, `addedAt` and `updatedAt`.

**The obvious implementation is `statSync(file).mtime`, and it is wrong here.**
A deploy is a fresh `git clone` into the build context, so every file lands
with the same checkout time; a Docker `COPY` faithfully preserves it. The
column would have read "updated 2m ago" for every workflow after every deploy —
worse than not having it, because it looks like an answer. So the runner hashes
each workflow file at boot and keeps `(hash, first_seen, updated_at)` in a new
`workflow_versions` table, moving `updated_at` only when the hash moves. A
restart that changed nothing writes nothing.

**Decided along the way:**

- **The write lives in `src/index.ts`, not in `loadWorkflows()`.** Loading
  workflows is a read, and the loader is already load-bearing for a boot that
  has to fail cleanly on a missing secret. One line after the registry is
  built is easier to reason about than a side effect inside the import loop.

- **The upsert has a `WHERE hash <> excluded.hash` on its `DO UPDATE`**, so an
  unchanged workflow is a no-op at the SQL level rather than a rewrite with a
  fresh timestamp. `first_seen` survives because `DO UPDATE SET` never names
  it, which is what lets the view distinguish "added" from "changed".

- **Rows for deleted workflows are left in place.** Pruning them looks tidier
  and loses the truth: a file deleted and restored unchanged genuinely has not
  been edited, and the orphan row is what lets it say so. The cost is a stale
  row per renamed workflow, which is bytes.

- **The hash covers the workflow file only** — not `src/`, not its imports. A
  workflow whose behaviour changed because the HTTP client changed will not
  show as updated. That is the right answer to "when was this workflow last
  edited" and the wrong one to "when did this last behave differently"; the
  column is labelled for the first question and README says so.

- **No migration for existing databases.** `CREATE TABLE IF NOT EXISTS` plus
  an empty table means the first boot records every workflow as added, dating
  them all to that deploy. One-off and self-correcting, against a migration
  that would have to invent a date it does not have.


### The dashboard is two tabs, and folders are the shape of the first one

One page listing every workflow above every run stopped scaling the moment
`workflows/` had subdirectories: folders were a single grey separator row, and
the run list was a fixed last-40 with no way to ask it a question. Split into
**Workflows** (`/`) and **Executions** (`/runs`).

**Folders are now the structure, not a caption.** Each is a collapsible
section with its own count, and which ones you collapse is kept in
`localStorage` rather than on the server — it is a per-eyeball preference, and
persisting it server-side would have meant a table and a notion of *whose*
preference on a dashboard with exactly one shared basic-auth login.

**Decided along the way:**

- **No CSS or client framework.** The obvious move for "make it look better"
  is Tailwind or a component library, and both were rejected: this project has
  no build step and no bundler, and a CDN stylesheet means the dashboard stops
  looking like itself on a box with no outbound network — which is the box it
  runs on. The whole front end is still one inlined `<style>` and one inlined
  `<script>` — 9.2 KB and 3.2 KB, a ten-workflow page 30 KB total and 6 KB
  gzipped, with zero external requests. Dark and light both come from the same
  token block via `prefers-color-scheme`.

- **The health strip is one windowed query, not one query per row.** A folder
  of twenty workflows would otherwise be twenty round trips to render a page;
  `recentRunsPerWorkflow` returns the last twelve runs of everything in one go
  and the view groups them in memory. Bar *height* carries duration, so a run
  that suddenly takes far longer than its neighbours is visible without
  opening it.

- **Filter state survives the background refresh; the refresh does not fight
  the user.** The 15s poll replaces `.wrap` wholesale, which throws away typed
  text, listeners and open/closed state. So the filter lives in a closure and
  the folder state in `localStorage`, both re-applied to the replacement,
  listeners are delegated off `document`, and the poll skips a beat entirely
  while the filter box has focus.

- **Collapse is persisted from the summary's `click`, not from `toggle`.** A
  search opens the folders it matched into, which fires `toggle` and is
  indistinguishable from the user opening them — persisting on `toggle` erased
  what they had collapsed the moment they typed. A click on a summary is only
  ever the user.

- **An unknown `?status=` widens to everything.** Validated in the route rather
  than the view, so a typo shows every run instead of rendering a tab that can
  only ever be empty.

- **Chrome is sentence case; stored values are verbatim.** Page titles, row
  labels, badges and filter chips are written text and read as written text.
  Statuses, log levels, trigger kinds, cron expressions, file paths and
  workflow names are echoed exactly as stored, which for this project means
  lowercase. So a `Status` row holds a `failed` pill — the pill is the string
  you would grep the database for, the label is not. The rule is written down
  next to the formatters in `views.ts` so it does not drift.


### Compose is the deploy path, and the compose file is Coolify-correct

The compose file had three things in it that a Coolify deployment trips over,
so it was unusable as a build pack even though it was checked in. Fixed, and
Coolify now points at it.

**The speed argument for this was wrong, and is recorded here so it is not
made again.** The claim was that the Dockerfile build pack rebuilds the image
on every workflow change while Compose only restarts — minutes versus seconds.
Measured: a workflow-only change invalidates one `COPY` layer and rebuilds in
**0.78s** warm, against **5.5s** for a full cold build. Coolify runs
`docker compose up -d --build` regardless, so Compose skips no build at all.
The two paths are within noise of each other for a `git push` deploy.

What Compose does buy is real but smaller: the deployment config lives in the
repo under review rather than in Coolify form fields, and the bind mount makes
`git pull && docker compose restart` (~0.2s, no build) available as an escape
hatch. Not a reason to migrate an already-working Dockerfile deployment — the
build packs use different volumes and the migration costs more than the
difference.

**Decided along the way:**

- **`expose`, not `ports`.** Publishing 3000 on the host makes the dashboard
  answerable over plain HTTP alongside the proxy's HTTPS, on basic auth alone.
  Local use needs the published port though, so it moved to a second file —
  named `compose.local.yml`, *not* `docker-compose.override.yml`. The override
  name is auto-loaded by a bare `docker compose up`, and that turned out to be
  literally Coolify's start command, so the "server never publishes" property
  would have depended on a flag nobody controls. A name Compose only loads when
  asked for makes it unconditional. Verified with `docker compose up --dry-run`
  rather than assumed.
- **`env_file` is optional.** `.env` is gitignored, so a required one fails the
  deploy on a file that is never meant to be committed, and Coolify injects the
  environment itself.
- **No `container_name`, no fixed `image` tag.** Coolify derives both per
  deployment; pinning them makes two deployments on one host collide.
- **Zero-downtime was considered and rejected as unavailable.** Two overlapping
  processes would share one SQLite file and each run their own in-process
  scheduler, so every cron fires twice across the swap. Single-process is the
  settled architecture and a couple of seconds of downtime is the price. A cron
  due inside that window is skipped rather than caught up — croner is
  constructed without a catch-up option — and a webhook arriving in it relies
  on the sender retrying.
- **The build packs use different volumes.** Switching drops you on an empty
  database — run history, state, OAuth tokens, and the secret store. The README
  carries the backup and volume-copy steps; this is the one part of the switch
  that can lose data.

### Credentials in the database, so rotating one is not a redeploy

Env vars are read once at process start, so changing a credential meant a
Coolify redeploy — an image rebuild for a one-line change, plus the restart.
`src/core/secret-store.ts` adds an encrypted table that overrides the
environment, `bun run secret -- set KEY` writes to it, and the value is live on
the next run.

The README named this shape a while ago and left it unbuilt on the grounds that
"env vars are the right answer until they aren't". The rebuild-per-rotation is
where they stopped being.

**Decided along the way:**

- **A stored value beats an env value.** The other order is the obvious one and
  it is wrong: a credential a deploy had already set could then only be changed
  by another deploy, which is the entire thing this removes. Deleting a stored
  value restores the environment's, so the fallback is never lost.
- **`defineSecrets` returns a proxy, not a snapshot.** This is what let the
  change land without editing a single workflow: the type is identical and
  `secrets.API_KEY` still reads like a property, but each access resolves the
  current value. A snapshot would have made the store a boot-time-only feature
  and bought nothing over an env var.
  - The cost is that a read at *module* scope is still frozen — a closure holds
    the string from import. `hmacSignature` now takes `string | (() => string)`
    for exactly this reason, and `tallySignature(() => secrets.X)` is the
    documented form. Rejected making every workflow read secrets inside `run()`
    instead; a getter at the one import-time call site is a smaller tax.
  - A live value that fails its schema warns once and keeps the last good one
    rather than throwing. An operator's typo should not take down a workflow
    that was working a second ago.
- **Stored values are mirrored into `process.env`.** Integrations read their own
  credentials from the environment inside their factories, so without the
  mirror the store would have covered `defineSecrets` keys and silently not
  covered `SLACK_BOT_TOKEN`. That in turn forces `loadSecretStore()` to run
  before the loader imports anything.
- **The CLI runs before the loader, and therefore without schemas.** Setting a
  credential for a workflow you have not deployed yet is the main win — it
  breaks the lockstep where a workflow and its secrets had to ship in the same
  deploy — and `loadWorkflows()` would abort on that workflow's missing key
  first. So `set` does a tolerant import pass purely to collect zod schemas,
  swallowing every failure, and warns when it could not validate. Rejected
  validating only in the API: the CLI is the path an operator reaches for, and
  an unvalidated write there is how you find out at 3am.
- **Writes go to the CLI and `/api`, not the dashboard.** A credential form in
  the browser is precisely the read-only-dashboard rule being given up, and the
  rule is what means a browser cannot break production. `GET /api/secrets`
  returns names and timestamps; no route returns a value, and `secret get`
  masks unless you pass `--reveal`.
- **The CLI writes to the database, not to the running server**, so it needs no
  URL and no auth. The server picks the write up on a `SECRET_REFRESH_MS` tick
  (default 10s) that probes one aggregate over a table with tens of rows. An
  API write skips the wait and applies in-process. Rejected making the CLI an
  HTTP client — it would stop working exactly when you need it, on a server
  that will not boot.
- **`SECRETS_ENCRYPTION_KEY` falls back to `OAUTH_ENCRYPTION_KEY`**, so an
  existing deployment needs no new variable, and setting both separates the two
  concerns for anyone who wants that. Encryption moved to `src/core/crypto.ts`
  and both callers share it; the wire format is byte-identical to what OAuth
  wrote before, because tokens in the field are already encoded that way.
- **An unreadable value warns and falls through to the environment.** Same
  recovery OAuth already took. A deployment that rotated its master key and can
  no longer start is worse than one running on env vars, and a boot that dies
  on an undecryptable row would be exactly that.
- **What did not change:** a missing credential still stops the boot. The store
  does not soften that into per-workflow quarantine, and does not need to —
  setting the secret on the running instance *before* pushing the workflow is
  now possible, which is what the lockstep actually cost.

### PBLSH authenticates Tally by its signature

`workflows/pblsh/send-signed-agreement.ts` now verifies Tally's
`tally-signature` instead of expecting `WEBHOOK_SECRET` in the request. Tally
has no field for a custom header, so the only alternative was `?secret=` in
the webhook URL — and that puts the secret in every access log between Tally
and here, ours included.

**Decided along the way:**

- **`TALLY_SIGNING_SECRET` is boot-stopping**, declared with `defineSecrets`
  like `BREVO_API_KEY`. A signing secret that is absent is a webhook with no
  authentication, and the deploy should fail rather than accept anything that
  reaches the path.
- **The old `?secret=` URL stops working.** `verify` replaces the shared-secret
  check rather than adding to it, so the query parameter is no longer read for
  this route. The webhook URL in Tally goes back to being just the URL.

### `verify`, for the providers that sign instead of echoing

`WEBHOOK_SECRET` assumes the caller sends the secret back. Most providers
don't: they keep it, HMAC the body with it, and send only the digest in a
header — so the shared-secret check can never match and every call is a 401,
however the secret is configured at either end. `webhook(path, { verify })`
authenticates those callers from the request itself, with `hmacSignature()`
for the general shape and `tallySignature()` for the one in use here.

**Decided along the way:**

- **The body reaches the verifier as undecoded text.** An HMAC recomputed over
  a parsed and re-serialised payload does not match — a reordered key or a
  dropped space is a different digest — so `app.ts` now reads the body once as
  a string and both the verifier and the schema parse work from it. This is
  the invariant that breaks if anyone reinstates a parse-before-verify.
- **`secret` and `verify` are alternatives, enforced at boot.** Declaring both
  stops the load naming the file, rather than quietly applying one. Which one
  was guarding the route would otherwise be a guess, and the guess people make
  is "both".
- **A verifier is a function, and the built-ins are just functions.** Providers
  differ on four things — header, hash, encoding, prefix — so `hmacSignature`
  takes those four and `tallySignature` is one line of it. A scheme that isn't
  an HMAC of the body writes a closure instead of waiting for a provider
  helper to be added here.
- **`hmacSignature` throws when handed no secret**, at import, rather than
  returning a verifier that rejects everything. An HMAC keyed on nothing is
  computable by the caller too, and a webhook that 401s forever with a clean
  boot log is the worse failure.
- **A verifier that throws is a failed check, not a 500.** The caller gets the
  same 401 as a bad digest; the reason is logged for us, not returned to them.
- **Verification precedes the run.** A forged call costs a warning and never
  reaches the database, so run history stays a record of real events rather
  than of everyone who probed the endpoint.
- **`parseBody` rebuilds a Request for form bodies** so multipart parsing
  stays the runtime's job. The cost is that a binary part is decoded as text;
  webhook payloads here are documents, not uploads.

### The dashboard refreshes by fetch, not by re-navigating

`<meta http-equiv="refresh" content="15">` re-ran the whole navigation every
15 seconds, which under basic auth means re-running the credential exchange
every 15 seconds. A browser that declines to reuse the credentials answers
with a prompt and an error page, so an intermittent auth hiccup became a
permanent-looking one: four chances a minute to lose the page you were reading.
`.wrap` is now swapped in from a `fetch` instead.

**Decided along the way:**

- **A failed refresh leaves the page alone.** That is the whole point. A
  re-navigation replaces what you were reading with a browser error page; a
  failed fetch is caught and the next tick tries again, so a redeploy or a
  restart no longer costs you the run you had open.
- **The interval is read back off `.wrap` after every swap.** A run page asks
  for 5 seconds while the run is `running` and `null` once it is not, so the
  polling stops on its own when the finished page arrives — a fixed
  `setInterval` would have outlived the reason it was started.
- **A hidden tab is not polled.** Same 15 seconds, but nothing is fetched
  while nobody is looking, which matters for a page people leave open.
- **No-JS loses auto-refresh, and that is accepted.** The alternative is
  keeping the meta tag as a fallback, which would keep the bug for exactly the
  case that reported it.

### A 401 a browser can render

`basicAuth` answers with its own response, and that response is an
`application/octet-stream` body reading `Unauthorized`. A browser handed a
binary content type for a top-level navigation cannot display it, so
dismissing the credential prompt showed Chrome's *this site can't be reached*
rather than a 401 — the dashboard looked down when it was only locked. The
middleware is now wrapped, and the 401 is the styled page in `views.ts`.

**Decided along the way:**

- **Wrapped rather than configured.** `basicAuth`'s `invalidUserMessage` builds
  the same `new Response(string)` with no content type, so it cannot fix this;
  a string stays octet-stream and an object becomes JSON. Catching the
  `HTTPException` is the only seam that gets to set the header.
- **The `WWW-Authenticate` header is copied off the original response**, not
  rebuilt from the realm. It is the entire reason a prompt appears, and
  re-deriving it would have been one more thing to keep in step with Hono.
- **The page says which two env vars to set.** Whoever hits this is either
  deploying it or has forgotten the password, and both are served by naming
  `DASHBOARD_USER` and `DASHBOARD_PASS` instead of the word "Unauthorized".

### `workflows/` ships only real work

The nine demo workflows are gone; `workflows/pblsh/send-signed-agreement.ts`
is the only one left. They were written to illustrate the runner's features and
they did that job in the README, which still documents every pattern they
showed.

**Decided along the way:**

- **The demos were a deploy hazard, not just clutter.** Every one that declared
  a secret was a boot-stopping requirement for a credential nobody here needs —
  `daily-digest` demanded a `GITHUB_TOKEN` to summarise commits on `oven-sh/bun`,
  a repo we have nothing to do with. Feature illustration is the README's job,
  where a wrong example costs a reread; in `workflows/` it costs a deploy.
- **The pattern docs stay, the file pointers go.** Checkpoints, pagination,
  polling, durable state, and approval gates are still documented in full —
  only the "here is the runnable example" lines were cut, because a pointer to
  a deleted file is worse than no pointer. The approval section now reads as
  the specification it always was.
- **`APPROVAL_SLACK_CHANNEL` came out of `.env.example`.** Nothing in `src/`
  ever read it; it was the deleted `approval-request` workflow's own
  configuration, and left behind it would have looked like a runner setting.
- **CHANGELOG entries were left alone.** Older entries describe files that no
  longer exist, which is what history is for — rewriting them to match the
  current tree would destroy the reasoning they exist to keep.

### Coolify deploys build the Dockerfile, not a build pack

README gained a Coolify section, because the settings that path needs are not
guessable from the repo and two of them fail quietly.

**Decided along the way:**

- **Build pack is Dockerfile, not Railpack.** Railpack autodetects Bun and
  boots, which is the trap — it ignores the non-root user, tini (so `SIGTERM`
  never reaches the process and `SHUTDOWN_TIMEOUT_MS` stops meaning anything),
  and `DATABASE_PATH=/data/automator.db`. A working dashboard on a database
  nothing persists looks like a successful deploy.
- **The `/data` mount leaves Source Path empty.** Blank is a named volume,
  which inherits `/data`'s bun:bun ownership from the image. A bind mount to a
  fresh host directory is root-owned, and the container — non-root by
  construction — cannot open the database there. The UI's placeholder in that
  field reads like a default and is not one.
- **The Compose path and the Coolify path differ on `workflows/`**, and the
  README now says so per-path instead of claiming the read-only host mount
  everywhere. Compose bind-mounts it, so a workflow edit is a restart; a
  Dockerfile build bakes it in, so it is a push and a redeploy.
- **Boot-stopping secrets are a deploy-time concern**, so the README says so
  where you set the environment. `enabled: false` does not exempt a workflow
  from its `defineSecrets` — that runs at import, before the loader reads
  `enabled` — and the asymmetry is worth one sentence there rather than a bug
  report.

### PBLSH: the signed agreement, off n8n

`workflows/pblsh/send-signed-agreement.ts` replaces the n8n graph of the same
name — Tally posts a Content Buyout Agreement submission, the creator gets the
signed PDF by email, Huzaifah gets a Telegram summary. Five nodes became four
steps, and the port fixed things on the way across rather than transcribing
them.

**Decided along the way:**

- **Fields are read by label, not by index.** The n8n Telegram node read
  `fields[2]`, `fields[3]`, `fields[7]` … so dragging a question in the Tally
  editor would have sent the KTP number as the date of birth, silently and
  forever. Labels are the only stable handle in the payload, so all of it goes
  through one lookup, and a renamed question now fails the run with the label
  named in the error instead of delivering a wrong summary.
- **Every value interpolated into the Telegram HTML is escaped.** A creator
  named "Tan & Sons" broke the whole message under `parse_mode: HTML`; the n8n
  version was one apostrophe away from finding that out in production.
- **The payload is read inside the first step, not at the top of `run()`.**
  A resumed run has no `ctx.input`, so reading it early makes a resume report
  the form's own questions missing. This is the second workflow to need that
  shape, after `approval-resolve`.
- **The PDF download is deliberately *not* checkpointed.** A few hundred KB of
  base64 as a step result would be truncated on the way into SQLite and leave
  the run page holding a useless copy, so the buffer leaves the step through a
  closure and the result is just its size — which means a checkpoint hit would
  hand a later step an empty buffer. `checkpoint: false` is the only
  combination of those two that is correct; re-downloading on a resume is
  cheap, and it was verified by resuming a run that had failed at the email.
- **Brevo over HTTP rather than `ctx.email`.** The SMTP client would work, but
  its credentials are global to the runner while `BREVO_API_KEY` is declared
  by this file — and the flow needs Brevo's verified sender, reply-to, and
  base64 attachment exactly as the n8n node had them. One `defineSecrets` key
  validated at boot beats five shared SMTP variables.
- **The route keeps `WEBHOOK_SECRET`.** Tally's webhook form has no
  custom-header field, so the secret travels as `?secret=…` in the URL pasted
  into Tally. The rejected alternative was `secret: false` plus an unguessable
  path, which is all the n8n webhook had — not good enough for a payload
  carrying a KTP number and bank details.

**Known and accepted:** a run page for this workflow holds personal data — the
captured payload has the KTP number, address, and bank details, and Tally's
signed `submissionPdfUrl` is a bearer link to the PDF while its token lives.
That is bounded by the dashboard's basic auth and `RUN_RETENTION_DAYS`, with
`CAPTURE_DATA=false` as the runner-wide off switch. The file says so at the top
rather than leaving it to be discovered.

### Folders in `workflows/`

Projects now group: `workflows/pblsh/…` loads exactly like a top-level file
(the loader always globbed `**/*.ts`), `LoadedWorkflow.folder` carries the
subdirectory, and the dashboard prints a folder header above each group — only
once there is more than one, so a flat repo looks unchanged.

**Folders are filing, not namespacing.** Workflow names stay global and flat,
because they are URLs, CLI arguments, and `ctx.run()` targets; deriving
`pblsh/send-signed-agreement` from the path would have changed all three and
made a file move a breaking change. The convention is to prefix the name with
the project instead. Nothing else is scoped by directory either — secrets,
state namespaces, and the concurrency cap are all indifferent to where a file
sits, and the only cost of moving one down a level is the import depth.

### Approval gates, without a Wait node

The last n8n gap anyone was likely to hit: a workflow that stops and waits for a
person. `workflows/approval-request.ts` and `workflows/approval-resolve.ts` are
now a runnable pair — one opens an approval in `ctx.state.shared` and hands out
decision links, the other claims it when someone clicks — and README documents
the pattern along with what it is not.

**Decided along the way:**

- **The runner does not learn to suspend, and the durable-engine question stays
  closed.** Holding a run open across a human-paced wait would break graceful
  shutdown, the concurrency cap, and the `timeoutMs` contract at once, and the
  alternative — adopting Temporal or Inngest — now means *replacing*
  `MAX_CONCURRENT_RUNS`, `ctx.run()`, and checkpoint resume rather than filling
  a hole. Two workflows joined by shared state buy most of the value for the
  price of an example file. What they do not buy is one run you can watch: the
  halves have separate run pages, joined only by an id in the result, and the
  README says so rather than implying otherwise.
- **`webhook(..., { secret: false })` is a new, explicit opt-out.** A route a
  person reaches by clicking a link cannot carry `WEBHOOK_SECRET` — the link
  would paste the runner's shared secret into a Slack channel. The rejected
  alternative was leaning on `secret: ""` already being falsy, which works by
  accident and reads like a mistake. Omitting `secret` still falls back to the
  global one, so a public route can only happen on purpose, and the burden it
  shifts onto the workflow (an unguessable single-use id, refused once spent)
  is documented where the flag is.
- **The claim is checkpointed; the payout is a separate step.** Whether a run
  won the claim has to travel back inside the step's result — as a closure
  variable it reads `false` on a retry, and the retry then refuses to finish
  what it just started. Splitting the payout out means a permanent failure is
  recoverable by resuming the run, without the resume re-deciding anything.
- **`onOverlap: "queue"`, not the default `"skip"`.** Skip drops the second of
  two clicks arriving together — including clicks on two unrelated approvals —
  and answers that person with a skipped run instead of a decision.

Found by running it: **a resumed run has no `ctx.input`.** Resume passes the
checkpoint key and nothing else, so the first version looked up
`approval:undefined` and reported a live approval missing. Anything derived
from the input has to be derived inside a step; AGENTS.md now carries that as
an invariant.


### OAuth2 credentials that refresh themselves

Every user-consent integration was blocked: `process.env` is immutable at
runtime and a refresh token *rotates*, so there was nowhere to put the new one.
`ctx.state` removed that obstacle, and `defineOAuth(name, { tokenUrl })` now
sits beside `defineSecrets` — the provider's details in the file, its
credentials in the environment, the rotating half in encrypted state.

**Decided along the way:**

- **OAuth rows are encrypted; the rest of `ctx.state` is not.** This was the
  open question the item was parked on, and the answer is neither of the
  extremes. Encrypting everything costs the documented "open the database file"
  escape hatch for debugging cursors, and buys nothing for a polling cursor.
  Encrypting nothing was defensible when state held cursors, and stops being
  defensible the moment one file holds live tokens for a dozen services. So:
  AES-256-GCM under `OAUTH_ENCRYPTION_KEY` for `@oauth:` keys, WebCrypto, no
  new dependency. Losing the key costs the stored tokens, not access — the next
  call falls back to the seed in the environment, warns once, and carries on.
- **No consent flow, deliberately.** You run the authorization-code flow by
  hand once and paste the refresh token in. The alternative is a callback
  route, session storage, and parked half-finished consent, all for an action
  performed once per credential in the lifetime of an integration.
- **The in-process refresh lock is not optional.** `ctx.state.update()` is
  synchronous by design and cannot wrap an async token refresh, so two
  concurrent runs would both refresh — and most providers kill the old refresh
  token on use, so the second write stores a credential the provider has
  already invalidated. A `Map<name, Promise<Token>>` is sufficient because we
  are single-process by design. Each lock holder re-reads state before spending
  a token, so a caller that queued behind a refresh uses its result rather than
  the token it rotated away. Verified: 20 concurrent callers, one refresh, one
  distinct token, and exactly one live refresh token at the provider.
- **The redactor has to be told about a token it reads back from disk, not
  just one it fetched.** Registering only inside the token exchange looked
  complete and passed the first run. The second run — a fresh process, token
  decrypted from state, no exchange — wrote it unredacted onto the run page.
  Caught by running it, which is the whole reason that rule exists.
- **The refresh window is clamped to half the token's life.** A flat 60s of
  skew means a provider issuing 30-second tokens gets refreshed on every single
  call, which against a rotating provider spends a credential per API request.
- **The environment stays the source of truth for which chain is legitimate.**
  Each stored chain records a hash of the env refresh token it grew from; when
  that stops matching, the operator has deliberately pasted a new one and the
  stored chain is abandoned rather than preferred. Without it, recovering from
  a revoked token would mean hand-editing SQLite.

Verified against a stand-in provider that rotates and invalidates on every use
(no credentials for a real one): cold start under 20-way concurrency, reuse
across a restart with zero refreshes, refresh after expiry using the rotated
token, a hand-pasted replacement seed, both client-authentication styles, a
forced refresh, a lost master key falling back to the environment, boot
refusing to start on a missing or malformed key, and a grep of the database
file for every token, seed, client secret, and the master key itself — zero
hits.

### Webhooks that register themselves with the provider

A webhook was a URL somebody pasted into Stripe or GitHub once and had to
remember. Nothing reconciled a subscription deleted provider-side, and nothing
told you a workflow's hook had stopped existing. A webhook trigger can now
carry a `register` block with `create` and `remove`, and the runner keeps the
subscription in step with what is on disk.

**Decided along the way:**

- **Reconcile at boot; never unregister on shutdown.** The handoff note
  suggested registering at boot and unregistering at shutdown, and that is
  wrong here: a redeploy is a process restart, so every deploy would delete the
  subscription and race to recreate it, losing events in the window — and
  `SIGKILL` skips the cleanup anyway, so the tidy path could never be trusted.
  Comparing against the stored id at boot gets the same outcome with no hole,
  and an unchanged URL costs zero provider calls.
- **Boot never fails on a provider.** Reconciliation runs after the server is
  listening (so a provider that pings its new subscription finds the route
  answering), is never awaited, and leaves state untouched on failure so the
  next start retries. Verified by taking the provider down mid-migration: the
  error was logged, the dashboard came up, the route served, and the next boot
  completed the migration.
- **A deleted workflow file strands its subscription, and we say so.** The
  `remove` function lived in the file, so there is nothing left to call. A
  directory of registered names in shared state makes the orphan visible, and
  it is warned about on every boot with its id — the honest option, where the
  alternative is a provider quietly posting to a 404 forever. Restoring the
  file with `enabled: false` for one boot cleans it up, and that advice is
  verified, not assumed.
- **The stale subscription is removed before its replacement is created**, so a
  changed `PUBLIC_URL` can't leave the provider posting to both.

Verified across eleven real boots against a stand-in provider (no credentials
for a real one): create, redeploy with no change and no provider call, URL
migration, disable, re-enable, provider down, provider back, file deleted,
`PUBLIC_URL` unset, the documented orphan cleanup, and a clean directory
afterwards — exactly one subscription at the provider at every step.

### `ctx.run()` — one workflow calling another

Composition had two bad options: import the other workflow's `run` function
directly and lose its run record, retries, and checkpoints, or POST your own
webhook and deal with the secret. `ctx.run(name, input)` resolves through the
registry, gives the child its own run page, and returns its result.

**Decided along the way:**

- **Everything that can go wrong throws, and is checked before anything
  starts.** A sub-workflow call is the caller asking for a value; returning
  `undefined` because the child was skipped is the kind of silence that shows
  up as a downstream `TypeError` an hour later. Cycles, depth, unknown names,
  disabled workflows, and a busy `onOverlap: "skip"` child all fail loudly, and
  the skip message names the fix (`onOverlap: "queue"`).
- **A child inherits its parent's concurrency slot.** Taking a second one reads
  as more correct and deadlocks the moment every slot holds a parent waiting on
  a child. The parent is blocked anyway, so the process is not doing more work
  at once. Verified with `MAX_CONCURRENT_RUNS=1`, where a nested call would
  otherwise hang forever.
- **Cycle detection is an ancestry chain, not a depth counter alone.** The
  error names the loop (`a → b → a`) instead of reporting a limit, which is the
  difference between a two-second fix and a bisect. A depth limit of 8 stays as
  the backstop for the case ancestry can't see: two separate chains calling
  into each other under `onOverlap: "queue"`.
- **A self-call is refused rather than allowed to queue.** Under
  `onOverlap: "queue"` it deadlocks outright — the child waits for the parent
  that is waiting for the child.
- **`parent_run` is a third lineage column.** `resumed_from` and
  `replayed_from` both mean "this run derives from that one"; this one means
  "that run called this one". Composition, not derivation.
- **The parent's signal is chained into the child**, so a parent timeout
  doesn't leave orphans running past it. Verified: an 800ms parent cut off a
  child that would have slept 10s, at 803ms.

Verified across 30 generated workflows: result passing, failure propagation and
catching, self-cycle, indirect cycle, the depth limit, unknown and disabled
targets, a busy skip-child, a busy queue-child (parent waited 1.4s for its
turn), nested calls under a cap of 1, timeout propagation, both run pages, and
the same path through `bun run trigger`.

### Replay a run with its original input

Developing a webhook workflow meant re-sending the payload by hand after every
change, because the `runs` table recorded everything about a run *except* what
went into it. Runs now store their trigger input, and any run that has one gets
a *Replay with this input* button plus `POST /api/runs/:id/replay`.

**Decided along the way:**

- **Replay and resume stay separate, including their lineage columns.** Resume
  reuses the parent's checkpoint key and skips completed steps; replay takes a
  fresh key and redoes everything. Reusing `resumed_from` for both — one column,
  distinguishable by whether the checkpoint key matches — would have worked and
  would have left the run page inferring which operation it was rendering. A
  `replayed_from` column costs one `ALTER TABLE` and says it outright.
- **The input obeys capture rules, not checkpoint rules.** Step outputs are
  stored with `force` because resume is functional and needs them. Input could
  have been argued the same way, but `CAPTURE_DATA=false` is somebody switching
  off payload storage on purpose, and quietly storing payloads anyway is not a
  choice to make on their behalf. Those runs are simply not replayable, and the
  endpoint says so.
- **Every refusal names its cause.** No recorded input, an input truncated past
  `CAPTURE_MAX_BYTES`, a workflow that no longer exists — each returns 409 with
  the reason. The tempting alternative, replaying with `{}` or with the
  truncated preview, produces a run that looks like it worked.
- **The stored input is the redacted copy**, like everything else that reaches
  disk. A payload carrying a credential replays with `«redacted»` in its place.
  That is the storage invariant holding, and it is documented rather than
  worked around — the alternative is credentials in a database column that the
  dashboard renders.

Migration is the existing `ALTER TABLE` pattern, so old databases pick up the
columns on boot; runs recorded before today have no input and say so.

Verified on a database created before the change: columns added at boot, a
webhook run's input recorded and replayed to an identical result with fresh
checkpoints, the input-less run and the truncated-input run each refused with
their own message, and a secret planted in the webhook body appearing zero
times across the API, both run pages, the dashboard, stdout, and the SQLite
file — while the input itself is stored and shown, redacted.

### `MAX_CONCURRENT_RUNS` — a ceiling across workflows, not just within one

`onOverlap` bounded a workflow against itself and nothing bounded the process.
Fifty webhooks arriving together meant fifty runs at once in one Bun process,
each holding sockets, memory, and a share of the event loop — the failure mode
being a burst that degrades everything else rather than queueing politely.
n8n's answer was queue mode with worker pools; ours is a counting semaphore
around `execute()`, default 10, `0` for the old unbounded behaviour.

**Decided along the way:**

- **Queue, never reject.** A dropped webhook is worse than a slow one, and most
  providers won't redeliver a 200. Runs past the cap wait their turn.
- **A queued run counts as active.** `onOverlap: "skip"` is checked against a
  set the workflow joins *before* it waits for a slot. Marking it after — the
  obvious placement — would let a burst of the same webhook slip past `skip`
  entirely while the first one sat in the queue. Verified: with one slot and
  two concurrent hits of the same workflow, the second is still skipped.
- **Shutdown skips the queue instead of draining it.** A run that hasn't
  started when `SIGTERM` arrives gets a `skipped` run record with the reason,
  so the work is visibly dropped rather than invisibly dropped. The shutdown
  loop stays alive until each one has recorded itself, which takes as long as
  the in-flight runs and no longer.
- **The slot is handed to the next waiter, not released into contention.**
  FIFO, and no wake-everyone stampede on each completion.
- **`/healthz` reports `running` and `queued`.** A cap you can't see turns a
  queue that never drains into a runner that merely looks quiet.

Verified with 50 workflows and 50 concurrent webhook POSTs: max observed
concurrency exactly 4 under a cap of 4, all 50 runs recorded and successful,
5.2s wall clock against the 5.0s the cap implies; 50 concurrent under `0`; and
a `SIGTERM` mid-burst leaving 12 successes, 38 skipped-with-reason, and a
prompt exit.

### `ctx.http.paginate()` — the one API quirk we were still hand-rolling

The part of n8n's "400 nodes" that wasn't UI was pre-solved API quirks, and
`src/integrations/http.ts` already covered the biggest slice — retries, 429 and
`Retry-After`, backoff with jitter. Pagination was what was left, rewritten by
hand for every API and got subtly wrong each time.

```ts
for await (const issue of ctx.http.paginate<Issue>(url, { query: { per_page: 100 } })) …
const all = await ctx.http.paginate<Issue>(url).all();
```

Covers the three shapes that account for nearly everything: `Link: rel="next"`
headers, a cursor token in the body, and page/offset counters. Each page is an
ordinary request, so retries, `ctx.signal`, and run-page capture all still apply.

**Decided along the way:**

- **It throws instead of returning a short answer.** Hitting the `maxPages`
  ceiling, revisiting a URL already fetched, or finding a cursor token with no
  parameter name given are all misconfigurations, and the rejected alternative —
  return what we have — produces a partial result indistinguishable from a
  complete one. That is the bug you find weeks later in a report with missing
  rows. Only the honest endings are quiet: empty page, no next link, `maxItems`.
- **Auto-detection stops where the response stops being unambiguous.** A `Link`
  header or a body field holding an actual URL is self-describing. An opaque
  token is not — nothing in `{"next_cursor":"dXNlcjox"}` says the parameter is
  called `cursor` — so guessing a name from the field would work on Slack and
  silently truncate elsewhere. Cursors and counters are configured explicitly.
- **An `items` path that misses on page one throws; on a later page it doesn't.**
  A wrong path otherwise yields zero items and reads as an empty collection.
  Missing on a later page is just how a last page often looks.
- **Iterator first, `.all()` second.** The iterator holds one page in memory,
  which is what makes it safe to point at something large; `.all()` and
  `.pages()` are there because most workflows genuinely want the array.

`workflows/paginate-demo.ts` is a `manual()` example against GitHub's public
API — no credentials, and its run page shows one recorded HTTP call per page.

### `poll()` trigger — schedule + dedupe, no empty runs

Closes the second of the two gaps that `ctx.state` unblocked. A large share of
real automation is "check this source on a schedule and act only on what's new",
and the only way to express it before was a `cron()` that re-ran a run every
interval and filtered by hand — with nowhere to keep the cursor.

```ts
trigger: poll("*/5 * * * *", {
  fetch: (ctx) => ctx.http.get("https://api.example.com/issues"),
  id: (issue) => issue.id,
})
```

`ctx.input` is the array of items never seen before. `poll` and `cron` share the
scheduler loop; they differ only in what firing does.

**Decided along the way:**

- **A quiet tick creates no run record.** The alternative — a run that returns
  `{ new: 0 }` — buries the dashboard under 288 empty runs a day on a
  five-minute poll, which makes run history useless for spotting real activity.
  The cost is that "did it poll?" is a log line, not a run; a `fetch` that
  *throws* still gets a failed run so failures are never silent.
- **Marked seen only after the run succeeds.** Marking up front is simpler and
  wrong: a failed run would drop its items permanently. At-least-once means a
  persistently failing workflow re-delivers every tick, which is noisy but
  recoverable, and `ALERT_WEBHOOK_URL` already covers the noise.
- **First poll baselines instead of firing.** Pointing a new workflow at a feed
  of 500 open issues should not send 500 messages. `firstRun: "emit"` opts out.
- **The remember-window widens to fit one page.** A fetch returning more items
  than `remember` would otherwise push its own items out of the set and
  re-deliver them forever — a silent infinite loop. The window never drops below
  one page, and the cap is warned about rather than enforced destructively.
- **`fetch` gets no `ctx.step`.** It runs outside a run, so there is nothing to
  attach steps or captured HTTP calls to. Keeping `fetch` to "return the current
  list" and the work in `run()` is what keeps the work observable.
- **One run per batch, not per item.** Per-item runs would collide with the
  default `onOverlap: "skip"` and need serialising. Looping in `run()` with
  `ctx.step(\`item ${id}\`)` already gives per-item checkpointing, which is the
  documented idiom here.

Rejected: auto-registering webhooks with providers (Stripe/GitHub push
subscriptions). Different problem, much larger surface, and polling covers the
sources that have no push at all.

### `ctx.state` — durable key/value store

Workflows had nowhere to remember anything between runs. The database held only
`runs`, `logs`, `steps`, and `calls`, and checkpoints expire by design, so a
polling cursor, a rotating OAuth refresh token, or a correlation id for a
handoff between two workflows had no home. This is the gap that made "poll an
API and emit only what's new" impossible to express.

Added `ctx.state` with `get` / `set` / `update` / `delete` / `keys`, namespaced
per workflow, plus `ctx.state.shared` for cross-workflow handoffs.

**Decided along the way:**

- **State is stored unredacted.** Everything else written to SQLite goes through
  the secret filter, because it is observational — nobody reads a log line back
  and acts on it. State is operational: a rotating refresh token has to come
  back byte-identical, so redacting on write would destroy the value rather than
  protect it. The invariant is preserved instead by never rendering state
  anywhere — no dashboard view, no API route, no log line. **Do not add a state
  viewer.** Rejected alternative: encrypt at rest with a master key from the
  environment, which is the right answer if state ever needs to be displayed.
- **`set` throws instead of degrading.** `capture()` stores a placeholder for
  values it can't serialise, which is correct for a preview. For data a workflow
  reads back and acts on, a silent placeholder is a bug you find much later, so
  `undefined`, functions, bigints, circular structures, and oversized values all
  throw with the key named.
- **`update()` over get-then-set.** Get-then-set is two awaits with a gap, and
  concurrent runs interleave in that gap. `update()` completes its
  read-modify-write in one synchronous tick. Measured under 100-way concurrency:
  `update()` counted 100, get-then-set counted 1.
- **Marked seen only after success** is the rule adopted for anything built on
  top of this (see the polling trigger), giving at-least-once delivery.

No migration needed — the table is created on boot. Expired keys vanish from
reads immediately and are swept by the nightly prune, which now runs even when
`RUN_RETENTION_DAYS` is 0.

### Fixed: `bun run trigger` never worked

The `--run` branch called `shutdown()` above the `let` declarations it depends
on, so every CLI run died with `ReferenceError: Cannot access 'shuttingDown'
before initialization` and exited non-zero regardless of the workflow's actual
result. Unrelated to the above; found while verifying it through the documented
path.
