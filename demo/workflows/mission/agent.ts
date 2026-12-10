import { defineAgent, startWorkflow, table, ToolRefusal, type AgentTool } from "../../../src/core/define.ts";
import { query, turnAway } from "../guestbook/_rules.ts";

/**
 * Mission control — the demo's own AI agent.
 *
 * A set of tools over the demo's tables, with its rules inside the tools: a
 * model picks which to call and cannot change what one does. Two things
 * drive it on this demo, and there is no loop in the runner — whatever
 * connects is the loop:
 *
 * - **Your Claude**, over MCP, with the public token on the MCP tab.
 * - **daily-briefing**, a workflow that calls the tools in-process
 *   (`agentTools`) and writes the morning briefing from what they return.
 *
 * The two write tools go through the same doors a visitor does: signing
 * checks the guestbook's own schema and filter before it starts the run, and
 * a launch decision starts launch-decision with the launch's approval id —
 * which still refuses a second decision.
 */

const HOUR = 3_600_000;
const ago = (ms: number) => {
  const m = Math.round((Date.now() - ms) / 60_000);
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};
const when = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const num = (v: unknown, fallback: number, max: number) =>
  Math.min(max, Math.max(1, Math.round(Number(v ?? fallback) || fallback)));

const tools: AgentTool[] = [
  {
    name: "whats_happening",
    description: "One-screen summary: the ISS, the day's earthquakes, Bitcoin, space weather, the next real launch, the demo's launch pad and the weather extremes.",
    access: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run() {
      const lines: string[] = [];
      const iss = table("iss_track").query({ order: { column: "seen_at", direction: "desc" }, limit: 1 })[0];
      if (iss) {
        lines.push(`ISS: over ${iss.over}, ${Number(iss.speed_kmh).toLocaleString("en")} km/h, ${iss.altitude_km} km up (${ago(Number(iss.seen_at))}).`);
      }
      const quakes = table("quakes").query({
        where: [{ column: "occurred_at", op: ">=", value: Date.now() - 24 * HOUR }],
        order: { column: "magnitude", direction: "desc" },
        limit: 500,
      });
      if (quakes[0]) lines.push(`Earthquakes, last 24h: ${quakes.length} of M2.5+; strongest M${quakes[0].magnitude} ${quakes[0].place}.`);
      const btc = table("prices").query({
        where: [{ column: "coin", op: "=", value: "BTC" }],
        order: { column: "seen_at", direction: "desc" },
        limit: 1,
      })[0];
      if (btc) lines.push(`Bitcoin: $${Number(btc.usd).toLocaleString("en")} (${btc.change_24h}% in 24h).`);
      const kp = table("kp").query({ order: { column: "seen_at", direction: "desc" }, limit: 1 })[0];
      if (kp) lines.push(`Space weather: Kp ${kp.kp}${Number(kp.kp) >= 5 ? " — a geomagnetic storm, aurora likely" : " — quiet"}.`);
      const next = table("rockets").query({
        where: [{ column: "net", op: ">", value: Date.now() }],
        order: { column: "net", direction: "asc" },
        limit: 1,
      })[0];
      if (next) lines.push(`Next real launch: ${next.name} (${next.rocket}) from ${next.location}, ${when(Number(next.net))}, status ${next.status}.`);
      const waiting = table("launches").count({ where: [{ column: "status", op: "=", value: "awaiting go" }] });
      lines.push(`Demo launch pad: ${waiting} rocket(s) waiting for a go/scrub decision.`);
      const temps = table("weather").query({ order: { column: "temp_c", direction: "desc" }, limit: 100 });
      if (temps[0]) lines.push(`Weather: hottest ${temps[0].city} ${temps[0].temp_c}°C, coldest ${temps.at(-1)!.city} ${temps.at(-1)!.temp_c}°C.`);
      return lines.join("\n");
    },
  },
  {
    name: "earthquakes",
    description: "Earthquakes from the USGS feed: at least min_magnitude (default 4.5), within the last hours (default 24, max 72), strongest first.",
    access: "read",
    inputSchema: {
      type: "object",
      properties: {
        min_magnitude: { type: "number", description: "Default 4.5" },
        hours: { type: "number", description: "Default 24, at most 72" },
        limit: { type: "number", description: "Default 10, at most 50" },
      },
      additionalProperties: false,
    },
    run(args) {
      const min = typeof args.min_magnitude === "number" ? args.min_magnitude : 4.5;
      const rows = table("quakes").query({
        where: [
          { column: "occurred_at", op: ">=", value: Date.now() - num(args.hours, 24, 72) * HOUR },
          { column: "magnitude", op: ">=", value: min },
        ],
        order: { column: "magnitude", direction: "desc" },
        limit: num(args.limit, 10, 50),
      });
      return rows.length
        ? rows
            .map((q) => `M${q.magnitude} · ${q.place} · ${q.depth_km} km deep · ${ago(Number(q.occurred_at))}${q.tsunami ? " · tsunami flag" : ""}`)
            .join("\n")
        : `No M${min}+ earthquakes in that window.`;
    },
  },
  {
    name: "rocket_launches",
    description: "Real orbital launches coming up worldwide (Launch Library 2): time, name, rocket, site, status.",
    access: "read",
    inputSchema: { type: "object", properties: { limit: { type: "number", description: "Default 8, at most 20" } }, additionalProperties: false },
    run(args) {
      const rows = table("rockets").query({
        where: [{ column: "net", op: ">", value: Date.now() - 6 * HOUR }],
        order: { column: "net", direction: "asc" },
        limit: num(args.limit, 8, 20),
      });
      return rows.length
        ? rows
            .map((r) => `${when(Number(r.net))} · ${r.name} · ${r.rocket} · ${r.location} · ${r.status}${r.probability ? ` · weather ${r.probability}% go` : ""}`)
            .join("\n")
        : "No launches recorded yet — rocket-schedule runs hourly.";
    },
  },
  {
    name: "weather",
    description: "Current weather and air quality: one city by name, or with no city the hottest, coldest and worst-air of the 35 cities watched.",
    access: "read",
    inputSchema: { type: "object", properties: { city: { type: "string" } }, additionalProperties: false },
    run(args) {
      const rows = table("weather").query({ limit: 100 });
      const fmt = (r: Record<string, unknown>) =>
        `${r.city} (${r.region}): ${r.temp_c}°C, ${r.sky}, wind ${r.wind_kmh} km/h${r.aqi !== null ? `, US AQI ${r.aqi}` : ""}${r.is_day ? "" : ", night"}`;
      if (typeof args.city === "string" && args.city.trim()) {
        const want = args.city.trim().toLowerCase();
        const hit = rows.find((r) => String(r.city).toLowerCase().includes(want));
        return hit ? fmt(hit) : `Not one of the watched cities. Watched: ${rows.map((r) => r.city).join(", ")}.`;
      }
      const byTemp = [...rows].sort((a, b) => Number(b.temp_c) - Number(a.temp_c));
      const byAir = rows.filter((r) => r.aqi !== null).sort((a, b) => Number(b.aqi) - Number(a.aqi));
      const picks = [byTemp[0], byTemp.at(-1), byAir[0]].filter((r): r is NonNullable<typeof r> => Boolean(r));
      return picks.length ? picks.map(fmt).join("\n") : "No weather yet.";
    },
  },
  {
    name: "guestbook",
    description: "The latest guestbook signatures.",
    access: "read",
    inputSchema: { type: "object", properties: { limit: { type: "number", description: "Default 10, at most 30" } }, additionalProperties: false },
    run(args) {
      const rows = table("guestbook").query({ order: { column: "signed_at", direction: "desc" }, limit: num(args.limit, 10, 30) });
      return rows.length
        ? rows.map((r) => `${r.mood} ${r.name}${r.from_place ? ` (${r.from_place})` : ""}: ${r.message}`).join("\n")
        : "Nobody has signed yet.";
    },
  },
  {
    name: "sign_guestbook",
    description: "Signs the guestbook. Same rules as the form: a name (max 40), a message (2–240), an optional place (max 40); no links.",
    access: "write",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, message: { type: "string" }, from: { type: "string" } },
      required: ["name", "message"],
      additionalProperties: false,
    },
    async run(args) {
      const parsed = query.safeParse({ ...args, from: args.from ?? "via Claude" });
      if (!parsed.success) {
        throw new ToolRefusal(
          parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
          "the signature did not pass the guestbook's schema",
        );
      }
      const why = turnAway(parsed.data);
      if (why) throw new ToolRefusal(why, why);
      const out = await startWorkflow("guestbook", parsed.data);
      const reply = (out.result as { reply?: string } | undefined)?.reply;
      return `Signed (${out.status}). Run: /runs/${out.runId}${reply ? `\nThe book replied: ${reply}` : ""}`;
    },
  },
  {
    name: "decide_launch",
    description: "Go or scrub a rocket waiting on the demo's (pretend) launch pad. Without a mission name, decides the newest one waiting.",
    access: "write",
    inputSchema: {
      type: "object",
      properties: { decision: { type: "string", enum: ["go", "scrub"] }, mission: { type: "string" } },
      required: ["decision"],
      additionalProperties: false,
    },
    async run(args) {
      if (args.decision !== "go" && args.decision !== "scrub") throw new ToolRefusal("decision is go or scrub", "a decision that is not go or scrub");
      const waiting = table("launches").query({
        where: [{ column: "status", op: "=", value: "awaiting go" }],
        order: { column: "requested_at", direction: "desc" },
        limit: 10,
      });
      const want = typeof args.mission === "string" ? args.mission.toLowerCase() : "";
      const pick = want ? waiting.find((l) => String(l.mission).toLowerCase().includes(want)) : waiting[0];
      if (!pick) {
        return waiting.length
          ? `No waiting launch matches "${String(args.mission)}". Waiting: ${waiting.map((l) => l.mission).join(", ")}.`
          : "Nothing is waiting on the pad. launch-request rolls one out every two hours.";
      }
      const id = new URL(String(pick.go_url), "http://demo.invalid").searchParams.get("id");
      if (!id) throw new ToolRefusal("that launch has no approval id", "a launch row without an approval id");
      const out = await startWorkflow("launch-decision", { id, decision: args.decision });
      const said = out.result ? JSON.stringify(out.result) : (out.error?.message ?? "");
      return `${pick.mission}: ${args.decision} → run ${out.status}. ${said}\nRun: /runs/${out.runId}`;
    },
  },
];

export default defineAgent({
  name: "mission-control",
  label: "Mission control",
  description: "Reads the demo's live tables (ISS, quakes, launches, weather, guestbook); can sign the guestbook and go or scrub a launch.",
  instructions:
    "You are mission control for a public demo of automator, a code-first automation runner. " +
    "Everything your tools read was written minutes ago by workflows calling public APIs. " +
    "Start with whats_happening. Be brief and specific; give times in UTC. " +
    "Before signing the guestbook or deciding a launch, say what you are about to do. " +
    "Paths that start with /runs/ are run pages on this demo; give them as they are.",
  tools,
  profiles: { briefing: ["whats_happening", "rocket_launches", "earthquakes", "weather"] },
});
