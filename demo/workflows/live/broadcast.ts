import { defineCredential, defineWorkflow, manual } from "../../../src/core/define.ts";
import { keepCopy } from "../mission/_outbox.ts";

/**
 * The one place the demo "sends a message".
 *
 * Every workflow that wants to tell somebody something calls this with
 * `ctx.run("broadcast", …)` instead of each talking to a chat app itself. It
 * writes a row in `feed` (Mission control's live feed) and posts the line to
 * Discord through the `discord:launch-chat` credential — which the demo's
 * sandbox answers instead of Discord, so the Outbox view keeps a copy.
 * Open any run of it to see which workflow called it — the run page links
 * the parent, and the parent's page lists this as a workflow it ran.
 *
 * `onOverlap: "queue"`, because three workflows call it and the default
 * ("skip") would drop the second of two calls that land together.
 *
 * Pressed with Run now, it has no caller and says hello instead.
 */

interface Message {
  kind:
    | "space" | "quake" | "market" | "news" | "launch" | "guestbook" | "hello"
    | "rocket" | "aurora" | "weather" | "code" | "uplink" | "briefing" | "agent";
  headline: string;
  detail?: string;
  tone?: "plain" | "good" | "bad" | "warn";
  link?: string;
  source?: string;
}

const discord = defineCredential("discord", "launch-chat");

export default defineWorkflow<Message | undefined>({
  name: "broadcast",
  description: "Called by the other workflows: posts to the live feed and to Discord (answered by the demo's sandbox).",
  trigger: manual(),
  onOverlap: "queue",
  timeoutMs: 15_000,

  async run(ctx) {
    const msg: Message = ctx.input?.headline
      ? ctx.input
      : {
          kind: "hello",
          headline: "👋 Somebody pressed Run now on the broadcast workflow",
          detail: "With no workflow calling it, this is what it posts.",
          source: "a visitor",
        };

    const row = await ctx.step("post to the live feed", async () =>
      ctx.table("feed").insert({
        kind: msg.kind,
        headline: msg.headline.slice(0, 200),
        detail: msg.detail?.slice(0, 400) ?? null,
        tone: msg.tone ?? "plain",
        link: msg.link ?? null,
        source: msg.source ?? null,
        at: Date.now(),
      }).row,
      { input: msg },
    );

    await ctx.step("post to Discord", async () => {
      const line = [msg.headline, msg.detail].filter(Boolean).join("\n");
      await ctx.discord.send(line, { webhookUrl: discord.webhook_url, username: "Mission control" });
      keepCopy(ctx, msg.source ?? "broadcast", "discord", "#launch-chat", line);
      return { sent: true };
    });

    return { posted: msg.headline, id: row.id };
  },
});
