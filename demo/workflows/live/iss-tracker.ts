import { cron, defineWorkflow } from "../../../src/core/define.ts";
import { ringWrite, slotOf } from "./_ring.ts";

/**
 * Space — where is the ISS right now?
 *
 * Every two minutes: ask wheretheiss.at for the station's position, ask again
 * what is underneath it, and write both into the `iss_track` ring that the
 * Mission control map draws as a trail. When it crosses into a new country
 * it says so on the live feed, at most once every 20 minutes.
 *
 * Worth opening a run of this: the run page shows both HTTP calls with their
 * real responses, and the "what is below" step shows a fallback — that
 * endpoint is slow, and when it does not answer in time the step works out
 * the ocean from the coordinates instead of failing the run.
 */

interface Position {
  latitude: number;
  longitude: number;
  altitude: number;
  velocity: number;
  visibility: "daylight" | "eclipsed";
}

const regions = new Intl.DisplayNames(["en"], { type: "region" });

/** Good enough to name an ocean from a coordinate; nobody grades a demo on Drake Passage. */
function oceanAt(lat: number, lon: number): string {
  if (lat <= -55) return "the Southern Ocean";
  if (lat >= 66) return "the Arctic Ocean";
  if (lon > -70 && lon < 20) return "the Atlantic Ocean";
  if (lon >= 20 && lon < 120 && lat < 25) return "the Indian Ocean";
  if (lon >= 120 || lon <= -70) return "the Pacific Ocean";
  return "open water";
}

export default defineWorkflow({
  name: "iss-tracker",
  description: "Every 2 minutes: where the ISS is, what it is flying over, and a 12-hour trail for the map.",
  trigger: cron("*/2 * * * *", { tz: "UTC" }),
  retries: 1,
  timeoutMs: 30_000,

  async run(ctx) {
    const pos = await ctx.step("where is the ISS", () =>
      ctx.http.get<Position>("https://api.wheretheiss.at/v1/satellites/25544", { timeoutMs: 10_000 }),
    );

    const lat = Number(pos.latitude.toFixed(3));
    const lon = Number(pos.longitude.toFixed(3));

    const below = await ctx.step(
      "what is below it",
      async () => {
        try {
          const spot = await ctx.http.get<{ country_code: string; timezone_id: string }>(
            `https://api.wheretheiss.at/v1/coordinates/${lat},${lon}`,
            { timeoutMs: 6_000, retries: 0 },
          );
          if (spot.country_code && spot.country_code !== "??") {
            return { over: regions.of(spot.country_code) ?? spot.country_code, country: true, how: "looked up" };
          }
          return { over: oceanAt(lat, lon), country: false, how: "looked up" };
        } catch (err) {
          ctx.log.warn(`Coordinates lookup did not answer in time — naming the ocean from the map instead`);
          return { over: oceanAt(lat, lon), country: false, how: "worked out (lookup timed out)" };
        }
      },
      { input: { lat, lon } },
    );

    const now = Date.now();
    await ctx.step("add to the 12-hour trail", async () => {
      ringWrite(ctx.table("iss_track"), `slot-${slotOf(now, 120_000, 360)}`, {
        lat,
        lon,
        altitude_km: Math.round(pos.altitude),
        speed_kmh: Math.round(pos.velocity),
        over: below.over,
        daylight: pos.visibility,
        seen_at: now,
      });
      return { slot: slotOf(now, 120_000, 360) };
    });

    // A new country is news; a new ocean is most of the orbit. Throttled with a
    // TTL'd state key so a coastline-hugging pass is one line on the feed, not five.
    const last = await ctx.state.get<string>("last-country");
    if (below.country && below.over !== last && !(await ctx.state.get("announced-recently"))) {
      await ctx.state.set("last-country", below.over);
      await ctx.state.set("announced-recently", true, { ttlSeconds: 20 * 60 });
      await ctx.run("broadcast", {
        kind: "space",
        headline: `🛰️ The ISS is over ${below.over}`,
        detail: `${Math.round(pos.velocity).toLocaleString("en")} km/h, ${Math.round(pos.altitude)} km up, in ${pos.visibility}.`,
        source: "iss-tracker",
      });
    }

    return {
      over: below.over,
      lat,
      lon,
      speedKmh: Math.round(pos.velocity),
      altitudeKm: Math.round(pos.altitude),
      daylight: pos.visibility,
    };
  },
});
