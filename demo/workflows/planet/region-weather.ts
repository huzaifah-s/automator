import { defineWorkflow, manual } from "../../../src/core/define.ts";
import { REGIONS, REGION_NAMES, sky, type Region } from "./_cities.ts";

/**
 * One region's weather and air — started by world-weather, once per region.
 *
 * Two calls to Open-Meteo, each for every city in the region at once (it
 * takes lists of coordinates), then one row per city in `weather`. Pressed
 * with Run now it has no region, so it picks one.
 */

interface Current {
  current: { temperature_2m: number; weather_code: number; wind_speed_10m: number; is_day: number };
}
interface Air {
  current: { us_aqi: number | null; pm2_5: number | null };
}
const many = <T,>(v: T | T[]): T[] => (Array.isArray(v) ? v : [v]);

export default defineWorkflow<{ region?: Region } | undefined>({
  name: "region-weather",
  description: "Called by world-weather: current weather and air quality for one region's cities, from Open-Meteo.",
  trigger: manual(),
  onOverlap: "queue",
  retries: 2,
  retryDelayMs: 5_000,
  timeoutMs: 60_000,

  async run(ctx) {
    const asked = ctx.input?.region;
    const region: Region =
      asked && asked in REGIONS ? asked : REGION_NAMES[Math.floor(Math.random() * REGION_NAMES.length)]!;
    const cities = REGIONS[region];
    const coords = {
      latitude: cities.map((c) => c[1]).join(","),
      longitude: cities.map((c) => c[2]).join(","),
    };

    const weather = await ctx.step(`weather for ${cities.length} cities`, async () =>
      many(
        await ctx.http.get<Current | Current[]>("https://api.open-meteo.com/v1/forecast", {
          query: { ...coords, current: "temperature_2m,weather_code,wind_speed_10m,is_day" },
          timeoutMs: 20_000,
        }),
      ).map((w) => w.current),
    );

    // Air quality is a second service; a region without it still has weather.
    const air = await ctx.step("air quality", async () => {
      try {
        return many(
          await ctx.http.get<Air | Air[]>("https://air-quality-api.open-meteo.com/v1/air-quality", {
            query: { ...coords, current: "us_aqi,pm2_5" },
            timeoutMs: 20_000,
            retries: 1,
          }),
        ).map((a) => a.current);
      } catch (err) {
        ctx.log.warn(`no air quality this time: ${err instanceof Error ? err.message : String(err)}`);
        return [] as Air["current"][];
      }
    });

    await ctx.step("write the cities", async () => {
      const table = ctx.table("weather");
      cities.forEach(([city, lat, lon], i) => {
        const w = weather[i];
        if (!w) return;
        const a = air[i];
        const row = {
          city,
          region,
          lat,
          lon,
          temp_c: Number(w.temperature_2m.toFixed(1)),
          wind_kmh: Math.round(w.wind_speed_10m),
          sky: sky(w.weather_code),
          is_day: w.is_day === 1,
          aqi: a?.us_aqi ?? null,
          pm25: a?.pm2_5 ?? null,
          seen_at: Date.now(),
        };
        const { row: existing, created } = table.insert(row);
        if (!created) table.update(String(existing.id), row);
      });
      return { cities: cities.length };
    });

    const temps = weather.map((w, i) => ({ city: cities[i]![0], t: w.temperature_2m })).sort((a, b) => b.t - a.t);
    return {
      region,
      cities: cities.length,
      warmest: temps[0] ? `${temps[0].city} ${temps[0].t}°C` : null,
      coolest: temps.at(-1) ? `${temps.at(-1)!.city} ${temps.at(-1)!.t}°C` : null,
    };
  },
});
