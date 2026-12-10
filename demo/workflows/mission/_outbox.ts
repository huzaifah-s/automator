import type { TableClient } from "../../../src/core/define.ts";

/**
 * Keeps a copy of a message the demo sent, for the Outbox view. The send
 * itself went through `ctx.slack` / `ctx.telegram` / `ctx.discord` like on any
 * runner; the demo's sandbox answered it instead of the platform, so without
 * this copy nobody could read what would have arrived.
 */
export function keepCopy(
  ctx: { table(name: string): TableClient; runId: string },
  workflow: string,
  platform: "slack" | "telegram" | "discord",
  channel: string,
  text: string,
): void {
  ctx.table("outbox").insert({
    platform,
    channel,
    text: text.slice(0, 2000),
    workflow,
    run_url: `/runs/${ctx.runId}`,
    at: Date.now(),
  });
}
