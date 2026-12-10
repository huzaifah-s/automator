import { cron, defineWorkflow } from "../../../src/core/define.ts";

/**
 * Internet — today in history, from Wikipedia.
 *
 * Just after midnight UTC: Wikimedia's featured-content feed for the day —
 * the featured article and the "On this day" events — into `on_this_day`.
 * Each entry has a stable key, so running it twice in a day adds nothing
 * the second time (the table's `dedupe`), and the feed hears about it once.
 */

interface Page {
  normalizedtitle?: string;
  content_urls?: { desktop?: { page?: string } };
  extract?: string;
}
interface Feed {
  tfa?: Page;
  onthisday?: { text: string; year: number; pages?: Page[] }[];
}

export default defineWorkflow({
  name: "on-this-day",
  description: "Daily: Wikipedia's featured article and what happened on this date in history.",
  trigger: cron("5 0 * * *", { tz: "UTC" }),
  retries: 2,
  retryDelayMs: 60_000,
  timeoutMs: 60_000,

  async run(ctx) {
    const day = new Date().toISOString().slice(0, 10);
    const [y, m, d] = day.split("-");

    const feed = await ctx.step(`fetch Wikipedia's feed for ${day}`, async () => {
      const f = await ctx.http.get<Feed>(`https://api.wikimedia.org/feed/v1/wikipedia/en/featured/${y}/${m}/${d}`, {
        headers: { "user-agent": "automator-demo" },
        timeoutMs: 25_000,
      });
      return {
        featured: f.tfa
          ? {
              title: f.tfa.normalizedtitle ?? "",
              extract: (f.tfa.extract ?? "").slice(0, 400),
              url: f.tfa.content_urls?.desktop?.page ?? null,
            }
          : null,
        events: (f.onthisday ?? []).slice(0, 10).map((e) => ({
          year: e.year,
          text: e.text.slice(0, 300),
          url: e.pages?.[0]?.content_urls?.desktop?.page ?? null,
        })),
      };
    });

    const written = await ctx.step("store the day", async () => {
      const table = ctx.table("on_this_day");
      const now = Date.now();
      let added = 0;
      if (feed.featured) {
        const { created } = table.insert({
          entry_key: `${day}:featured`,
          day,
          kind: "featured",
          year: null,
          text: `${feed.featured.title} — ${feed.featured.extract}`,
          url: feed.featured.url,
          seen_at: now,
        });
        if (created) added++;
      }
      for (const e of feed.events) {
        const { created } = table.insert({
          entry_key: `${day}:${e.year}:${e.text.slice(0, 40)}`,
          day,
          kind: "event",
          ...e,
          seen_at: now,
        });
        if (created) added++;
      }
      return { added };
    });

    if (written.added && feed.featured) {
      await ctx.run("broadcast", {
        kind: "news",
        headline: `📚 Today's featured article: ${feed.featured.title}`,
        detail: feed.featured.extract.slice(0, 180),
        link: feed.featured.url ?? undefined,
        source: "on-this-day",
      });
    }

    return { day, featured: feed.featured?.title ?? null, events: feed.events.length, added: written.added };
  },
});
