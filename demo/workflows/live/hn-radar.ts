import { cron, defineWorkflow } from "../../../src/core/define.ts";

/**
 * News — what is climbing on Hacker News.
 *
 * Hourly: the top 20 story ids, then all 20 stories fetched at once (the run
 * page shows twenty requests that started together and how long each took),
 * then points-per-hour so a three-hour-old story at 300 points ranks above a
 * day-old one at 500. Each story is tagged by its title and kept in
 * `hn_stories`.
 *
 * When the #1 story changes it goes to the live feed. If the deployment has
 * an `ANTHROPIC_API_KEY`, Claude also writes one line on what the front page
 * is about this hour; without one that step says it was skipped, and the rest
 * of the workflow does not care. That is how an optional dependency looks
 * here: a branch, not a failure.
 */

interface Story {
  id: number;
  title: string;
  url?: string;
  score: number;
  descendants?: number;
  time: number;
  type: string;
}

const TAGS: [tag: "ai" | "dev" | "science", words: RegExp][] = [
  ["ai", /\b(ai|llms?|gpt|claude|gemini|openai|anthropic|model|agents?|neural|transformer|inference|ml)\b/i],
  ["dev", /\b(rust|go|golang|typescript|javascript|python|postgres|sqlite|linux|kernel|compiler|git|database|api|css|wasm|bun|zig)\b/i],
  ["science", /\b(nasa|space|physics|biology|climate|quantum|telescope|study|researchers?|cells?|brain|species|mars|moon)\b/i],
];
const tagOf = (title: string) => TAGS.find(([, re]) => re.test(title))?.[0] ?? "other";

export default defineWorkflow({
  name: "hn-radar",
  description: "Hourly: the Hacker News front page, ranked by points per hour, tagged, and the new #1 announced.",
  trigger: cron("7 * * * *", { tz: "UTC" }),
  retries: 1,
  timeoutMs: 120_000,

  async run(ctx) {
    const ids = await ctx.step("top story ids", async () =>
      (await ctx.http.get<number[]>("https://hacker-news.firebaseio.com/v0/topstories.json")).slice(0, 20),
    );

    const stories = await ctx.step(
      `fetch ${ids.length} stories at once`,
      async () => {
        const all = await Promise.all(
          ids.map((id) =>
            ctx.http
              .get<Story | null>(`https://hacker-news.firebaseio.com/v0/item/${id}.json`, { timeoutMs: 15_000 })
              .catch(() => null),
          ),
        );
        return all.filter((s): s is Story => !!s && s.type === "story" && !!s.title);
      },
      { input: { ids } },
    );

    const now = Date.now();
    const ranked = await ctx.step("rank and tag", async () => {
      const table = ctx.table("hn_stories");
      return stories.map((s, i) => {
        const hours = Math.max(0.5, (now / 1000 - s.time) / 3600);
        const row = {
          hn_id: s.id,
          title: s.title,
          url: s.url ?? `https://news.ycombinator.com/item?id=${s.id}`,
          points: s.score,
          comments: s.descendants ?? 0,
          per_hour: Number((s.score / hours).toFixed(1)),
          tag: tagOf(s.title),
          rank: i + 1,
          posted_at: s.time * 1000,
          seen_at: now,
        };
        const { row: existing, created } = table.insert(row);
        if (!created) table.update(String(existing.id), row);
        return { rank: row.rank, title: row.title, points: row.points, perHour: row.per_hour, tag: row.tag };
      });
    });

    const take = await ctx.step("one line on the front page", async () => {
      if (!process.env.ANTHROPIC_API_KEY) return { skipped: "no ANTHROPIC_API_KEY on this deployment" };
      const titles = ranked.slice(0, 12).map((s) => `- ${s.title} (${s.points} pts)`).join("\n");
      const line = await ctx.ai.claude(
        `Here is the Hacker News front page right now:\n${titles}\n\n` +
          "In one sentence of at most 25 words, what is the front page about this hour? Be specific and a little wry. No preamble.",
        { model: "claude-haiku-5-5", maxTokens: 800, effort: "low" },
      );
      return { line };
    });

    const top = ranked[0];
    const previous = await ctx.state.get<number>("top-id");
    if (top && stories[0] && stories[0].id !== previous) {
      await ctx.state.set("top-id", stories[0].id);
      await ctx.run("broadcast", {
        kind: "news",
        headline: `📰 New #1 on Hacker News: ${top.title}`,
        detail: "line" in take ? take.line : `${top.points} points, ${top.perHour}/hour.`,
        link: `https://news.ycombinator.com/item?id=${stories[0].id}`,
        source: "hn-radar",
      });
    }

    return { stories: ranked.length, top: top?.title ?? null, ...take };
  },
});
