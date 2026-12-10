import { cron, defineWorkflow } from "../../../src/core/define.ts";
import { ringWrite, slotOf } from "./_ring.ts";

/**
 * Markets — a price alarm that remembers.
 *
 * Every ten minutes: BTC, ETH and SOL from CoinGecko into the `prices` ring.
 * The interesting part is `ctx.state`: each coin keeps its last hour of
 * prices between runs, so the workflow can say "SOL moved 2.3% in the last
 * hour" — something no single run could know. `state.update` does the
 * read-modify-write in one go, so two overlapping runs could not lose a price.
 *
 * A swing of CRYPTO_SWING_PERCENT (a variable, 1.5%) or more inside the hour goes to the live feed, once per
 * coin per hour.
 */

const COINS = { bitcoin: "BTC", ethereum: "ETH", solana: "SOL" } as const;
type Id = keyof typeof COINS;
/** A variable on the Variables tab, so changing it is a save, not a deploy. */
const swing = () => Number(process.env.CRYPTO_SWING_PERCENT ?? 1.5);
const HOUR = 3_600_000;

export default defineWorkflow({
  name: "crypto-pulse",
  description: "Every 10 minutes: BTC, ETH and SOL prices, and an alert when one swings 1.5% inside an hour.",
  trigger: cron("*/10 * * * *", { tz: "UTC" }),
  retries: 2,
  retryDelayMs: 15_000,
  timeoutMs: 90_000,

  async run(ctx) {
    const quote = await ctx.step("fetch prices", () =>
      ctx.http.get<Record<Id, { usd: number; usd_24h_change: number }>>(
        "https://api.coingecko.com/api/v3/simple/price",
        {
          query: { ids: Object.keys(COINS).join(","), vs_currencies: "usd", include_24hr_change: true },
          timeoutMs: 15_000,
        },
      ),
    );

    const now = Date.now();
    const slot = slotOf(now, 600_000, 144);

    await ctx.step("store in the 24-hour ring", async () => {
      for (const [id, coin] of Object.entries(COINS) as [Id, string][]) {
        const q = quote[id];
        if (!q) continue;
        ringWrite(ctx.table("prices"), `${coin}:${slot}`, {
          coin,
          usd: q.usd,
          change_24h: Number(q.usd_24h_change.toFixed(2)),
          seen_at: now,
        });
      }
      return { slot };
    });

    const swings = await ctx.step("look for a swing", async () => {
      const found: { coin: string; move: number; from: number; to: number }[] = [];
      for (const [id, coin] of Object.entries(COINS) as [Id, string][]) {
        const price = quote[id]?.usd;
        if (!price) continue;
        // The last hour of this coin's prices, kept across runs.
        const window = await ctx.state.update<{ t: number; p: number }[]>(`hour:${coin}`, (prev) =>
          [...(prev ?? []), { t: now, p: price }].filter((s) => now - s.t <= HOUR),
        );
        const oldest = window[0]!;
        const move = ((price - oldest.p) / oldest.p) * 100;
        if (Math.abs(move) >= swing() && window.length > 1) found.push({ coin, move, from: oldest.p, to: price });
      }
      return found;
    });

    for (const s of swings) {
      if (await ctx.state.get(`alerted:${s.coin}`)) continue;
      await ctx.state.set(`alerted:${s.coin}`, true, { ttlSeconds: 3600 });
      const up = s.move > 0;
      await ctx.run("broadcast", {
        kind: "market",
        tone: up ? "good" : "bad",
        headline: `${up ? "📈" : "📉"} ${s.coin} ${up ? "up" : "down"} ${Math.abs(s.move).toFixed(1)}% in the last hour`,
        detail: `$${s.from.toLocaleString("en")} → $${s.to.toLocaleString("en")}`,
        source: "crypto-pulse",
      });
    }

    return Object.fromEntries(
      (Object.entries(COINS) as [Id, string][]).map(([id, coin]) => [coin, quote[id]?.usd ?? null]),
    );
  },
});
