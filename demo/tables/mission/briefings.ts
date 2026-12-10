import { datetime, defineTable, text } from "../../../src/core/define.ts";

/** The daily briefing, one per day. */
export default defineTable({
  name: "briefings",
  description: "The morning briefing daily-briefing writes from the mission-control agent's tools.",
  columns: {
    day: text({ label: "Day (UTC)" }),
    text: text({ label: "Briefing" }),
    author: text({ label: "Written by" }),
    at: datetime({ label: "When" }),
  },
  dedupe: "day",
  order: { column: "at", direction: "desc" },
});
