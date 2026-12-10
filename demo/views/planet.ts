import { bars, defineView, map, note, rows, stats, type MapPoint, type Tone } from "../../src/core/define.ts";

/**
 * Planet — the weather in 35 cities, and the air they breathe.
 *
 * Reads `weather`, which world-weather refreshes every half hour by starting
 * one region-weather run per region, and `quakes` for the count.
 */

const tempTone = (t: number): Tone => (t >= 35 ? "bad" : t >= 25 ? "warn" : t <= 0 ? "good" : "plain");
const aqiTone = (a: number): Tone => (a >= 150 ? "bad" : a >= 100 ? "warn" : a <= 50 ? "good" : "plain");
const aqiWord = (a: number) =>
  a <= 50 ? "good" : a <= 100 ? "moderate" : a <= 150 ? "unhealthy for some" : a <= 200 ? "unhealthy" : a <= 300 ? "very unhealthy" : "hazardous";
// The US AQI scale ends at 500; a desert dust storm can model far past it.
const aqiText = (a: number) => (a > 500 ? "500+" : String(a));

export default defineView({
  name: "planet",
  title: "Planet",
  description: "Weather and air quality in 35 cities, refreshed every half hour by one workflow fanning out to five.",
  refresh: 60,

  async load(ctx) {
    const now = ctx.now;
    const cities = ctx.table("weather").query({ order: { column: "temp_c", direction: "desc" }, limit: 100 });
    const hot = cities[0];
    const cold = cities.at(-1);
    const air = cities.filter((c) => c.aqi !== null).sort((a, b) => Number(b.aqi) - Number(a.aqi));
    const windy = [...cities].sort((a, b) => Number(b.wind_kmh) - Number(a.wind_kmh))[0];
    const raining = cities.filter((c) => /rain|drizzle|shower|thunder/.test(String(c.sky)));
    const night = cities.filter((c) => !c.is_day).length;
    const updated = cities.reduce((m, c) => Math.max(m, Number(c.seen_at)), 0);

    const points: MapPoint[] = cities.map((c) => ({
      lat: Number(c.lat),
      lon: Number(c.lon),
      label: `${c.city} · ${c.temp_c}°C · ${c.sky}${c.aqi !== null ? ` · AQI ${c.aqi}` : ""}${c.is_day ? "" : " · night"}`,
      tone: tempTone(Number(c.temp_c)),
      size: Number(c.temp_c) >= 30 || Number(c.temp_c) <= -10 ? 3 : 2,
      pulse: c === hot,
    }));

    return [
      stats([
        { label: "Hottest", value: hot ? `${hot.temp_c}°C` : "—", sub: hot ? `${hot.city}, ${hot.sky}` : "first readings within 30 min", tone: "bad" },
        { label: "Coldest", value: cold ? `${cold.temp_c}°C` : "—", sub: cold ? `${cold.city}, ${cold.sky}` : "", tone: "good" },
        {
          label: "Worst air",
          value: air[0] ? aqiText(Number(air[0].aqi)) : "—",
          sub: air[0] ? `${air[0].city} · ${aqiWord(Number(air[0].aqi))}` : "US AQI",
          tone: air[0] ? aqiTone(Number(air[0].aqi)) : "plain",
        },
        { label: "Raining", value: String(raining.length), sub: raining.slice(0, 3).map((c) => c.city).join(", ") || "nowhere watched" },
        { label: "In the dark", value: `${night}/${cities.length}`, sub: windy ? `windiest: ${windy.city} ${windy.wind_kmh} km/h` : "" },
      ]),

      map({
        title: "Right now",
        note: `Every watched city, coloured by temperature — red 35°C+, amber 25°C+, green at or below freezing. Updated ${updated ? `${Math.round((now - updated) / 60_000)} min ago` : "soon"} by world-weather.`,
        points,
        empty: "world-weather runs every half hour — or press Run now on it.",
      }),

      bars({
        title: "Air quality",
        note: "US AQI from Open-Meteo's air-quality model. Over 100 is unhealthy for sensitive groups; over 150, for everyone.",
        rows: air.slice(0, 12).map((c) => ({
          label: String(c.city),
          value: Math.min(500, Number(c.aqi)),
          display: `${aqiText(Number(c.aqi))} · ${aqiWord(Number(c.aqi))}`,
          tone: aqiTone(Number(c.aqi)),
        })),
        empty: "No air-quality readings yet.",
      }),

      rows({
        title: "Every city",
        columns: [
          { key: "city", label: "City" },
          { key: "region", label: "Region" },
          { key: "temp", label: "°C", align: "right", mono: true },
          { key: "sky", label: "Sky" },
          { key: "wind", label: "Wind", align: "right", mono: true },
          { key: "aqi", label: "AQI", align: "right", mono: true },
        ],
        data: cities.map((c) => ({
          city: `${c.is_day ? "☀️" : "🌙"} ${c.city}`,
          region: String(c.region),
          temp: Number(c.temp_c).toFixed(1),
          sky: String(c.sky),
          wind: `${c.wind_kmh} km/h`,
          aqi: c.aqi === null ? "" : aqiText(Number(c.aqi)),
        })),
        empty: "No cities yet.",
      }),

      note({
        title: "How it is fetched",
        body:
          "world-weather starts region-weather five times, one per region, with ctx.run — open a world-weather run to see its five child runs, " +
          "each with its own two API calls. A region whose call fails retries on its own; the others are not asked twice.",
      }),
    ];
  },
});
