import { bool, datetime, defineTable, int, real, text } from "../../../src/core/define.ts";

/** The weather right now in 35 cities — one row per city, updated every half hour. */
export default defineTable({
  name: "weather",
  description: "Current conditions and air quality per city, from Open-Meteo; one row each, overwritten every 30 minutes.",
  columns: {
    city: text({ label: "City" }),
    region: text({ label: "Region" }),
    lat: real({ label: "Latitude" }),
    lon: real({ label: "Longitude" }),
    temp_c: real({ label: "°C" }),
    wind_kmh: real({ label: "Wind km/h" }),
    sky: text({ label: "Sky" }),
    is_day: bool({ default: true, label: "Daylight" }),
    aqi: int({ nullable: true, label: "US AQI" }),
    pm25: real({ nullable: true, label: "PM2.5" }),
    seen_at: datetime({ label: "When" }),
  },
  dedupe: "city",
  order: { column: "temp_c", direction: "desc" },
});
