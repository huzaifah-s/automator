import { bool, datetime, defineTable, real, text } from "../../../src/core/define.ts";

/** Earthquakes of magnitude 2.5 and up, as the USGS reports them. */
export default defineTable({
  name: "quakes",
  description: "Earthquakes M2.5+ worldwide, from the USGS feed — one row per event.",
  columns: {
    usgs_id: text({ label: "USGS id" }),
    magnitude: real({ label: "Magnitude" }),
    place: text({ label: "Where" }),
    lat: real({ label: "Latitude" }),
    lon: real({ label: "Longitude" }),
    depth_km: real({ label: "Depth (km)" }),
    tsunami: bool({ default: false, label: "Tsunami flag" }),
    url: text({ label: "USGS page" }),
    occurred_at: datetime({ label: "When" }),
  },
  dedupe: "usgs_id",
  order: { column: "occurred_at", direction: "desc" },
});
