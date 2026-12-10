# The public demo

A second deployment of automator that anyone can open and poke at, the way
Close has its demo. Same image, same code; its own workflows, tables and views
from this folder, its own database, and no credentials worth having.

Start at **Views → Mission control**; its "More to explore" table links every
other page.

## What runs

| Workflow | Trigger | What it shows off |
|---|---|---|
| `iss-tracker` | cron, every 2 min | Two HTTP calls on the run page; a slow lookup with a fallback instead of a failure; a ring table that never grows |
| `quake-watch` | poll, every 3 min | A run only when the USGS feed has a new quake; "last polled" on the workflow page; calls `broadcast` at `QUAKE_ALERT_MAGNITUDE` |
| `crypto-pulse` | cron, every 10 min | `ctx.state.update` keeping an hour of prices between runs, to spot a `CRYPTO_SWING_PERCENT` swing |
| `hn-radar` | cron, hourly | 20 requests in parallel; an optional AI step that says "skipped" without a key |
| `broadcast` | called by the others | `ctx.run` — parent and child runs linked both ways; posts every line to Discord through a credential |
| `guestbook` | GET webhook, from a form | Schema rejections and filter ignores, explained on the workflow page |
| `launch-request` | cron, every 2h (or Run now) | The approval-gate pattern: a decision parked in `state.shared` with a TTL, real weather at the launch site |
| `launch-decision` | GET webhook, the Go / Scrub links | A claim that cannot be won twice; ignition fails sometimes, so retries reuse checkpoints and Resume has something to do |
| `rocket-schedule` | cron, hourly | Every real launch coming up (Launch Library 2), upserted on a dedupe key; status changes announced |
| `aurora-watch` | cron, every 15 min | NOAA's Kp index in a ring; a Slack alert at `AURORA_ALERT_KP`, at most once in three hours |
| `world-weather` | cron, every 30 min | Fan-out: one step per region, each a `ctx.run` of `region-weather`, then the extremes |
| `region-weather` | called by world-weather | One multi-city forecast call and an air-quality call that may fail without failing the run |
| `github-rising` | cron, every 2h | GitHub search; stars counted from first sight; a new #1 announced |
| `on-this-day` | cron, daily | Wikipedia's featured article and today's events, deduped per day |
| `deep-space-uplink` | cron, every 10 min | Six named steps; the downlink drops at `UPLINK_PACKET_LOSS`, so the Executions tab always has retries and failures to open |
| `daily-briefing` | cron, daily (or Run now) | Calls the agent's own tools, writes a briefing (Claude if there is a key, a template if not), sends it to Slack and Telegram |
| `tidy-up` | cron, daily | Soft-deletes old rows, expires undecided launches |

And one agent, `mission-control` (`workflows/mission/agent.ts`): five read
tools over the live tables, and two that change things — sign the guestbook,
go or scrub a launch — through the same workflows a visitor's click runs.

Every API is public and keyless: wheretheiss.at, USGS, CoinGecko, the Hacker
News Firebase API, Open-Meteo, Launch Library 2, NOAA SWPC, GitHub search and
the Wikimedia feed. `ANTHROPIC_API_KEY` is optional — with it, hn-radar, the
guestbook and the daily briefing write with Claude Haiku.

## The views

| View | Reads |
|---|---|
| Mission control | The ISS, quakes, prices, the launch pad, the live feed |
| Space | Launches on a map and a calendar, the Kp series, uplink passes |
| Planet | 35 cities' weather and air, toned on a map |
| Internet | Rising repos, languages, Hacker News, on this day |
| Outbox | What was "sent" to Slack, Telegram and Discord, and the latest briefing |
| Under the hood | `ctx.runs` only: runs per day, retries, step and API hotspots, latest failures |
| Guestbook | A `form` panel that calls the guestbook webhook |

## Configuration: the seed

`demo/seed.ts` (`DEMO_SEED`) is applied on every boot, after wiping the
store's credentials and secrets: seven variables, three credentials with
made-up values, and two published MCP tokens. Nothing a visitor or a crash
leaves behind survives a restart. The variables are real — the workflows read
them through `process.env`.

**Slack, Telegram and Discord never receive anything.** With `DEMO=1`,
`src/integrations/sandbox.ts` answers those hosts from the HTTP client (and
the credential Test button) with the reply shape the real API gives, so the
workflow code and the run page are what they would be on a real runner. Each
workflow that sends also writes a copy to `outbox` (`workflows/mission/_outbox.ts`),
which is what the Outbox view shows.

## What a visitor can do

`DEMO=1` (src/server/demo.ts) makes the dashboard public and read-only except
for **Run now**, **Resume**, **Replay** and webhooks, each rate-limited per
address. Credentials, variables, pausing, table edits and share links answer
403. A browser that follows a webhook — the guestbook form, a Go link — is
sent to the run it started instead of being shown JSON.

**MCP answers only the two published tokens**, shown with copy-paste commands
on the MCP tab, at 60 calls a minute per address; any other `/mcp/…` is 404.
One reads the runner (ops and tables, read-only — `config` lists names, never
values); the other is the `mission-control` agent, so a visitor's Claude can
launch the pretend rocket.

## Running it locally

```bash
DEMO=1 SCHEDULE=on WORKFLOWS_DIR=./demo/workflows TABLES_DIR=./demo/tables \
  VIEWS_DIR=./demo/views DEMO_SEED=./demo/seed.ts DATABASE_PATH=/tmp/demo.db \
  DEMO_START=/views/mission-control PUBLIC_URL=http://localhost:3999 \
  PORT=3999 bun --env-file=/dev/null src/index.ts
```

`--env-file=/dev/null` keeps Bun from loading the real `.env` — the demo should
never see the runner's secrets, even on a laptop. `SCHEDULE=on` because a
non-production process does not fire crons by itself. Without
`SECRETS_ENCRYPTION_KEY` the seed makes a random one per boot, which is fine:
it rewrites every secret anyway.

## Deploying

`docker-compose.demo.yml`, as its own Coolify application with its own domain.
It has no `env_file` on purpose. Set `PUBLIC_URL` (the MCP tab's commands use
it), and optionally `DEMO_CTA_URL` / `DEMO_CTA_LABEL` (the banner's button) and
`ANTHROPIC_API_KEY`. Changes to this folder need a redeploy: the workflow sync
(`scripts/pull-workflows.sh`) only feeds the real runner's `workflows/`.

## Rules for this folder

- Nothing here may need a secret to work. An optional key must degrade to a
  branch that says it was skipped, never a failure.
- Credential values in `seed.ts` are visibly fake, and anything that sends goes
  through `ctx.slack`, `ctx.telegram`, `ctx.discord` or `ctx.http` — never a bare
  `fetch`, which the sandbox would not see.
- Nothing grows without bound: a time series is a ring (`_ring.ts`), a
  one-row-per-thing table is an upsert, anything else is tidied by `tidy-up`.
- A column may not be named `created_at`, `updated_at` or `written_by` — every
  table has those already.
- Every webhook keeps its `__fixtures__`, like the real ones — the test reads
  `demo/workflows` too.
