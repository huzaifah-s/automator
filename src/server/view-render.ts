/**
 * Turning a view's panels into markup.
 *
 * Kept out of `views.ts` because that file is already the whole dashboard and
 * this is a self-contained renderer: panels in, HTML out, no knowledge of
 * routing, auth or the shell around it. The page wrappers that *do* know about
 * those live in `views.ts` and call in here for the body.
 *
 * ## The chart rules this file follows
 *
 * There is no charting library — everything is inline SVG and CSS, for the
 * same reason the dashboard has no CDN stylesheet: this thing has to render
 * correctly on a box with no outbound network.
 *
 * The colours are not the dashboard's text tokens. `--accent` and friends are
 * tuned for *links and labels on a surface*, which in dark mode makes them too
 * light to be a fill: the categorical checks put a mark's lightness in
 * OKLCH L 0.48–0.67 on a dark surface, and `--accent` sits at 0.73. So this
 * file declares its own three-slot series palette, one step deeper, validated
 * in both themes for lightness, chroma, colour-vision separation (worst pair
 * ΔE 11.3 protan / 18.0 normal in dark, 8.1 / 16.2 in light) and contrast
 * against the panel it sits on.
 *
 * Three slots and not eight, deliberately. A fourth hue that still separates
 * from these under deuteranopia does not exist in this lightness band, and the
 * honest answer to a fourth series is to fold the tail into "other" or split
 * the chart — so `series` refuses a fourth rather than inventing a colour
 * nobody can tell from the third.
 *
 * Four things that look like polish and are not:
 *
 *   - **Status colours stay reserved.** Green, red and amber mean good, bad
 *     and warning — a *state*, never "series 2". A `tone` on a stat or a bar
 *     is the only thing that reaches them.
 *   - **Every chart gets a table twin.** A value that can only be read by
 *     hovering cannot be read on a phone, by a screen reader, or on paper.
 *     The `<details>` under each chart is generated from the same numbers.
 *   - **One colour for every bar in a breakdown.** Shading each bar by its own
 *     length double-encodes what the bar already shows, and burns the only
 *     free channel to say nothing.
 *   - **The gap between two bars is the surface, not a stroke.** Outlining a
 *     mark to separate it from its neighbour thickens every mark on the page.
 */

import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import type { ControlDef, Panel, StatItem, Tone, ViewDef } from "../core/views.ts";
import { choices, PERIOD_KEYS, PERIOD_LABELS } from "../core/views.ts";
import { WORLD } from "./world-dots.ts";

/** The most series one chart may carry. See the header for why it is three. */
export const MAX_SERIES = 3;

/**
 * Everything the Views pages add to the dashboard's stylesheet.
 *
 * Concatenated into the one `<style>` the layout already emits rather than
 * shipped as a second block, so a view page is still a single document with a
 * single stylesheet and no second request.
 */
export const VIEW_CSS = `
/* ---- views: series palette ----
   Chart fills, not text tokens. Light mode first; the dark steps are chosen
   against the dark surface rather than flipped, and both sets are validated
   for lightness band, chroma, CVD separation and contrast. */
:root{--s1:#1f6feb;--s2:#9a6700;--s3:#0d7d5e;--grid:#e2e6ee;--track:#eef1f6}
@media (prefers-color-scheme:dark){:root{
--s1:#3f7fe0;--s2:#bd8324;--s3:#2e9d86;--grid:#232936;--track:#171b24}}

/* ---- views: list ---- */
.vlist{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px}
.vcard{display:flex;flex-direction:column;gap:6px;padding:14px;border-radius:10px;
background:var(--panel);border:1px solid var(--border);color:var(--fg)}
.vcard:hover{border-color:var(--accent);text-decoration:none}
.vcard b{font-weight:600;letter-spacing:-.01em}
.vcard span{color:var(--muted);font-size:12.5px;line-height:1.45}
.vcard .meta{display:flex;align-items:center;gap:8px;margin-top:2px}

/* ---- views: header + controls ----
   One filter row above everything it scopes: every panel on the page is drawn
   from the same slice, so per-panel filters would be a page that disagrees
   with itself. */
.vhead{margin-bottom:18px}
.vhead h1{font-size:20px;font-weight:600;letter-spacing:-.02em;margin:0 0 4px}
.vhead p{color:var(--muted);font-size:13px;margin:0;max-width:70ch}
/* Every control on this bar is the same box: same background, same border, same
   radius and — the part that has to be stated once rather than arrived at three
   times — the same height. A select left at its native appearance is drawn by
   the OS instead, so it turned up a couple of pixels shorter than the tickbox
   group with a system chevron on it, and the row read as three unrelated
   widgets. --vh is that height, and the Apply button takes it too. */
.vctl{--vh:34px;display:flex;gap:8px;align-items:end;flex-wrap:wrap;margin:14px 0 4px}
.vctl label{display:flex;flex-direction:column;gap:3px;min-width:0}
.vctl label>span{font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.vctl select,.vctl input{background:var(--panel);border:1px solid var(--border);color:var(--fg);
border-radius:8px;padding:0 11px;height:var(--vh);font:13px var(--sans);min-width:0;
box-sizing:border-box}
.vctl select:focus,.vctl input:focus{outline:none;border-color:var(--accent)}
/* The dashboard's toolbar gives a search box flex:1, which in this column-flex
   label grows it from a zero basis and collapses it to its text's height. */
.vctl label>input{flex:none}
/* The house select: the browser's own arrow off, ours drawn in its place, the
   same way .pick does it on the dashboard. Without this the control keeps the
   platform's border radius and background on some browsers whatever we set. */
.vctl .vpick{position:relative;display:flex;min-width:0;max-width:100%}
.vctl .vpick>select{appearance:none;-webkit-appearance:none;width:100%;padding-right:30px;
text-overflow:ellipsis}
.vctl .vpick::after{content:"";position:absolute;right:12px;top:50%;margin-top:-4px;
width:5px;height:5px;pointer-events:none;
border-right:1.6px solid var(--faint);border-bottom:1.6px solid var(--faint);transform:rotate(45deg)}
/* A tickbox row is one control, so it takes the same label, the same box and
   the same height as the selects beside it — the boxes live inside the border
   rather than floating loose on the bar, which is what keeps "Period" and
   "For" reading as two controls instead of a control and some stray checkboxes. */
.vctl .vgroup{display:flex;flex-direction:column;gap:3px;min-width:0}
.vctl .vgroup>span{font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
/* A floor and not a fixed height: on a narrow screen the boxes wrap onto a
   second line, and the group has to grow with them rather than crop one. */
.vctl .vgroup>.ticks{display:flex;flex-wrap:wrap;gap:4px 13px;align-items:center;
background:var(--panel);border:1px solid var(--border);border-radius:8px;padding:5px 11px;
min-height:var(--vh);box-sizing:border-box}
.vctl .vgroup:focus-within>.ticks{border-color:var(--accent)}
.vctl .vtick{flex-direction:row;align-items:center;gap:5px;font:13px var(--sans);cursor:pointer}
.vctl .vtick>span{font-size:13px;text-transform:none;letter-spacing:0;color:var(--fg)}
.vctl .vtick>input{width:13px;height:13px;margin:0;padding:0;min-width:0;border-radius:3px;
accent-color:var(--accent);cursor:pointer}
/* The button is the same box as the controls it submits — the dashboard's .btn
   is sized for a toolbar, which is two pixels shorter and a radius rounder than
   everything on this row. */
.vctl .btn{height:var(--vh);padding:0 14px;border-radius:8px;font:13px var(--sans);
background:var(--panel-2);box-sizing:border-box}

/* ---- views: panels ---- */
.vpanel{margin-bottom:18px}
.vpanel>h2{margin:0 0 10px}
.vbody{padding:14px}
.vnote{color:var(--muted);font-size:13px;line-height:1.6;margin:0}
.vempty{padding:26px 14px;text-align:center;color:var(--faint);font-size:13px}

/* ---- views: ranked bars ----
   One hue for every row. The number sits outside the bar, so a short row never
   has its own value clipped by it. */
.vbars{display:flex;flex-direction:column;gap:9px;padding:14px}
.vbar{display:grid;grid-template-columns:minmax(90px,148px) 1fr auto;gap:12px;align-items:center}
.vbar>.l{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}
.vbar>.l i{display:block;font-style:normal;color:var(--faint);font-size:11.5px}
.vbar>.t{height:10px;border-radius:5px;background:var(--track);overflow:hidden}
.vbar>.t>i{display:block;height:100%;border-radius:0 4px 4px 0;background:var(--s1)}
.vbar>.t>i.good{background:var(--green)}.vbar>.t>i.bad{background:var(--red)}
.vbar>.t>i.warn{background:var(--yellow)}
.vbar>.v{font-family:var(--mono);font-size:12.5px;font-variant-numeric:tabular-nums;
white-space:nowrap}
.vbar>.v.good{color:var(--green)}.vbar>.v.bad{color:var(--red)}.vbar>.v.warn{color:var(--yellow)}

/* ---- views: column chart ----
   The box grows with the figure instead of fixing a height, so the x-axis band
   is never the thing that gets cropped into a nested scrollbar. */
.vchart{padding:14px 14px 6px}
.vchart svg{display:block;width:100%;height:auto;overflow:visible}
.vchart .gridline{stroke:var(--grid);stroke-width:1;shape-rendering:crispEdges}
.vchart .tick{fill:var(--faint);font-size:10px;font-family:var(--mono)}
.vchart .xlab{fill:var(--muted);font-size:11px}
.vlegend{display:flex;gap:14px;flex-wrap:wrap;padding:2px 14px 12px;font-size:12px;color:var(--muted)}
.vlegend span{display:inline-flex;align-items:center;gap:6px}
.vlegend i{width:9px;height:9px;border-radius:2px;display:inline-block}

/* ---- views: the table twin every chart carries ---- */
.vtwin{border-top:1px solid var(--border-soft)}
.vtwin>summary{cursor:pointer;list-style:none;padding:9px 14px;font-size:12px;color:var(--muted)}
.vtwin>summary::-webkit-details-marker{display:none}
.vtwin>summary:hover{color:var(--fg)}
.vtwin>summary::before{content:"▸ ";color:var(--faint)}
.vtwin[open]>summary::before{content:"▾ "}

/* ---- views: tables ---- */
.vtable{width:100%;border-collapse:collapse;font-size:13px}
.vtable th{text-align:left;font-size:10.5px;text-transform:uppercase;letter-spacing:.07em;
color:var(--faint);font-weight:600;background:var(--sunk);padding:7px 14px;white-space:nowrap}
.vtable td{padding:9px 14px;border-top:1px solid var(--border-soft);vertical-align:top}
.vtable tr:hover td{background:var(--panel-2)}
.vtable .r{text-align:right;font-variant-numeric:tabular-nums}
/* A date or an amount would rather make its table scroll than wrap in half. */
.vtable .m{font-family:var(--mono);font-size:12px;white-space:nowrap}
.vscroll{overflow-x:auto}

/* ---- views: links in a table ----
   A button in a row is the same small box wherever it is; a run of them in one
   cell (Approve · Scrub) sits on one line. */
.vtable a.vbtn{display:inline-flex;align-items:center;padding:3px 10px;border-radius:7px;
border:1px solid var(--border);background:var(--panel-2);color:var(--fg);font-size:12px;
white-space:nowrap;text-decoration:none}
.vtable a.vbtn:hover{border-color:var(--accent);color:var(--accent)}

/* ---- views: map ----
   Land is a grid of dots in the faintest ink on the page, so anything plotted
   on it is the loudest thing there. Points keep the status colours' meaning:
   a tone, never a series. */
.vmap{padding:10px 10px 4px}
.vmap svg{display:block;width:100%;height:auto}
.vmap .land{fill:none;stroke:var(--faint);stroke-opacity:.38;stroke-width:5.2;stroke-linecap:round}
.vmap .trail{fill:none;stroke:var(--s1);stroke-width:3.5;stroke-linecap:round;stroke-linejoin:round;
stroke-opacity:.7;stroke-dasharray:1 8}
.vmap .pt{fill:var(--s1);fill-opacity:.8;stroke:var(--panel);stroke-width:2.5}
.vmap .pt.good{fill:var(--green)}.vmap .pt.bad{fill:var(--red)}.vmap .pt.warn{fill:var(--yellow)}
.vmap .ring{fill:none;stroke:var(--s1);stroke-width:3;transform-box:fill-box;transform-origin:center;
animation:vring 2.4s ease-out infinite}
.vmap .ring.good{stroke:var(--green)}.vmap .ring.bad{stroke:var(--red)}.vmap .ring.warn{stroke:var(--yellow)}
@keyframes vring{from{transform:scale(1);opacity:.9}to{transform:scale(3.4);opacity:0}}
@media (prefers-reduced-motion:reduce){.vmap .ring{animation:none;opacity:.5}}

/* ---- views: form ----
   The boxes and the button are the filter row's boxes, so a page that has
   both does not have two kinds of input on it. */
.vform{--vh:36px;display:flex;gap:10px;align-items:end;flex-wrap:wrap;padding:14px}
.vform label{display:flex;flex-direction:column;gap:3px;flex:1 1 180px;min-width:0}
.vform label>span{font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.vform input{background:var(--sunk);border:1px solid var(--border);color:var(--fg);border-radius:8px;
padding:0 11px;height:var(--vh);font:13px var(--sans);min-width:0;width:100%;box-sizing:border-box}
.vform input:focus{outline:none;border-color:var(--accent)}
.vform .btn{height:var(--vh);padding:0 16px;border-radius:8px;font:600 13px var(--sans)}

/* ---- views: share links ---- */
/* Collapsed by default, because minting a link is something you do once and
   then not again for months, while the panel it sat in was on every visit to
   every view — a form, a table of links and a Revoke button under the thing
   you actually came to read. Shut, it is one line that says whether any link
   exists; the count is the half of it worth seeing at a glance, since "this
   page is reachable without signing in" is not something to have to open a
   drawer to find out.
   Native <details>, so it costs no script and survives with JavaScript off —
   the same bargain the .menu and .folder disclosures on the dashboard make.
   Never rendered on the public page, which has no sharing box at all. */
details.vshared{margin-top:26px}
details.vshared>summary{display:flex;align-items:center;gap:9px;cursor:pointer;
list-style:none;padding:11px 14px;font-size:12.5px;color:var(--muted)}
details.vshared>summary::-webkit-details-marker{display:none}
details.vshared>summary:hover{color:var(--fg)}
details.vshared>summary b{color:var(--fg);font-weight:600;font-size:12.5px}
details.vshared>summary .n{margin-left:auto;font-size:11px;font-variant-numeric:tabular-nums;
padding:0 7px;border-radius:20px;background:var(--panel-2);color:var(--muted);line-height:17px}
/* The chevron is last so it stays pinned to the edge past the count. */
details.vshared>summary::after{content:"";width:5px;height:5px;flex:none;
border-right:1.6px solid var(--faint);border-bottom:1.6px solid var(--faint);
transform:rotate(-45deg);transition:transform .15s}
details.vshared[open]>summary::after{transform:rotate(45deg)}
details.vshared[open]>summary{border-bottom:1px solid var(--border-soft)}
.vshare{display:flex;flex-direction:column;gap:10px;padding:14px}
.vtoken{font-family:var(--mono);font-size:12px;word-break:break-all;background:var(--sunk);
border:1px solid var(--border);border-radius:8px;padding:10px 12px;color:var(--fg)}

/* ---- views: the public page ---- */
.pubwrap{max-width:1120px;margin:0 auto;padding:26px 20px 72px}
.pubfoot{margin-top:28px;color:var(--faint);font-size:11.5px;text-align:center}
`;

/* ------------------------------------------------------------------ bits */

const toneClass = (tone: Tone | undefined) =>
  tone && tone !== "plain" ? tone : "";

/** Compact axis ticks: 1.2k, 340, 2.5m. Never the full number on an axis. */
function compact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${trim(value / 1_000_000)}m`;
  if (abs >= 1_000) return `${trim(value / 1_000)}k`;
  return trim(value);
}

function trim(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * A round number at or above the largest value, so the top gridline is a
 * number somebody would say out loud rather than 41,387.
 */
function niceMax(max: number): number {
  if (max <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(max));
  for (const step of [1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10]) {
    if (max <= step * magnitude) return step * magnitude;
  }
  return 10 * magnitude;
}

/* ---------------------------------------------------------------- panels */

function statsPanel(items: StatItem[]) {
  return html`<div class="stats">
    ${items.map(
      (s) => html`<div class="stat">
        <b class="${toneClass(s.tone)}">${s.value}</b>
        <span>${s.label}</span>
        ${s.sub ? html`<div class="desc">${s.sub}</div>` : ""}
      </div>`,
    )}
  </div>`;
}

function barsPanel(panel: Extract<Panel, { kind: "bars" }>) {
  // Widths are relative to the largest *magnitude*, so a breakdown that
  // contains a negative row still draws every other row at a sane size
  // instead of collapsing them against an outlier's sign.
  const max = Math.max(1, ...panel.rows.map((r) => Math.abs(r.value)));
  return card(
    panel.title,
    panel.note,
    panel.rows.length === 0
      ? html`<div class="vempty">${panel.empty ?? "Nothing in this period."}</div>`
      : html`<div class="vbars">
          ${panel.rows.map(
            (r) => html`<div class="vbar">
              <div class="l">${r.label}${r.sub ? html`<i>${r.sub}</i>` : ""}</div>
              <div class="t">
                <i
                  class="${toneClass(r.tone)}"
                  style="${raw(`width:${((Math.max(0, r.value) / max) * 100).toFixed(2)}%`)}"
                ></i>
              </div>
              <div class="v ${toneClass(r.tone)}">${r.display ?? String(r.value)}</div>
            </div>`,
          )}
        </div>`,
  );
}

/**
 * A grouped column chart.
 *
 * Geometry in a fixed coordinate system scaled by the viewBox, so the figure
 * is responsive without a resize listener, and the box includes the x-axis
 * band rather than clipping it.
 */
function seriesPanel(panel: Extract<Panel, { kind: "series" }>) {
  const { legend, points } = panel;
  if (legend.length > MAX_SERIES) {
    throw new Error(
      `a series panel carries at most ${MAX_SERIES} series (got ${legend.length}) — ` +
        `fold the tail into one "other" series or split the chart`,
    );
  }
  for (const p of points) {
    if (p.values.length !== legend.length) {
      throw new Error(
        `series point "${p.label}" has ${p.values.length} value(s) but the legend names ${legend.length}`,
      );
    }
  }

  if (points.length === 0) {
    return card(
      panel.title,
      panel.note,
      html`<div class="vempty">${panel.empty ?? "Nothing in this period."}</div>`,
    );
  }

  const W = 760;
  const padL = 48;
  const padR = 6;
  const padT = 10;
  const plotH = 180;
  const axisH = 24;
  const H = padT + plotH + axisH;

  const max = niceMax(Math.max(0, ...points.flatMap((p) => p.values)));
  const plotW = W - padL - padR;
  const groupW = plotW / points.length;
  // A 2px gap of bare surface between neighbouring bars, rather than a stroke
  // around each one — an outline thickens every mark on the page.
  const gap = 2;
  const inset = Math.min(groupW * 0.16, 14);
  const barW = Math.max(2, (groupW - inset * 2 - gap * (legend.length - 1)) / legend.length);
  const y = (v: number) => padT + plotH - (Math.max(0, v) / max) * plotH;
  // Every label if they fit, otherwise every other one — a collided axis is
  // less readable than a sparse one, and the table twin has them all.
  const labelEvery = points.length > 14 ? Math.ceil(points.length / 12) : 1;

  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const colour = (i: number) => `var(--s${i + 1})`;

  return card(
    panel.title,
    panel.note,
    html`<div class="vchart">
        <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${panel.title ?? "Chart"}">
          ${ticks.map((t) => {
            const yy = padT + plotH - t * plotH;
            return html`<g>
              <line class="gridline" x1="${padL}" y1="${yy}" x2="${W - padR}" y2="${yy}" />
              <text class="tick" x="${padL - 8}" y="${yy + 3}" text-anchor="end">
                ${(panel.unit ? `${panel.unit} ` : "") + compact(max * t)}
              </text>
            </g>`;
          })}
          ${points.map((p, gi) => {
            const gx = padL + gi * groupW + inset;
            return html`<g>
              ${p.values.map((v, si) => {
                const top = y(v);
                const height = padT + plotH - top;
                return html`<rect
                  x="${gx + si * (barW + gap)}"
                  y="${top}"
                  width="${barW}"
                  height="${Math.max(0, height)}"
                  rx="${Math.min(4, barW / 2)}"
                  fill="${colour(si)}"
                ><title>${`${p.label} · ${legend[si]}: ${p.displays?.[si] ?? String(v)}`}</title></rect>`;
              })}
              ${gi % labelEvery === 0
                ? html`<text
                    class="xlab"
                    x="${padL + gi * groupW + groupW / 2}"
                    y="${padT + plotH + 16}"
                    text-anchor="middle"
                  >
                    ${p.label}
                  </text>`
                : ""}
            </g>`;
          })}
        </svg>
      </div>
      ${legend.length > 1
        ? html`<div class="vlegend">
            ${legend.map(
              (name, i) =>
                html`<span
                  ><i style="${raw(`background:${colour(i)}`)}"></i>${name}</span
                >`,
            )}
          </div>`
        : ""}
      <details class="vtwin">
        <summary>Show the numbers</summary>
        <div class="vscroll">
          <table class="vtable">
            <thead>
              <tr>
                <th></th>
                ${legend.map((name) => html`<th class="r">${name}</th>`)}
              </tr>
            </thead>
            <tbody>
              ${points.map(
                (p) => html`<tr>
                  <td class="m">${p.label}</td>
                  ${p.values.map(
                    (v, i) => html`<td class="r m">${p.displays?.[i] ?? String(v)}</td>`,
                  )}
                </tr>`,
              )}
            </tbody>
          </table>
        </div>
      </details>`,
  );
}

function rowsPanel(panel: Extract<Panel, { kind: "rows" }>) {
  return card(
    panel.title,
    panel.note,
    panel.data.length === 0
      ? html`<div class="vempty">${panel.empty ?? "Nothing in this period."}</div>`
      : html`<div class="vscroll">
          <table class="vtable">
            <thead>
              <tr>
                ${panel.columns.map(
                  (c) => html`<th class="${c.align === "right" ? "r" : ""}">${c.label}</th>`,
                )}
              </tr>
            </thead>
            <tbody>
              ${panel.data.map(
                (row) => html`<tr>
                  ${panel.columns.map((c) => {
                    const cls = [c.align === "right" ? "r" : "", c.mono ? "m" : ""]
                      .filter(Boolean)
                      .join(" ");
                    const cell = row[c.key];
                    const text = cell === null || cell === undefined ? "—" : String(cell);
                    const url = c.href ? linkable(row[c.href]) : null;
                    return html`<td class="${cls}">${url
                      ? html`<a href="${url}" class="${c.button ? "vbtn" : ""}">${text}</a>`
                      : text}</td>`;
                  })}
                </tr>`,
              )}
            </tbody>
          </table>
        </div>`,
  );
}

/**
 * Only a path on this runner or an https URL becomes a link. A row can come
 * from a table that a share link, a webhook or an agent wrote, so the value
 * is not trusted to be a URL at all: `javascript:` and friends print as text.
 */
function linkable(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return /^\/(?!\/)/.test(value) || /^https:\/\//.test(value) ? value : null;
}

/*
 * The map's projection: plain equirectangular, cropped to the mask's rows
 * (85°N to 60°S — the far south is a band of ice nobody plots on). Ten units
 * per mask cell, so every land dot sits on a whole number and the path stays
 * short.
 */
const MAP_UNIT = 10;
const MAP_W = WORLD.cols * MAP_UNIT;
const MAP_H = WORLD.rows.length * MAP_UNIT;
const mapX = (lon: number) => ((lon + 180) / WORLD.step) * MAP_UNIT;
const mapY = (lat: number) => ((WORLD.top - lat) / WORLD.step) * MAP_UNIT;
const onMap = (p: { lat: number; lon: number }) =>
  Number.isFinite(p.lat) && Number.isFinite(p.lon) &&
  p.lat <= WORLD.top && p.lat >= WORLD.top - WORLD.rows.length * WORLD.step &&
  p.lon >= -180 && p.lon <= 180;

/** Every land cell as a zero-length round-capped stroke: one path, ~25 KB, built once. */
const LAND_PATH = WORLD.rows
  .flatMap((hex, r) =>
    [...hex].flatMap((digit, i) => {
      const nibble = parseInt(digit, 16);
      const out: string[] = [];
      for (let b = 0; b < 4; b++) {
        if (nibble & (8 >> b)) out.push(`M${(i * 4 + b) * MAP_UNIT + 5} ${r * MAP_UNIT + 5}h0`);
      }
      return out;
    }),
  )
  .join("");

/** A track split wherever it crosses the date line, so it never streaks across the map. */
function trailSegments(path: { lat: number; lon: number }[]): string[] {
  const segments: string[] = [];
  let current: string[] = [];
  let prev: { lat: number; lon: number } | null = null;
  for (const p of path) {
    if (!onMap(p)) { prev = null; if (current.length > 1) segments.push(current.join(" ")); current = []; continue; }
    if (prev && Math.abs(p.lon - prev.lon) > 180) {
      if (current.length > 1) segments.push(current.join(" "));
      current = [];
    }
    current.push(`${mapX(p.lon).toFixed(1)},${mapY(p.lat).toFixed(1)}`);
    prev = p;
  }
  if (current.length > 1) segments.push(current.join(" "));
  return segments;
}

function mapPanel(panel: Extract<Panel, { kind: "map" }>) {
  const drawn = panel.points.filter(onMap);
  const trails = (panel.paths ?? []).flatMap(trailSegments);
  // Biggest first, so a small dot is never hidden under a large one.
  const order = [...drawn].sort((a, b) => (b.size ?? 1) - (a.size ?? 1));
  const radius = (p: { size?: number }) => 7 + Math.min(4, Math.max(1, p.size ?? 1)) * 4;
  return card(
    panel.title,
    panel.note,
    html`<div class="vmap">
        <svg viewBox="0 0 ${MAP_W} ${MAP_H}" role="img" aria-label="${panel.title ?? "Map"}">
          <path class="land" d="${LAND_PATH}" />
          ${trails.map((pts) => html`<polyline class="trail" points="${pts}" />`)}
          ${order.map((p) => {
            const x = mapX(p.lon).toFixed(1);
            const y = mapY(p.lat).toFixed(1);
            const tone = toneClass(p.tone);
            return html`<g>
              ${p.pulse ? html`<circle class="ring ${tone}" cx="${x}" cy="${y}" r="${radius(p)}" />` : ""}
              <circle class="pt ${tone}" cx="${x}" cy="${y}" r="${radius(p)}"><title>${p.label}</title></circle>
            </g>`;
          })}
        </svg>
      </div>
      ${panel.points.length === 0
        ? html`<div class="vempty">${panel.empty ?? "Nothing to plot yet."}</div>`
        : html`<details class="vtwin">
            <summary>Show the places</summary>
            <div class="vscroll">
              <table class="vtable">
                <thead><tr><th></th><th class="r">Lat</th><th class="r">Lon</th></tr></thead>
                <tbody>
                  ${panel.points.map(
                    (p) => html`<tr>
                      <td>${p.label}</td>
                      <td class="r m">${Number.isFinite(p.lat) ? p.lat.toFixed(2) : "—"}</td>
                      <td class="r m">${Number.isFinite(p.lon) ? p.lon.toFixed(2) : "—"}</td>
                    </tr>`,
                  )}
                </tbody>
              </table>
            </div>
          </details>`}`,
  );
}

/**
 * A GET form aimed at one of this runner's webhooks. `form()` already refused
 * any other action; checked again here because a panel is plain data and a
 * view could build the object by hand.
 */
function formPanel(panel: Extract<Panel, { kind: "form" }>) {
  if (!/^\/hooks\/[A-Za-z0-9/_-]+$/.test(panel.action)) {
    throw new Error(`a form's action must be "/hooks/<path>" — got "${panel.action}"`);
  }
  return card(
    panel.title,
    panel.note,
    html`<form class="vform" method="get" action="${panel.action}">
      ${panel.fields.map(
        (f) => html`<label>
          <span>${f.label}</span>
          <input
            name="${f.name}"
            autocomplete="off"
            ${f.placeholder ? html`placeholder="${f.placeholder}"` : ""}
            ${f.max ? html`maxlength="${f.max}"` : ""}
            ${f.required ? raw("required") : ""}
          />
        </label>`,
      )}
      <button class="btn primary" type="submit">${panel.submit ?? "Send"}</button>
    </form>`,
  );
}

/** A titled card. The title is a heading outside the box, as everywhere else. */
function card(
  title: string | undefined,
  note: string | undefined,
  body: HtmlEscapedString | Promise<HtmlEscapedString>,
) {
  return html`<section class="vpanel">
    ${title ? html`<h2>${title}</h2>` : ""}
    <div class="card">
      ${note ? html`<div class="vbody"><p class="vnote">${note}</p></div>` : ""} ${body}
    </div>
  </section>`;
}

/**
 * Renders a whole page of panels.
 *
 * A panel that throws is rendered as the error rather than taking the page
 * down with it: a view is a read, and one broken chart is worth strictly less
 * than the five working ones beside it.
 */
export function renderPanels(panels: Panel[]) {
  return html`${panels.map((panel) => {
    try {
      switch (panel.kind) {
        case "stats":
          return statsPanel(panel.items);
        case "bars":
          return barsPanel(panel);
        case "series":
          return seriesPanel(panel);
        case "rows":
          return rowsPanel(panel);
        case "note":
          return card(panel.title, undefined, html`<div class="vbody"><p class="vnote">${panel.body}</p></div>`);
        case "map":
          return mapPanel(panel);
        case "form":
          return formPanel(panel);
      }
    } catch (err) {
      return card(
        undefined,
        undefined,
        html`<div class="vempty">
          This panel could not be drawn — ${err instanceof Error ? err.message : String(err)}
        </div>`,
      );
    }
  })}`;
}

/* -------------------------------------------------------------- controls */

/**
 * The filter row — one row, above everything it scopes.
 *
 * A GET form, so the current filter is in the URL: that is what makes a view
 * bookmarkable, and what makes a share link able to carry the slice its sender
 * was looking at.
 */
export function renderControls(def: ViewDef, values: Record<string, string>, action: string) {
  const entries = Object.entries(def.controls ?? {});
  if (entries.length === 0) return html``;

  return html`<form class="vctl" method="get" action="${action}">
    ${entries.map(([key, control]) => renderControl(key, control, values[key] ?? ""))}
    <button class="btn" type="submit">Apply</button>
  </form>`;
}

/*
 * Both selects go inside a `.vpick` rather than sitting bare in the label: the
 * wrapper is what positions the chevron we draw ourselves, once the browser's
 * own is turned off. See the `.vpick` rules in VIEW_CSS for why the native one
 * had to go — a select the OS draws is a different shape from the boxes beside
 * it, whatever CSS says.
 */
function renderControl(key: string, control: ControlDef, value: string) {
  if (control.kind === "period") {
    const options = control.options ?? PERIOD_KEYS;
    return html`<label>
      <span>${control.label ?? "Period"}</span>
      <span class="vpick">
        <select name="${key}">
          ${options.map(
            (o) =>
              html`<option value="${o}" ${o === value ? raw("selected") : ""}>
                ${PERIOD_LABELS[o] ?? o}
              </option>`,
          )}
        </select>
      </span>
    </label>`;
  }
  if (control.kind === "multi") {
    const picked = new Set(value === "" ? [] : value.split(","));
    return html`<div class="vgroup" role="group" aria-label="${control.label ?? key}">
      <span>${control.label ?? key}</span>
      <div class="ticks">
        <!--
          Always submitted, and always discarded on the way back in. Without it
          a form with every box unticked sends no parameter at all and is
          indistinguishable from a first visit, which would tick the defaults
          again the moment you cleared them. See the multi branch of
          resolveControls.
        -->
        <input type="hidden" name="${key}" value="" />
        ${choices(control.options).map(
          (o) =>
            html`<label class="vtick">
              <input
                type="checkbox"
                name="${key}"
                value="${o.value}"
                ${picked.has(o.value) ? raw("checked") : ""}
              />
              <span>${o.label}</span>
            </label>`,
        )}
      </div>
    </div>`;
  }
  if (control.kind === "select") {
    const options = choices(control.options);
    return html`<label>
      <span>${control.label ?? key}</span>
      <span class="vpick">
        <select name="${key}">
          ${control.all !== undefined
            ? html`<option value="" ${value === "" ? raw("selected") : ""}>${control.all}</option>`
            : ""}
          ${options.map(
            (o) =>
              html`<option value="${o.value}" ${o.value === value ? raw("selected") : ""}>
                ${o.label}
              </option>`,
          )}
        </select>
      </span>
    </label>`;
  }
  return html`<label>
    <span>${control.label ?? key}</span>
    <input type="search" name="${key}" value="${value}" placeholder="${control.placeholder ?? ""}" />
  </label>`;
}
