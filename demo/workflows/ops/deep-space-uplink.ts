import { cron, defineWorkflow } from "../../../src/core/define.ts";
import { ringWrite, slotOf } from "../live/_ring.ts";

/**
 * Reliability — a downlink that drops, on purpose. (A simulation.)
 *
 * Every ten minutes a pretend Deep Space Network dish listens to one probe.
 * The downlink step loses lock with probability UPLINK_PACKET_LOSS (a
 * variable, 0.35), and when it does the step throws. What happens next is
 * the point:
 *
 * - The workflow has `retries: 2`. The retry starts *at the downlink*: the
 *   dish-pointing and carrier steps above it are replayed from their
 *   checkpoints, not run again — the run page marks them as reused.
 * - About one run in twenty fails all three attempts. It shows up red on the
 *   Executions tab. Open it: **Resume** starts a new run at the downlink,
 *   with the steps before it taken from the failed one; **Replay** runs the
 *   whole thing again from the same input.
 *
 * Distances are approximate and the telemetry is made up; the retries,
 * checkpoints and failures are the real thing.
 */

const PROBES = [
  { name: "Voyager 1", au: 170.2 },
  { name: "Voyager 2", au: 142.5 },
  { name: "New Horizons", au: 62.1 },
  { name: "Juno", au: 5.1 },
  { name: "Parker Solar Probe", au: 0.9 },
  { name: "JWST", au: 0.01 },
] as const;
// Goldstone, Madrid and Canberra are 120° apart, so one of them always has the sky.
const DISHES = ["Canberra DSS-43", "Madrid DSS-63", "Goldstone DSS-14"] as const;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const between = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

export default defineWorkflow({
  name: "deep-space-uplink",
  description: "Every 10 minutes (simulated): a dish listens to a deep-space probe, and the downlink drops often enough to show retries, checkpoints and Resume.",
  trigger: cron("*/10 * * * *", { tz: "UTC" }),
  retries: 2,
  retryDelayMs: 4_000,
  timeoutMs: 60_000,

  async run(ctx) {
    const pass = await ctx.step("pick the probe", async () => {
      const slot = Math.floor(Date.now() / 600_000);
      const probe = PROBES[slot % PROBES.length]!;
      const dish = DISHES[Math.floor(new Date().getUTCHours() / 8)]!;
      return { probe: probe.name, au: probe.au, dish, lightHours: Number(((probe.au * 499) / 3600).toFixed(2)) };
    });

    await ctx.step(`point ${pass.dish} at ${pass.probe}`, async () => {
      await wait(between(400, 1200));
      return { elevation: `${between(18, 82).toFixed(1)}°`, azimuth: `${between(0, 360).toFixed(1)}°` };
    });

    const lock = await ctx.step("acquire the carrier", async () => {
      await wait(between(200, 700));
      // Fainter with distance: the inverse-square law, roughly, in dBm.
      return { signalDbm: Number((-120 - 20 * Math.log10(Math.max(pass.au, 0.01) * 10) + between(-3, 3)).toFixed(1)) };
    });

    const packets = await ctx.step("downlink telemetry", async () => {
      const total = Math.round(between(800, 4000));
      await wait(between(600, 1800));
      const loss = Number(process.env.UPLINK_PACKET_LOSS ?? 0.35);
      if (Math.random() < loss) {
        const at = Math.round(between(50, total - 50));
        throw new Error(
          `Lost lock at packet ${at} of ${total}: ${pass.probe} is ${pass.lightHours} light-hours out and the carrier was ${lock.signalDbm} dBm (attempt ${ctx.attempt})`,
        );
      }
      return { total };
    });

    const frames = await ctx.step("decode frames", async () => {
      await wait(between(150, 500));
      return { frames: Math.round(packets.total / 8), bitErrors: Math.round(between(0, 12)) };
    });

    await ctx.step("log the pass", async () => {
      const now = Date.now();
      ringWrite(ctx.table("uplinks"), String(slotOf(now, 600_000, 432)), {
        probe: pass.probe,
        station: pass.dish,
        light_hours: pass.lightHours,
        attempts: ctx.attempt,
        packets: packets.total,
        signal_dbm: lock.signalDbm,
        outcome: ctx.attempt > 1 ? `received on attempt ${ctx.attempt}` : "received first time",
        run_url: `/runs/${ctx.runId}`,
        seen_at: now,
      });
      return { logged: true };
    });

    return { probe: pass.probe, dish: pass.dish, attempt: ctx.attempt, packets: packets.total, ...frames };
  },
});
