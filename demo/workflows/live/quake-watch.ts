import { defineWorkflow, poll } from "../../../src/core/define.ts";

/**
 * Planet — earthquakes, as they are reported.
 *
 * A `poll`, not a cron: every three minutes it reads the USGS feed of the
 * last day's M2.5+ quakes, and a run only starts when there is a quake it has
 * never seen. A quiet three minutes leaves no run behind at all — the
 * workflow page's "last polled" stat is what shows it is still looking.
 *
 * Each new quake goes into `quakes` for the map. Anything at QUAKE_ALERT_MAGNITUDE (a variable, 5.5) or stronger is
 * news: it calls the `broadcast` workflow, which gets its own run page linked
 * from this one.
 */

interface Quake {
  id: string;
  properties: { mag: number | null; place: string | null; time: number; url: string; tsunami: number };
  geometry: { coordinates: [number, number, number] };
}

/** A variable on the Variables tab, so changing it is a save, not a deploy. */
const newsworthy = () => Number(process.env.QUAKE_ALERT_MAGNITUDE ?? 5.5);

export default defineWorkflow<Quake[]>({
  name: "quake-watch",
  description: "Polls the USGS feed every 3 minutes; a run starts only when a new M2.5+ earthquake appears.",
  trigger: poll("*/3 * * * *", {
    fetch: async (ctx) => {
      const feed = await ctx.http.get<{ features: Quake[] }>(
        "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson",
        { timeoutMs: 20_000 },
      );
      return feed.features.filter((q) => q.properties.mag !== null);
    },
    id: (q) => q.id,
    // The first poll records the whole day instead of baselining it, so a fresh
    // demo has a map full of dots from its first minute.
    firstRun: "emit",
    tz: "UTC",
  }),
  retries: 2,
  timeoutMs: 60_000,

  async run(ctx) {
    const quakes = ctx.input ?? [];

    const recorded = await ctx.step(
      `record ${quakes.length} new quake${quakes.length === 1 ? "" : "s"}`,
      async () => {
        const table = ctx.table("quakes");
        let added = 0;
        for (const q of quakes) {
          const [lon, lat, depth] = q.geometry.coordinates;
          const { created } = table.insert({
            usgs_id: q.id,
            magnitude: Number((q.properties.mag ?? 0).toFixed(1)),
            place: q.properties.place ?? "Unknown location",
            lat,
            lon,
            depth_km: Number(depth.toFixed(1)),
            tsunami: q.properties.tsunami === 1,
            url: q.properties.url,
            occurred_at: q.properties.time,
          });
          if (created) added++;
        }
        return { added };
      },
      { input: { ids: quakes.map((q) => q.id) } },
    );

    const big = quakes
      .filter((q) => (q.properties.mag ?? 0) >= newsworthy())
      .sort((a, b) => (b.properties.mag ?? 0) - (a.properties.mag ?? 0));

    for (const q of big) {
      const mag = (q.properties.mag ?? 0).toFixed(1);
      await ctx.step(`announce M${mag}`, () =>
        ctx.run("broadcast", {
          kind: "quake",
          tone: Number(mag) >= 6.5 ? "bad" : "warn",
          headline: `🌋 M${mag} earthquake — ${q.properties.place ?? "unknown location"}`,
          detail: `${q.geometry.coordinates[2].toFixed(0)} km deep${q.properties.tsunami ? " · tsunami flag raised" : ""}.`,
          link: q.properties.url,
          source: "quake-watch",
        }),
      );
    }

    const strongest = [...quakes].sort((a, b) => (b.properties.mag ?? 0) - (a.properties.mag ?? 0))[0];
    return {
      new: quakes.length,
      recorded: recorded.added,
      announced: big.length,
      strongest: strongest ? `M${strongest.properties.mag?.toFixed(1)} ${strongest.properties.place}` : null,
    };
  },
});
