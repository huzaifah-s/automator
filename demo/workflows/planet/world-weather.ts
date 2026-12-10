import { cron, defineWorkflow } from "../../../src/core/define.ts";
import { REGION_NAMES } from "./_cities.ts";

/**
 * Planet — the weather everywhere, by delegation.
 *
 * Every half hour this starts `region-weather` once per region with
 * `ctx.run`. Each of those is a run of its own — open one from this run's
 * page — that fetches its cities' weather and air quality and writes them to
 * `weather`. This run then reads the table back and announces the extremes.
 *
 * Why split it: one region's API call failing retries that region, not all
 * 35 cities, and each region's run page shows its own calls and timings. A
 * child's result comes back as the step's result, checkpointed like any
 * other — a retry of this run does not ask a region twice.
 */

export default defineWorkflow({
  name: "world-weather",
  description: "Every 30 minutes: starts region-weather for each of five regions, then finds the hottest, coldest and smoggiest city.",
  trigger: cron("*/30 * * * *", { tz: "UTC" }),
  retries: 1,
  timeoutMs: 180_000,

  async run(ctx) {
    for (const region of REGION_NAMES) {
      await ctx.step(`ask region-weather: ${region}`, () => ctx.run("region-weather", { region }));
    }

    const extremes = await ctx.step("find the extremes", async () => {
      const rows = ctx.table("weather").query({ limit: 100 });
      const by = (key: string, dir: 1 | -1) =>
        [...rows].filter((r) => r[key] !== null).sort((a, b) => dir * (Number(b[key]) - Number(a[key])))[0];
      const hot = by("temp_c", 1);
      const cold = by("temp_c", -1);
      const smog = by("aqi", 1);
      return {
        hottest: hot ? `${hot.city} ${hot.temp_c}°C` : null,
        coldest: cold ? `${cold.city} ${cold.temp_c}°C` : null,
        worstAir: smog ? `${smog.city} AQI ${smog.aqi}` : null,
        alerts: rows
          .filter((r) => Number(r.temp_c) >= 40 || Number(r.temp_c) <= -25 || Number(r.aqi ?? 0) >= 200)
          .map((r) => ({ city: String(r.city), temp: Number(r.temp_c), aqi: Number(r.aqi ?? 0) })),
      };
    });

    const day = new Date().toISOString().slice(0, 10);
    for (const a of extremes.alerts) {
      if (await ctx.state.get(`alert:${a.city}:${day}`)) continue;
      await ctx.state.set(`alert:${a.city}:${day}`, true, { ttlSeconds: 2 * 86_400 });
      const what = a.aqi >= 200 ? `air quality index ${a.aqi} (very unhealthy)` : `${a.temp}°C`;
      await ctx.run("broadcast", { kind: "weather", tone: "warn", headline: `🌡️ ${a.city}: ${what}`, source: "world-weather" });
    }

    return { regions: REGION_NAMES.length, ...extremes, alerts: extremes.alerts.length };
  },
});
