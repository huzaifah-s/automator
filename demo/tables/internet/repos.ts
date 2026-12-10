import { datetime, defineTable, int, text } from "../../../src/core/define.ts";

/** Brand-new GitHub repositories gaining stars fastest. */
export default defineTable({
  name: "repos",
  description: "Repositories created in the last week with the most stars, from GitHub search; stars refreshed every two hours.",
  columns: {
    full_name: text({ label: "Repository" }),
    description: text({ nullable: true, label: "About" }),
    language: text({ nullable: true, label: "Language" }),
    stars: int({ label: "Stars" }),
    stars_first: int({ label: "Stars when first seen" }),
    url: text({ label: "GitHub" }),
    repo_created: datetime({ label: "Created on GitHub" }),
    first_seen: datetime({ label: "First seen" }),
    last_seen: datetime({ label: "Last seen" }),
  },
  dedupe: "full_name",
  order: { column: "stars", direction: "desc" },
});
