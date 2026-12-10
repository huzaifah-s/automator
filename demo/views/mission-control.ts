import { defineView, map, note, rows, series, stats, type MapPoint, type Tone } from "../../src/core/define.ts";

/**
 * Mission control — the demo's front page.
 *
 * Every panel is a read of a table some workflow writes: the ISS ring
 * (iss-tracker), quakes (quake-watch), prices (crypto-pulse), launches
 * (launch-request / launch-decision), stories (hn-radar), and the feed that
 * all of them post to through broadcast. Nothing here calls an API; the page
 * is a window onto what the workflows already did. It refreshes every 20
 * seconds, so leave it open and the station moves.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const ago = (ms: number, now: number) => {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86_400)}d ago`;
};
const usd = (n: number) => `$${n.toLocaleString("en", { maximumFractionDigits: n < 10 ? 2 : 0 })}`;
const sizeOf = (mag: number) => (mag >= 6 ? 4 : mag >= 5 ? 3 : mag >= 4 ? 2 : 1);
const toneOf = (mag: number): Tone => (mag >= 6 ? "bad" : mag >= 5 ? "warn" : "plain");

export default defineView({
  name: "mission-control",
  title: "Mission control",
  description: "The ISS, every earthquake, crypto, a launch pad waiting for your go — all written by workflows, live.",
  refresh: 20,

  async load(ctx) {
    const now = ctx.now;

    /* ---- the station: newest first; the last 90 minutes is about one orbit */
    const track = ctx.table("iss_track").query({
      where: [{ column: "seen_at", op: ">=", value: now - 95 * 60_000 }],
      order: { column: "seen_at", direction: "asc" },
      limit: 60,
    });
    const iss = track.at(-1);

    /* ---- the ground */
    const quakes = ctx.table("quakes").query({
      where: [{ column: "occurred_at", op: ">=", value: now - DAY }],
      order: { column: "magnitude", direction: "desc" },
      limit: 400,
    });
    const strongest = quakes[0];

    /* ---- markets: the newest row per coin, and BTC by hour for the chart */
    const latest = (coin: string) =>
      ctx.table("prices").query({
        where: [{ column: "coin", op: "=", value: coin }],
        order: { column: "seen_at", direction: "desc" },
        limit: 1,
      })[0];
    const btc = latest("BTC");
    const eth = latest("ETH");
    const sol = latest("SOL");
    const byHour = ctx.sql(
      `SELECT CAST(seen_at / ${HOUR} AS INTEGER) AS h, AVG(usd) AS usd
         FROM ${ctx.from("prices")}
        WHERE coin = 'BTC' AND seen_at >= ? AND deleted_at IS NULL
        GROUP BY h ORDER BY h`,
      now - DAY,
    ) as { h: number; usd: number }[];

    /* ---- the pad, the feed, the news, the book */
    const launches = ctx.table("launches").query({ order: { column: "requested_at", direction: "desc" }, limit: 6 });
    const waiting = launches.filter((l) => l.status === "awaiting go").length;
    const feed = ctx.table("feed").query({ order: { column: "at", direction: "desc" }, limit: 12 });
    const stories = ctx.table("hn_stories").query({
      where: [{ column: "seen_at", op: ">=", value: now - 2 * HOUR }],
      order: { column: "per_hour", direction: "desc" },
      limit: 6,
    });
    const signatures = ctx.table("guestbook").count();

    const points: MapPoint[] = quakes.map((q) => ({
      lat: Number(q.lat),
      lon: Number(q.lon),
      label: `M${Number(q.magnitude).toFixed(1)} · ${q.place} · ${ago(Number(q.occurred_at), now)}`,
      size: sizeOf(Number(q.magnitude)),
      tone: toneOf(Number(q.magnitude)),
    }));
    if (iss) {
      points.push({
        lat: Number(iss.lat),
        lon: Number(iss.lon),
        label: `ISS · over ${iss.over} · ${Number(iss.speed_kmh).toLocaleString("en")} km/h · ${ago(Number(iss.seen_at), now)}`,
        size: 2,
        tone: "good",
        pulse: true,
      });
    }

    return [
      stats([
        {
          label: "ISS is over",
          value: iss ? String(iss.over).replace(/^the /, "") : "—",
          sub: iss
            ? `${Number(iss.speed_kmh).toLocaleString("en")} km/h · ${iss.altitude_km} km up · ${iss.daylight}`
            : "waiting for the first fix",
          tone: "good",
        },
        {
          label: "Quakes, 24h",
          value: String(quakes.length),
          sub: strongest ? `strongest M${Number(strongest.magnitude).toFixed(1)}, ${strongest.place}` : "none yet",
          tone: strongest && Number(strongest.magnitude) >= 6 ? "bad" : "plain",
        },
        {
          label: "Bitcoin",
          value: btc ? usd(Number(btc.usd)) : "—",
          sub: btc ? `${Number(btc.change_24h) >= 0 ? "+" : ""}${btc.change_24h}% in 24h` : "first price soon",
          tone: btc ? (Number(btc.change_24h) >= 0 ? "good" : "bad") : "plain",
        },
        {
          label: "On the pad",
          value: String(waiting),
          sub: waiting ? "waiting for your go ↓" : "next rocket within 2h — or Run now on launch-request",
          tone: waiting ? "warn" : "plain",
        },
        { label: "Guestbook", value: String(signatures), sub: "signatures — add yours on the Guestbook view" },
      ]),

      map({
        title: "Right now",
        note:
          "Green: the ISS and its last orbit, every two minutes from wheretheiss.at. " +
          "Dots: every M2.5+ earthquake of the last 24 hours from the USGS — amber M5+, red M6+. Hover for details.",
        points,
        paths: [track.map((t) => ({ lat: Number(t.lat), lon: Number(t.lon) }))],
        empty: "The first ISS fix and earthquake poll land within three minutes of a fresh start.",
      }),

      rows({
        title: "Launch pad",
        note:
          "Each rocket is a run of launch-request that finished and left a decision waiting. Go or Scrub calls a " +
          "webhook that starts launch-decision — you will land on its run page and watch the count. Ignition " +
          "sometimes fails: watch the retry, or Resume a run that failed.",
        columns: [
          { key: "mission", label: "Mission" },
          { key: "payload", label: "Payload" },
          { key: "advice", label: "Range" },
          { key: "status", label: "Status" },
          { key: "go", label: "", href: "go_url", button: true },
          { key: "scrub", label: "", href: "scrub_url", button: true },
          { key: "run", label: "", href: "run_url" },
        ],
        data: launches.map((l) => ({
          mission: String(l.mission),
          payload: String(l.payload),
          advice: String(l.advice),
          status: l.outcome ? `${l.status} — ${l.outcome}` : String(l.status),
          go: l.go_url ? "🚀 Go" : "",
          go_url: (l.go_url as string | null) ?? null,
          scrub: l.scrub_url ? "Scrub" : "",
          scrub_url: (l.scrub_url as string | null) ?? null,
          run: l.run_url ? "run →" : "",
          run_url: (l.run_url as string | null) ?? null,
        })),
        empty: "No rockets yet. Press Run now on launch-request to roll one out.",
      }),

      rows({
        title: "Live feed",
        note: "Each line is a run of broadcast, called by another workflow — which also posts it to Discord (see the Outbox).",
        columns: [
          { key: "when", label: "When", mono: true },
          { key: "headline", label: "", href: "link" },
          { key: "detail", label: "" },
        ],
        data: feed.map((f) => ({
          when: ago(Number(f.at), now),
          headline: String(f.headline),
          link: (f.link as string | null) ?? null,
          detail: (f.detail as string | null) ?? "",
        })),
        empty: "Quiet so far.",
      }),

      series({
        title: "Bitcoin, last 24 hours",
        note: `Hourly average of crypto-pulse's ten-minute samples. ETH ${eth ? usd(Number(eth.usd)) : "—"} · SOL ${sol ? usd(Number(sol.usd)) : "—"}.`,
        legend: ["BTC"],
        unit: "$",
        points: byHour.map((r) => ({
          label: new Date(r.h * HOUR).toISOString().slice(11, 16),
          values: [Math.round(r.usd)],
          displays: [usd(r.usd)],
        })),
        empty: "The first prices arrive within ten minutes.",
      }),

      rows({
        title: "Climbing on Hacker News",
        note: "hn-radar, hourly: the front page ranked by points per hour since posting.",
        columns: [
          { key: "title", label: "Story", href: "url" },
          { key: "tag", label: "Tag" },
          { key: "points", label: "Points", align: "right", mono: true },
          { key: "per_hour", label: "Per hour", align: "right", mono: true },
        ],
        data: stories.map((s) => ({
          title: String(s.title),
          url: String(s.url),
          tag: String(s.tag),
          points: Number(s.points),
          per_hour: Number(s.per_hour).toFixed(1),
        })),
        empty: "hn-radar runs at seven past every hour — or press Run now on it.",
      }),

      rows({
        title: "More to explore",
        columns: [
          { key: "page", label: "", href: "url" },
          { key: "what", label: "" },
        ],
        data: [
          ["Space", "/views/space", "Every real rocket launch coming up, space weather, and a deep-space uplink that fails on purpose."],
          ["Planet", "/views/planet", "Weather and air in 35 cities — one workflow fanning out to five child runs."],
          ["Internet", "/views/internet", "GitHub's fastest-rising new repos, Hacker News, today in history."],
          ["Outbox", "/views/outbox", "What the workflows sent to Slack, Telegram and Discord (a sandbox answers for them)."],
          ["Under the hood", "/views/under-the-hood", "The runner's own numbers: runs, retries, slowest steps, busiest APIs."],
          ["Guestbook", "/views/guestbook", "Sign it — a form that calls a webhook that runs a workflow."],
          ["Connect your Claude", "/mcp-tokens", "Public MCP tokens: ask Claude what failed today, or have it launch the rocket."],
        ].map(([page, url, what]) => ({ page: `${page} →`, url, what })),
      }),

      note({
        title: "How this page is made",
        body:
          "This is a view: one TypeScript file (demo/views/mission-control.ts) that reads the tables the workflows " +
          "write and returns panels — stats, a map, tables, a chart. No API is called from here and nothing on " +
          "it is hand-entered. Every number has a run behind it: open the Executions tab to see them.",
      }),
    ];
  },
});
