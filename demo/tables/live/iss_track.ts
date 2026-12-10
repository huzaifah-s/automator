import { datetime, defineTable, real, text } from "../../../src/core/define.ts";

/**
 * Where the International Space Station has been, every two minutes.
 *
 * A ring, not a log: `slot_key` is the two-minute slot of a 12-hour day, so
 * the 361st position overwrites the first and the table never grows past 360
 * rows. A demo that runs for a year should not be a database that grew for a
 * year. See `workflows/live/_ring.ts`.
 */
export default defineTable({
  name: "iss_track",
  description: "The ISS's position every two minutes, for the last 12 hours (a ring of 360 rows).",
  columns: {
    slot_key: text({ label: "Slot", help: "Which two-minute slot of the 12-hour ring this row is." }),
    lat: real({ label: "Latitude" }),
    lon: real({ label: "Longitude" }),
    altitude_km: real({ label: "Altitude (km)" }),
    speed_kmh: real({ label: "Speed (km/h)" }),
    over: text({ label: "Over", help: "The country or ocean under it." }),
    daylight: text({ label: "Light", help: "daylight or eclipsed — whether the station is in the sun." }),
    seen_at: datetime({ label: "Seen" }),
  },
  dedupe: "slot_key",
  order: { column: "seen_at", direction: "desc" },
});
