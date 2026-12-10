import { datetime, defineTable, int, real, text } from "../../../src/core/define.ts";

/** Each pass of the (simulated) deep-space uplink — a ring of the last three days. */
export default defineTable({
  name: "uplinks",
  description: "Simulated telemetry passes from deep-space probes: which dish, how far, how many tries the downlink took.",
  columns: {
    slot_key: text({ label: "Slot" }),
    probe: text({ label: "Probe" }),
    station: text({ label: "Dish" }),
    light_hours: real({ label: "Light-time (h)" }),
    attempts: int({ label: "Attempts" }),
    packets: int({ label: "Packets" }),
    signal_dbm: real({ label: "Signal dBm" }),
    outcome: text({ label: "Outcome" }),
    run_url: text({ label: "Run" }),
    seen_at: datetime({ label: "When" }),
  },
  dedupe: "slot_key",
  order: { column: "seen_at", direction: "desc" },
});
