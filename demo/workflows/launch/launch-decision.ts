import { z } from "zod";
import { defineWorkflow, webhook } from "../../../src/core/define.ts";

/**
 * Launch control, half two — somebody clicked Go (or Scrub).
 *
 * Three things this run shows that are easy to miss elsewhere:
 *
 * - **A claim that cannot be won twice.** `state.shared.update` flips the
 *   approval from pending in one synchronous step, so two people clicking Go
 *   at once get one launch and one "already decided". The claim's result is
 *   returned *from the step*, so a retry reads it back from the checkpoint
 *   instead of re-deciding.
 * - **Retries that skip what already worked.** Ignition fails now and then
 *   (it is a rocket). The workflow retries once, and the retry starts at
 *   ignition: the countdown steps above it are replayed from their
 *   checkpoints, not run again. The run page marks them as reused.
 * - **Resume.** When the retry fails too, the run fails and the launch sits
 *   at "counting down". Open the failed run and press Resume: a new run
 *   starts at ignition, with everything before it taken from the failed one.
 *
 * GET, `secret: false` and `sync`, because the caller is a person clicking a
 * link — see "Links a human clicks" in the README.
 */

const query = z.object({
  id: z.string().uuid("that is not a launch id"),
  decision: z.enum(["go", "scrub"]),
});

interface Approval {
  status: "pending" | "go" | "scrub";
  mission: string;
  payload: string;
  rowId: string;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const between = (lo: number, hi: number) => Math.round(lo + Math.random() * (hi - lo));

export default defineWorkflow<z.infer<typeof query>>({
  name: "launch-decision",
  description: "Behind each launch's Go / Scrub link: claims the decision once, then counts down — and sometimes needs a retry.",
  trigger: webhook("launch-decision", { method: "GET", schema: query, respond: "sync", secret: false }),
  onOverlap: "queue",
  retries: 1,
  retryDelayMs: 1_500,
  timeoutMs: 60_000,

  async run(ctx) {
    if (!ctx.input?.id) {
      return { decided: false, why: "Run now has no launch to decide — press Go or Scrub on Mission control instead." };
    }
    const { id, decision } = ctx.input;
    const key = `launch:${id}`;

    const claim = await ctx.step(
      "claim the decision",
      async () => {
        const before = await ctx.state.shared.get<Approval>(key);
        if (!before) return { won: false as const, why: "unknown or expired — the pad has been cleared" };
        let won: Approval | null = null;
        const after = await ctx.state.shared.update<Approval>(
          key,
          (cur) => {
            if (!cur || cur.status !== "pending") return cur ?? before;
            won = cur;
            return { ...cur, status: decision };
          },
          { ttlSeconds: 6 * 3600 },
        );
        return won
          ? { won: true as const, mission: (won as Approval).mission, payload: (won as Approval).payload, rowId: (won as Approval).rowId }
          : { won: false as const, why: `already decided: ${after.status}` };
      },
      { input: { id, decision } },
    );

    if (!claim.won) return { decided: false, why: claim.why };

    const launches = ctx.table("launches");

    if (decision === "scrub") {
      await ctx.step("stand down", async () => {
        launches.update(claim.rowId, {
          status: "scrubbed",
          outcome: "Scrubbed by a visitor. Rockets are patient.",
          go_url: null,
          scrub_url: null,
          decided_at: Date.now(),
          run_url: `/runs/${ctx.runId}`,
        });
      });
      await ctx.run("broadcast", {
        kind: "launch",
        tone: "warn",
        headline: `✋ ${claim.mission} scrubbed`,
        detail: `${claim.payload} stays on the ground for now.`,
        source: "launch-decision",
      });
      return { decided: true, mission: claim.mission, result: "scrubbed" };
    }

    await ctx.step("T-10:00 · go for launch", async () => {
      launches.update(claim.rowId, {
        status: "counting down",
        go_url: null,
        scrub_url: null,
        decided_at: Date.now(),
        run_url: `/runs/${ctx.runId}`,
      });
      await wait(900);
      return { range: "green", flight_termination: "armed", crew_access_arm: "retracted" };
    });

    await ctx.step("T-05:00 · fuel load complete", async () => {
      await wait(1_100);
      return { lox: "100%", rp1: "100%", helium: `${between(4300, 4500)} psi` };
    });

    await ctx.step("T-00:10 · ignition", async () => {
      await wait(800);
      // A first attempt fails two times in five; a retry, one in three. The
      // runner's retry and the Resume button are the whole point of the step.
      const odds = ctx.attempt === 1 ? 0.4 : 0.33;
      if (Math.random() < odds) {
        throw new Error(`Igniter ${between(1, 9)} did not light — recycling the count`);
      }
      return { engines: "9 of 9 nominal", thrust: `${between(7500, 7700)} kN` };
    });

    const orbit = await ctx.step("T+08:30 · orbit", async () => {
      await wait(1_000);
      const perigee = between(380, 520);
      return { perigee_km: perigee, apogee_km: perigee + between(2, 30), inclination_deg: 51.6 };
    });

    await ctx.step("log the flight", async () => {
      launches.update(claim.rowId, {
        status: "in orbit",
        outcome: `Orbit ${orbit.perigee_km} × ${orbit.apogee_km} km${ctx.attempt > 1 ? " — after an igniter recycle" : ""}`,
        run_url: `/runs/${ctx.runId}`,
      });
    });

    await ctx.run("broadcast", {
      kind: "launch",
      tone: "good",
      headline: `🛰️ ${claim.mission} is in orbit`,
      detail: `${claim.payload} at ${orbit.perigee_km} × ${orbit.apogee_km} km.`,
      source: "launch-decision",
    });

    return { decided: true, mission: claim.mission, result: "in orbit", orbit, attempt: ctx.attempt };
  },
});
