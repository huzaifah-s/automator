import { cron, defineCredential, defineWorkflow } from "../../../src/core/define.ts";
import { ringWrite, slotOf } from "../live/_ring.ts";
import { keepCopy } from "../mission/_outbox.ts";

/**
 * Space weather — will there be an aurora tonight?
 *
 * Every 15 minutes, the planetary K-index from NOAA's Space Weather
 * Prediction Center into the `kp` ring (three days of it, for the chart).
 * At AURORA_ALERT_KP or more — a variable, 5 by default, the start of a
 * geomagnetic storm — it messages the crew on Slack, at most once every three
 * hours.
 *
 * The Slack message goes through a real credential (`slack:crew` on the
 * Credentials tab) and `ctx.slack`, exactly as on a production runner. The
 * demo's sandbox answers instead of Slack, and the Outbox view keeps a copy.
 */

defineCredential("slack", "crew");

const STORM = ["", "", "", "", "", "G1 minor", "G2 moderate", "G3 strong", "G4 severe", "G5 extreme"];

export default defineWorkflow({
  name: "aurora-watch",
  description: "Every 15 minutes: the planetary K-index from NOAA, and a Slack alert when a geomagnetic storm could light up the sky.",
  trigger: cron("*/15 * * * *", { tz: "UTC" }),
  retries: 2,
  retryDelayMs: 10_000,
  timeoutMs: 60_000,

  async run(ctx) {
    const reading = await ctx.step("read the K-index", async () => {
      const series = await ctx.http.get<{ time_tag: string; estimated_kp: number }[]>(
        "https://services.swpc.noaa.gov/json/planetary_k_index_1m.json",
        { timeoutMs: 20_000 },
      );
      const last = series.at(-1);
      if (!last) throw new Error("NOAA returned an empty K-index series");
      return { kp: Number(last.estimated_kp.toFixed(2)), at: Date.parse(`${last.time_tag}Z`) };
    });

    const now = Date.now();
    const slot = slotOf(now, 15 * 60_000, 288);
    await ctx.step("store in the 3-day ring", async () => {
      ringWrite(ctx.table("kp"), String(slot), { kp: reading.kp, seen_at: now });
      return { slot };
    });

    const threshold = Number(process.env.AURORA_ALERT_KP ?? 5);
    const level = STORM[Math.min(9, Math.floor(reading.kp))] ?? "";
    if (reading.kp < threshold) return { kp: reading.kp, storm: false, threshold };
    if (await ctx.state.get("alerted")) return { kp: reading.kp, storm: true, alerted: "within the last 3 hours already" };
    await ctx.state.set("alerted", true, { ttlSeconds: 3 * 3600 });

    const channel = process.env.SLACK_CHANNEL ?? "#mission-control";
    const text = `🌌 Geomagnetic storm: Kp ${reading.kp}${level ? ` (${level})` : ""}. Aurora possible well beyond the polar circles tonight — look north (or south).`;
    const sent = await ctx.step("tell the crew on Slack", async () => {
      const r = await ctx.slack.send(channel, text);
      keepCopy(ctx, "aurora-watch", "slack", channel, text);
      return { ts: r.ts };
    });
    await ctx.run("broadcast", { kind: "aurora", tone: "warn", headline: text, source: "aurora-watch" });
    return { kp: reading.kp, storm: true, slack: sent.ts };
  },
});
