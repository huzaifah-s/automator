import { cron, defineWorkflow } from "../../../src/core/define.ts";

/**
 * Internet — what developers are starring this week.
 *
 * Every two hours, GitHub's search for repositories created in the last
 * GITHUB_RISING_DAYS days (a variable, 7), most-starred first. Each one is
 * a row in `repos` that keeps the stars it had when first seen, so the view
 * can show how fast it is climbing, not just where it is.
 *
 * A new #1 goes to the feed. GitHub's search allows ten calls a minute
 * without a token, so a Run now within two minutes of the last search does
 * nothing and says so.
 */

interface Repo {
  full_name: string;
  description: string | null;
  language: string | null;
  stargazers_count: number;
  html_url: string;
  created_at: string;
}

export default defineWorkflow({
  name: "github-rising",
  description: "Every 2 hours: GitHub's most-starred brand-new repositories, and how fast each is climbing.",
  trigger: cron("11 */2 * * *", { tz: "UTC" }),
  retries: 2,
  retryDelayMs: 30_000,
  timeoutMs: 60_000,

  async run(ctx) {
    const last = await ctx.state.get<number>("searched-at");
    if (last && Date.now() - last < 120_000) return { skipped: "searched under two minutes ago" };

    const days = Number(process.env.GITHUB_RISING_DAYS ?? 7);
    const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

    const repos = await ctx.step(`search repos created since ${since}`, async () => {
      const found = await ctx.http.get<{ items: Repo[] }>("https://api.github.com/search/repositories", {
        query: { q: `created:>${since}`, sort: "stars", order: "desc", per_page: 20 },
        headers: { "user-agent": "automator-demo", accept: "application/vnd.github+json" },
        timeoutMs: 20_000,
      });
      await ctx.state.set("searched-at", Date.now());
      return found.items.map((r) => ({
        full_name: r.full_name,
        description: r.description?.slice(0, 280) ?? null,
        language: r.language,
        stars: r.stargazers_count,
        url: r.html_url,
        repo_created: Date.parse(r.created_at),
      }));
    });

    const fresh = await ctx.step("record stars", async () => {
      const table = ctx.table("repos");
      const now = Date.now();
      let added = 0;
      for (const r of repos) {
        const { row, created } = table.insert({ ...r, stars_first: r.stars, first_seen: now, last_seen: now });
        if (created) added++;
        else table.update(String(row.id), { stars: r.stars, description: r.description, last_seen: now });
      }
      return { added };
    });

    const top = repos[0];
    if (top && top.full_name !== (await ctx.state.get<string>("top"))) {
      await ctx.state.set("top", top.full_name);
      await ctx.run("broadcast", {
        kind: "code",
        headline: `⭐ New #1 rising repo: ${top.full_name}`,
        detail: `${top.stars.toLocaleString("en")} stars in under ${days} days${top.language ? ` · ${top.language}` : ""}.`,
        link: top.url,
        source: "github-rising",
      });
    }

    return { repos: repos.length, new: fresh.added, top: top ? `${top.full_name} ★${top.stars}` : null };
  },
});
