import { datetime, defineTable, enumOf, int, real, text } from "../../../src/core/define.ts";

/** The Hacker News front page, re-read every hour, with how fast each story is climbing. */
export default defineTable({
  name: "hn_stories",
  description: "Hacker News front-page stories, refreshed hourly, with points per hour.",
  columns: {
    hn_id: int({ label: "HN id" }),
    title: text({ label: "Title" }),
    url: text({ label: "Link" }),
    points: int({ label: "Points" }),
    comments: int({ label: "Comments" }),
    per_hour: real({ label: "Points/hour", help: "Points divided by hours since it was posted." }),
    tag: enumOf(["ai", "dev", "science", "other"], { label: "Tag" }),
    rank: int({ label: "Rank", help: "Its place on the front page at the last refresh." }),
    posted_at: datetime({ label: "Posted" }),
    seen_at: datetime({ label: "Last refreshed" }),
  },
  dedupe: "hn_id",
  order: { column: "rank", direction: "asc" },
});
