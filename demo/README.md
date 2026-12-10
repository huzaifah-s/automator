# The public demo

A second deployment of automator that anyone can open and poke at, the way
Close has its demo. Same image, same code; its own workflows, tables and views
from this folder, its own database, and no credentials worth having.

Start at **Views → Mission control**.

## What runs

| Workflow | Trigger | What it shows off |
|---|---|---|
| `iss-tracker` | cron, every 2 min | Two HTTP calls on the run page; a slow lookup with a fallback instead of a failure; a ring table that never grows |
| `quake-watch` | poll, every 3 min | A run only when the USGS feed has a new quake; "last polled" on the workflow page; calls `broadcast` for M5.5+ |
| `crypto-pulse` | cron, every 10 min | `ctx.state.update` keeping an hour of prices between runs, to spot a 1.5% swing |
| `hn-radar` | cron, hourly | 20 requests in parallel; an optional AI step that says "skipped" without a key |
| `broadcast` | called by the others | `ctx.run` — parent and child runs linked both ways; where a real runner would message Telegram |
| `guestbook` | GET webhook, from a form | Schema rejections and filter ignores, explained on the workflow page |
| `launch-request` | cron, every 2h (or Run now) | The approval-gate pattern: a decision parked in `state.shared` with a TTL, real Cape Canaveral weather |
| `launch-decision` | GET webhook, the Go / Scrub links | A claim that cannot be won twice; ignition fails sometimes, so retries reuse checkpoints and Resume has something to do |
| `tidy-up` | cron, daily | Soft-deletes old rows, expires undecided launches |

Every API is public and keyless: wheretheiss.at, USGS, CoinGecko, the Hacker
News Firebase API and Open-Meteo. `ANTHROPIC_API_KEY` is optional — with it,
hn-radar and the guestbook write their lines with Claude Haiku.

## What a visitor can do

`DEMO=1` (src/server/demo.ts) makes the dashboard public and read-only except
for **Run now**, **Resume**, **Replay** and webhooks, each rate-limited per
address. Credentials, variables, pausing, table edits, share links and MCP
answer 403 (or 404 for MCP). A browser that follows a webhook — the guestbook
form, a Go link — is sent to the run it started instead of being shown JSON.

## Running it locally

```bash
DEMO=1 SCHEDULE=on WORKFLOWS_DIR=./demo/workflows TABLES_DIR=./demo/tables \
  VIEWS_DIR=./demo/views DATABASE_PATH=/tmp/demo.db DEMO_START=/views/mission-control \
  PORT=3999 bun --env-file=/dev/null src/index.ts
```

`--env-file=/dev/null` keeps Bun from loading the real `.env` — the demo should
never see the runner's secrets, even on a laptop. `SCHEDULE=on` because a
non-production process does not fire crons by itself.

## Deploying

`docker-compose.demo.yml`, as its own Coolify application with its own domain.
It has no `env_file` on purpose. Set `PUBLIC_URL`, and optionally
`DEMO_CTA_URL` / `DEMO_CTA_LABEL` (the banner's button) and
`ANTHROPIC_API_KEY`. Changes to this folder need a redeploy: the workflow sync
(`scripts/pull-workflows.sh`) only feeds the real runner's `workflows/`.

## Rules for this folder

- Nothing here may need a secret to work. An optional key must degrade to a
  branch that says it was skipped, never a failure.
- Nothing grows without bound: a time series is a ring (`_ring.ts`), anything
  else is tidied by `tidy-up`.
- Every webhook keeps its `__fixtures__`, like the real ones — the test reads
  `demo/workflows` too.
