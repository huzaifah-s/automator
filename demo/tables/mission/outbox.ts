import { datetime, defineTable, enumOf, text } from "../../../src/core/define.ts";

/**
 * A copy of every message the demo "sent" to Slack, Telegram or Discord.
 * The sandbox answered for those platforms; this is so a visitor can read
 * what would have arrived.
 */
export default defineTable({
  name: "outbox",
  description: "Messages the demo sent through its Slack, Telegram and Discord credentials — answered by the sandbox, kept here.",
  columns: {
    platform: enumOf(["slack", "telegram", "discord"], { label: "Platform" }),
    channel: text({ label: "To" }),
    text: text({ label: "Message" }),
    workflow: text({ label: "From" }),
    run_url: text({ label: "Run" }),
    at: datetime({ label: "When" }),
  },
  order: { column: "at", direction: "desc" },
});
