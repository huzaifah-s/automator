import { datetime, defineTable, enumOf, real, text } from "../../../src/core/define.ts";

/**
 * Make-believe rocket launches waiting on a human's go — the approval-gate
 * pattern from the README, with real weather at the real launch site.
 */
export default defineTable({
  name: "launches",
  description: "Pretend launches: requested by launch-request, decided by whoever clicks Go or Scrub.",
  columns: {
    mission: text({ label: "Mission" }),
    payload: text({ label: "Payload" }),
    status: enumOf(["awaiting go", "counting down", "in orbit", "scrubbed", "expired"], {
      default: "awaiting go",
      label: "Status",
    }),
    wind_kmh: real({ label: "Wind (km/h)" }),
    sky: text({ label: "Sky" }),
    advice: text({ label: "Range advice", help: "What the weather says: go or hold." }),
    go_url: text({ nullable: true, label: "Go link" }),
    scrub_url: text({ nullable: true, label: "Scrub link" }),
    outcome: text({ nullable: true, label: "Outcome" }),
    run_url: text({ nullable: true, label: "Run", help: "The run page of the decision." }),
    requested_at: datetime({ label: "Requested" }),
    decided_at: datetime({ nullable: true, label: "Decided" }),
  },
  order: { column: "requested_at", direction: "desc" },
});
