import { datetime, defineTable, int, real, text } from "../../../src/core/define.ts";

/** Real rocket launches, from The Space Devs' Launch Library — one row per launch, kept current. */
export default defineTable({
  name: "rockets",
  description: "Upcoming and just-flown orbital launches worldwide, from Launch Library 2, refreshed hourly.",
  columns: {
    ll_id: text({ label: "Launch Library id" }),
    name: text({ label: "Launch" }),
    provider: text({ label: "Provider" }),
    rocket: text({ label: "Rocket" }),
    mission: text({ nullable: true, label: "Mission" }),
    orbit: text({ nullable: true, label: "Orbit" }),
    pad: text({ label: "Pad" }),
    location: text({ label: "Site" }),
    lat: real({ label: "Latitude" }),
    lon: real({ label: "Longitude" }),
    net: datetime({ label: "No earlier than" }),
    status: text({ label: "Status" }),
    probability: int({ nullable: true, label: "Weather go %" }),
    checked_at: datetime({ label: "Checked" }),
  },
  dedupe: "ll_id",
  order: { column: "net", direction: "asc" },
});
