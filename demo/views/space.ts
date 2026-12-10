import { defineView, map, note, rows, series, stats, type MapPoint, type Tone } from "../../src/core/define.ts";

/**
 * Space — real rockets, the sky's mood, and the station overhead.
 *
 * Reads `rockets` (rocket-schedule, hourly from Launch Library 2), `kp`
 * (aurora-watch, every 15 minutes from NOAA), `iss_track` (iss-tracker) and
 * `uplinks` (deep-space-uplink, a simulation that fails on purpose).
 */

const HOUR = 3_600_000;
const countdown = (ms: number, now: number) => {
  const d = ms - now;
  if (d < 0) return `${Math.round(-d / HOUR)}h ago`;
  const h = Math.floor(d / HOUR);
  const m = Math.round((d % HOUR) / 60_000);
  return h >= 48 ? `in ${Math.round(h / 24)} days` : h ? `in ${h}h ${m}m` : `in ${m} min`;
};
const statusTone = (s: string): Tone =>
  s === "Success" ? "good" : s === "Go" ? "warn" : s.includes("Failure") ? "bad" : "plain";
const kpTone = (kp: number): Tone => (kp >= 7 ? "bad" : kp >= 5 ? "warn" : kp >= 4 ? "plain" : "good");

export default defineView({
  name: "space",
  title: "Space",
  description: "Every real rocket launch coming up, every pad on the map, space weather, and a deep-space uplink that drops.",
  refresh: 30,

  async load(ctx) {
    const now = ctx.now;
    const rockets = ctx.table("rockets").query({
      where: [{ column: "net", op: ">=", value: now - 24 * HOUR }],
      order: { column: "net", direction: "asc" },
      limit: 30,
    });
    const next = rockets.find((r) => Number(r.net) > now);
    const kp = ctx.table("kp").query({ order: { column: "seen_at", direction: "desc" }, limit: 288 });
    const kpNow = kp[0] ? Number(kp[0].kp) : null;
    const kpByHour = ctx.sql(
      `SELECT CAST(seen_at / ${3 * HOUR} AS INTEGER) AS h, MAX(kp) AS kp
         FROM ${ctx.from("kp")}
        WHERE seen_at >= ? AND deleted_at IS NULL
        GROUP BY h ORDER BY h`,
      now - 3 * 24 * HOUR,
    ) as { h: number; kp: number }[];
    const iss = ctx.table("iss_track").query({ order: { column: "seen_at", direction: "desc" }, limit: 1 })[0];
    const passes = ctx.table("uplinks").query({ order: { column: "seen_at", direction: "desc" }, limit: 8 });
    const retried = passes.filter((p) => Number(p.attempts) > 1).length;

    // One dot per pad, sized by how many launches it has coming.
    const pads = new Map<string, { lat: number; lon: number; names: string[]; soonest: number }>();
    for (const r of rockets) {
      if (Number(r.net) < now) continue;
      const key = `${r.pad}|${r.location}`;
      const p = pads.get(key) ?? { lat: Number(r.lat), lon: Number(r.lon), names: [], soonest: Number(r.net) };
      p.names.push(String(r.name));
      p.soonest = Math.min(p.soonest, Number(r.net));
      pads.set(key, p);
    }
    const points: MapPoint[] = [...pads.entries()].map(([key, p]) => ({
      lat: p.lat,
      lon: p.lon,
      label: `${key.split("|")[1]} · ${p.names.length} launch${p.names.length === 1 ? "" : "es"} · next ${countdown(p.soonest, now)}: ${p.names[0]}`,
      size: Math.min(4, 1 + p.names.length),
      tone: next && p.soonest === Number(next.net) ? "warn" : "plain",
      pulse: Boolean(next && p.soonest === Number(next.net)),
    }));
    if (iss) {
      points.push({ lat: Number(iss.lat), lon: Number(iss.lon), label: `ISS · over ${iss.over}`, size: 2, tone: "good", pulse: true });
    }

    return [
      stats([
        {
          label: "Next launch",
          value: next ? countdown(Number(next.net), now) : "—",
          sub: next ? `${next.name} · ${next.location}` : "rocket-schedule runs at :23 every hour",
          tone: "warn",
        },
        { label: "On the calendar", value: String(rockets.filter((r) => Number(r.net) > now).length), sub: "orbital launches, worldwide" },
        {
          label: "Planetary Kp",
          value: kpNow === null ? "—" : kpNow.toFixed(1),
          sub: kpNow === null ? "first reading within 15 min" : kpNow >= 5 ? "geomagnetic storm — aurora likely" : "quiet sky",
          tone: kpNow === null ? "plain" : kpTone(kpNow),
        },
        {
          label: "Deep-space passes",
          value: `${passes.length - retried}/${passes.length}`,
          sub: `first try; ${retried} needed a retry`,
          tone: retried ? "warn" : "good",
        },
      ]),

      map({
        title: "Launch sites",
        note: "Every pad with an orbital launch coming up (Launch Library 2); the pulsing amber one flies next. Green: the ISS.",
        points,
        empty: "rocket-schedule fills this within the hour — or press Run now on it.",
      }),

      rows({
        title: "The launch calendar",
        note: "Real launches, refreshed hourly. When one reaches orbit, or is go within the hour, the live feed hears about it.",
        columns: [
          { key: "when", label: "When", mono: true },
          { key: "name", label: "Launch" },
          { key: "rocket", label: "Rocket" },
          { key: "where", label: "From" },
          { key: "status", label: "Status" },
        ],
        data: rockets.map((r) => ({
          when: countdown(Number(r.net), now),
          name: String(r.name),
          rocket: String(r.rocket),
          where: String(r.location).split(",")[0] ?? "",
          status: `${r.status}${r.probability ? ` · ${r.probability}% weather go` : ""}`,
        })),
        empty: "No launches yet.",
      }),

      series({
        title: "Space weather, last 3 days",
        note: "The highest planetary K-index in each 3-hour block (NOAA SWPC). 5 and up is a geomagnetic storm; aurora-watch messages the crew on Slack when it gets there.",
        legend: ["Kp"],
        points: kpByHour.map((r) => ({
          label: new Date(r.h * 3 * HOUR).toISOString().slice(5, 13).replace("T", " ") + "h",
          values: [Number(r.kp.toFixed(2))],
        })),
        empty: "The first reading lands within 15 minutes.",
      }),

      rows({
        title: "Deep-space uplink (simulated)",
        note: "deep-space-uplink drops the downlink on purpose, about a third of the time. A pass that needed attempt 2 or 3 reused the steps before the drop from checkpoints; a pass that needed more is a red run — open it and press Resume.",
        columns: [
          { key: "probe", label: "Probe" },
          { key: "dish", label: "Dish" },
          { key: "light", label: "Light-time", align: "right", mono: true },
          { key: "outcome", label: "Outcome" },
          { key: "run", label: "", href: "run_url" },
        ],
        data: passes.map((p) => ({
          probe: String(p.probe),
          dish: String(p.station),
          light: `${Number(p.light_hours).toFixed(2)} h`,
          outcome: String(p.outcome),
          run: "run →",
          run_url: String(p.run_url),
        })),
        empty: "The first pass runs within ten minutes.",
      }),

      note({
        title: "Where this comes from",
        body:
          "Launch Library 2 by The Space Devs (no key, 15 calls an hour — rocket-schedule refuses a second fetch within four minutes so Run now cannot burn them), " +
          "NOAA's Space Weather Prediction Center, and wheretheiss.at. The uplink is made up; its retries are not.",
      }),
    ];
  },
});
