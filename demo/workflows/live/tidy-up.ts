import { cron, defineWorkflow } from "../../../src/core/define.ts";

/**
 * Housekeeping — keeps the demo's pages about now.
 *
 * Daily: removes feed lines, quakes, stories, launches and guestbook
 * signatures past their age. `remove` is a soft delete, so a removed row
 * stays in SQLite and can be put back from the Tables tab with "show
 * deleted"; the pages simply stop showing it. The rings (`iss_track`,
 * `prices`, `kp`, `uplinks`) and the one-row-per-city `weather` need
 * nothing — they overwrite themselves.
 */

const DAY = 86_400_000;
const KEEP: { table: string; column: string; days: number }[] = [
  { table: "feed", column: "at", days: 3 },
  { table: "quakes", column: "occurred_at", days: 3 },
  { table: "hn_stories", column: "seen_at", days: 2 },
  { table: "launches", column: "requested_at", days: 3 },
  { table: "guestbook", column: "signed_at", days: 14 },
  { table: "outbox", column: "at", days: 3 },
  { table: "rockets", column: "net", days: 3 },
  { table: "repos", column: "last_seen", days: 7 },
  { table: "on_this_day", column: "seen_at", days: 7 },
  { table: "briefings", column: "at", days: 14 },
];

export default defineWorkflow({
  name: "tidy-up",
  description: "Daily: soft-deletes demo rows past their age, so every page stays about now.",
  trigger: cron("17 3 * * *", { tz: "UTC" }),
  timeoutMs: 60_000,

  async run(ctx) {
    const removed: Record<string, number> = {};
    for (const k of KEEP) {
      removed[k.table] = await ctx.step(`tidy ${k.table} (older than ${k.days} days)`, async () => {
        const table = ctx.table(k.table);
        const old = table.query({
          where: [{ column: k.column, op: "<", value: Date.now() - k.days * DAY }],
          limit: 5_000,
        });
        for (const row of old) table.remove(String(row.id));
        return old.length;
      });
    }

    // A launch nobody decided on within six hours has lost its approval (the
    // state key's TTL); say so on the pad rather than offering dead buttons.
    removed["expired launches"] = await ctx.step("expire undecided launches", async () => {
      const table = ctx.table("launches");
      const stale = table.query({
        where: [
          { column: "status", op: "=", value: "awaiting go" },
          { column: "requested_at", op: "<", value: Date.now() - 6 * 3_600_000 },
        ],
      });
      for (const row of stale) table.update(String(row.id), { status: "expired", go_url: null, scrub_url: null });
      return stale.length;
    });

    return removed;
  },
});
