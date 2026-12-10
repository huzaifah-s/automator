import { bars, defineView, note, rows, stats } from "../../src/core/define.ts";

/**
 * Outbox — what the demo sent to Slack, Telegram and Discord.
 *
 * The workflows send through real credentials (Credentials tab) with
 * `ctx.slack`, `ctx.telegram` and `ctx.discord`. On this demo the runner's
 * sandbox answers for those three platforms instead of calling them, and
 * each workflow keeps a copy in `outbox` — which is what this page shows.
 */

const ago = (ms: number, now: number) => {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86_400)}d ago`;
};
const ICON: Record<string, string> = { slack: "💬 Slack", telegram: "✈️ Telegram", discord: "🎮 Discord" };

export default defineView({
  name: "outbox",
  title: "Outbox",
  description: "Every message the workflows sent to Slack, Telegram and Discord — answered by the demo's sandbox, kept here to read.",
  refresh: 30,

  async load(ctx) {
    const now = ctx.now;
    const out = ctx.table("outbox");
    const latest = out.query({ order: { column: "at", direction: "desc" }, limit: 40 });
    const byPlatform = out.aggregate({
      select: [{ fn: "count", as: "n" }],
      groupBy: ["platform"],
      order: { column: "n", direction: "desc" },
    });
    const byWorkflow = out.aggregate({
      select: [{ fn: "count", as: "n" }],
      groupBy: ["workflow"],
      order: { column: "n", direction: "desc" },
    });
    const briefing = ctx.table("briefings").query({ order: { column: "at", direction: "desc" }, limit: 1 })[0];
    const count = (p: string) => Number(byPlatform.find((r) => r.platform === p)?.n ?? 0);

    return [
      stats([
        { label: "Slack", value: String(count("slack")), sub: "slack:crew → #mission-control" },
        { label: "Telegram", value: String(count("telegram")), sub: "telegram:mission-ops" },
        { label: "Discord", value: String(count("discord")), sub: "discord:launch-chat — every broadcast" },
      ]),

      ...(briefing
        ? [
            note({
              title: `Today's briefing (${briefing.day}) — written by ${briefing.author}`,
              body: String(briefing.text),
            }),
          ]
        : []),

      rows({
        title: "Sent",
        columns: [
          { key: "when", label: "When", mono: true },
          { key: "platform", label: "Where" },
          { key: "to", label: "To" },
          { key: "text", label: "Message" },
          { key: "from", label: "From", href: "run_url" },
        ],
        data: latest.map((m) => ({
          when: ago(Number(m.at), now),
          platform: ICON[String(m.platform)] ?? String(m.platform),
          to: String(m.channel),
          text: String(m.text).slice(0, 220),
          from: String(m.workflow),
          run_url: String(m.run_url),
        })),
        empty: "Nothing sent yet — press Run now on daily-briefing.",
      }),

      bars({
        title: "Who sends the most",
        rows: byWorkflow.slice(0, 10).map((r) => ({ label: String(r.workflow), value: Number(r.n) })),
        empty: "Nothing sent yet.",
      }),

      note({
        title: "Why nothing actually arrived",
        body:
          "With DEMO=1 the runner's HTTP client answers slack.com, api.telegram.org and discord.com itself, with the same shape of reply the real API gives — " +
          "so the workflow code, the credentials and the run page are exactly what they would be on a real runner. Open any run linked above: the call is there, " +
          "with a sandbox field saying it was not sent, and the bot token in the Telegram URL is redacted like a real one.",
      }),
    ];
  },
});
