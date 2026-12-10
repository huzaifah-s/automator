import { datetime, defineTable, enumOf, text } from "../../../src/core/define.ts";

/**
 * The live feed. Every workflow that wants to tell somebody something calls
 * `broadcast`, which writes it here and posts it to Discord (answered by the
 * demo's sandbox) — so the notification is a row anybody can see.
 */
export default defineTable({
  name: "feed",
  description: "The live feed: every alert the demo workflows raise, via the broadcast workflow.",
  columns: {
    kind: enumOf(["space", "quake", "market", "news", "launch", "guestbook", "hello", "rocket", "aurora", "weather", "code", "uplink", "briefing", "agent"], { label: "Kind" }),
    headline: text({ label: "Headline" }),
    detail: text({ nullable: true, label: "Detail" }),
    tone: enumOf(["plain", "good", "bad", "warn"], { default: "plain", label: "Tone" }),
    link: text({ nullable: true, label: "Link" }),
    source: text({ nullable: true, label: "From", help: "The workflow that raised it." }),
    at: datetime({ label: "When" }),
  },
  order: { column: "at", direction: "desc" },
});
