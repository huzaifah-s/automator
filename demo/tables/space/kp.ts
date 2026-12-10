import { datetime, defineTable, real, text } from "../../../src/core/define.ts";

/** The planetary K-index, every 15 minutes, as a ring of the last three days. */
export default defineTable({
  name: "kp",
  description: "Geomagnetic activity (Kp 0–9) from NOAA's Space Weather Prediction Center; 5+ is a storm and an aurora chance.",
  columns: {
    slot_key: text({ label: "Slot" }),
    kp: real({ label: "Kp" }),
    seen_at: datetime({ label: "When" }),
  },
  dedupe: "slot_key",
  order: { column: "seen_at", direction: "desc" },
});
