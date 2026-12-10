import { datetime, defineTable, enumOf, real, text } from "../../../src/core/define.ts";

/**
 * Crypto prices every ten minutes for the last day — a ring like `iss_track`,
 * keyed by coin and ten-minute slot, so it holds at most 144 rows a coin.
 */
export default defineTable({
  name: "prices",
  description: "BTC, ETH and SOL in USD every ten minutes, for the last 24 hours (a ring).",
  columns: {
    slot_key: text({ label: "Slot", help: "coin:slot — which ten-minute slot of the day ring this row is." }),
    coin: enumOf(["BTC", "ETH", "SOL"], { label: "Coin" }),
    usd: real({ label: "Price (USD)" }),
    change_24h: real({ label: "24h change (%)" }),
    seen_at: datetime({ label: "Seen" }),
  },
  dedupe: "slot_key",
  order: { column: "seen_at", direction: "desc" },
});
