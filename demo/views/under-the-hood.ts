import { bars, defineView, note, rows, series, stats } from "../../src/core/define.ts";

/**
 * Under the hood — the runner, reading its own run history.
 *
 * Nothing here comes from a data table: `ctx.runs` is the same numbers the
 * Executions tab is built from — runs by status, per day, the steps where
 * the time goes and the HTTP calls that cost the most. Any view can show
 * them beside its own data.
 */

const DAY = 86_400_000;
const ms = (n: number) => (n >= 60_000 ? `${(n / 60_000).toFixed(1)} min` : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`);
const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url.slice(0, 40);
  }
};

export default defineView({
  name: "under-the-hood",
  title: "Under the hood",
  description: "The runner's own numbers: runs per day, success rate, retries, the slowest steps and the busiest APIs.",
  refresh: 60,

  async load(ctx) {
    const now = ctx.now;
    const today = ctx.runs.counts(now - DAY);
    const total = Object.values(today).reduce((a, b) => a + b, 0);
    const ok = today.success ?? 0;
    const failed = today.failed ?? 0;
    const recent = ctx.runs.list({ since: now - DAY, limit: 2000 });
    const retried = recent.filter((r) => r.attempts > 1);
    const children = recent.filter((r) => r.parent_run).length;
    const workflows = new Set(recent.map((r) => r.workflow)).size;

    const daily = ctx.runs.daily(now - 7 * DAY);
    const days = new Map<number, { success: number; failed: number; other: number }>();
    for (const d of daily) {
      const day = days.get(d.day) ?? { success: 0, failed: 0, other: 0 };
      if (d.status === "success") day.success += d.count;
      else if (d.status === "failed") day.failed += d.count;
      else day.other += d.count;
      days.set(d.day, day);
    }

    const perWorkflow = new Map<string, { runs: number; failed: number }>();
    for (const r of recent) {
      const w = perWorkflow.get(r.workflow) ?? { runs: 0, failed: 0 };
      w.runs++;
      if (r.status === "failed") w.failed++;
      perWorkflow.set(r.workflow, w);
    }

    const steps = ctx.runs.stepHotspots(now - DAY, 10);
    const calls = new Map<string, { calls: number; total: number; errors: number }>();
    for (const c of ctx.runs.callHotspots(now - DAY)) {
      const key = host(c.url);
      const e = calls.get(key) ?? { calls: 0, total: 0, errors: 0 };
      e.calls += c.calls;
      e.total += c.total;
      e.errors += c.errors;
      calls.set(key, e);
    }
    const failures = recent.filter((r) => r.status === "failed").slice(0, 8);

    return [
      stats([
        { label: "Runs, 24h", value: total.toLocaleString("en"), sub: `${workflows} workflows · ${children} started by another` },
        {
          label: "Succeeded",
          value: total ? `${((ok / total) * 100).toFixed(1)}%` : "—",
          sub: `${failed} failed${today.skipped ? ` · ${today.skipped} skipped` : ""}`,
          tone: failed ? "warn" : "good",
        },
        {
          label: "Saved by a retry",
          value: String(retried.filter((r) => r.status === "success").length),
          sub: "runs that failed an attempt and then succeeded",
          tone: "good",
        },
        { label: "Running now", value: String(today.running ?? 0) },
      ]),

      series({
        title: "Runs per day",
        note: "Every run of every workflow, by UTC day. Red is a run that used up its retries — the uplink drops on purpose, so there are always a few.",
        legend: ["Succeeded", "Failed", "Skipped or running"],
        points: [...days.entries()].map(([day, d]) => ({
          label: new Date(day * DAY).toISOString().slice(5, 10),
          values: [d.success, d.failed, d.other],
        })),
        empty: "No runs yet.",
      }),

      bars({
        title: "Busiest workflows, 24h",
        rows: [...perWorkflow.entries()]
          .sort((a, b) => b[1].runs - a[1].runs)
          .slice(0, 12)
          .map(([name, w]) => ({
            label: name,
            value: w.runs,
            display: `${w.runs}${w.failed ? ` · ${w.failed} failed` : ""}`,
            tone: w.failed ? "warn" : "plain",
          })),
        empty: "No runs yet.",
      }),

      rows({
        title: "Where the time goes",
        note: "Steps ranked by total time in the last 24 hours — usually a quick step called constantly, not the rare slow one.",
        columns: [
          { key: "step", label: "Step" },
          { key: "workflow", label: "Workflow" },
          { key: "runs", label: "Runs", align: "right", mono: true },
          { key: "total", label: "Total", align: "right", mono: true },
          { key: "worst", label: "Slowest", align: "right", mono: true },
          { key: "failed", label: "Failed", align: "right", mono: true },
        ],
        data: steps.map((s) => ({
          step: s.name,
          workflow: s.workflow,
          runs: s.runs,
          total: ms(s.total),
          worst: ms(s.worst),
          failed: s.failed || "",
        })),
        empty: "No steps yet.",
      }),

      bars({
        title: "APIs called, 24h",
        note: "Every outbound call is recorded on its run page; this is them grouped by host. slack.com, api.telegram.org and discord.com are answered by the demo's sandbox.",
        rows: [...calls.entries()]
          .sort((a, b) => b[1].calls - a[1].calls)
          .slice(0, 12)
          .map(([name, c]) => ({
            label: name,
            value: c.calls,
            display: `${c.calls} calls · ${ms(c.total / Math.max(1, c.calls))} avg${c.errors ? ` · ${c.errors} errors` : ""}`,
            tone: c.errors ? "warn" : "plain",
          })),
        empty: "No calls yet.",
      }),

      rows({
        title: "Latest failures",
        note: "Open one: the step that threw is marked, every call it made is listed, and Resume starts again from that step.",
        columns: [
          { key: "when", label: "When", mono: true },
          { key: "workflow", label: "Workflow", href: "url" },
          { key: "error", label: "Error" },
        ],
        data: failures.map((r) => ({
          when: new Date(r.started_at).toISOString().slice(11, 16),
          workflow: r.workflow,
          url: `/runs/${r.id}`,
          error: (r.error ?? "").slice(0, 160),
        })),
        empty: "Nothing has failed in the last 24 hours.",
      }),

      note({
        title: "How this page is made",
        body:
          "ctx.runs gives a view the runner's own history — counts, daily totals, step and call hotspots — so an operations page is a view like any other. " +
          "The code is demo/views/under-the-hood.ts.",
      }),
    ];
  },
});
