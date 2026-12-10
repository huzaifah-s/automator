import { cron, defineWorkflow } from "../../../src/core/define.ts";

/**
 * Space — every real orbital launch on the calendar.
 *
 * Hourly, the next launches worldwide from The Space Devs' Launch Library 2:
 * who, what rocket, which pad, when. One row per launch in `rockets`, kept
 * current, so the Space view can put every pad on the map and count down.
 *
 * Two things it announces, each once: a launch that is go for liftoff within
 * the hour, and a launch whose result comes in (success or failure). The
 * "once" is `ctx.state` — a key per launch that outlives the run.
 *
 * Launch Library allows 15 calls an hour without a key. The schedule uses
 * one; a visitor pressing Run now could use the rest, so a run within four
 * minutes of the last fetch reads nothing and says so.
 */

interface Launch {
  id: string;
  name: string;
  net: string;
  status: { name: string; abbrev: string };
  probability: number | null;
  launch_service_provider: { name: string };
  rocket: { configuration: { full_name?: string; name: string } };
  mission: { name: string; orbit?: { abbrev?: string } | null } | null;
  pad: { name: string; latitude: number | string; longitude: number | string; location: { name: string } };
}

const FRESH_MS = 4 * 60_000;
const DONE = new Set(["Success", "Failure", "Partial Failure"]);

export default defineWorkflow({
  name: "rocket-schedule",
  description: "Hourly: every real orbital launch coming up worldwide, from Launch Library 2 — and a heads-up when one is about to fly.",
  trigger: cron("23 * * * *", { tz: "UTC" }),
  retries: 2,
  retryDelayMs: 20_000,
  timeoutMs: 90_000,

  async run(ctx) {
    const last = await ctx.state.get<number>("fetched-at");
    if (last && Date.now() - last < FRESH_MS) {
      return { skipped: `fetched ${Math.round((Date.now() - last) / 1000)}s ago — Launch Library allows 15 calls an hour` };
    }

    const launches = await ctx.step("fetch the launch calendar", async () => {
      const page = await ctx.http.get<{ results: Launch[] }>("https://ll.thespacedevs.com/2.3.0/launches/upcoming/", {
        query: { limit: 20, mode: "normal" },
        headers: { "user-agent": "automator-demo" },
        timeoutMs: 25_000,
      });
      await ctx.state.set("fetched-at", Date.now());
      return page.results.map((l) => ({
        ll_id: l.id,
        name: l.name,
        provider: l.launch_service_provider.name,
        rocket: l.rocket.configuration.full_name || l.rocket.configuration.name,
        mission: l.mission?.name ?? null,
        orbit: l.mission?.orbit?.abbrev ?? null,
        pad: l.pad.name,
        location: l.pad.location.name,
        lat: Number(l.pad.latitude),
        lon: Number(l.pad.longitude),
        net: Date.parse(l.net),
        status: l.status.abbrev,
        probability: l.probability,
      }));
    });

    const changed = await ctx.step(`update ${launches.length} launches`, async () => {
      const table = ctx.table("rockets");
      const results: { name: string; from: string; to: string }[] = [];
      for (const l of launches) {
        const { row, created } = table.insert({ ...l, checked_at: Date.now() });
        if (created) continue;
        if (row.status !== l.status && DONE.has(l.status)) results.push({ name: l.name, from: String(row.status), to: l.status });
        table.update(String(row.id), { ...l, checked_at: Date.now() });
      }
      return results;
    });

    for (const c of changed) {
      await ctx.run("broadcast", {
        kind: "rocket",
        tone: c.to === "Success" ? "good" : "bad",
        headline: c.to === "Success" ? `🛰️ ${c.name} reached orbit` : `💥 ${c.name}: ${c.to.toLowerCase()}`,
        detail: `Launch Library moved it from ${c.from} to ${c.to}.`,
        source: "rocket-schedule",
      });
    }

    const now = Date.now();
    const soon = launches.filter((l) => l.status === "Go" && l.net > now && l.net - now <= 60 * 60_000);
    for (const l of soon) {
      if (await ctx.state.get(`soon:${l.ll_id}`)) continue;
      await ctx.state.set(`soon:${l.ll_id}`, true, { ttlSeconds: 2 * 86_400 });
      await ctx.run("broadcast", {
        kind: "rocket",
        tone: "warn",
        headline: `🚀 Go for launch within the hour: ${l.name}`,
        detail: `${l.rocket} from ${l.location} — ${Math.round((l.net - now) / 60_000)} minutes to go.`,
        source: "rocket-schedule",
      });
    }

    const next = launches.find((l) => l.net > now);
    return {
      launches: launches.length,
      next: next ? `${next.name} in ${((next.net - now) / 3_600_000).toFixed(1)}h` : null,
      announced: changed.length + soon.length,
    };
  },
});
