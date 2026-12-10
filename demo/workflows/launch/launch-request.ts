import { cron, defineWorkflow } from "../../../src/core/define.ts";

/**
 * Launch control, half one — a rocket on the pad, waiting for a human.
 *
 * This is the README's approval-gate pattern with something to approve.
 * There is no Wait node: this run checks the real weather at Cape Canaveral,
 * writes the launch with a Go and a Scrub link, parks the decision in
 * `ctx.state.shared` under a random id with a six-hour TTL — and finishes.
 * Nothing is left running. Whoever clicks a link starts `launch-decision`,
 * which claims the id and flies (or doesn't).
 *
 * Every two hours on its own, or press Run now. It keeps at most three
 * rockets waiting, so holding the button down builds a queue, not a pile.
 */

const BIRDS = ["Kestrel", "Osprey", "Heron", "Swift", "Condor", "Merlin", "Petrel", "Tern", "Kite", "Shrike", "Falcon", "Harrier"];
const PAYLOADS = [
  "a weather satellite",
  "a swarm of 24 cubesats",
  "a lunar lander",
  "a space telescope",
  "a cargo capsule for the ISS",
  "an asteroid sampler",
  "a solar sail",
  "a crew of three",
];
const pick = <T>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)]!;

/** WMO weather codes, as far as a launch director cares. */
function sky(code: number): string {
  if (code >= 95) return "thunderstorms";
  if (code >= 71 && code <= 77) return "snow (in Florida?)";
  if (code >= 51 && code <= 82) return "rain";
  if (code >= 45 && code <= 48) return "fog";
  if (code === 3) return "overcast";
  if (code >= 1) return "partly cloudy";
  return "clear";
}

const MAX_WAITING = 3;
const DECIDE_WITHIN_S = 6 * 3600;

export default defineWorkflow({
  name: "launch-request",
  description: "Puts a pretend rocket on the pad with the real Cape Canaveral weather, and waits for someone to click Go.",
  trigger: cron("41 */2 * * *", { tz: "UTC" }),
  retries: 1,
  timeoutMs: 45_000,

  async run(ctx) {
    const launches = ctx.table("launches");

    const expired = await ctx.step("expire launches nobody decided", async () => {
      const stale = launches.query({
        where: [
          { column: "status", op: "=", value: "awaiting go" },
          { column: "requested_at", op: "<", value: Date.now() - DECIDE_WITHIN_S * 1000 },
        ],
      });
      for (const row of stale) launches.update(String(row.id), { status: "expired", go_url: null, scrub_url: null });
      return stale.length;
    });

    const waiting = launches.count({ where: [{ column: "status", op: "=", value: "awaiting go" }] });
    if (waiting >= MAX_WAITING) {
      return {
        skipped: `${waiting} rockets are already waiting on a go — decide one on Mission control first`,
        expired,
      };
    }

    const weather = await ctx.step("check the weather at the Cape", () =>
      ctx.http.get<{ current: { wind_speed_10m: number; wind_gusts_10m: number; weather_code: number; cloud_cover: number; temperature_2m: number } }>(
        "https://api.open-meteo.com/v1/forecast",
        {
          query: {
            latitude: 28.4,
            longitude: -80.6,
            current: "wind_speed_10m,wind_gusts_10m,weather_code,cloud_cover,temperature_2m",
          },
          timeoutMs: 10_000,
        },
      ),
    );

    const w = weather.current;
    const advice = await ctx.step("range advice", async () => {
      if (w.weather_code >= 95) return "HOLD — lightning in the area";
      if (w.wind_gusts_10m > 55 || w.wind_speed_10m > 40) return "HOLD — upper winds out of limits";
      if (w.weather_code >= 51 && w.weather_code <= 82) return "GO, with caution — rain on the pad";
      return "GO — weather is green";
    }, { input: w });

    const mission = `${pick(BIRDS)}-${Math.floor(Math.random() * 90) + 10}`;
    const payload = pick(PAYLOADS);

    const approval = await ctx.step("open the go / no-go poll", async () => {
      // The id is the credential: whoever holds it decides. A CSPRNG uuid, as
      // the README's approval pattern says, even on a demo where the links are
      // on a public page — so the code is the code you would copy.
      const id = crypto.randomUUID();
      const { row } = launches.insert({
        mission,
        payload,
        status: "awaiting go",
        wind_kmh: w.wind_speed_10m,
        sky: `${sky(w.weather_code)}, ${w.cloud_cover}% cloud, ${Math.round(w.temperature_2m)}°C`,
        advice,
        go_url: `/hooks/launch-decision?id=${id}&decision=go`,
        scrub_url: `/hooks/launch-decision?id=${id}&decision=scrub`,
        requested_at: Date.now(),
      });
      await ctx.state.shared.set(
        `launch:${id}`,
        { status: "pending", mission, payload, rowId: String(row.id) },
        { ttlSeconds: DECIDE_WITHIN_S },
      );
      return { id, rowId: String(row.id) };
    });

    await ctx.run("broadcast", {
      kind: "launch",
      headline: `🚀 ${mission} is on the pad with ${payload} — awaiting a go`,
      detail: `Range says: ${advice}. Decide on Mission control.`,
      source: "launch-request",
    });

    return {
      mission,
      payload,
      advice,
      go: `/hooks/launch-decision?id=${approval.id}&decision=go`,
      scrub: `/hooks/launch-decision?id=${approval.id}&decision=scrub`,
      expired,
    };
  },
});
