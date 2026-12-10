import { agentTools, cron, defineCredential, defineWorkflow } from "../../../src/core/define.ts";
import { keepCopy } from "./_outbox.ts";

/**
 * The morning briefing — an agent's tools, called by a workflow.
 *
 * At 06:41 UTC (or Run now), this asks the mission-control agent's tools
 * what is going on — in-process, with `agentTools`, the same functions a
 * Claude connected over MCP gets — and turns the answers into a briefing:
 * written by Claude when the deployment has an ANTHROPIC_API_KEY, from a
 * template when not. Then it posts it to Slack and Telegram through the
 * credentials on the Credentials tab.
 *
 * The demo's sandbox answers for Slack and Telegram, so nothing reaches a
 * real chat; the Outbox view shows what would have.
 */

defineCredential("slack", "crew");
const telegram = defineCredential("telegram", "mission-ops");

export default defineWorkflow({
  name: "daily-briefing",
  description: "Daily: asks the mission-control agent's tools what happened, writes a briefing, posts it to Slack and Telegram.",
  trigger: cron("41 6 * * *", { tz: "UTC" }),
  onOverlap: "skip",
  retries: 1,
  timeoutMs: 120_000,

  async run(ctx) {
    const day = new Date().toISOString().slice(0, 10);
    const agent = agentTools("mission-control", { label: "daily-briefing", profile: "briefing" });

    const facts = await ctx.step("ask the agent's tools", async () => {
      const ask = async (tool: string, args: Record<string, unknown> = {}) => (await agent.call(tool, args)).text;
      return {
        overview: await ask("whats_happening"),
        launches: await ask("rocket_launches", { limit: 3 }),
        quakes: await ask("earthquakes", { min_magnitude: 5, hours: 24, limit: 5 }),
      };
    });

    const briefing = await ctx.step("write the briefing", async () => {
      // Claude at most every ten minutes: Run now is public, and each press
      // would otherwise be a paid call.
      const recent = await ctx.state.get<number>("claude-at");
      if (process.env.ANTHROPIC_API_KEY && !(recent && Date.now() - recent < 600_000)) {
        await ctx.state.set("claude-at", Date.now());
        const text = await ctx.ai.claude(
          `Facts gathered minutes ago:\n${facts.overview}\n\nUpcoming launches:\n${facts.launches}\n\nM5+ quakes:\n${facts.quakes}\n\n` +
            "Write a morning briefing for a mission-control Slack channel: a one-line greeting with today's date, then at most five short bullet lines, each starting with an emoji. Only use the facts above. No preamble.",
          { model: "claude-haiku-5-5", maxTokens: 800, effort: "low" },
        );
        return { text: text.trim(), by: "Claude (claude-haiku-5-5)" };
      }
      const bullets = facts.overview
        .split("\n")
        .filter(Boolean)
        .map((l) => `• ${l}`)
        .join("\n");
      return {
        text: `☀️ Mission briefing — ${day}\n${bullets}`,
        by: process.env.ANTHROPIC_API_KEY ? "template (Claude wrote one under 10 minutes ago)" : "template (no ANTHROPIC_API_KEY)",
      };
    });

    const channel = process.env.SLACK_CHANNEL ?? "#mission-control";
    const posted = await ctx.step(`post to Slack ${channel}`, async () => {
      const r = await ctx.slack.send(channel, briefing.text);
      keepCopy(ctx, "daily-briefing", "slack", channel, briefing.text);
      return { ts: r.ts };
    });

    await ctx.step("post to Telegram", async () => {
      await ctx.telegram.send(briefing.text);
      keepCopy(ctx, "daily-briefing", "telegram", telegram.chat_id ?? "the default chat", briefing.text);
      return { sent: true };
    });

    await ctx.step("file it", async () => {
      const table = ctx.table("briefings");
      const row = { day, text: briefing.text, author: briefing.by, at: Date.now() };
      const { row: existing, created } = table.insert(row);
      if (!created) table.update(String(existing.id), row);
      return { day };
    });

    await ctx.run("broadcast", {
      kind: "briefing",
      headline: `☀️ The ${day} briefing is out — on Slack and Telegram`,
      detail: briefing.text.split("\n")[1]?.slice(0, 200),
      link: "/views/outbox",
      source: "daily-briefing",
    });

    return { day, by: briefing.by, slack: posted.ts };
  },
});
