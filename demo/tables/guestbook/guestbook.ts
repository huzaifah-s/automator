import { datetime, defineTable, text } from "../../../src/core/define.ts";

/** Visitors who signed the demo's guestbook, through the form on the Guestbook view. */
export default defineTable({
  name: "guestbook",
  description: "Signatures from demo visitors — written by the guestbook webhook workflow.",
  columns: {
    name: text({ label: "Name" }),
    from_place: text({ nullable: true, label: "From" }),
    message: text({ label: "Message" }),
    mood: text({ label: "Mood", help: "The emoji the workflow read the message as." }),
    reply: text({ nullable: true, label: "Reply", help: "What the runner said back." }),
    entry_key: text({ label: "Key", help: "Name + message, so a double-click signs once." }),
    signed_at: datetime({ label: "Signed" }),
  },
  dedupe: "entry_key",
  order: { column: "signed_at", direction: "desc" },
});
