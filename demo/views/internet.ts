import { bars, defineView, note, rows, stats } from "../../src/core/define.ts";

/**
 * Internet — what people are building, reading and remembering.
 *
 * Reads `repos` (github-rising), `hn_stories` (hn-radar) and
 * `on_this_day` (on-this-day, from Wikipedia).
 */

const HOUR = 3_600_000;

export default defineView({
  name: "internet",
  title: "Internet",
  description: "GitHub's fastest-rising new repositories, Hacker News climbers, and today in history from Wikipedia.",
  refresh: 120,

  async load(ctx) {
    const now = ctx.now;
    const repos = ctx.table("repos").query({
      where: [{ column: "last_seen", op: ">=", value: now - 6 * HOUR }],
      order: { column: "stars", direction: "desc" },
      limit: 15,
    });
    const stories = ctx.table("hn_stories").query({
      where: [{ column: "seen_at", op: ">=", value: now - 2 * HOUR }],
      order: { column: "per_hour", direction: "desc" },
      limit: 10,
    });
    const today = ctx.table("on_this_day").query({
      order: { column: "day", direction: "desc" },
      limit: 12,
    });
    const day = today[0] ? String(today[0].day) : null;
    const featured = today.find((e) => e.kind === "featured" && e.day === day);
    const events = today.filter((e) => e.kind === "event" && e.day === day).sort((a, b) => Number(b.year) - Number(a.year));
    const languages = ctx.table("repos").aggregate({
      select: [{ fn: "count", as: "n" }],
      groupBy: ["language"],
      where: [{ column: "last_seen", op: ">=", value: now - 6 * HOUR }],
      order: { column: "n", direction: "desc" },
    });

    return [
      stats([
        {
          label: "Rising #1",
          value: repos[0] ? `★ ${Number(repos[0].stars).toLocaleString("en")}` : "—",
          sub: repos[0] ? String(repos[0].full_name) : "github-rising runs every two hours",
          tone: "good",
        },
        { label: "Top HN story", value: stories[0] ? `${Number(stories[0].per_hour).toFixed(0)}/h` : "—", sub: stories[0] ? String(stories[0].title) : "hn-radar runs hourly" },
        { label: "Featured on Wikipedia", value: featured ? String(featured.text).split(" — ")[0]! : "—", sub: day ? `for ${day}` : "on-this-day runs at 00:05 UTC" },
      ]),

      rows({
        title: "Rising on GitHub",
        note: "Repositories created in the last week (a variable: GITHUB_RISING_DAYS), most-starred first. \"Since seen\" is how many stars each gained after github-rising first spotted it.",
        columns: [
          { key: "name", label: "Repository", href: "url" },
          { key: "about", label: "About" },
          { key: "lang", label: "Language" },
          { key: "stars", label: "Stars", align: "right", mono: true },
          { key: "gain", label: "Since seen", align: "right", mono: true },
        ],
        data: repos.map((r) => ({
          name: String(r.full_name),
          url: String(r.url),
          about: r.description ? String(r.description).slice(0, 110) : "",
          lang: r.language ? String(r.language) : "",
          stars: Number(r.stars).toLocaleString("en"),
          gain: `+${(Number(r.stars) - Number(r.stars_first)).toLocaleString("en")}`,
        })),
        empty: "Nothing yet — press Run now on github-rising.",
      }),

      bars({
        title: "What they are written in",
        rows: languages.slice(0, 8).map((l) => ({ label: String(l.language ?? "not stated"), value: Number(l.n) })),
        empty: "No repositories yet.",
      }),

      rows({
        title: "Climbing on Hacker News",
        columns: [
          { key: "title", label: "Story", href: "url" },
          { key: "tag", label: "Tag" },
          { key: "points", label: "Points", align: "right", mono: true },
          { key: "per_hour", label: "Per hour", align: "right", mono: true },
        ],
        data: stories.map((s) => ({
          title: String(s.title),
          url: String(s.url),
          tag: String(s.tag),
          points: Number(s.points),
          per_hour: Number(s.per_hour).toFixed(1),
        })),
        empty: "hn-radar runs at seven past every hour.",
      }),

      rows({
        title: day ? `On this day — ${day.slice(5)}` : "On this day",
        note: featured ? `Today's featured article: ${String(featured.text).slice(0, 300)}` : undefined,
        columns: [
          { key: "year", label: "Year", mono: true },
          { key: "text", label: "", href: "url" },
        ],
        data: events.map((e) => ({ year: String(e.year), text: String(e.text), url: (e.url as string | null) ?? null })),
        empty: "on-this-day runs just after midnight UTC — or press Run now on it.",
      }),

      note({
        title: "Being polite to free APIs",
        body:
          "GitHub's search allows ten calls a minute without a token, so github-rising refuses a second search within two minutes and says so — press Run now twice and read the second run's result.",
      }),
    ];
  },
});
