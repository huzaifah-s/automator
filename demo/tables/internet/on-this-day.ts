import { datetime, defineTable, int, text } from "../../../src/core/define.ts";

/** Wikipedia's "On this day" for each day the demo has run. */
export default defineTable({
  name: "on_this_day",
  description: "Events Wikipedia lists for today's date in history, plus the day's featured article.",
  columns: {
    entry_key: text({ label: "Key" }),
    day: text({ label: "Day (UTC)" }),
    kind: text({ label: "Kind", help: "featured or event" }),
    year: int({ nullable: true, label: "Year" }),
    text: text({ label: "What happened" }),
    url: text({ nullable: true, label: "Wikipedia" }),
    seen_at: datetime({ label: "Fetched" }),
  },
  dedupe: "entry_key",
  order: { column: "year", direction: "desc" },
});
