import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import { choicesFor, type ColumnDef, type LoadedTable, type Row } from "../core/tables.ts";
import { entryList, formatDuration } from "../core/views.ts";
import type { LoadedView, Panel } from "../core/views.ts";
import type { Flow, FlowNode, FlowUse, RunMark, RunTrace } from "../core/flow.ts";
import { framed, layoutFlow, placeRun, runPath, type Layout, type Placed, type Wire } from "./flow-layout.ts";
import type { ViewLinkRecord } from "../core/types.ts";
import type { McpAudience } from "../core/mcp-tokens.ts";
import { VIEW_CSS, renderControls, renderPanels } from "./view-render.ts";
import { isDemo, publishedTokens } from "./demo.ts";
import type {
  CallRecord,
  IgnoredRecord,
  LoadedWorkflow,
  LogRecord,
  PollRecord,
  RejectionRecord,
  RunRecord,
  RunStatus,
  StepRecord,
  WorkflowPause,
  WorkflowVersion,
} from "../core/types.ts";

/**
 * One entry in a workflow's health strip — the last handful of its runs, as
 * returned by `store.recentRunsPerWorkflow()`.
 */
export interface RunPulse {
  workflow: string;
  status: RunStatus;
  started_at: number;
  duration_ms: number | null;
  id: string;
}

/**
 * Everything the dashboard renders with. No CSS framework, no client
 * framework, no build step: this file is the whole front end, it is inlined
 * into every response, and it stays a few kilobytes. A CDN stylesheet would
 * also mean the dashboard stops looking like itself the moment the box it runs
 * on has no outbound network — which is exactly the box this tends to run on.
 */
const CSS = `
:root{
--bg:#0b0d12;--panel:#12151d;--panel-2:#181c26;--sunk:#0d1017;
--border:#232936;--border-soft:#1b202b;
--fg:#e7ebf3;--muted:#8d95a8;--faint:#5b6273;
--accent:#6ea8ff;--accent-soft:#182640;
--green:#43c162;--red:#ff6b62;--yellow:#e0a83a;
--mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace;
--sans:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
@media (prefers-color-scheme:light){:root{
--bg:#f6f7f9;--panel:#fff;--panel-2:#f3f5f8;--sunk:#f7f9fb;
--border:#e2e6ee;--border-soft:#edf0f5;
--fg:#161a22;--muted:#5f6878;--faint:#8b93a2;
--accent:#1f6feb;--accent-soft:#e9f1ff;
--green:#1a7f37;--red:#cf222e;--yellow:#9a6700}}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.55 var(--sans);
-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
.wrap{max-width:1120px;margin:0 auto;padding:0 20px 72px}

/* ---- shell ---- */
.top{position:sticky;top:0;z-index:9;background:var(--bg);
border-bottom:1px solid var(--border);margin:0 -20px 22px;padding:0 20px}
.topbar{display:flex;align-items:center;gap:16px;height:52px}
.brand{display:flex;align-items:center;gap:8px;color:var(--fg);font-weight:600;
letter-spacing:-.01em;font-size:15px}
.brand:hover{text-decoration:none}
.mark{width:20px;height:20px;border-radius:6px;display:grid;place-items:center;
background:var(--accent);color:#fff;font-size:11px;font-weight:700}
.tabs{display:flex;gap:2px;margin-left:6px}
.tab{display:flex;align-items:center;gap:6px;padding:5px 10px;border-radius:7px;
color:var(--muted);font-weight:500;font-size:12.5px}
.tab:hover{background:var(--panel-2);color:var(--fg);text-decoration:none}
.tab[aria-current]{background:var(--accent-soft);color:var(--accent)}
.tab .n{font-size:10px;font-variant-numeric:tabular-nums;padding:0 5px;border-radius:20px;
background:var(--panel-2);color:var(--muted);line-height:15px}
.tab[aria-current] .n{background:var(--accent);color:#fff}
.tab .n.bad{background:var(--red);color:#fff}
.grow{flex:1}
.crumb{display:flex;align-items:center;gap:7px;color:var(--muted);font-size:13px;
min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.crumb b{color:var(--fg);font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis}

/* ---- stats ---- */
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:20px}
.stat{background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:12px 14px}
.stat b{display:block;font-size:21px;font-weight:600;letter-spacing:-.02em;
font-variant-numeric:tabular-nums;line-height:1.25}
.stat b.good{color:var(--green)}.stat b.bad{color:var(--red)}.stat b.warn{color:var(--yellow)}
.stat span{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}

/* ---- panels ---- */
.card{background:var(--panel);border:1px solid var(--border);border-radius:10px;overflow:hidden}
h2{font-size:11.5px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);
margin:26px 0 10px;font-weight:600}
.toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px}
input[type=search],input[type=date],select{background:var(--panel);
border:1px solid var(--border);color:var(--fg);
border-radius:8px;padding:7px 11px;font:13px var(--sans);min-width:0}
input[type=search]{flex:1;max-width:320px}
input[type=date]{font:12.5px var(--mono);color-scheme:dark light}
/* The pair travels as one unit, so a narrow screen never strands the arrow. */
.dates{display:flex;gap:8px;align-items:end}
.dates label{display:flex;flex-direction:column;gap:3px;min-width:0}
.dates label>span{font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.dates .arrow{padding-bottom:7px}
.pop .apply{align-self:flex-start;margin-top:2px}
input[type=search]:focus,input[type=date]:focus,select:focus{outline:none;border-color:var(--accent)}
.chip{padding:6px 11px;border-radius:8px;border:1px solid var(--border);background:var(--panel);
color:var(--muted);font-size:12.5px;white-space:nowrap}
.chip:hover{color:var(--fg);text-decoration:none;background:var(--panel-2)}
.chip[aria-current]{border-color:var(--accent);color:var(--accent);background:var(--accent-soft)}
/* A select is as wide as its widest option, and a workflow name is long:
   without these it decides the toolbar's width and hangs off a phone. */
.toolbar form{display:flex;gap:8px;align-items:center;min-width:0;max-width:100%}
.toolbar select{max-width:100%}
.pick{position:relative;display:flex;min-width:0;max-width:100%}
.pick select{appearance:none;-webkit-appearance:none;width:100%;
padding-right:30px;font-weight:600;text-overflow:ellipsis}
.pick::after{content:"";position:absolute;right:12px;top:50%;margin-top:-4px;
width:5px;height:5px;pointer-events:none;
border-right:1.6px solid var(--faint);border-bottom:1.6px solid var(--faint);transform:rotate(45deg)}

/* ---- menus ---- */
/* A filter whose options do not earn a permanent chip row: closed it is one
   chip that reads as its own value, open it is the list. Native <details>,
   so it costs no script to open — see SCRIPT for the two lines that keep an
   open one alive across a background refresh. */
.menu{position:relative}
.menu>summary{display:flex;align-items:center;gap:7px;list-style:none;cursor:pointer;
padding:6px 11px;border-radius:8px;border:1px solid var(--border);background:var(--panel);
color:var(--muted);font-size:12.5px;white-space:nowrap}
.menu>summary::-webkit-details-marker{display:none}
.menu>summary::after{content:"";width:5px;height:5px;margin:-3px 0 0 1px;
border-right:1.6px solid var(--faint);border-bottom:1.6px solid var(--faint);transform:rotate(45deg)}
.menu>summary:hover{background:var(--panel-2);color:var(--fg)}
.menu>summary b{color:var(--fg);font-weight:600;font-size:13px}
.menu[open]>summary{border-color:var(--accent)}
.menu svg{color:var(--faint);flex:none}
.pop{position:absolute;z-index:8;top:calc(100% + 6px);left:0;min-width:190px;
max-width:calc(100vw - 40px);display:flex;flex-direction:column;gap:2px;padding:6px;
background:var(--panel);border:1px solid var(--border);border-radius:10px;
box-shadow:0 14px 30px rgba(0,0,0,.35)}
.pop a{padding:6px 9px;border-radius:7px;color:var(--fg);font-size:13px;white-space:nowrap}
.pop a:hover{background:var(--panel-2);text-decoration:none}
.pop a[aria-current]{color:var(--accent);background:var(--accent-soft)}
.pop form{flex-wrap:wrap;margin-top:4px;padding-top:7px;border-top:1px solid var(--border-soft)}

/* ---- folders ---- */
.folder{background:var(--panel);border:1px solid var(--border);border-radius:10px;
overflow:hidden;margin-bottom:10px}
.folder>summary{display:flex;align-items:center;gap:9px;padding:10px 14px;cursor:pointer;
list-style:none;background:var(--panel-2)}
.folder>summary::-webkit-details-marker{display:none}
.folder>summary::after{content:"";width:6px;height:6px;border-right:1.6px solid var(--faint);
border-bottom:1.6px solid var(--faint);transform:rotate(-45deg);margin-left:2px;transition:transform .15s}
.folder[open]>summary::after{transform:rotate(45deg)}
.folder svg{color:var(--faint);flex:none}
.fname{font-family:var(--mono);font-size:12.5px;letter-spacing:-.01em}
.fname i{color:var(--faint);font-style:normal}

/* ---- rows ---- */
.row{display:grid;align-items:center;gap:14px;padding:11px 14px;border-top:1px solid var(--border-soft)}
.wf{grid-template-columns:minmax(0,1fr) 158px 92px 84px 84px 80px}
.ex{grid-template-columns:minmax(0,1fr) 92px 84px 104px 72px 90px}
.cr{grid-template-columns:minmax(0,1fr) 120px 96px 210px}
.sc{grid-template-columns:minmax(0,1fr) 96px 150px}
.vr{grid-template-columns:minmax(0,1fr) 190px minmax(0,1fr) 92px 152px}
.mr{grid-template-columns:minmax(0,1fr) 96px 118px minmax(0,1fr) 62px 96px}
.row.head{padding:7px 14px;border-top:none;font-size:10.5px;text-transform:uppercase;
letter-spacing:.07em;color:var(--faint);font-weight:600;background:var(--sunk)}
.folder .row.head{background:transparent;border-top:1px solid var(--border-soft)}
.card>.row:first-child{border-top:none}
.row:hover:not(.head){background:var(--panel-2)}
.name{display:flex;align-items:center;gap:8px;min-width:0}
.name b{font-weight:600;letter-spacing:-.01em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* The folder a run's workflow lives in. It keeps its full width and the name
   truncates beside it, because the project is the half you are scanning for;
   and the clip keeps a long one inside its column instead of over the status. */
.name .path{flex:none;color:var(--faint);font-family:var(--mono);font-size:12px}
.ex .name{overflow:hidden}
.desc{color:var(--muted);font-size:12.5px;margin-top:1px;overflow:hidden;
text-overflow:ellipsis;white-space:nowrap}
.off{opacity:.5}
/* Paused is not a failure and must not read as one, but it is also not
   nothing: a workflow that is switched off looks switched off from across the
   room, which is the whole point of putting the switch on the list. */
.tag.paused{color:var(--yellow);border-color:var(--yellow)}
/* The on/off switch on a workflow row. No border of its own — a toggle inside
   a bordered button reads as a control inside a control — and it carries the
   state in its colour as well as the knob's position.
   It still takes the row's control height: .actions stretches it, so a 16px
   switch and a 29px icon button share a centre line and an optical weight
   instead of one floating beside the other. The padding is hit area. */
.toggle{display:inline-flex;align-items:center;justify-content:center;
background:none;border:none;padding:0 3px;cursor:pointer;color:var(--faint);
line-height:0}
/* On is a filled track, off is an outlined one. Position alone was not enough
   at this size: a knob shifting 12px is a difference you have to go looking
   for, and this is a control read at a glance down a column. The knob is
   punched out in the surface colour rather than white, so it stays a hole in
   the track in both themes. */
.toggle.on{color:var(--green)}
/* ".folder svg" above mutes every icon inside a folder's chrome, which is
   right for the folder and wrong for a control that carries state in its
   colour — without this the "on" switch renders grey like everything else. */
.toggle svg{color:inherit}
.knob{fill:var(--panel)}
.toggle:hover:not(:disabled){color:var(--accent)}
/* Shown, not hidden, for a workflow its file disabled. "Where do I click" is
   exactly the question a missing control leaves you with; a switch that is
   visibly locked off answers it, and the title says where the answer lives. */
.toggle:disabled{cursor:not-allowed;opacity:.55}
.ricon{color:var(--faint);flex:none}
.dot{width:7px;height:7px;border-radius:50%;flex:none;background:var(--faint)}
.dot.success{background:var(--green)}.dot.failed{background:var(--red)}
.dot.running{background:var(--accent);animation:pulse 1.4s ease-in-out infinite}
.dot.skipped{background:var(--yellow)}
@keyframes pulse{50%{opacity:.25}}
.mono{font-family:var(--mono);font-size:12px}
.muted{color:var(--muted)}
.trunc{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pill{display:inline-block;padding:1px 8px;border-radius:20px;font-size:11px;font-weight:600;
border:1px solid currentColor;white-space:nowrap;text-transform:lowercase}
.success{color:var(--green)}.failed{color:var(--red)}.running{color:var(--accent)}
.skipped{color:var(--yellow)}
.tag{font-size:10px;padding:1px 6px;border-radius:5px;background:var(--panel-2);
border:1px solid var(--border);color:var(--muted);white-space:nowrap}

/* ---- flow ----
   The n8n view: a canvas, left to right, read from the source. Nothing is
   positioned by hand here — flow-layout.ts places every node and wire, and
   this only says what a node looks like. Closed by default: it is a button
   that remembers being opened. */
.fbox{background:var(--panel);border:1px solid var(--border);border-radius:10px;margin:14px 0 4px;overflow:hidden}
.fbox>summary{display:flex;align-items:center;gap:10px;padding:11px 14px;cursor:pointer;list-style:none;
min-width:0}
.fbox>summary::-webkit-details-marker{display:none}
.fbox>summary:hover{background:var(--panel-2)}
.fbox>summary .ftitle{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}
.fbox>summary .fopen,.fbox>summary .fclose{font-size:12px;color:var(--accent);font-weight:600}
.fbox>summary .fclose,.fbox[open]>summary .fopen{display:none}
.fbox[open]>summary .fclose{display:inline}
.fbox>summary>svg:last-child{color:var(--faint);transition:transform .15s}
.fbox[open]>summary>svg:last-child{transform:rotate(90deg)}
.fk{flex:none;width:28px;height:28px;border-radius:8px;display:grid;place-items:center;
background:var(--panel-2);border:1px solid var(--border);color:var(--muted)}

/* The canvas. The dot grid is what says "diagram" before a node is read.
   touch-action:none hands every finger on it to the script — one drags, two
   pinch — so the page scrolls from outside it, which is why it is never
   taller than most of the screen. */
.fcanvas{position:relative;height:clamp(300px,62vh,620px);overflow:hidden;touch-action:none;cursor:grab;
border-top:1px solid var(--border-soft);background-color:var(--sunk);user-select:none;-webkit-user-select:none;
background-image:radial-gradient(color-mix(in srgb,var(--border) 90%,transparent) 1px,transparent 1.5px);
background-size:20px 20px}
.fcanvas.drag{cursor:grabbing}
.fworld{position:absolute;left:0;top:0;transform-origin:0 0}
.fwires{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
.fwires path{fill:none;stroke:var(--faint);stroke-width:2}
.fwires path.error{stroke:var(--red);stroke-dasharray:6 5;opacity:.8}
.fwires path.lit{stroke:var(--green)}
.fwires .pin{fill:var(--sunk);stroke:var(--faint);stroke-width:1.6}
.fwires text{font:500 10.5px var(--sans);fill:var(--muted)}
.fwires text.error{fill:var(--red)}

/* A node: an icon in a box, the name under it. --c is the service's colour. */
.fnd{position:absolute;padding:0;margin:0;display:grid;place-items:center;cursor:pointer;
background:var(--panel);border:1.5px solid var(--border);border-radius:12px;color:var(--fg);font:inherit;
box-shadow:0 1px 2px rgba(0,0,0,.15),0 8px 20px -14px rgba(0,0,0,.55);transition:border-color .12s,box-shadow .12s}
.fnd:hover{border-color:color-mix(in srgb,var(--accent) 60%,var(--border))}
.fnd:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.fnd.sel{border-color:var(--accent);box-shadow:0 0 0 4px var(--accent-soft)}
.fnd .fic{color:var(--c,var(--muted));display:grid;place-items:center;pointer-events:none}
.fnd.s-trigger{border-radius:32px 12px 12px 32px}
.fnd.s-round{border-radius:50%}
.fnd.s-round .fic svg{width:20px;height:20px}
.fnd .flb{position:absolute;top:calc(100% + 7px);left:50%;transform:translateX(-50%);width:140px;
text-align:center;line-height:1.25;pointer-events:none}
.fnd .flb b{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
font-size:12.5px;font-weight:600;word-break:break-word;color:var(--fg)}
.fnd .flb b em{font-style:normal;font-family:var(--mono);font-size:11px;font-weight:500;color:var(--accent)}
.fnd .flb small{display:block;font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;
text-overflow:ellipsis;margin-top:2px}
.fnd.k-trigger{border-color:color-mix(in srgb,var(--accent) 55%,var(--border));background:var(--accent-soft)}
.fnd.k-err{border-color:color-mix(in srgb,var(--red) 55%,var(--border));background:color-mix(in srgb,var(--red) 10%,var(--panel))}
.fnd.k-if{border-color:color-mix(in srgb,var(--yellow) 45%,var(--border))}
.fnd.k-loop{border-color:color-mix(in srgb,var(--accent) 45%,var(--border))}
.fnd.k-done{border-color:color-mix(in srgb,var(--green) 55%,var(--border))}
.fnd.k-fail{border-color:color-mix(in srgb,var(--red) 55%,var(--border))}
.fnd.k-fail .flb small{color:var(--red)}
.fnd.k-skip{border-style:dashed}
.fnd.off{opacity:.35}
.fbadge{position:absolute;right:-8px;top:-8px;min-width:19px;height:19px;border-radius:10px;padding:0 5px;
font:700 10.5px/19px var(--sans);color:#fff;pointer-events:none}
.fbadge.ok{background:var(--green)}
.fbadge.bad{background:var(--red)}

/* A frame: n8n's sticky note, behind the nodes a helper or a step holds. */
.ffr{position:absolute;border-radius:14px;pointer-events:none;
border:1.5px dashed color-mix(in srgb,var(--accent) 40%,var(--border));
background:color-mix(in srgb,var(--accent) 5%,transparent)}
.ffr.k-step{border-color:var(--border);background:color-mix(in srgb,var(--fg) 3%,transparent)}
.ffr>span{position:absolute;left:12px;top:8px;right:12px;font:600 11.5px var(--mono);color:var(--accent);
white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ffr.k-step>span{color:var(--muted);font-family:var(--sans)}

.fctl{position:absolute;right:10px;bottom:10px;display:flex;gap:4px}
.fctl button{min-width:30px;height:30px;padding:0 9px;border-radius:8px;border:1px solid var(--border);
background:var(--panel);color:var(--fg);font:600 13px var(--sans);cursor:pointer}
.fctl button:hover{border-color:var(--accent);color:var(--accent)}

/* What a click opens: a side panel, or a sheet from the bottom on a phone. */
.fpanel{position:absolute;right:10px;top:10px;bottom:52px;width:min(340px,calc(100% - 20px));overflow:auto;
background:var(--panel);border:1px solid var(--border);border-radius:12px;padding:14px 16px 16px;
box-shadow:0 12px 32px -12px rgba(0,0,0,.55);cursor:auto;touch-action:auto;user-select:text;-webkit-user-select:text}
.fpanel[hidden]{display:none}
.fpx{position:absolute;right:8px;top:8px;width:28px;height:28px;border-radius:7px;border:none;background:none;
color:var(--muted);font-size:18px;cursor:pointer}
.fpx:hover{background:var(--panel-2);color:var(--fg)}
.fpk{margin:0 30px 3px 0;font-size:10.5px;text-transform:uppercase;letter-spacing:.07em;color:var(--faint);font-weight:600}
.fpanel h4{margin:0 24px 6px 0;font-size:14px;line-height:1.35;font-weight:600;word-break:break-word}
.fpanel h4 em,.fpanel code{font-style:normal;font-family:var(--mono);font-size:12px;font-weight:500;color:var(--accent)}
.fpanel .fdoc{margin:6px 0 0;font-size:12.5px;color:var(--muted);line-height:1.5}
.fcode{margin:8px 0 0;padding:8px 10px;background:var(--sunk);border:1px solid var(--border);border-radius:8px;
font:11.5px/1.5 var(--mono);white-space:pre-wrap;word-break:break-word}
.fchips{display:flex;flex-wrap:wrap;gap:5px;margin-top:9px}
.fchip{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:20px;
font:12px var(--sans);color:var(--muted);background:var(--panel-2);border:1px solid var(--border-soft);
max-width:100%;min-width:0;word-break:break-all}
.fchip i{font-style:normal;color:var(--faint)}
.fchip.run{color:var(--accent);border-color:color-mix(in srgb,var(--accent) 35%,var(--border));
background:var(--accent-soft);font-weight:600}
.fchip.run:hover{text-decoration:none;border-color:var(--accent)}
.fchip svg{flex:none}
.fgates{list-style:none;margin:8px 0 0;padding:0;display:flex;flex-direction:column;gap:6px}
.fgates li{font-size:12.5px;line-height:1.45;padding-left:14px;text-indent:-14px;color:var(--fg)}
.fgates li::before{content:"◇";color:var(--yellow);font-size:9px;display:inline-block;width:14px;text-indent:0}
.fgates .farrow{color:var(--faint);margin:0 2px}
.fgates .bad{color:var(--red)}
.fran{display:inline-block;margin-top:4px;font:600 11.5px var(--sans);padding:1px 8px;border-radius:20px;
border:1px solid currentColor}
.fran.ok{color:var(--green)}
.fran.bad{color:var(--red)}
.fran.off{color:var(--faint);font-weight:500}
.flowfoot{padding:0 14px 12px;border-top:1px solid var(--border-soft)}
.fnote{margin:10px 0 0;font-size:12px;color:var(--faint);line-height:1.5}
.fnote code{font-family:var(--mono);font-size:11.5px}
.fempty{padding:12px 0 0;margin:0;color:var(--muted);font-size:13px}
@media (max-width:640px){
.fpanel{left:8px;right:8px;top:auto;bottom:8px;width:auto;max-height:62%}
.fctl{top:10px;bottom:auto}
}

/* ---- health strip ---- */
.spark{display:flex;gap:2px;align-items:flex-end;height:16px}
.spark i{width:4px;border-radius:1.5px;background:var(--faint);opacity:.85}
.spark i.success{background:var(--green)}.spark i.failed{background:var(--red)}
.spark i.running{background:var(--accent)}.spark i.skipped{background:var(--yellow)}

/* ---- controls ---- */
.btn{display:inline-flex;align-items:center;gap:6px;background:var(--panel-2);
border:1px solid var(--border);color:var(--fg);padding:5px 11px;border-radius:7px;
font:12px/1.4 var(--sans);cursor:pointer;white-space:nowrap}
.btn:hover{border-color:var(--accent);color:var(--accent)}
.btn.icon{padding:5px 7px}
.btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}
.btn.primary:hover{color:#fff;filter:brightness(1.08)}
.btn.danger:hover{border-color:var(--red);color:var(--red)}
.btn:disabled{opacity:.55;cursor:not-allowed}
.btn:disabled:hover{border-color:var(--border);color:var(--fg)}
.bar{display:flex;gap:10px;align-items:center;margin-top:14px;flex-wrap:wrap}
/* A form on the bar is a row of controls, not a block: the pause form is a
   note box and a button and they belong side by side. */
.bar form{display:flex;gap:8px;align-items:center}
/* Deliberately not ".note": that class is already the muted explanation box
   further down, and borrowing it here inherited its 14px bottom margin and
   pushed this input out of line with the button beside it. */
.bar input.why{width:auto;min-width:180px;padding:5px 9px;border-radius:7px;
font:12px/1.4 var(--sans)}
/* Pausing in two steps: the reason box is a second thought, not a fixture on
   the bar. Somebody switching a workflow off in a hurry never has to look at
   it, and the one time it matters it is one click away.
   A checkbox rather than script, because this bar is inside the region the
   15s refresh replaces wholesale — a listener bound to the old button would
   go with it, and CSS state comes back with the markup. The box is offscreen
   rather than display:none so it still takes focus and answers the spacebar;
   the label carries the focus ring for it. */
.pauser{display:flex;gap:8px;align-items:center;position:relative}
/* Positioned against .pauser, not the page: an absolute box with no
   positioned ancestor lands in the document's top-left corner, and focusing
   it scrolls the page there. */
.pauser>.askpause{position:absolute;left:0;top:0;width:1px;height:1px;opacity:0}
.pauser>.step2{display:none}
.pauser>.askpause:checked~.step1{display:none}
.pauser>.askpause:checked~.step2{display:flex}
.pauser>.askpause:focus-visible~.step1{border-color:var(--accent);color:var(--accent)}
label.btn{user-select:none}
.btn.quiet{border-color:transparent;color:var(--muted)}
.adderbox{position:relative}
.adderbox>.reveal{position:absolute;left:0;top:0;width:1px;height:1px;opacity:0}
.adderbox>.reveal:not(:checked)~.adder{display:none}
.adderbox>.reveal:focus-visible~.toolbar label.btn{filter:brightness(1.08)}
.adder{margin-bottom:14px}
.actions{display:flex;gap:6px;justify-content:flex-end}
.actions form{display:contents}

/* ---- forms ---- */
input[type=text],input[type=password],textarea{background:var(--panel);width:100%;
border:1px solid var(--border);color:var(--fg);border-radius:8px;padding:8px 11px;
font:13px var(--sans)}
input[type=text]:focus,input[type=password]:focus,textarea:focus{outline:none;border-color:var(--accent)}
input.mono{font-family:var(--mono);font-size:12.5px}
.form{display:grid;gap:15px;padding:16px}
.field label{display:block;font-size:12px;font-weight:600;margin-bottom:5px}
.field .help{font-size:11.5px;color:var(--muted);margin-top:5px}
.field .req{color:var(--faint);font-weight:400;text-transform:none;letter-spacing:0}
.check{display:flex;gap:8px;align-items:flex-start;font-size:12.5px;color:var(--muted)}
.check input{margin:3px 0 0}
.check b{color:var(--fg);font-weight:600;display:block;font-size:13px}
.note{background:var(--sunk);border:1px solid var(--border);border-radius:9px;
padding:11px 13px;font-size:12.5px;color:var(--muted);margin-bottom:14px}
.note b{color:var(--fg)}
.note p{margin:0 0 9px}
.note p:last-child{margin-bottom:0}
/* An explanation worth keeping and not worth re-reading. One line carries the
   rule — the half you would actually be punished for not knowing — and the
   reasoning is a click away rather than four lines you scroll past on every
   visit. Open by default only when the tab is empty, which is the one visit
   where the explanation *is* the content. */
details.note{padding:0}
details.note>summary{display:flex;gap:10px;align-items:center;cursor:pointer;
list-style:none;padding:11px 13px}
details.note>summary::-webkit-details-marker{display:none}
details.note>summary::after{content:"";width:5px;height:5px;flex:none;margin-left:auto;
border-right:1.6px solid var(--faint);border-bottom:1.6px solid var(--faint);
transform:rotate(-45deg);transition:transform .15s}
details.note[open]>summary::after{transform:rotate(45deg)}
details.note>summary:hover{color:var(--fg)}
details.note>summary>span{min-width:0}
details.note .body{padding:0 13px 12px}
.flash{border-radius:9px;padding:10px 13px;font-size:12.5px;margin-bottom:14px;
border:1px solid color-mix(in srgb,var(--red) 35%,var(--border));
background:color-mix(in srgb,var(--red) 9%,var(--panel));color:var(--red)}
/* A workflow that is switched off is not broken, and a red box saying so
   sends people looking for a failure that is not there. Same shape, the
   colour of a skipped run. */
.flash.quiet{border-color:color-mix(in srgb,var(--yellow) 35%,var(--border));
background:color-mix(in srgb,var(--yellow) 9%,var(--panel));color:var(--yellow)}
/* Named for the cards, not for the picking: ".pick" is the select wrapper up
   in the toolbar rules, and two components under one class meant this grid
   silently won and laid that select out as a 230px grid column. */
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px}
.tiles a{display:block;background:var(--panel);border:1px solid var(--border);border-radius:10px;
padding:13px 15px;color:var(--fg)}
.tiles a:hover{border-color:var(--accent);text-decoration:none}
.tiles b{display:block;font-weight:600;margin-bottom:3px}
.tiles span{color:var(--muted);font-size:12.5px}
.detail{font-size:12px;color:var(--muted);margin-top:2px;overflow:hidden;
text-overflow:ellipsis;white-space:nowrap}

/* ---- detail pages ---- */
table{width:100%;border-collapse:collapse}
th{text-align:left;font-size:10.5px;text-transform:uppercase;letter-spacing:.07em;
color:var(--faint);padding:8px 14px;border-bottom:1px solid var(--border);font-weight:600}
td{padding:9px 14px;border-bottom:1px solid var(--border-soft);vertical-align:top}
tr:last-child td{border-bottom:none}
.kv td:first-child{width:120px;color:var(--muted)}
.logs{font-family:var(--mono);font-size:12px;padding:0}
.logline{display:grid;grid-template-columns:78px 46px 1fr;gap:12px;padding:4px 14px;
border-bottom:1px solid var(--border-soft)}
.logline:last-child{border-bottom:none}
.logline pre{margin:2px 0 0;white-space:pre-wrap;word-break:break-word;color:var(--muted)}
.err{background:color-mix(in srgb,var(--red) 9%,var(--panel));border:1px solid
color-mix(in srgb,var(--red) 35%,var(--border));border-radius:10px;padding:12px 14px;
font-family:var(--mono);font-size:12px;color:var(--red);white-space:pre-wrap;word-break:break-word}
.empty{padding:34px 14px;text-align:center;color:var(--muted)}
.empty b{display:block;color:var(--fg);margin-bottom:3px}
details.item{border-top:1px solid var(--border-soft)}
.card>details.item:first-child{border-top:none}
details.item>summary{padding:9px 14px;cursor:pointer;display:flex;gap:11px;align-items:baseline;
list-style:none}
details.item>summary::-webkit-details-marker{display:none}
details.item>summary::before{content:"\\25B8";color:var(--faint);font-size:10px;width:9px;flex:none}
details.item[open]>summary::before{content:"\\25BE"}
details.item>summary:hover{background:var(--panel-2)}
.payload{padding:0 14px 12px 34px;display:grid;gap:8px}
/* A URL is the one summary line with no natural break in it. */
.item .url{flex:1;word-break:break-all}
.payload h4{margin:0;font-size:10px;text-transform:uppercase;letter-spacing:.07em;
color:var(--faint);font-weight:600}
.payload pre,.blob{margin:0;background:var(--sunk);border:1px solid var(--border);border-radius:8px;
padding:10px 12px;overflow-x:auto;font-family:var(--mono);font-size:11.5px;max-height:340px;
white-space:pre-wrap;word-break:break-word}

@media(max-width:880px){
.wf{grid-template-columns:minmax(0,1fr) 92px 90px}
.ex{grid-template-columns:minmax(0,1fr) 92px 90px}
/* Too narrow for both: the name drops to a line of its own under the folder,
   rather than the two of them sharing one and each showing three letters. */
.ex .name:has(.path){flex-wrap:wrap}
.ex .name .path{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ex .name .path+b{flex-basis:100%}
.cr{grid-template-columns:minmax(0,1fr) 210px}
.sc{grid-template-columns:minmax(0,1fr) 150px}
.vr{grid-template-columns:minmax(0,1fr) 200px 152px}
.mr{grid-template-columns:minmax(0,1fr) 96px minmax(0,1fr) 96px}
.hide-sm{display:none}
.stats{grid-template-columns:repeat(2,1fr)}
.brand span:last-child{display:none}}

/* ---- radio picks ---- */
/* Two or three mutually exclusive choices, each needing a sentence to explain
   it. A <select> hides the explanations behind a tap, which is wrong when the
   explanation is the whole decision — "which endpoint is this for" is not a
   thing anyone guesses right from a four-word option label. */
.opts{display:grid;gap:8px}
.opt{display:flex;gap:9px;align-items:flex-start;padding:10px 12px;border-radius:9px;
border:1px solid var(--border);background:var(--sunk);cursor:pointer}
.opt:hover{border-color:var(--accent)}
.opt input{margin:2px 0 0;flex:none}
.opt span{font-size:12px;color:var(--muted);min-width:0}
.opt b{display:block;color:var(--fg);font-weight:600;font-size:13px;margin-bottom:1px}
.opt:has(input:checked){border-color:var(--accent);background:var(--accent-soft)}
/* Hidden when the token is not for the tables, rather than shown-and-ignored.
   Written with :has() inside :not() so a browser without :has() drops the
   whole rule and shows it — the same behaviour this form had before the pick
   existed. */


/* ---- table picks ---- */
/* Which tables a token reaches, as boxes to tick rather than names to type:
   a typed list only autocompleted its first word, and a typo was a refusal
   after the submit instead of something you could not do in the first place.
   The boxes only show once "Only the ones I pick" is chosen; without :has()
   they are always shown, and "All tables" still wins on the server. */
.tablepick:not(:has(input[value="pick"]:checked)) .picks{display:none}
.picks{margin-top:10px;display:grid;gap:10px}
.picks .grp{font-size:11px;color:var(--muted);margin:0 0 5px;font-family:var(--mono,monospace)}
.picks .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:6px}
.tbox{display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border-radius:8px;
border:1px solid var(--border);background:var(--panel);cursor:pointer;min-width:0}
.tbox:hover{border-color:var(--accent)}
.tbox input{margin:2px 0 0;flex:none}
.tbox span{min-width:0;font-size:11.5px;color:var(--muted);line-height:1.35}
.tbox b{display:block;color:var(--fg);font-weight:600;font-size:12.5px;
font-family:var(--mono,monospace);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tbox small{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:11.5px}
.tbox:has(input:checked){border-color:var(--accent);background:var(--accent-soft)}
/* ".field label" is a block heading; these two are labels too, and without
   this they lost their row layout to it — the radio on a line of its own. */
.field label.opt,.field label.tbox{display:flex;margin:0;font-size:inherit;font-weight:400}

/* ---- one token ---- */
.toollist{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:6px;padding:12px}
.toollist .t{padding:8px 10px;border-radius:8px;border:1px solid var(--border-soft);background:var(--sunk);min-width:0}
.toollist .t b{font-family:var(--mono,monospace);font-size:12.5px;font-weight:600}
.toollist .t .tag{margin-left:6px}
.toollist .t small{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
font-size:11.5px;color:var(--muted);margin-top:2px;line-height:1.4}
.tablelinks{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:6px;padding:12px}
.tablelinks a{display:block;padding:9px 11px;border-radius:8px;border:1px solid var(--border-soft);
background:var(--sunk);min-width:0;color:var(--fg)}
.tablelinks a:hover{border-color:var(--accent);text-decoration:none}
/* An agent's card carries a description and a line of counts: wider than a table's. */
.tablelinks.agentlist{grid-template-columns:repeat(auto-fill,minmax(min(100%,340px),1fr))}
.tablelinks.agentlist small{-webkit-line-clamp:3}
.tablelinks b{font-family:var(--mono,monospace);font-size:12.5px;font-weight:600}
.tablelinks small{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
font-size:11.5px;color:var(--muted);margin-top:2px;line-height:1.4}
.tablelinks .gone{border-style:dashed;color:var(--muted);padding:9px 11px;border-radius:8px;border:1px dashed var(--border)}
.mr .name a{color:inherit;min-width:0}
.mr .name a:hover b{color:var(--accent)}
/* What a token can use — hidden when the token is for an agent, whose
   tools are not a pick. Without :has() it is always shown, and the server
   ignores it for an agent token. */
.form:has(.aud-agent:checked) .connscope{display:none}
.conn{display:grid;gap:8px;padding:10px 12px;border-radius:9px;border:1px solid var(--border);background:var(--sunk)}
.conn .limits{display:none;gap:8px}
.conn:has(.pick:checked) .limits{display:grid}
.conn:has(.pick:checked){border-color:var(--accent)}

/* ---- tiles ---- */
/* A tile's job is to be scannable, so the counts come first and the
   description is a muted tail that may be two lines and no more. These
   descriptions are written for an agent — the expenses one carries the rules
   about what is and is not a row — and pasted whole onto a card they bury the
   thing you opened the page to see. */
/* Tiles inside a folder sit on its panel, so they take the panel's inset. */
.folder>.tiles{padding:12px;border-top:1px solid var(--border-soft)}
.tiles .counts{display:flex;flex-wrap:wrap;gap:4px 12px;margin:2px 0 6px;
font-size:12px;color:var(--muted)}
.tiles .counts b{display:inline;font-weight:600;color:var(--fg)}
.tiles .counts .skipped b{color:var(--yellow)}
.tiles .clamp{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;
overflow:hidden;font-size:12px;line-height:1.45}

/* ---- data tables ---- */
/* A data table's column count comes from a file rather than from this
   stylesheet, so this is the one place that cannot use the .row grids above.
   A real <table> in its own scroller: the page body never scrolls sideways,
   the wide table does. */
.dt{overflow-x:auto}
.dt table{min-width:100%}
.dt th,.dt td{white-space:nowrap}
.dt td.wrap{white-space:normal;min-width:180px}
.dt tbody tr:hover{background:var(--panel-2)}
.dt td.num{text-align:right;font-variant-numeric:tabular-nums;font-family:var(--mono);font-size:12px}
.dt td.acts{text-align:right}
.dt td.acts form{display:inline}
/* Soft-deleted rows are shown only when asked for, and when they are they must
   not read as live ones. */
.dt tr.gone td{opacity:.45;text-decoration:line-through}
.dt tr.gone td.acts{opacity:1;text-decoration:none}
/* The header cell carries the column's own help text as a title; the dotted
   underline is what says there is something to hover. */
.dt th[title]{text-decoration:underline dotted var(--border);text-underline-offset:3px}
input[type=number],input[type=datetime-local]{background:var(--panel);width:100%;
border:1px solid var(--border);color:var(--fg);border-radius:8px;padding:8px 11px;
font:13px var(--sans);color-scheme:dark light}
input[type=number]:focus,input[type=datetime-local]:focus{outline:none;border-color:var(--accent)}
.field select{width:100%;padding:8px 11px}
.field textarea{min-height:76px;font-family:var(--mono);font-size:12.5px}
/* The add/edit form for a table is a grid of its columns rather than one
   column of fields: a ten-column table makes a form nobody can see the bottom
   of otherwise. */
.form.cols{grid-template-columns:repeat(auto-fit,minmax(210px,1fr))}
.form.cols .bar{grid-column:1/-1}

/* ---- phone ----
   Narrower than this the row grids stop being columns at all. A three-column
   grid takes its width from the first column, and the first column is the
   name — the one thing you opened the page to read. So the name gets a line
   of its own and everything still worth showing wraps onto a second one,
   which is also where the cells that were dropped at 880px come back. */
@media(max-width:560px){
.wrap{padding:0 14px 56px}
.top{margin:0 -14px 16px;padding:0 14px}

/* The tabs take a line of their own and split it evenly. Across one row a
   brand, three tabs and their badges did not fit: "Credentials" was cut off
   at the right edge, and a breadcrumb sitting after them was off-screen
   entirely — which is how a run page arrived with nothing naming it. */
.topbar{flex-wrap:wrap;height:auto;gap:0 10px;padding:9px 0 0}
.topbar .grow{display:none}
.brand span:last-child{display:inline}
.crumb{flex:1;font-size:12.5px}
/* The bottom margin is the point: without it the row sits directly on the
   sticky bar's border and reads as if it were part of it. */
/* One row that scrolls sideways, rather than four tabs split across two.
   None of the three arrangements fits: four labels and their badges want
   about 400px and the phone has 347px, an even split clipped "Credentials",
   and wrapping to two rows spent a second line of a screen that is already
   short on them. Scrolling gives the labels the width they need and puts the
   overflow a swipe away instead of a line down.

   The negative margin is what makes it read as scrollable: the strip runs to
   the screen edges, so an off-screen tab is cut by the edge rather than
   stopping neatly 14px short of it, which looks like the end of the row.
   It matches the padding .top adds back, so nothing overflows the page. */
.tabs{order:3;flex:0 0 calc(100% + 28px);flex-wrap:nowrap;gap:4px;margin:9px -14px;
padding:0 14px;overflow-x:auto;overscroll-behavior-x:contain;
-webkit-overflow-scrolling:touch;scrollbar-width:none}
.tabs::-webkit-scrollbar{display:none}
.tab{flex:none;padding:8px 11px;font-size:12.5px;gap:5px}
.tab .n{padding:0 5px}

.stats{gap:8px}
.stat{padding:11px 12px}
.stat b{font-size:19px}
h2{margin:20px 0 8px}

.row{display:flex;flex-wrap:wrap;align-items:center;gap:7px 10px;padding:12px 14px}
.row>:first-child{flex:1 1 100%;min-width:0}
.keep-sm{display:block}
/* A variable's value is the reason the page exists, and its note is what says
   which board 1844357900 actually is — so unlike the other tables' secondary
   columns both survive the stack, and the timestamp is what goes instead.
   "10m ago" is the least useful thing here; on a page about configuration,
   what a number means beats when it was typed. */
.vr .mono.trunc{flex:1 1 100%}
.vr .vnote{flex:1 1 100%}
.vr .actions{flex:1 1 100%;justify-content:flex-start}
/* A token row on a phone: the name on its line, then one meta line — scope,
   when it was last used, and the button pushed to the end of it.
   Two things had to be said to get there. Left alone, "last used" took a full
   line of its own and stranded Delete on a fourth. The basis has to be 0, not
   auto: flex decides where the line breaks from each item's content width
   before it shrinks anything, so with "auto" a long client name still pushed
   the button onto a line of its own. At 0 it claims no width for that decision
   and then grows into whatever the pill and the button leave, ellipsising. The call count stays behind hide-sm — it fits on
   neither line at this width, and the stats strip above already carries the
   total.
   Delete is deliberately not up beside the name. It is the loudest control on
   the row and the one that cannot be undone, and the first thing your eye
   lands on should be which token this is. */
.mr .lused{flex:1 1 0;min-width:0}
/* A stacked row is not a table any more, so a header of column names is one
   too, and it keeps only its first cell — which is still what says whether
   the rows under it are credentials or secrets. */
.row.head>:not(:first-child){display:none}
.row form,.row .actions{margin-left:auto}
/* The column header it stood under is gone, so the cell says what it is. */
.wf .next::before{content:"next ";color:var(--faint)}
.actions{gap:8px}
/* The buttons grow on a touch screen (.btn padding above) and an SVG sized in
   its own attributes does not, so the switch has to be told — left alone it
   keeps its desktop 28x16 next to a button that went from 23px tall to 29px,
   and reads as the small one of the pair. Scaled by the same ratio, and the
   column widened to hold it. */
svg.sw{width:36px;height:21px}
/* Opened on a phone, the reason box and its two buttons do not fit on one
   line, and squeezed onto one they shrink the button until its label breaks
   in half. Give the box the width and let the buttons take the line below. */
.bar .pauser{flex-wrap:wrap}
/* Only once it is open. Collapsed it is one ordinary button and should share
   a line like one, rather than reserving a row for a box that is not there. */
.bar .pauser:has(>.askpause:checked){flex:1 1 100%}
.bar .pauser>.step2{flex-wrap:wrap;width:100%}
.bar input.why{flex:1 1 100%;min-width:0}
/* Two lines of it, now that nothing is racing it for the width: one line of
   a failure is never the half that says what failed. */
.desc,.detail{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
/* The folder and the name share one line again — and the folder keeps its
   width while the name truncates, the way it does on a wide screen. */
.ex .name:has(.path){flex-wrap:nowrap}
.ex .name .path{flex:none}
.ex .name .path+b{flex-basis:auto;min-width:0}

/* 16px, or a phone browser zooms the page in when the field takes focus and
   leaves it that way. */
input[type=search],input[type=date],input[type=text],input[type=password],select,textarea{font-size:16px}
input[type=search]{max-width:none}
.toolbar input[type=search]{flex:1 1 100%}
/* A menu takes the toolbar's whole width and drops a panel the same width,
   which is the only way the two date fields inside one are wide enough to
   read — a popover sized to its own list of links left them 55px each. It
   also means the panel cannot hang off whichever edge it opened near. */
.toolbar>.menu{flex:1 1 100%}
/* The form around the workflow select is the third of those controls and has to
   match them, or it stops short of both edges. The spacer that positions it on
   one row has nothing to push against once the row has wrapped, so it only
   steals width — the same reason the topbar drops its own. */
.toolbar>form{flex:1 1 100%}
.toolbar>.grow{display:none}
.toolbar form .pick{flex:1}
.menu>summary b{margin-left:auto;text-align:right;min-width:0;
overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* All three filters are one full-width control each here, so they have to read
   as the same control — one size for the menus and the select alike. This was
   16px, which is the size that stops a phone browser zooming the page in when
   the select takes focus. 13px was asked for and accepts that zoom; a
   pointer:coarse guard around the old value would have kept both, but a narrow
   desktop window reports coarse too, so it would have meant no change at all
   for the case this was changed for. Restoring it is this one number. */
.menu>summary b,.pick select{font-size:13px}
.dates label>span{font-size:11px}
.pop{left:0;right:0;min-width:0;max-width:none}
.dates{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr)}
.dates input[type=date]{min-width:0}
.btn{padding:8px 12px}
.btn.icon{padding:8px 10px}
.kv td:first-child{width:96px}

/* Squeezed between a status and a duration there was no width left for it. */
details.item>summary{flex-wrap:wrap}
.item .url{flex:1 1 100%}

/* Time and level, then the message across the full width. Held to a 110px
   column the message wrapped every three words and a JSON payload was a
   stripe of punctuation. */
.logline{display:flex;flex-wrap:wrap;gap:2px 9px;padding:7px 14px}
.logline>:last-child{flex:1 1 100%}
.fbox>summary .fopen,.fbox>summary .fclose{display:none}
}
/* ---- the public demo (DEMO=1) ----
   The banner sits inside the sticky header, so it stays in view the way the
   tabs do. In the demo every POST form the guard would refuse is hidden — an
   attribute rule rather than a flag threaded through forty templates, and the
   guard in demo.ts is still what refuses them: this only spares a visitor a
   button that answers 403. What stays: Run now (/workflows/x/run) and a run's
   Resume and Replay (/runs/…). */
.demobar{display:flex;align-items:center;gap:10px 14px;flex-wrap:wrap;margin:10px 0 0;padding:9px 13px;
border-radius:10px;background:var(--accent-soft);border:1px solid color-mix(in srgb,var(--accent) 35%,transparent);
font-size:12.5px;color:var(--fg)}
.demobar .live{display:inline-flex;align-items:center;gap:7px;font-weight:700;color:var(--accent);
text-transform:uppercase;letter-spacing:.07em;font-size:11px;white-space:nowrap}
.demobar .live i{width:8px;height:8px;border-radius:50%;background:var(--green);
box-shadow:0 0 0 0 color-mix(in srgb,var(--green) 60%,transparent);animation:demopulse 2s infinite}
@keyframes demopulse{70%{box-shadow:0 0 0 7px transparent}100%{box-shadow:0 0 0 0 transparent}}
@media (prefers-reduced-motion:reduce){.demobar .live i{animation:none}}
.demobar .say{flex:1 1 380px;color:var(--muted);line-height:1.45}
.demobar .say b{color:var(--fg);font-weight:600}
.demobar .go{white-space:nowrap;font-weight:600}
.demobar .cta{padding:4px 11px;border-radius:7px;background:var(--accent);color:#fff}
.demobar .cta:hover{text-decoration:none;filter:brightness(1.08)}
.demo form[method="post"]:not([action$="/run"]):not([action^="/runs/"]){display:none}
.demotokens{margin:0 0 18px;padding:14px 16px;border:1px solid color-mix(in srgb,var(--accent) 35%,transparent);
border-radius:12px;background:var(--accent-soft)}
.demotokens h2{margin:0 0 6px;font-size:15px}
.demotokens p{margin:6px 0;font-size:12.5px;line-height:1.5}
.demotoken{margin:10px 0;padding:10px 12px;border-radius:9px;background:var(--panel);border:1px solid var(--border, color-mix(in srgb,var(--fg) 12%,transparent))}
.demotoken .dt-head{display:flex;gap:8px;align-items:center;margin-bottom:4px}
.demotoken .dt-row{display:flex;gap:10px;align-items:baseline;margin-top:5px;font-size:12px}
.demotoken .dt-row>span{flex:0 0 88px;color:var(--muted)}
.demotoken code{word-break:break-all;user-select:all}
.demo .pauser{display:none}
.demo details.vshared{display:none}
`;

/**
 * The dashboard's colours, type and reset without its components — what a
 * view's own app page gets. The components (`.pill`, `.btn`, `label`, …) would
 * otherwise restyle the app's elements of the same names under it.
 */
const THEME_CSS = CSS.slice(0, CSS.indexOf("/* ---- shell ---- */"));

/**
 * The one script the dashboard ships. It refreshes the page by swapping
 * `.wrap` from a fetch, not by re-navigating.
 *
 * A `<meta http-equiv="refresh">` re-runs the whole navigation, which under
 * basic auth means re-running the credential exchange every few seconds — and
 * a browser that declines to reuse the credentials answers with a prompt and
 * an error page instead of the dashboard. A fetch carries the credentials the
 * page already has, and a failed one leaves what you were reading on screen.
 *
 * The interval is read back off `.wrap` after every swap, so a page that stops
 * asking to be refreshed — a run that has finished — stops being polled.
 *
 * Because the swap throws away the DOM, everything the user did to it by hand
 * lives outside that DOM: the filter text in a closure, the collapsed folders
 * in localStorage. Both are re-applied to the replacement. Listeners are
 * delegated off `document` for the same reason.
 */
const SCRIPT = (seconds: number) => `
(() => {
  var query = "";
  var CLOSED = "automator:closed-folders";

  var closedSet = function () {
    try { return new Set(JSON.parse(localStorage.getItem(CLOSED) || "[]")); }
    catch (e) { return new Set(); }
  };
  var OPENED = "automator:opened";
  var openedSet = function () {
    try { return new Set(JSON.parse(localStorage.getItem(OPENED) || "[]")); }
    catch (e) { return new Set(); }
  };

  var apply = function () {
    var box = document.getElementById("filter");
    if (box && box.value !== query) box.value = query;
    var needle = query.trim().toLowerCase();
    document.querySelectorAll("[data-search]").forEach(function (row) {
      row.hidden = needle !== "" && row.dataset.search.indexOf(needle) === -1;
    });
    var closed = closedSet();
    document.querySelectorAll("details[data-group]").forEach(function (group) {
      var rows = group.querySelectorAll("[data-search]");
      var shown = 0;
      rows.forEach(function (r) { if (!r.hidden) shown++; });
      group.hidden = rows.length > 0 && shown === 0;
      // A search opens the folders it matched in; otherwise the stored state wins.
      group.open = needle !== "" ? true : !closed.has(group.dataset.group);
      var badge = group.querySelector("[data-count]");
      if (badge) badge.textContent = shown === rows.length ? rows.length : shown + " / " + rows.length;
    });
    // The opposite default to a folder: closed until opened, and the opening
    // is what is remembered.
    var opened = openedSet();
    document.querySelectorAll("details[data-reveal]").forEach(function (d) {
      d.open = opened.has(d.dataset.reveal);
    });
    var none = document.getElementById("no-matches");
    if (none) none.hidden = needle === "" || document.querySelector("[data-search]:not([hidden])") !== null;
  };

  document.addEventListener("input", function (e) {
    if (!e.target || e.target.id !== "filter") return;
    query = e.target.value;
    apply();
  });

  // A <details> menu closes on its own summary and on nothing else, which is
  // the one thing everybody expects of a menu.
  document.addEventListener("click", function (e) {
    document.querySelectorAll("details.menu[open]").forEach(function (d) {
      if (!d.contains(e.target)) d.open = false;
    });
  });

  document.addEventListener("change", function (e) {
    if (e.target && e.target.matches && e.target.matches("[data-autosubmit]")) e.target.form.submit();
  });

  // Delete is the one control here that cannot be undone by pressing it again.
  document.addEventListener("submit", function (e) {
    var ask = e.target && e.target.dataset && e.target.dataset.confirm;
    if (ask && !confirm(ask)) { e.preventDefault(); return; }
    // A form that makes something new goes once: a double click on "Create"
    // was a second token.
    if (e.target && e.target.hasAttribute && e.target.hasAttribute("data-once")) {
      if (e.target.dataset.sent) e.preventDefault();
      else e.target.dataset.sent = "1";
    }
  });

  // Persisted from the click and not from "toggle", because apply() opens and
  // closes folders itself — a search that opens every folder would otherwise
  // be indistinguishable from the user opening every folder, and would erase
  // what they had collapsed. A click on a summary is only ever the user, and
  // keyboard activation dispatches one too.
  document.addEventListener("click", function (e) {
    var reveal = e.target.closest && e.target.closest("details[data-reveal] > summary");
    if (reveal) {
      var r = reveal.parentElement;
      var opened = openedSet();
      if (r.open) opened.delete(r.dataset.reveal); else opened.add(r.dataset.reveal);
      try { localStorage.setItem(OPENED, JSON.stringify(Array.from(opened))); } catch (err) {}
      return;
    }
    var summary = e.target.closest && e.target.closest("details[data-group] > summary");
    if (!summary) return;
    var d = summary.parentElement;
    var closed = closedSet();
    // The default action has not run yet, so "open" is still the old state.
    if (d.open) closed.add(d.dataset.group); else closed.delete(d.dataset.group);
    try { localStorage.setItem(CLOSED, JSON.stringify(Array.from(closed))); } catch (err) {}
  });

  // On a phone the tab strip scrolls sideways, so the tab you are on can
  // start off-screen — which is how you end up on a page whose tab you
  // cannot see is the current one. Only when it actually scrolls: at a
  // desktop width the row fits and scrollIntoView would still nudge the page.
  var showCurrentTab = function () {
    var strip = document.querySelector(".tabs");
    var cur = strip && strip.querySelector("[aria-current]");
    if (!cur || strip.scrollWidth <= strip.clientWidth) return;
    // Written out rather than scrollIntoView, which measures against the
    // padding box and left the last tab sitting under the strip's own 14px
    // of padding — half a word short of the thing this is for.
    var pad = 14;
    var atLeast = cur.offsetLeft + cur.offsetWidth + pad - strip.clientWidth;
    var atMost = cur.offsetLeft - pad;
    strip.scrollLeft = Math.max(0, Math.min(atMost, Math.max(atLeast, strip.scrollLeft)));
  };


  // ---- the flow canvas ----
  // Pan, zoom and the node panel. The view of each canvas — where it is
  // scrolled to, how far zoomed, which node is open — lives here and not in
  // the DOM, because the refresh swaps the DOM out from under it every few
  // seconds; setupCanvases() puts it back on the replacement.
  var VIEWS = {};
  var gesture = null;

  var world = function (c) { return c.querySelector(".fworld"); };
  var show = function (c, v) {
    VIEWS[c.dataset.canvas] = v;
    world(c).style.transform = "translate(" + v.x + "px," + v.y + "px) scale(" + v.s + ")";
  };
  var clampScale = function (s) { return Math.max(0.15, Math.min(2.2, s)); };
  // The whole flow on screen — unless that makes the names too small to
  // read, which a long flow on a phone always does. Then the first view is
  // at reading size and starts at the trigger, with the main line a third of
  // the way down; the Fit button still fits everything.
  var fitView = function (c, whole) {
    var w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return null;
    var W = Number(c.dataset.w), H = Number(c.dataset.h), m = 16;
    var s = Math.min((w - 2 * m) / W, (h - 2 * m) / H, 1);
    var readable = w < 640 ? 0.8 : 0.9;
    if (!whole && s < readable) {
      s = readable;
      var main = Number(c.dataset.main);
      return { s: s, x: m, y: H * s <= h - 2 * m ? (h - H * s) / 2 : Math.min(m, h / 3 - main * s) };
    }
    s = clampScale(s);
    return { s: s, x: (w - W * s) / 2, y: (h - H * s) / 2 };
  };
  var zoomAt = function (c, factor, px, py) {
    var v = VIEWS[c.dataset.canvas];
    if (!v) return;
    var s = clampScale(v.s * factor);
    var k = s / v.s;
    show(c, { s: s, x: px - (px - v.x) * k, y: py - (py - v.y) * k, sel: v.sel });
  };
  var openNode = function (c, id) {
    var det = c.querySelector('[data-det="' + id + '"]');
    var panel = c.querySelector(".fpanel");
    if (!det || !panel) return;
    c.querySelectorAll(".fnd.sel").forEach(function (n) { n.classList.remove("sel"); });
    var node = c.querySelector('.fnd[data-node="' + id + '"]');
    if (node) node.classList.add("sel");
    panel.querySelector(".fpbody").innerHTML = det.innerHTML;
    panel.hidden = false;
    var v = VIEWS[c.dataset.canvas];
    if (v) v.sel = id;
  };
  var closeNode = function (c) {
    var panel = c.querySelector(".fpanel");
    if (panel) panel.hidden = true;
    c.querySelectorAll(".fnd.sel").forEach(function (n) { n.classList.remove("sel"); });
    var v = VIEWS[c.dataset.canvas];
    if (v) v.sel = null;
  };
  var setupCanvases = function () {
    document.querySelectorAll(".fcanvas").forEach(function (c) {
      var v = VIEWS[c.dataset.canvas] || fitView(c, false);
      if (!v) return; // inside a closed <details>: set up when it opens
      show(c, v);
      if (v.sel != null) openNode(c, v.sel);
    });
  };
  // A <details> that opens shows a canvas that had no size to fit to.
  document.addEventListener("toggle", function (e) {
    if (e.target && e.target.open && e.target.querySelector) {
      e.target.querySelectorAll(".fcanvas").forEach(function (c) {
        var v = VIEWS[c.dataset.canvas] || fitView(c, false);
        if (v) show(c, v);
      });
    }
  }, true);

  var local = function (c, e) {
    var r = c.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  document.addEventListener("pointerdown", function (e) {
    var c = e.target.closest && e.target.closest(".fcanvas");
    if (!c || e.button > 0 || e.target.closest(".fpanel,.fctl")) return;
    if (!VIEWS[c.dataset.canvas]) return;
    if (!gesture || gesture.c !== c) gesture = { c: c, pts: {}, moved: false, node: null };
    var p = local(c, e);
    gesture.pts[e.pointerId] = p;
    var ids = Object.keys(gesture.pts);
    var node = e.target.closest(".fnd");
    gesture.node = ids.length === 1 && node ? node.dataset.node : null;
    gesture.start = p;
    gesture.view = VIEWS[c.dataset.canvas];
    if (ids.length === 2) {
      var a = gesture.pts[ids[0]], b = gesture.pts[ids[1]];
      gesture.dist = Math.hypot(a.x - b.x, a.y - b.y);
      gesture.mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      gesture.moved = true;
    }
    try { c.setPointerCapture(e.pointerId); } catch (err) {}
  });
  document.addEventListener("pointermove", function (e) {
    if (!gesture || !(e.pointerId in gesture.pts)) return;
    var c = gesture.c;
    var p = local(c, e);
    gesture.pts[e.pointerId] = p;
    var ids = Object.keys(gesture.pts);
    var v0 = gesture.view;
    if (ids.length >= 2) {
      var a = gesture.pts[ids[0]], b = gesture.pts[ids[1]];
      var dist = Math.hypot(a.x - b.x, a.y - b.y);
      var mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      var s = clampScale(v0.s * dist / (gesture.dist || 1));
      var k = s / v0.s;
      show(c, { s: s, x: mid.x - (gesture.mid.x - v0.x) * k, y: mid.y - (gesture.mid.y - v0.y) * k, sel: v0.sel });
      return;
    }
    var dx = p.x - gesture.start.x, dy = p.y - gesture.start.y;
    if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
    gesture.moved = true;
    c.classList.add("drag");
    show(c, { s: v0.s, x: v0.x + dx, y: v0.y + dy, sel: VIEWS[c.dataset.canvas].sel });
  });
  var lift = function (e) {
    if (!gesture || !(e.pointerId in gesture.pts)) return;
    var c = gesture.c;
    delete gesture.pts[e.pointerId];
    var left = Object.keys(gesture.pts);
    if (left.length === 0) {
      // A press that did not move is a click. Handled here rather than by a
      // click listener, because pointer capture sends the click to the canvas.
      if (!gesture.moved && e.type === "pointerup") {
        if (gesture.node != null) openNode(c, gesture.node);
        else closeNode(c);
      }
      c.classList.remove("drag");
      gesture = null;
    } else {
      // One finger of a pinch lifted: carry on as a drag from here.
      gesture.start = gesture.pts[left[0]];
      gesture.view = VIEWS[c.dataset.canvas];
    }
  };
  document.addEventListener("pointerup", lift);
  document.addEventListener("pointercancel", lift);
  document.addEventListener("wheel", function (e) {
    var c = e.target.closest && e.target.closest(".fcanvas");
    if (!c || e.target.closest(".fpanel") || !VIEWS[c.dataset.canvas]) return;
    e.preventDefault();
    var p = local(c, e);
    var dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomAt(c, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0018)), p.x, p.y);
  }, { passive: false });
  // overflow:hidden still scrolls when the browser brings a focused node
  // into view, and a scrolled canvas throws every coordinate here off. Undo
  // that, and pan to the node instead, so tabbing through the nodes works.
  document.addEventListener("scroll", function (e) {
    var c = e.target;
    if (!c.classList || !c.classList.contains("fcanvas")) return;
    c.scrollLeft = 0;
    c.scrollTop = 0;
  }, true);
  document.addEventListener("focusin", function (e) {
    var node = e.target.closest && e.target.closest(".fnd");
    var c = node && node.closest(".fcanvas");
    var v = c && VIEWS[c.dataset.canvas];
    if (!v || gesture) return;
    var r = node.getBoundingClientRect(), cr = c.getBoundingClientRect(), m = 40;
    var dx = r.left < cr.left + m ? cr.left + m - r.left : r.right > cr.right - m ? cr.right - m - r.right : 0;
    var dy = r.top < cr.top + m ? cr.top + m - r.top : r.bottom > cr.bottom - m ? cr.bottom - m - r.bottom : 0;
    if (dx || dy) show(c, { s: v.s, x: v.x + dx, y: v.y + dy, sel: v.sel });
  });
  document.addEventListener("click", function (e) {
    var c = e.target.closest && e.target.closest(".fcanvas");
    if (!c) return;
    var z = e.target.closest("[data-fz]");
    if (z) {
      var v = z.dataset.fz;
      if (v === "fit") {
        var f = fitView(c, true);
        if (f) show(c, { s: f.s, x: f.x, y: f.y, sel: (VIEWS[c.dataset.canvas] || {}).sel });
      } else {
        zoomAt(c, v === "in" ? 1.25 : 0.8, c.clientWidth / 2, c.clientHeight / 2);
      }
      return;
    }
    if (e.target.closest("[data-fclose]")) { closeNode(c); return; }
    // The keyboard's click on a focused node: a mouse's went through pointerup.
    var node = e.detail === 0 && e.target.closest(".fnd");
    if (node) openNode(c, node.dataset.node);
  });

  apply();
  showCurrentTab();
  setupCanvases();

  var tick = async function () {
    var el = document.querySelector(".wrap");
    var secs = el ? Number(el.dataset.poll || 0) : 0;
    if (!secs) return;
    // Any focused control, not just the search box: the refresh replaces the
    // whole page, and a half-typed date would vanish under the user's cursor.
    var el2 = document.activeElement;
    var busy = !!(el2 && el2.matches && el2.matches("input,select,textarea"));
    // An open menu is being used too, and the swap would shut it mid-choice.
    if (document.querySelector("details.menu[open]")) busy = true;
    // Same for a pause waiting on its reason: the swap would fold the box
    // back up and throw away what had been typed into it.
    if (document.querySelector(".pauser > .askpause:checked")) busy = true;
    // And a finger or a mouse still down on the flow canvas.
    if (gesture) busy = true;
    // A view's form with something typed in it, focused or not: the swap
    // would hand back empty boxes and lose the half-written message.
    document.querySelectorAll(".vform input").forEach(function (i) { if (i.value) busy = true; });
    if (!document.hidden && !busy) {
      try {
        var res = await fetch(location.href, { credentials: "same-origin" });
        if (res.ok) {
          var doc = new DOMParser().parseFromString(await res.text(), "text/html");
          var next = doc.querySelector(".wrap");
          if (next) {
            // The swap replaces the tab strip too, and a replaced element
            // starts scrolled to the left. Carry the offset over, or every
            // refresh drags the row back under the user's thumb.
            var strip = el.querySelector(".tabs");
            var left = strip ? strip.scrollLeft : 0;
            el.replaceWith(next);
            var after = next.querySelector(".tabs");
            if (after) after.scrollLeft = left;
            apply();
            setupCanvases();
          }
        }
      } catch (err) {}
    }
    setTimeout(tick, secs * 1000);
  };
  setTimeout(tick, ${seconds} * 1000);
})();`;

const ICON_FOLDER = raw(
  `<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M1.75 1A1.75 1.75 0 0 0 0 2.75v10.5C0 14.216.784 15 1.75 15h12.5A1.75 1.75 0 0 0 16 13.25v-8.5A1.75 1.75 0 0 0 14.25 3H7.5a.25.25 0 0 1-.2-.1l-.9-1.2A1.75 1.75 0 0 0 5 1H1.75Z"/></svg>`,
);
const ICON_HOME = raw(
  `<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M8 .5 15 6v9.5H9.75V10.5h-3.5V15.5H1V6L8 .5Z"/></svg>`,
);
/**
 * The on/off switch, drawn in whichever position the workflow is in.
 *
 * A toggle rather than another glyph, and that is the second attempt: resume
 * was first a play triangle inside a ring, which at 11px is a dot next to the
 * Run now triangle it sits beside — two different acts (start it once now,
 * let it start itself again) that looked like the same button. A switch cannot
 * be confused with a play button at any size, and it shows the current state
 * instead of only the action, which is what the row was missing.
 */
const ICON_SWITCH_ON = raw(
  `<svg class="sw on" viewBox="0 0 28 16" width="28" height="16" aria-hidden="true"><rect x=".75" y=".75" width="26.5" height="14.5" rx="7.25" fill="currentColor"/><circle class="knob" cx="20" cy="8" r="5"/></svg>`,
);
const ICON_SWITCH_OFF = raw(
  `<svg class="sw" viewBox="0 0 28 16" width="28" height="16" aria-hidden="true"><rect x=".75" y=".75" width="26.5" height="14.5" rx="7.25" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="8" cy="8" r="5" fill="currentColor"/></svg>`,
);
const ICON_PLAY = raw(
  `<svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true"><path d="M4.6 3.1v9.8c0 .4.45.65.79.43l7.7-4.9a.5.5 0 0 0 0-.86l-7.7-4.9a.5.5 0 0 0-.79.43Z"/></svg>`,
);

type Tab =
  | "workflows"
  | "executions"
  | "views"
  | "tables"
  | "agents"
  | "credentials"
  | "variables"
  | "mcp"
  | null;

interface Shell {
  /** Browser title and, on detail pages, the breadcrumb next to the tabs. */
  title: string;
  tab: Tab;
  /** Seconds between background refreshes, or null to leave the page alone. */
  refresh?: number | null;
  /** Rendered next to the tabs on pages that are not a tab themselves. */
  crumb?: HtmlEscapedString | Promise<HtmlEscapedString> | null;
  /** Tab badges — kept out of the pages so every page can show them. */
  badges?: {
    workflows?: number | null;
    failed?: number | null;
    unconnected?: number | null;
    /** Tokens that have been used at least once — "how many things are connected". */
    agents?: number | null;
    /** How many data tables are loaded. */
    tables?: number | null;
    /** How many agents the project defines. */
    agentCount?: number | null;
  };
}

function layout(shell: Shell, body: HtmlEscapedString | Promise<HtmlEscapedString>) {
  const { title, tab, refresh = null, crumb = null, badges = {} } = shell;
  return html`<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>${title} · automator</title>
<style>${raw(CSS)}${raw(VIEW_CSS)}</style>
</head><body${DEMO ? raw(' class="demo"') : ""}><div class="wrap"${refresh ? raw(` data-poll="${refresh}"`) : ""}>
  <div class="top">${DEMO ? demoBanner() : ""}<div class="topbar">
    <a class="brand" href="/"><span class="mark">A</span><span>automator</span></a>
    <nav class="tabs">
      <a class="tab" href="/" ${tab === "workflows" ? raw('aria-current="page"') : ""}>Workflows${
        badges.workflows != null ? html`<span class="n">${badges.workflows}</span>` : ""
      }</a>
      <a class="tab" href="/runs" ${tab === "executions" ? raw('aria-current="page"') : ""}>Executions${
        badges.failed ? html`<span class="n bad">${badges.failed}</span>` : ""
      }</a>
      <a class="tab" href="/views" ${tab === "views" ? raw('aria-current="page"') : ""}>Views</a>
      <a class="tab" href="/tables" ${tab === "tables" ? raw('aria-current="page"') : ""}>Tables${
        badges.tables ? html`<span class="n">${badges.tables}</span>` : ""
      }</a>
      <a class="tab" href="/agents" ${tab === "agents" ? raw('aria-current="page"') : ""}>Agents${
        badges.agentCount ? html`<span class="n">${badges.agentCount}</span>` : ""
      }</a>
      <a class="tab" href="/credentials" ${tab === "credentials" ? raw('aria-current="page"') : ""}>Credentials${
        badges.unconnected ? html`<span class="n bad">${badges.unconnected}</span>` : ""
      }</a>
      <a class="tab" href="/variables" ${tab === "variables" ? raw('aria-current="page"') : ""}>Variables</a>
      <a class="tab" href="/mcp-tokens" ${tab === "mcp" ? raw('aria-current="page"') : ""}>MCP${
        badges.agents ? html`<span class="n">${badges.agents}</span>` : ""
      }</a>
    </nav>
    <span class="grow"></span>
    ${crumb ?? ""}
  </div></div>
  ${body}
</div>
<script>${raw(SCRIPT(refresh ?? 0))}</script>
</body></html>`;
}

/*
 * The public demo's additions to the shell — see src/server/demo.ts for what
 * DEMO=1 is. Read once: it is an environment setting, not something a page
 * can change.
 */
const DEMO = process.env.DEMO === "1";

/**
 * One line above the tabs on every page of the demo: that it is live, what a
 * visitor can do, and where to go first. `DEMO_START` (a path) is the "start
 * here" link, `DEMO_CTA_URL`/`DEMO_CTA_LABEL` the way to get the real thing;
 * both are optional, and only a path or an https URL is linked.
 */
/**
 * The demo's published MCP tokens, with everything needed to connect one.
 * Shown only with DEMO=1 — on a real runner a token is shown once, at
 * minting, and never again; these are public by design (see demo.ts).
 */
function demoMcpTokens(base: string) {
  const tokens = publishedTokens();
  if (!tokens.length) return "";
  return html`<div class="demotokens">
    <h2>Point your own Claude at this demo</h2>
    <p class="muted">
      These tokens are public on purpose — on your own runner a token is shown once, when you make it.
      The first reads the runner (runs, failures, steps, tables); the second is the Mission control
      agent, which can also sign the guestbook and decide a launch.
    </p>
    ${tokens.map(
      (t) => html`<div class="demotoken">
        <div class="dt-head"><b>${t.name}</b> <span class="pill">${t.scope === "read" ? "read-only" : "full"}</span></div>
        ${t.pitch ? html`<div class="muted">${t.pitch}</div>` : ""}
        <div class="dt-row"><span>URL</span><code class="mono">${base}/mcp/${t.id}</code></div>
        <div class="dt-row"><span>Token</span><code class="mono">${t.token}</code></div>
        <div class="dt-row"><span>Claude Code</span><code class="mono"
          >claude mcp add --transport http ${clientName(t.name)} ${base}/mcp/${t.id} --header "Authorization: Bearer ${t.token}"</code
        ></div>
      </div>`,
    )}
    <p class="muted">
      In claude.ai: <b>Add custom connector</b>, paste the URL, and add a request header
      <code class="mono">Authorization</code> with <code class="mono">Bearer</code>, a space, and the token.
    </p>
  </div>`;
}

function demoBanner() {
  const start = process.env.DEMO_START;
  const cta = process.env.DEMO_CTA_URL;
  const safe = (u: string | undefined) => (u && (/^\/(?!\/)/.test(u) || /^https:\/\//.test(u)) ? u : null);
  return html`<div class="demobar">
    <span class="live"><i></i>Live demo</span>
    <span class="say">Everything here is really running — these workflows call public APIs on their own
      schedules. Open a run to see every step's data, press <b>Run now</b>, or replay a run.
      Settings that change the runner are switched off.</span>
    ${safe(start) ? html`<a class="go" href="${safe(start)}">Start here →</a>` : ""}
    ${safe(cta) ? html`<a class="go cta" href="${safe(cta)}">${process.env.DEMO_CTA_LABEL || "Get automator"}</a>` : ""}
  </div>`;
}

/** What a visitor sees when the demo refuses a write, or rate-limits one. */
export function demoRefusalPage(message: string) {
  return layout(
    { title: "Not in the demo", tab: null },
    html`<div class="card"><div class="empty">
      <b>Not in the demo</b>
      ${message}
      <div style="margin-top:14px"><a class="btn" href="javascript:history.back()">← Back</a></div>
    </div></div>`,
  );
}

/**
 * The 401 body. Hono's basicAuth answers with `application/octet-stream`,
 * which a browser cannot render for a top-level navigation — dismissing the
 * prompt reads as a failed request rather than a refused one.
 */
export function unauthorizedPage() {
  return layout(
    { title: "Unauthorized", tab: null },
    html`<div class="card"><div class="empty">
      <b>Sign in required</b>
      These pages need the credentials in <code class="mono">DASHBOARD_USER</code> and
      <code class="mono">DASHBOARD_PASS</code>. Reload to be asked again.
    </div></div>`,
  );
}

/* ---------------------------------------------------------------- format */

/*
 * Casing rule, so it does not drift again: text this file *writes* is sentence
 * case — page titles, row labels, badges, buttons, filter chips. Text the
 * system *stores* is rendered verbatim, which for this project means lowercase
 * — statuses, log levels, trigger kinds, cron expressions, file paths and
 * workflow names (the loader constrains names to lowercase-and-dashes). So a
 * "Status" row holds a `failed` pill, and that is deliberate: the pill is the
 * value you would grep for, the label is not.
 */

/**
 * "2026-11-14 9:05:09 PM" in the server's zone (TZ). Not `toISOString()`:
 * that is always UTC, so a dashboard in Kuala Lumpur showed every time eight
 * hours behind, while the edit form beside it (localInput) showed the right one.
 */
const fmt = (ts: number | null) => (ts ? `${localInput(ts).slice(0, 10)} ${clock12(ts, true)}` : "—");

/**
 * "7:05 PM" (or "7:05:09 PM" with seconds) in the server's zone. Every clock
 * time a person reads is 12-hour; only the datetime-local input value
 * (localInput) stays 24-hour, because that is the format the input takes.
 */
function clock12(ms: number, seconds = false, millis = false): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  const h = d.getHours();
  let t = `${h % 12 || 12}:${p(d.getMinutes())}`;
  if (seconds || millis) t += `:${p(d.getSeconds())}`;
  if (millis) t += `.${String(d.getMilliseconds()).padStart(3, "0")}`;
  return `${t} ${h < 12 ? "AM" : "PM"}`;
}

// One spelling of a duration for the whole dashboard, views included — see
// formatDuration in src/core/views.ts.
const dur = (ms: number | null) => formatDuration(ms);

/** "just now" / "4m ago" / "in 2h" — absolute time stays in the title attribute. */
function relative(ts: number | null): string {
  if (!ts) return "—";
  const delta = ts - Date.now();
  const ahead = delta > 0;
  const s = Math.round(Math.abs(delta) / 1000);
  const say = (n: number, unit: string) => (ahead ? `in ${n}${unit}` : `${n}${unit} ago`);
  if (s < 45) return ahead ? "any moment" : "just now";
  if (s < 3600) return say(Math.round(s / 60), "m");
  if (s < 86_400) return say(Math.round(s / 3600), "h");
  return say(Math.round(s / 86_400), "d");
}

const statusPill = (s: string) => html`<span class="pill ${s}">${s}</span>`;

const triggerLabel = (wf: LoadedWorkflow) =>
  wf.trigger.kind === "cron"
    ? `cron · ${wf.trigger.expression}`
    : wf.trigger.kind === "poll"
      ? `poll · ${wf.trigger.expression}`
      : wf.trigger.kind === "webhook"
        ? `${wf.trigger.method ?? "POST"} /hooks/${wf.trigger.path}`
        : "manual";

/**
 * The "Last polled" row. A tick that starts no run leaves nothing in the runs
 * list by design, so this is the only place a poll's cadence — or its fetch
 * quietly failing — can be read.
 */
function lastPollCell(tick: PollRecord | null) {
  if (!tick) return html`— <span class="muted">(no tick recorded yet)</span>`;
  const when = html`${fmt(tick.at)} <span class="muted">(${relative(tick.at)})</span>`;
  return tick.error
    ? html`${when} <span class="failed">· fetch failed: ${tick.error}</span>`
    : html`${when}
        <span class="muted">· ${tick.items ?? 0} item(s), ${tick.fresh ?? 0} new</span>`;
}

/** The same facts as one line, for the stat tile's hover. */
function pollTitle(tick: PollRecord | null): string {
  if (!tick) return "no tick recorded yet — this poll has not run since the server started";
  if (tick.error) return `${fmt(tick.at)} — fetch failed: ${tick.error}`;
  return `${fmt(tick.at)} — ${tick.items ?? 0} item(s) returned, ${tick.fresh ?? 0} new`;
}

function pretty(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    return json;
  }
}

/* ------------------------------------------------------------- workflows */

/** Top-level workflows first — `""` sorts before any folder name. */
function groupByFolder<T extends { folder: string | null }>(workflows: T[]): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const w of workflows) {
    const key = w.folder ?? "";
    const list = groups.get(key);
    if (list) list.push(w);
    else groups.set(key, [w]);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}

/**
 * Bars run oldest-to-newest left-to-right, which is the opposite of the order
 * the query returns them in.
 */
function healthStrip(pulses: RunPulse[]) {
  if (pulses.length === 0) return html`<span class="mono muted" style="font-size:11px">—</span>`;
  const bars = [...pulses].reverse();
  const longest = Math.max(...bars.map((p) => p.duration_ms ?? 0), 1);
  return html`<span class="spark" title="${bars.length} most recent run(s), oldest first">
    ${bars.map((p) => {
      // Height carries duration, so a run that suddenly takes far longer than
      // its neighbours is visible without opening anything.
      const h = 6 + Math.round(10 * Math.min(1, (p.duration_ms ?? 0) / longest));
      return html`<i class="${p.status}" style="height:${h}px"></i>`;
    })}
  </span>`;
}

/**
 * "Updated" is when the file's contents last changed, not when it last ran —
 * absent for a workflow whose first boot has not happened yet, which only
 * shows up in the window between adding a file and restarting.
 */
function updatedCell(version: WorkflowVersion | undefined) {
  if (!version) return html`<span class="mono muted">—</span>`;
  const added = version.updated_at === version.first_seen;
  return html`<span class="mono muted trunc"
    title="${added ? "Added" : "Changed"} ${fmt(version.updated_at)}"
    >${relative(version.updated_at)}</span>`;
}

function workflowRow(
  w: LoadedWorkflow,
  nextRun: (name: string) => Date | null,
  pulses: RunPulse[],
  version: WorkflowVersion | undefined,
  /** Credentials this workflow declared that are not connected yet. */
  blocked: string[],
  /** How many deliveries this workflow's hook turned away, if any. */
  rejected: { count: number; last_at: number } | undefined,
  /** Set when an operator switched this one off from here. */
  paused: WorkflowPause | undefined,
) {
  const next = nextRun(w.name);
  const last = pulses[0];
  const disabled = w.enabled === false;
  const off = disabled || paused !== undefined;
  // The state words are in the filter text so "paused" narrows the list to the
  // switched-off ones — which is the question somebody types that word to ask.
  const search = (
    `${w.name} ${w.description ?? ""} ${w.file} ${w.trigger.kind}` +
    `${paused ? " paused" : ""}${disabled ? " disabled" : ""}`
  ).toLowerCase();
  return html`
    <div class="row wf ${off ? "off" : ""}" data-search="${search}">
      <div style="min-width:0">
        <div class="name">
          <span class="dot ${last?.status ?? ""}"
                title="${last ? `last run ${last.status} · ${relative(last.started_at)}` : "never run"}"></span>
          <b><a href="/workflows/${w.name}">${w.name}</a></b>
          ${disabled ? html`<span class="tag">Disabled</span>` : ""}
          <!-- Both can never show at once: pausing something the file already
               disabled is refused, because there would be nothing to subtract. -->
          ${paused
            ? html`<span class="tag paused"
                     title="Paused ${relative(paused.paused_at)}${paused.note ? ` — ${paused.note}` : ""}"
                     >Paused</span>`
            : ""}
          ${blocked.length > 0
            ? html`<a class="tag failed" href="/credentials"
                      title="Runs are refused until ${blocked.join(", ")} is connected">Blocked</a>`
            : ""}
          ${rejected
            ? html`<a class="tag failed" href="/workflows/${w.name}"
                      title="${rejected.count} call(s) turned away before a run started, last ${relative(rejected.last_at)}"
                      >${rejected.count} rejected</a>`
            : ""}
        </div>
        ${blocked.length > 0
          ? html`<div class="desc failed">Not connected: ${blocked.join(", ")}</div>`
          : w.description
            ? html`<div class="desc">${w.description}</div>`
            : ""}
      </div>
      <div class="mono muted trunc hide-sm" title="${triggerLabel(w)}">${triggerLabel(w)}</div>
      <div class="hide-sm">${healthStrip(pulses)}</div>
      <div class="hide-sm">${updatedCell(version)}</div>
      <div class="mono muted trunc next" title="${next ? fmt(next.getTime()) : "no schedule"}">
        ${next ? relative(next.getTime()) : "—"}
      </div>
      <div class="actions">
        <!-- Run now stays available while paused, deliberately: "off" means it
             stops firing by itself, not that you cannot try it. -->
        <form method="post" action="/workflows/${w.name}/run">
          <button class="btn icon" type="submit" title="Run now">${ICON_PLAY}</button>
        </form>
        ${disabled
          ? html`<button class="toggle" type="button" disabled
                    title="Disabled in workflows/${w.file} — that file sets enabled: false. This switch cannot turn it on; change the file and deploy.">
                ${ICON_SWITCH_OFF}
              </button>`
          : paused
            ? html`<form method="post" action="/workflows/${w.name}/resume">
                <input type="hidden" name="back" value="list">
                <button class="toggle" type="submit" title="Switch on — let it fire on its own again">
                  ${ICON_SWITCH_OFF}
                </button>
              </form>`
            : html`<form method="post" action="/workflows/${w.name}/pause">
                <input type="hidden" name="back" value="list">
                <button class="toggle on" type="submit" title="Switch off — stop it firing on its own. Run now still works.">
                  ${ICON_SWITCH_ON}
                </button>
              </form>`}
      </div>
    </div>
  `;
}

export function workflowsPage(
  workflows: LoadedWorkflow[],
  nextRun: (name: string) => Date | null,
  pulses: RunPulse[],
  /** Per status over the default window — the cards and the tab badge. */
  counts: Record<string, number>,
  versions: Map<string, WorkflowVersion>,
  /** Workflow name → the credentials it declared that are not connected. */
  blocked: Map<string, string[]>,
  /** Workflow name → deliveries its hook turned away. Absent for most. */
  rejected: Map<string, { count: number; last_at: number }> = new Map(),
  /** Workflow name → the pause an operator put on it. Empty for most. */
  paused: Map<string, WorkflowPause> = new Map(),
) {
  const byWorkflow = new Map<string, RunPulse[]>();
  for (const p of pulses) {
    const list = byWorkflow.get(p.workflow);
    if (list) list.push(p);
    else byWorkflow.set(p.workflow, [p]);
  }

  const groups = groupByFolder(workflows);
  // What actually fires on its own: neither the file count nor the enabled
  // count, once a pause can subtract from both.
  const active = workflows.filter((w) => w.enabled !== false && !paused.has(w.name)).length;
  const pausedHere = workflows.filter((w) => paused.has(w.name)).length;
  const runsInWindow = Object.values(counts).reduce((a, b) => a + b, 0);
  const failedInWindow = counts.failed ?? 0;

  const header = html`<div class="row wf head">
    <div>Workflow</div>
    <div class="hide-sm">Trigger</div>
    <div class="hide-sm">Health</div>
    <div class="hide-sm">Updated</div>
    <div>Next</div>
    <div></div>
  </div>`;

  return layout(
    {
      title: "Workflows",
      tab: "workflows",
      refresh: 15,
      badges: { workflows: workflows.length, failed: failedInWindow, unconnected: blocked.size },
    },
    html`
      <div class="stats">
        <div class="stat"><b>${active}</b><span>active workflows</span></div>
        ${pausedHere > 0
          ? html`<div class="stat"><b class="skipped">${pausedHere}</b><span>paused</span></div>`
          : ""}
        <div class="stat"><b>${groups.length}</b><span>folder${groups.length === 1 ? "" : "s"}</span></div>
        <div class="stat"><b>${runsInWindow}</b><span>runs · ${DEFAULT_RANGE_LABEL}</span></div>
        ${blocked.size > 0
          ? html`<div class="stat"><b class="failed">${blocked.size}</b><span>blocked</span></div>`
          : ""}
        <div class="stat"><b class="${failedInWindow ? "failed" : ""}">${failedInWindow}</b><span>failed · ${DEFAULT_RANGE_LABEL}</span></div>
      </div>

      <div class="toolbar">
        <input type="search" id="filter" placeholder="Filter workflows…" autocomplete="off" spellcheck="false">
        <span class="muted mono" style="font-size:12px">${workflows.length} in ${groups.length} folder${groups.length === 1 ? "" : "s"}</span>
      </div>

      ${workflows.length === 0
        ? html`<div class="card"><div class="empty">
            <b>No workflows yet</b>
            Drop a file that default-exports <code class="mono">defineWorkflow()</code> into
            <code class="mono">./workflows</code> — subdirectories become the folders here.
          </div></div>`
        : groups.map(
            ([folder, group]) => html`
              <details class="folder" data-group="${folder || "/"}" open>
                <summary>
                  ${folder ? ICON_FOLDER : ICON_HOME}
                  <span class="fname">${folder ? html`workflows/<b>${folder}</b>/` : html`workflows/<i>(top level)</i>`}</span>
                  <span class="grow"></span>
                  <span class="tag" data-count>${group.length}</span>
                </summary>
                ${header}
                ${group.map((w) =>
                  workflowRow(
                    w,
                    nextRun,
                    byWorkflow.get(w.name) ?? [],
                    versions.get(w.name),
                    blocked.get(w.name) ?? [],
                    rejected.get(w.name),
                    paused.get(w.name),
                  ),
                )}
              </details>
            `,
          )}

      <div class="card" id="no-matches" hidden><div class="empty">
        <b>Nothing matches that filter</b>
        Clear the box above to see every workflow again.
      </div></div>
    `,
  );
}

/* ------------------------------------------------------------ executions */

// Labelled, because the chip is a control and not an echo of the column: the
// value that goes into ?status= stays the stored lowercase one, which is what
// the pills next to them render.
const STATUS_FILTERS = [
  { value: "", label: "All" },
  { value: "success", label: "Succeeded" },
  { value: "failed", label: "Failed" },
  { value: "running", label: "Running" },
  { value: "skipped", label: "Skipped" },
] as const;

// The time windows, in the order they read on screen. The keys are what
// `?range=` carries and what `resolveRange()` in the server resolves; "custom"
// is not a chip, it is the state the two date fields put the page into.
//
// The spans live here rather than in the server so that a chip and the window
// it selects cannot drift apart.
//
// There is no "All time" chip, because with `RUN_RETENTION_DAYS` pruning at 14
// days the widest chip *is* every run that exists. One promising more would
// return the same rows while implying there were older ones to find, and it
// cost a second concept — the empty string could not mean "everything" once an
// absent `?range=` started meaning the default. Raising retention is what earns
// a wider chip; add it here and it works, span and all. A span of 0 still means
// "no lower bound" if a chip ever wants it again.
const RANGE_FILTERS = [
  { value: "24h", label: "24 hours", span: 86_400_000 },
  { value: "7d", label: "7 days", span: 7 * 86_400_000 },
  { value: "14d", label: "14 days", span: 14 * 86_400_000 },
] as const;

/**
 * The window every page starts in. The executions chips, the stat cards on the
 * tabs that have no chips, and the failure badge in the tab bar all begin here,
 * so this one key moves them together.
 */
export const DEFAULT_RANGE = "7d";

/** How far back a range key reaches: 0 for all time, undefined if unknown. */
export function rangeSpan(key: string): number | undefined {
  return RANGE_FILTERS.find((r) => r.value === key)?.span;
}

/** The default window in milliseconds, for pages that cannot choose another. */
export const DEFAULT_RANGE_MS = rangeSpan(DEFAULT_RANGE)!;

/** The widest window on offer — everything retention has kept. */
const WIDEST_RANGE = RANGE_FILTERS[RANGE_FILTERS.length - 1]!.value;

/** What the pages without chips call the window their numbers cover. */
const DEFAULT_RANGE_LABEL = RANGE_FILTERS.find((r) => r.value === DEFAULT_RANGE)!.label;

/**
 * A resolved time window: the chip that is lit (`key`), the two date fields as
 * the browser wants them back (`from`/`to`, `YYYY-MM-DD` or empty), and the
 * epoch-millisecond bounds the query actually ran with.
 */
export interface RunRange {
  key: string;
  from: string;
  to: string;
  since?: number;
  until?: number;
}

/** What the window covers, for the captions under the counts. */
function rangeLabel(range: RunRange) {
  if (range.key === "custom") return "selected dates";
  return (
    RANGE_FILTERS.find((r) => r.value === range.key)?.label ?? DEFAULT_RANGE_LABEL
  ).toLowerCase();
}

/**
 * A workflow as the executions tab needs it. The runs table stores only a
 * name, so the folder a run came from has to be looked up from the registry.
 */
export interface WorkflowChoice {
  name: string;
  folder: string | null;
}

export function executionsPage(
  runs: RunRecord[],
  filter: { status: string; workflow: string; folder: string; range: RunRange },
  /** Per status, over the same window and workflow as `runs`. */
  counts: Record<string, number>,
  /** Every loaded workflow — the filter's options, and the folder each run shows. */
  workflows: WorkflowChoice[],
  /** In-flight right now — not the same as "started in the last 24h". */
  running: number,
  window: {
    /** The row cap `runs` was fetched under. */
    limit: number;
    /** Everything the filter matches, so a capped list can say so. */
    matching: number;
    /** Failures among everything the filters match — the window, and the
     *  workflow or folder too. The badge describes the list underneath it
     *  rather than the runner as a whole: a red number that cannot be traced
     *  to a row on the page it is sitting on is a number you cannot act on.
     *  The status chip is the one filter left out, the same way the cards
     *  leave it out — filtering to "success" must not claim nothing failed. */
    failedMatching: number;
  },
) {
  const current = {
    status: filter.status,
    workflow: filter.workflow,
    // `/` is the top level — the one group with no folder name to carry.
    folder: filter.folder,
    range: filter.range.key,
    from: filter.range.from,
    to: filter.range.to,
  };

  // One link builder for both chip rows: every filter rides along except the
  // ones this chip is here to change, so picking a range keeps the workflow
  // and picking a status keeps the dates.
  const link = (over: Partial<typeof current>) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...current, ...over })) {
      if (v) params.set(k, v);
    }
    const s = params.toString();
    return s ? `/runs?${s}` : "/runs";
  };

  // The same filters as hidden fields, for the controls that submit a form.
  // Without these, changing the workflow would quietly drop the window.
  const carry = (except: string[]) =>
    Object.entries(current)
      .filter(([k, v]) => v && !except.includes(k))
      .map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`);

  const label = rangeLabel(filter.range);

  // A run only records a workflow name, so the folder comes from the loaded
  // workflow. A run whose file has since been deleted has no entry here and
  // renders without a folder, the same as a top-level one.
  const folders = new Map(workflows.map((w) => [w.name, w.folder] as const));
  const option = (n: string) =>
    html`<option value="${n}" ${filter.workflow === n ? raw("selected") : ""}>${n}</option>`;

  // The chips come from every workflow, so the one you are filtered to is
  // still on screen; the select is narrowed to it, because an option that can
  // only ever return nothing is not a choice.
  const groups = groupByFolder(workflows);
  const inFolder = filter.folder
    ? workflows.filter((w) => (w.folder ?? "/") === filter.folder)
    : workflows;

  // What each closed menu says it is set to. Both filters are five to ten
  // one-word options; laid out flat they were three rows of chips above the
  // numbers they change, which is more room than a setting you touch once
  // deserves. The dates live inside the window menu for the same reason, and
  // still decide on their own what a custom window is — nothing here holds a
  // "custom" state that the fields could disagree with.
  const windowSummary =
    filter.range.key === "custom"
      ? `${filter.range.from || "…"} → ${filter.range.to || "…"}`
      : (RANGE_FILTERS.find((r) => r.value === filter.range.key)?.label ?? "All time");
  const folderSummary =
    filter.folder === "" ? "All folders" : filter.folder === "/" ? "Top level" : filter.folder;

  return layout(
    {
      title: "Executions",
      tab: "executions",
      refresh: 10,
      badges: { workflows: null, failed: window.failedMatching },
    },
    html`
      <div class="toolbar">
        <details class="menu">
          <summary><span class="muted">Window</span> <b>${windowSummary}</b></summary>
          <div class="pop">
            ${RANGE_FILTERS.map(
              (r) => html`<a href="${link({ range: r.value, from: "", to: "" })}"
                ${filter.range.key === r.value ? raw('aria-current="true"') : ""}>${r.label}</a>`,
            )}
            <form method="get" action="/runs">
              ${carry(["from", "to"])}
              <span class="dates">
                <label>
                  <span>From</span>
                  <input type="date" name="from" value="${filter.range.from}"
                    aria-label="From date (UTC)" title="From — UTC, inclusive">
                </label>
                <span class="arrow muted">→</span>
                <label>
                  <span>To</span>
                  <input type="date" name="to" value="${filter.range.to}"
                    aria-label="To date (UTC)" title="To — UTC, inclusive">
                </label>
              </span>
              <button class="btn apply" type="submit">Apply dates</button>
            </form>
          </div>
        </details>

        ${groups.length > 1
          ? html`<details class="menu">
              <summary>${ICON_FOLDER} <b>${folderSummary}</b></summary>
              <div class="pop">
                <a href="${link({ folder: "", workflow: "" })}"
                  ${filter.folder ? "" : raw('aria-current="true"')}>All folders</a>
                ${groups.map(([folder]) => {
                  // Picking a folder drops the workflow, the same way picking a
                  // range drops the dates: the two would otherwise contradict
                  // each other and the list would come back empty.
                  const value = folder || "/";
                  return html`<a href="${link({ folder: value, workflow: "" })}"
                    ${filter.folder === value ? raw('aria-current="true"') : ""}
                    >${folder || "Top level"}</a>`;
                })}
              </div>
            </details>`
          : ""}

        <span class="grow"></span>

        <form method="get" action="/runs">
          ${carry(["workflow"])}
          <span class="pick"><select name="workflow" data-autosubmit>
            <option value="">${filter.folder ? "Every workflow in the folder" : "Every workflow"}</option>
            ${filter.folder
              ? inFolder.map((w) => option(w.name))
              : groups.map(([folder, group]) =>
                  folder
                    ? html`<optgroup label="workflows/${folder}/">
                        ${group.map((w) => option(w.name))}
                      </optgroup>`
                    : html`${group.map((w) => option(w.name))}`,
                )}
          </select></span>
          <noscript><button class="btn" type="submit">Apply</button></noscript>
        </form>
      </div>

      <div class="stats">
        <div class="stat"><b>${Object.values(counts).reduce((a, b) => a + b, 0)}</b><span>runs · ${label}</span></div>
        <div class="stat"><b class="success">${counts.success ?? 0}</b><span>succeeded · ${label}</span></div>
        <div class="stat"><b class="${counts.failed ? "failed" : ""}">${counts.failed ?? 0}</b><span>failed · ${label}</span></div>
        <div class="stat"><b class="${running ? "running" : ""}">${running}</b><span>running now</span></div>
      </div>

      <div class="toolbar">
        ${STATUS_FILTERS.map(
          (f) => html`<a class="chip" href="${link({ status: f.value })}"
            ${filter.status === f.value ? raw('aria-current="true"') : ""}>${f.label}</a>`,
        )}
      </div>

      ${runsTable(
        runs,
        true,
        // "Nothing has run yet" is a lie once a window is on — the runs may
        // well exist a chip to the left.
        filter.status || filter.workflow || filter.folder || filter.range.key !== WIDEST_RANGE
          ? html`<div class="empty">
              <b>No runs in this window</b>
              Nothing matches ${label}${
                filter.workflow
                  ? html` for <code class="mono">${filter.workflow}</code>`
                  : filter.folder === "/"
                    ? html` at the top level`
                    : filter.folder
                      ? html` in <code class="mono">workflows/${filter.folder}/</code>`
                      : ""
              }.
              Widen the range or clear the filters.
            </div>`
          : undefined,
        folders,
      )}
      ${runs.length >= window.limit && window.matching > runs.length
        ? html`<div class="note" style="margin:12px 0 0">
            Showing the newest <b>${runs.length}</b> of <b>${window.matching}</b> runs in this
            window. Narrow the dates or pick a workflow to see the rest.
          </div>`
        : ""}
    `,
  );
}

function runsTable(
  runs: RunRecord[],
  showWorkflow = true,
  /** Shown instead of the default when a filter, not an idle box, emptied it. */
  empty?: HtmlEscapedString | Promise<HtmlEscapedString>,
  /** Workflow name → its folder, for the project label beside the name. */
  folders?: Map<string, string | null>,
) {
  const cols = showWorkflow ? html`<div>Workflow</div>` : html`<div>Run</div>`;
  return html`
    <div class="card">
      <div class="row ex head">
        ${cols}<div>Status</div><div class="hide-sm">Trigger</div>
        <div class="hide-sm">Started</div><div class="hide-sm">Duration</div><div>Detail</div>
      </div>
      ${runs.length === 0
        ? (empty ??
          html`<div class="empty">
            <b>Nothing has run yet</b>
            Runs appear here as soon as a trigger fires — or press the run button on a workflow.
          </div>`)
        : runs.map(
            (r) => html`
              <div class="row ex">
                <div style="min-width:0">
                  <div class="name">
                    <span class="dot ${r.status}"></span>
                    ${showWorkflow && folders?.get(r.workflow)
                      ? html`<span class="path" title="workflows/${folders.get(r.workflow)}/"
                          >${folders.get(r.workflow)}/</span>`
                      : ""}
                    <b>${showWorkflow
                      ? html`<a href="/workflows/${r.workflow}">${r.workflow}</a>`
                      : html`<a href="/runs/${r.id}" class="mono">${r.id.slice(0, 8)}</a>`}</b>
                  </div>
                  ${r.error
                    ? html`<div class="desc failed" title="${r.error}">${r.error.slice(0, 120)}</div>`
                    : ""}
                </div>
                <div>${statusPill(r.status)}</div>
                <div class="mono muted hide-sm">${r.trigger}</div>
                <div class="mono muted hide-sm keep-sm" title="${fmt(r.started_at)}">${relative(r.started_at)}</div>
                <div class="mono muted hide-sm">${dur(r.duration_ms)}</div>
                <div class="mono"><a href="/runs/${r.id}"
                  >${showWorkflow ? r.id.slice(0, 8) : "Open →"}</a></div>
              </div>
            `,
          )}
    </div>
  `;
}

/* --------------------------------------------------------------- workflow */

/* ------------------------------------------------------------------ flow */

/** What the html tag returns; a nested one may be a promise. */
type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

const fsvg = (d: string, stroke = true) =>
  raw(
    stroke
      ? `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
      : `<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true">${d}</svg>`,
  );

const FICON = {
  flow: fsvg(`<rect x="2" y="2" width="5" height="5" rx="1.2"/><rect x="9" y="9" width="5" height="5" rx="1.2"/><path d="M4.5 7v2.5a2 2 0 0 0 2 2H9"/>`),
  run: fsvg(`<path d="M6.5 3.5h6v6M12.5 3.5 6 10M3.5 6.5v6h6"/>`),
  chev: fsvg(`<path d="M5 3l5 5-5 5"/>`),
};

/** The chip that says what this run did at a step. */
function flowMark(mark: RunMark | undefined) {
  if (!mark) return html`<span class="fran off">did not run</span>`;
  const times = mark.count > 1 ? html` ×${mark.count}` : "";
  const took = mark.ms !== null ? html` · ${formatDuration(mark.ms)}` : "";
  const reused = mark.reused > 0 ? html` · ${mark.reused === mark.count ? "reused" : `${mark.reused} reused`}` : "";
  return mark.failed > 0
    ? html`<span class="fran bad">✗ failed${times}${took}</span>`
    : html`<span class="fran ok">✓ ran${times}${took}${reused}</span>`;
}

/**
 * A step's name with its holes marked: `lock {page.id}` came from a template
 * literal, and `{page.id}` is a value the run fills in, not words somebody
 * wrote. The braces are the analyser's — see labelOf() in flow.ts.
 */
function flowLabel(label: string) {
  const parts = label.split(/(\{[^}]*\})/);
  return parts.map((p) => (p.startsWith("{") ? html`<em>${p}</em>` : html`${p}`));
}

/** "lock {page.id}" → "Lock {page.id}". A title, not a string in the code. */
const sentence = (s: string) => (s.length > 0 ? s[0]!.toUpperCase() + s.slice(1) : s);

/**
 * What a node touches, as short sentences — "updates Notion", "messages
 * Telegram" — rather than the call that does it, which is on hover. Two calls
 * that say the same thing in words are one chip: `graph.facebook.com` and
 * `rupload.facebook.com` are both "sends to Facebook / Instagram".
 */
function flowChips(uses: FlowUse[], runs: string[]) {
  if (uses.length === 0 && runs.length === 0) return "";
  const seen = new Map<string, string[]>();
  for (const u of uses) {
    const key = `${u.verb} ${u.service}`;
    const raw = `${u.name}${u.target ? ` ${u.target}` : ""}`;
    const calls = seen.get(key);
    if (calls) calls.push(raw);
    else seen.set(key, [raw]);
  }
  return html`<div class="fchips">
    ${[...seen].map(([words, calls]) => {
      const [verb, ...rest] = words.split(" ");
      return html`<span class="fchip" title="${calls.join("\n")}"><i>${verb}</i> ${rest.join(" ")}</span>`;
    })}
    ${runs.map((name) => html`<a class="fchip run" href="/workflows/${name}">${FICON.run} runs ${name}</a>`)}
  </div>`;
}

/** The services a list of nodes talks to, in first-use order, deduplicated. */
function flowServices(nodes: FlowNode[], out: string[] = []): string[] {
  const add = (uses: FlowUse[]) => {
    for (const u of uses) if (!out.includes(u.service)) out.push(u.service);
  };
  for (const n of nodes) {
    switch (n.kind) {
      case "step":
        add(n.uses);
        if (n.body) flowServices(n.body, out);
        break;
      case "action":
        add(n.uses);
        break;
      case "branch":
        flowServices(n.body, out);
        flowServices(n.else, out);
        break;
      case "switch":
        for (const c of n.cases) flowServices(c.body, out);
        break;
      case "loop":
      case "catch":
      case "helper":
        flowServices(n.body, out);
        break;
      case "run":
      case "end":
        break;
    }
  }
  return out;
}

/** The step names in reading order, holes dropped: "lock {page.id}" is "Lock". */
function flowStepNames(nodes: FlowNode[], out: string[] = []): string[] {
  for (const n of nodes) {
    switch (n.kind) {
      case "step": {
        const name = sentence(n.label.replace(/\{[^}]*\}/g, "").replace(/\s+/g, " ").trim());
        if (name && !out.includes(name)) out.push(name);
        break;
      }
      case "run":
        out.push(`Run ${n.workflow}`);
        break;
      case "branch":
        flowStepNames(n.body, out);
        flowStepNames(n.else, out);
        break;
      case "switch":
        for (const c of n.cases) flowStepNames(c.body, out);
        break;
      case "loop":
      case "catch":
      case "helper":
        flowStepNames(n.body, out);
        break;
      case "action":
      case "end":
        break;
    }
  }
  return out;
}


/** How many of each thing, for the closed summary line. */
function flowCounts(nodes: FlowNode[], acc = { steps: 0, checks: 0, loops: 0 }) {
  for (const n of nodes) {
    switch (n.kind) {
      case "step":
        acc.steps++;
        if (n.body) flowCounts(n.body, acc);
        break;
      case "action":
      case "run":
        acc.steps++;
        break;
      case "branch":
        acc.checks++;
        flowCounts(n.body, acc);
        flowCounts(n.else, acc);
        break;
      case "switch":
        acc.checks++;
        for (const k of n.cases) flowCounts(k.body, acc);
        break;
      case "loop":
        acc.loops++;
        flowCounts(n.body, acc);
        break;
      case "catch":
      case "helper":
        flowCounts(n.body, acc);
        break;
      case "end":
        break;
    }
  }
  return acc;
}

/**
 * How a run of this workflow begins — its own trigger, plus every workflow
 * whose flow calls it with `ctx.run()`, which is a way of being started that
 * the trigger line on the Definition table does not mention. The canvas node
 * shows `name` and `sub`; clicking it shows `panel`.
 */
function flowTrigger(wf: LoadedWorkflow, callers: string[], poll: Flow["poll"]) {
  const t = wf.trigger;
  // "New what, from where" — the fetch's services, when the analyser saw them.
  const asked = poll ? [...new Set(poll.uses.map((u) => u.service))] : [];
  const words = t.kind === "cron" || t.kind === "poll" ? cronWords(t.expression) : null;
  const name =
    t.kind === "cron"
      ? "Schedule"
      : t.kind === "poll"
        ? asked.length > 0 ? `Poll ${listOf(asked)}` : "Poll"
        : t.kind === "webhook"
          ? "Webhook"
          : callers.length > 0
            ? "Run by a workflow"
            : "Manual";
  const sub =
    t.kind === "cron" || t.kind === "poll"
      ? (words ?? t.expression)
      : t.kind === "webhook"
        ? `${t.method ?? "POST"} /hooks/${t.path}`
        : callers.length > 0
          ? callers.join(", ")
          : "Run now button";
  const icon =
    t.kind === "cron" ? GLYPH.clock : t.kind === "poll" ? GLYPH.loop : t.kind === "webhook" ? GLYPH.bolt : callers.length > 0 ? GLYPH.workflow : GLYPH.play;
  const title =
    t.kind === "cron"
      ? html`Starts on a schedule`
      : t.kind === "poll"
        ? asked.length > 0
          ? html`Starts when a poll of ${listOf(asked)} finds something new`
          : html`Starts when the poll finds something new`
        : t.kind === "webhook"
          ? html`Starts when ${t.method ?? "POST"} <em>/hooks/${t.path}</em> arrives`
          : callers.length > 0
            ? html`Starts when another workflow runs it`
            : html`Starts by hand`;
  const detail =
    t.kind === "cron" || t.kind === "poll"
      ? html`${words ? html`${words} · ` : ""}<code>${t.expression}</code>${t.tz ? html` ${t.tz}` : ""}`
      : t.kind === "webhook"
        ? html`${t.filter ? html`deliveries are filtered first · ` : ""}${t.respond === "sync" ? "the caller waits for the result" : "the caller gets 202 straight away"}`
        : html`the Run now button below`;
  const panel = html`<h4>${title}</h4>
    <p class="fdoc">${detail}</p>
    ${poll ? flowChips(poll.uses.map((u) => (u.name.startsWith("http.") ? { ...u, verb: "asks" } : u)), poll.runs) : ""}
    ${callers.length > 0
      ? html`<div class="fchips">
          ${callers.map((c) => html`<a class="fchip run" href="/workflows/${c}">${FICON.run} also started by ${c}</a>`)}
        </div>`
      : ""}`;
  return { name, sub, icon, panel };
}


/**
 * A cron expression in words, for the shapes a workflow here actually uses:
 * every N minutes, every hour, a time of day, a time on a weekday. Anything
 * else is null and the expression stands alone.
 */
function cronWords(expr: string): string | null {
  const [min, hour, dom, mon, dow] = expr.trim().split(/\s+/);
  if (!min || !hour || dom !== "*" || mon !== "*" || dow === undefined) return null;
  const every = min.match(/^\*\/(\d+)$/);
  if (every && hour === "*" && dow === "*") return `every ${every[1]} minutes`;
  if (min === "*" && hour === "*" && dow === "*") return "every minute";
  const hourly = hour.match(/^\*\/(\d+)$/);
  if (/^\d+$/.test(min) && hourly && dow === "*") return `every ${hourly[1]} hours`;
  if (/^\d+$/.test(min) && hour === "*" && dow === "*") return min === "0" ? "every hour" : `every hour at :${min.padStart(2, "0")}`;
  if (!/^\d+$/.test(min) || !/^\d+(,\d+)*$/.test(hour)) return null;
  const times = hour.split(",").map((h) => `${h}:${min.padStart(2, "0")}`);
  const at = listOf(times);
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  if (dow === "*") return `every day at ${at}`;
  if (/^\d$/.test(dow)) return `every ${days[Number(dow) % 7]} at ${at}`;
  if (dow === "1-5") return `weekdays at ${at}`;
  return null;
}

/** "Notion", "Notion and Telegram", "Notion, Drive and Telegram". */
function listOf(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/* ---- the canvas ----
   Each node on it is an icon in a box with its name underneath, the way n8n
   draws one: the icon is the service the node talks to, so a line of nodes
   reads as "Notion → Telegram" before a single name is read. Everything
   else about a node — its comment, the calls it makes, the condition as
   written, what a run did there — is in the panel a click opens. */

const glyph = (d: string) =>
  raw(
    `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`,
  );
const letter = (s: string, size = 16) =>
  glyph(
    `<text x="12" y="${12 + size * 0.36}" text-anchor="middle" font-size="${size}" font-weight="700" fill="currentColor" stroke="none" font-family="ui-sans-serif,system-ui,sans-serif">${s}</text>`,
  );

const GLYPH = {
  globe: glyph(`<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3Z"/>`),
  plane: glyph(`<path d="M21 4 3 11l6 2.5M21 4l-3.5 16-8.5-6.5M21 4 9 13.5v5l3-3"/>`),
  chat: glyph(`<path d="M4 20l1.3-4A8 8 0 1 1 8 18.7L4 20Z"/>`),
  camera: glyph(`<rect x="3.5" y="3.5" width="17" height="17" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17" cy="7" r=".6" fill="currentColor"/>`),
  at: glyph(`<circle cx="12" cy="12" r="3.5"/><path d="M15.5 12v1.5a2.5 2.5 0 0 0 5 0V12a8.5 8.5 0 1 0-3.3 6.7"/>`),
  drive: glyph(`<path d="M9 4h6l6.5 11-3 5H5.5l-3-5L9 4Z"/><path d="M2.5 15h19M9 4l6.5 11M15 4 8.5 15"/>`),
  grid: glyph(`<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M4 9h16M4 15h16M10 9v12"/>`),
  mail: glyph(`<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 6 8.5 7 8.5-7"/>`),
  sparkle: glyph(`<path d="M11 3c.6 4.6 2.4 6.4 7 7-4.6.6-6.4 2.4-7 7-.6-4.6-2.4-6.4-7-7 4.6-.6 6.4-2.4 7-7Z"/><path d="M19 14.5c.3 1.8.9 2.4 2.5 2.7-1.6.3-2.2.9-2.5 2.6-.3-1.7-.9-2.3-2.5-2.6 1.6-.3 2.2-.9 2.5-2.7Z"/>`),
  db: glyph(`<ellipse cx="12" cy="6" rx="7" ry="2.8"/><path d="M5 6v12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8V6M5 12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8"/>`),
  bucket: glyph(`<path d="M4 6.5 6 20h12l2-13.5"/><ellipse cx="12" cy="6.5" rx="8" ry="2.5"/>`),
  hash: glyph(`<path d="M10 3 8 21M16 3l-2 18M4 9h16M4 15h16"/>`),
  monday: glyph(`<path d="M4.5 17 8.5 8M10.5 17l4-9"/><circle cx="18.5" cy="15.5" r="1.8"/>`),
  code: glyph(`<path d="M8 4c-2 0-3 1-3 3v2.5c0 1-.8 2.5-2 2.5 1.2 0 2 1.5 2 2.5V17c0 2 1 3 3 3M16 4c2 0 3 1 3 3v2.5c0 1 .8 2.5 2 2.5-1.2 0-2 1.5-2 2.5V17c0 2-1 3-3 3"/>`),
  workflow: glyph(`<rect x="3" y="4" width="7" height="7" rx="1.5"/><rect x="14" y="13" width="7" height="7" rx="1.5"/><path d="M10 7.5h3.5a2 2 0 0 1 2 2V13"/>`),
  split: glyph(`<path d="M3 12h5M8 12c3 0 3-6 7-6h5M8 12c3 0 3 6 7 6h5M17 3.5 20 6l-3 2.5M17 15.5l3 2.5-3 2.5"/>`),
  switch: glyph(`<path d="M3 12h5M8 12c3 0 3-7 7-7h5M8 12h12M8 12c3 0 3 7 7 7h5"/>`),
  funnel: glyph(`<path d="M3.5 5h17l-6.5 7.5V19l-4 1.5v-8L3.5 5Z"/>`),
  loop: glyph(`<path d="M4 12a8 8 0 0 1 13.7-5.6M20 12a8 8 0 0 1-13.7 5.6"/><path d="M18 2.5v4h-4M6 21.5v-4h4"/>`),
  clock: glyph(`<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>`),
  bolt: glyph(`<path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12L13 2Z"/>`),
  play: glyph(`<path d="M7 4.5v15l12-7.5-12-7.5Z"/>`),
  warn: glyph(`<path d="M12 3.5 21.5 20h-19L12 3.5ZM12 10v4.5M12 17.2v.3"/>`),
  done: glyph(`<path d="M5 12.5 10 17.5 19 7"/>`),
  fail: glyph(`<path d="M6 6l12 12M18 6 6 18"/>`),
  skip: glyph(`<path d="M4 7h11a5 5 0 0 1 0 10H9M4 7l3.5-3.5M4 7l3.5 3.5"/>`),
};

/** A service's glyph and colour — the brand's colour where everybody knows it. */
const SERVICE_ICONS: [RegExp, Html, string][] = [
  [/^Notion$/, letter("N"), "var(--fg)"],
  [/^Telegram$/, GLYPH.plane, "#2AABEE"],
  [/^WhatsApp$/, GLYPH.chat, "#25D366"],
  [/Instagram|Facebook/, GLYPH.camera, "#E1306C"],
  [/^Threads$/, GLYPH.at, "var(--fg)"],
  [/^Google Drive$/, GLYPH.drive, "#1FA463"],
  [/^Google Sheets$/, GLYPH.grid, "#0F9D58"],
  [/^Google$/, letter("G"), "#4285F4"],
  [/^Monday\.com$/, GLYPH.monday, "#FF3D57"],
  [/S3|Cloudflare/, GLYPH.bucket, "#F38020"],
  [/^email$|^Brevo$/, GLYPH.mail, "#EA4335"],
  [/AI model|^Anthropic$|^OpenAI$/, GLYPH.sparkle, "#D97757"],
  [/database|saved state|table/, GLYPH.db, "#8B5CF6"],
  [/^Slack$/, GLYPH.hash, "#E01E5A"],
  [/^Discord$/, GLYPH.chat, "#5865F2"],
  [/^GitHub$/, letter("GH", 11), "var(--fg)"],
  [/^Stripe$/, letter("S"), "#635BFF"],
  [/^Shopify$/, letter("S"), "#95BF47"],
  [/^Airtable$/, GLYPH.grid, "#FCB400"],
];

function serviceIcon(service: string | undefined): { icon: Html; color: string } {
  if (!service) return { icon: GLYPH.code, color: "var(--muted)" };
  for (const [re, icon, color] of SERVICE_ICONS) if (re.test(service)) return { icon, color };
  return { icon: GLYPH.globe, color: "var(--accent)" };
}

/** How one placed node looks: its box, the words under it, and its panel. */
interface Face {
  tone: string;
  icon: Html;
  color?: string;
  name: Html | string;
  sub?: string;
  panel: Html;
  badge?: Html;
}

const cutText = (s: string, max = 34) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** "each page in pages" → "For each page in pages"; "while more" → "Repeat while more". */
const loopName = (label: string) => (label.startsWith("each ") ? `For ${label}` : label.startsWith("while ") ? `Repeat ${label}` : "Repeat");

/** What happens at an end, in words, for the panel and the gate list. */
function endWords(end: Extract<FlowNode, { kind: "end" }>): Html {
  if (end.throws) {
    return html`<span class="bad">fails: ${flowLabel(end.label.replace(/^fail: /, "").replace(/^fail with \w+$/, "with that error"))}</span>`;
  }
  if (end.helper) return html`skips the rest of <code>${end.helper}()</code>`;
  if (end.step) return html`finishes the step early`;
  return end.label === "return" ? html`stops here` : html`stops, returning <code>${end.label.slice("return ".length)}</code>`;
}

function face(
  p: Placed,
  /** What one run did at each node, or null on the workflow page. */
  marks: Map<number, RunMark> | null,
  trigger: ReturnType<typeof flowTrigger>,
): Face {
  const card = p.card;
  switch (card.kind) {
    case "trigger":
      return { tone: "k-trigger", icon: trigger.icon, color: "var(--accent)", name: trigger.name, sub: trigger.sub, panel: html`<p class="fpk">Trigger</p>${trigger.panel}` };
    case "error-trigger":
      return {
        tone: "k-err",
        icon: GLYPH.warn,
        color: "var(--red)",
        name: "If the run fails",
        sub: "after the last retry",
        panel: html`<p class="fpk">Error trigger</p><h4>Runs when the run fails</h4>
          <p class="fdoc">The <code>onFailure</code> hook: after the last retry has failed, this line runs instead of the run simply stopping.</p>`,
      };
    case "node": {
      const n = card.node;
      if (n.kind === "run") {
        return {
            tone: "k-run",
          icon: GLYPH.workflow,
          color: "var(--accent)",
          name: n.workflow,
          sub: "runs a workflow",
          panel: html`<p class="fpk">Execute workflow</p><h4>Runs <a href="/workflows/${n.workflow}">${n.workflow}</a> and waits for it</h4>`,
        };
      }
      const services = flowServices([n]);
      const { icon, color } = n.runs.length > 0 && services.length === 0 ? { icon: GLYPH.workflow, color: "var(--accent)" } : serviceIcon(services[0]);
      const sub = [...services, ...n.runs.map((r) => `runs ${r}`)].join(" · ") || "code";
      if (n.kind === "action") {
        const use = n.uses[0];
        const call = use ? `${use.name}${use.target ? ` ${use.target}` : ""}` : n.label;
        return {
            tone: "k-step",
          icon,
          color,
          name: use ? sentence(`${use.verb} ${use.service}`) : n.label,
          sub: "plain call",
          panel: html`<p class="fpk">Plain call</p><h4>${use ? sentence(`${use.verb} ${use.service}`) : n.label}</h4>
            <p class="fdoc"><code>ctx.${call}</code> — outside any <code>ctx.step()</code>, so the run page does not record it.</p>
            ${flowChips([], n.runs)}`,
        };
      }
      const mark = marks?.get(p.id);
      return {
        tone: "k-step",
        icon,
        color,
        name: html`${flowLabel(sentence(n.label))}`,
        sub,
        ...(mark ? { badge: html`<span class="fbadge ${mark.failed > 0 ? "bad" : "ok"}">${mark.failed > 0 ? "✗" : "✓"}${mark.count > 1 ? ` ${mark.count}` : ""}</span>` } : {}),
        panel: html`<p class="fpk">Step${framed(n) ? " · with steps inside" : ""}</p>
          <h4>${flowLabel(sentence(n.label))}</h4>
          ${marks ? flowMark(mark) : ""}
          ${n.doc ? html`<p class="fdoc">${n.doc}</p>` : ""}
          ${flowChips(n.uses, n.runs)}
          ${framed(n) ? html`<p class="fdoc">The steps it runs inside are in the frame to its right.</p>` : ""}`,
      };
    }
    case "if": {
      const n = card.node;
      return {
        tone: "k-if",
        icon: GLYPH.split,
        color: "var(--yellow)",
        name: cutText(`If ${n.label}`, 48),
        panel: html`<p class="fpk">IF</p><h4>If ${n.label}</h4>
          ${n.doc ? html`<p class="fdoc">${n.doc}</p>` : ""}
          <pre class="fcode">${n.code}</pre>
          <p class="fdoc">When it holds the wire marked <b>true</b> is followed, otherwise <b>false</b>.${
            n.body.length === 0 || n.else.length === 0 ? " The side with nothing on it goes straight on." : ""
          }</p>`,
      };
    }
    case "filter":
      return {
        tone: "k-if",
        icon: GLYPH.funnel,
        color: "var(--yellow)",
        name: `${card.gates.length} checks`,
        sub: "must all pass",
        panel: html`<p class="fpk">Filter</p><h4>${card.gates.length} things must hold before going on</h4>
          <ul class="fgates">
            ${card.gates.map((g) => html`<li title="${g.code}${g.doc ? `\n\n${g.doc}` : ""}">If ${g.label} <span class="farrow">→</span> ${endWords(g.body[0] as Extract<FlowNode, { kind: "end" }>)}</li>`)}
          </ul>`,
      };
    case "switch": {
      const n = card.node;
      const on = n.label.replace(/^switch /, "");
      return {
        tone: "k-if",
        icon: GLYPH.switch,
        color: "var(--yellow)",
        name: cutText(`Switch on ${on}`, 48),
        sub: `${n.cases.length} cases`,
        panel: html`<p class="fpk">Switch</p><h4>Depending on <code>${on}</code></h4>
          <ul class="fgates">${n.cases.map((k) => html`<li><code>${k.label}</code></li>`)}</ul>
          ${n.cases.some((k) => k.label.split(", ").includes("otherwise")) ? "" : html`<p class="fdoc">Any other value goes straight on, along <b>other</b>.</p>`}`,
      };
    }
    case "loop": {
      const n = card.node;
      return {
        tone: "k-loop",
        icon: GLYPH.loop,
        color: "var(--accent)",
        name: cutText(loopName(n.label), 48),
        sub: "loop",
        panel: html`<p class="fpk">Loop over items</p><h4>${loopName(n.label)}</h4>
          <p class="fdoc">Runs the nodes along <b>loop</b> once each time round, then carries on along <b>done</b>.</p>`,
      };
    }
    case "end": {
      const n = card.node;
      if (n.throws) {
        const why = n.label.replace(/^fail: /, "").replace(/^fail with \w+$/, "with that error");
        return {
            tone: "k-fail",
          icon: GLYPH.fail,
          color: "var(--red)",
          name: "Fail",
          sub: cutText(why.replace(/[{}]/g, ""), 30),
          panel: html`<p class="fpk">Fails the run</p><h4>${flowLabel(sentence(why))}</h4>`,
        };
      }
      if (n.helper || n.step) {
        return {
            tone: "k-skip",
          icon: GLYPH.skip,
          color: "var(--muted)",
          name: "Skip the rest",
          sub: n.helper ? `of ${n.helper}()` : "of this step",
          panel: html`<p class="fpk">Stops early</p>
            <h4>${n.helper ? html`Skips the rest of <code>${n.helper}()</code>` : "Finishes the step early"}</h4>
            <p class="fdoc">The flow carries on after the frame it is in.</p>`,
        };
      }
      const value = n.label === "return" ? "" : n.label.slice("return ".length);
      return {
        tone: "k-done",
        icon: GLYPH.done,
        color: "var(--green)",
        name: "Done",
        ...(value ? { sub: cutText(value, 30) } : {}),
        panel: html`<p class="fpk">End</p><h4>The run ends here</h4>
          ${value ? html`<p class="fdoc">Returning <code>${value}</code> — shown on the run page.</p>` : ""}`,
      };
    }
    case "done":
      return { tone: "k-done", icon: GLYPH.done, color: "var(--green)", name: "Done", panel: html`<p class="fpk">End</p><h4>The run ends here</h4>` };
  }
}

/**
 * The canvas: frames at the back, wires over them, nodes on top — plus the
 * zoom buttons, the panel a click opens, and every node's panel content,
 * hidden, for the script to show. The script pans and zooms `.fworld` with
 * a transform, so everything in it is laid out at 1:1 in canvas pixels.
 */
function flowCanvas(
  key: string,
  layout: Layout,
  faces: Map<number, Face>,
  /** One run's path over the canvas, or null on the workflow page. */
  path: { nodes: Set<number>; wires: Set<Wire>; dim: Set<number> } | null,
) {
  const { minX, minY, width, height } = layout;
  const px = (n: number) => Math.round(n * 10) / 10;
  return html`<div class="fcanvas" data-canvas="${key}" data-w="${px(width)}" data-h="${px(height)}" data-main="${px(layout.mainY - minY)}">
    <div class="fworld" style="width:${px(width)}px;height:${px(height)}px">
      ${layout.frames.map(
        (f) => html`<div class="ffr k-${f.kind}" style="left:${px(f.x - minX)}px;top:${px(f.y - minY)}px;width:${px(f.w)}px;height:${px(f.h)}px"${f.doc ? html` title="${f.doc}"` : ""}><span>${f.label}</span></div>`,
      )}
      <svg class="fwires" width="${px(width)}" height="${px(height)}" viewBox="${px(minX)} ${px(minY)} ${px(width)} ${px(height)}" aria-hidden="true">
        ${layout.wires.map((w) => html`<path d="${w.d}" class="${w.tone}${path?.wires.has(w) ? " lit" : ""}"/>`)}
        ${layout.wires.map((w) => (w.label ? html`<text class="${w.tone}" x="${w.label.x}" y="${w.label.y}">${w.label.text}</text>` : ""))}
        ${layout.nodes.map((p) => {
          const inPin = p.shape === "trigger" ? "" : html`<circle class="pin" cx="${p.x}" cy="${p.y}" r="4"/>`;
          const outs = p.outs.map(
            (o) => html`<circle class="pin" cx="${p.x + p.w}" cy="${p.y + o.dy}" r="4"/>${
              o.label ? html`<text x="${p.x + p.w + 7}" y="${p.y + o.dy - 5}">${o.label}</text>` : ""
            }`,
          );
          return html`${inPin}${outs}`;
        })}
      </svg>
      ${layout.nodes.map((p) => {
        const f = faces.get(p.id)!;
        return html`<button type="button" class="fnd ${f.tone} s-${p.shape}${path?.dim.has(p.id) ? " off" : ""}" data-node="${p.id}"
          style="left:${px(p.x - minX)}px;top:${px(p.y - p.h / 2 - minY)}px;width:${p.w}px;height:${p.h}px${f.color ? `;--c:${f.color}` : ""}">
          <span class="fic">${f.icon}</span>${f.badge ?? ""}
          <span class="flb"><b>${f.name}</b>${f.sub ? html`<small>${f.sub}</small>` : ""}</span>
        </button>`;
      })}
    </div>
    <div class="fctl">
      <button type="button" data-fz="in" title="Zoom in" aria-label="Zoom in">+</button>
      <button type="button" data-fz="out" title="Zoom out" aria-label="Zoom out">−</button>
      <button type="button" data-fz="fit" title="Fit the whole flow on screen">Fit</button>
    </div>
    <aside class="fpanel" hidden>
      <button type="button" class="fpx" data-fclose aria-label="Close">×</button>
      <div class="fpbody"></div>
    </aside>
    <div hidden>
      ${layout.nodes.map((p) => html`<div data-det="${p.id}">${faces.get(p.id)!.panel}</div>`)}
    </div>
  </div>`;
}

/**
 * The Flow section of a workflow page: closed by default, opened by a click
 * that the refresh script remembers per workflow. Read from the file, not
 * from any run: it is the shape of the code, and the note under it says so,
 * because the first question is going to be "why does this show a step that
 * no run has".
 */
function flowSection(
  wf: LoadedWorkflow,
  flow: Flow,
  callers: string[],
  /** On a run page: that run's steps laid over the graph, and how it ended. */
  run: RunTrace | null = null,
  status: RunStatus | null = null,
) {
  const trace = run?.marks ?? null;
  const helpers = flow.files.filter((f) => f !== wf.file);
  const counts = flowCounts(flow.nodes);
  // The closed line is the whole story in one breath: the steps by name and
  // the services they touch. "4 steps · 5 checks" counted boxes; this says
  // what the workflow does.
  const names = flowStepNames(flow.nodes);
  const chain = names.slice(0, 4).join(" → ") + (names.length > 4 ? ` → … (${names.length} steps)` : "");
  const services = flowServices(flow.nodes, flow.poll ? flow.poll.uses.map((u) => u.service) : []);
  const summary = flow.error
    ? "could not be read from the code"
    : run
      ? `this run's path — ${run.marks.size + run.unplaced.length} of ${counts.steps} steps ran`
      : [chain, services.length ? `talks to ${listOf(services)}` : ""].filter(Boolean).join(" · ");
  const layout = layoutFlow(flow.error ? [] : flow.nodes, flow.error ? null : flow.onFailure);
  const trigger = flowTrigger(wf, callers, flow.poll);
  const marks = run ? placeRun(layout, run.steps, run.runId) : null;
  const faces = new Map(layout.nodes.map((p) => [p.id, face(p, marks, trigger)] as const));
  // A run over the canvas: the steps it recorded, then everything between
  // and after them that it must have gone through — see runPath().
  let path: { nodes: Set<number>; wires: Set<Wire>; dim: Set<number> } | null = null;
  if (marks) {
    const ran = new Map([...marks].map(([id, m]) => [id, m.failed > 0] as const));
    const steps = layout.nodes.filter((p) => p.card.kind === "node" && p.card.node.kind === "step").map((p) => p.id);
    const found = runPath(layout, ran, status ?? "running");
    // Only a step is dimmed: it would have been recorded had the run been
    // there. Anything else off the path may simply not be provable.
    path = { ...found, dim: new Set(steps.filter((id) => !ran.has(id))) };
    for (const id of found.nodes) {
      const f = faces.get(id)!;
      if (f.badge) continue;
      const fail = layout.nodes.find((n) => n.id === id)?.card;
      const bad = fail?.kind === "end" && fail.node.throws === true;
      f.badge = html`<span class="fbadge ${bad ? "bad" : "ok"}">${bad ? "✗" : "✓"}</span>`;
    }
  }

  return html`
    <details class="fbox" data-reveal="flow:${wf.name}">
      <summary>
        <span class="fk">${FICON.flow}</span>
        <span class="ftitle"><b>Flow</b> <span class="muted">— ${summary}, drawn from the code</span></span>
        <span class="fopen">show</span><span class="fclose">hide</span>
        ${FICON.chev}
      </summary>
      ${flowCanvas(`flow:${wf.name}${run ? ":run" : ""}`, layout, faces, path)}
      <div class="flowfoot">
        ${flow.error ? html`<p class="fempty">Could not read the flow from the source — ${flow.error}.</p>` : ""}
        ${run && run.unplaced.length > 0
          ? html`<p class="fnote">
              Also ran, but could not be placed on the canvas because the step is named from a value:
              ${run.unplaced.map(
                (s, i) => html`${i > 0 ? ", " : " "}<span class="${s.status === "ok" ? "success" : "failed"}">${s.status === "ok" ? "✓" : "✗"}</span> <code>${s.name}</code>`,
              )}.
            </p>`
          : ""}
        <p class="fnote">
          Drag to move, scroll or pinch to zoom, click a node for what it does.
          Read from <code>workflows/${wf.file}</code>${
            helpers.length > 0
              ? html` and ${helpers.map((f, i) => html`${i > 0 ? ", " : ""}<code>${f}</code>`)}`
              : ""
          }. ${
            trace
              ? html`The canvas is every path the code can take. This run's steps are matched onto it by name, in the order they ran; the checks, loops and ends between them are worked out from the wires, and one the record cannot settle stays unticked.`
              : html`It shows every path the code can take, not what one run did — open a run for that.`
          }
          ${flow.notes.length > 0 ? html`Not followed: ${flow.notes.join("; ")}.` : ""}
        </p>
      </div>
    </details>
  `;
}


export function workflowPage(
  wf: LoadedWorkflow,
  next: Date | null,
  stats: { total: number; succeeded: number; failed: number },
  runs: RunRecord[],
  version: WorkflowVersion | undefined,
  blocked: string[],
  /** Deliveries turned away before a run existed. Empty for most workflows. */
  rejections: RejectionRecord[] = [],
  /** The last tick of a poll trigger. Null for every other kind of trigger. */
  lastPoll: PollRecord | null = null,
  /** Deliveries this workflow's own filter declined to run. Usually empty. */
  ignored: IgnoredRecord[] = [],
  /** The pause an operator put on this one, or null. */
  paused: WorkflowPause | null = null,
  /** The node graph read from the source, and the workflows that ctx.run() this one. */
  flow: Flow | null = null,
  callers: string[] = [],
) {
  const disabled = wf.enabled === false;
  const polls = wf.trigger.kind === "poll";
  const filters = wf.trigger.kind === "webhook" && wf.trigger.filter !== undefined;
  const ignoredTotal = ignored.reduce((n, r) => n + r.count, 0);
  const crumb = html`<span class="crumb">
    ${wf.folder ? html`${ICON_FOLDER} <a href="/">${wf.folder}</a> /` : ""}
    <b>${wf.name}</b>
  </span>`;

  return layout(
    { title: wf.name, tab: "workflows", refresh: 15, crumb },
    html`
      <div class="stats">
        <div class="stat"><b>${stats.total ?? 0}</b><span>total runs</span></div>
        <div class="stat"><b class="success">${stats.succeeded ?? 0}</b><span>succeeded</span></div>
        <div class="stat"><b class="${stats.failed ? "failed" : ""}">${stats.failed ?? 0}</b><span>failed</span></div>
        <div class="stat"><b>${next ? relative(next.getTime()) : "—"}</b><span>next run</span></div>
        ${polls
          ? html`<div class="stat">
              <b class="${lastPoll?.error ? "failed" : ""}" title="${pollTitle(lastPoll)}"
                >${lastPoll ? relative(lastPoll.at) : "never"}</b><span>last polled</span>
            </div>`
          : ""}
        <!-- Not styled as a problem, because it is not one: a filter doing its
             job is the healthy state. It earns a tile only where the count
             changes how you read "total runs" next to it. -->
        ${ignoredTotal > 0
          ? html`<div class="stat">
              <b title="deliveries that arrived, passed every check, and had no work behind them"
                >${ignoredTotal}</b><span>ignored</span>
            </div>`
          : ""}
      </div>

      ${blocked.length > 0
        ? html`<div class="flash">
            <b>Not connected.</b> This workflow declares ${blocked.join(", ")}, which
            ${blocked.length === 1 ? "has" : "have"} no stored value yet — runs are refused
            until then. <a href="/credentials">Connect ${blocked.length === 1 ? "it" : "them"} →</a>
          </div>`
        : ""}

      <!-- Says what is still true while it is off, not just that it is off:
           the question somebody arrives on this page with is "so what happens
           to the 9am cron now", and the honest answer is "nothing, and nothing
           is queueing up for later either". -->
      ${paused
        ? html`<div class="flash quiet">
            <!-- The note is quoted rather than dropped into the sentence: it is
                 somebody else's words, of unknown length and punctuation, and
                 unquoted it reads as the start of ours. -->
            <b>Paused ${relative(paused.paused_at)}${paused.note ? html` — “${paused.note}”` : ""}.</b>
            Nothing triggers it — no schedule, no webhook, no other workflow calling it —
            and missed triggers are not caught up when it comes back.
            <b>Run now</b> below still works.
          </div>`
        : disabled
          ? html`<div class="flash quiet">
              <b>Disabled in the file.</b> <code class="mono">workflows/${wf.file}</code> sets
              <code class="mono">enabled: false</code>, so nothing triggers it. The dashboard can
              switch a workflow off but never on — change the file and deploy to bring it back.
            </div>`
          : ""}

      ${wf.description ? html`<p class="muted" style="margin:0 0 4px">${wf.description}</p>` : ""}

      ${flow ? flowSection(wf, flow, callers) : ""}

      <h2>Definition</h2>
      <div class="card"><table class="kv"><tbody>
        <tr><td>Status</td><td class="mono">${
          paused
            ? html`<span class="tag paused">Paused</span>
                <span class="muted">since ${fmt(paused.paused_at)}${
                  paused.note ? html` · “${paused.note}”` : ""
                }</span>`
            : disabled
              ? html`<span class="tag">Disabled</span> <span class="muted">enabled: false in the file</span>`
              : html`<span class="success">Active</span>`
        }</td></tr>
        <tr><td>Trigger</td><td class="mono">${triggerLabel(wf)}</td></tr>
        <tr><td>Next run</td><td class="mono">${next ? fmt(next.getTime()) : "—"}</td></tr>
        ${polls
          ? html`<tr><td>Last polled</td><td class="mono">${lastPollCell(lastPoll)}</td></tr>`
          : ""}
        ${filters
          ? html`<tr><td>Filter</td><td class="mono">
              yes <span class="muted">· deliveries with no work behind them are counted, not run</span>
            </td></tr>`
          : ""}
        <tr><td>Retries</td><td class="mono">${wf.retries ?? 2}</td></tr>
        <tr><td>Timeout</td><td class="mono">${dur(wf.timeoutMs ?? 300_000)}</td></tr>
        <tr><td>On overlap</td><td class="mono">${wf.onOverlap ?? "skip"}</td></tr>
        <tr><td>Folder</td><td class="mono">${wf.folder ? `workflows/${wf.folder}/` : "workflows/ (top level)"}</td></tr>
        <tr><td>File</td><td class="mono">workflows/${wf.file}</td></tr>
        ${wf.credentials.length > 0
          ? html`<tr><td>Credentials</td><td class="mono">
              ${wf.credentials.map(
                (ref) => html`<a href="/credentials">${ref}</a> `,
              )}
            </td></tr>`
          : ""}
        <tr><td>Updated</td><td class="mono">${
          version
            ? html`${fmt(version.updated_at)} <span class="muted">(${relative(version.updated_at)}${
                version.updated_at === version.first_seen ? ", first seen" : ""
              })</span>`
            : "—"
        }</td></tr>
        <tr><td>Version</td><td class="mono" title="${wf.hash}">${wf.hash.slice(0, 12)}</td></tr>
      </tbody></table></div>

      <div class="bar">
        <form method="post" action="/workflows/${wf.name}/run">
          <button class="btn" type="submit">Run now</button>
        </form>
        <!--
          Words, no glyphs. A row on the list needs an icon because the cell
          has no room for a label; this bar has the room, and an icon next to
          the word it duplicates is decoration that has to be looked past.

          Present but dead for a workflow the file disabled, rather than
          absent: the flash above says why, and a button that is visibly
          not available is what stops somebody looking for one.
        -->
        ${disabled
          ? html`<button class="btn" type="button" disabled
                    title="workflows/${wf.file} sets enabled: false — change the file and deploy">
                Off in the file
              </button>`
          : paused
            ? html`<form method="post" action="/workflows/${wf.name}/resume">
                <input type="hidden" name="back" value="workflow">
                <button class="btn" type="submit">Resume</button>
              </form>`
            : html`<div class="pauser">
                <input type="checkbox" id="ask-pause" class="askpause">
                <label class="btn step1" for="ask-pause">Pause</label>
                <form class="step2" method="post" action="/workflows/${wf.name}/pause">
                  <input type="hidden" name="back" value="workflow">
                  <input class="why" type="text" name="note" maxlength="200" autocomplete="off"
                         placeholder="Why (optional)">
                  <button class="btn" type="submit">Pause workflow</button>
                  <label class="btn quiet" for="ask-pause">Cancel</label>
                </form>
              </div>`}
        <!-- Spelled out because the tab opens on 7 days: a link that says
             "all" and lands on a week is the kind of small lie you only catch
             by counting rows. The widest window is all of them, since anything
             older than it has been pruned. -->
        <a class="chip" href="/runs?workflow=${wf.name}&range=${WIDEST_RANGE}">All executions →</a>
      </div>

      ${rejections.length > 0 ? rejectionsSection(wf, rejections) : ""}
      ${ignored.length > 0 ? ignoredSection(ignored, ignoredTotal) : ""}

      <h2>Recent runs</h2>
      ${polls
        ? html`<p class="muted" style="margin:0 0 8px">
            A tick that finds nothing new starts no run, so gaps here are the normal
            state of a healthy poll — <b>last polled</b> above is what says the schedule
            is still running.
          </p>`
        : ""}
      ${filters
        ? html`<p class="muted" style="margin:0 0 8px">
            This hook filters: a delivery with no work behind it is counted rather than
            run, so this list is what actually happened and not what arrived.
            <b>Ignored deliveries</b> above is the rest of the traffic.
          </p>`
        : ""}
      ${runsTable(runs, false)}
    `,
  );
}

/**
 * Deliveries that never became runs. Rendered only when there are any, and
 * above the run table on purpose: the reason somebody is on this page is that
 * the run table is emptier than they expected, and this is the answer.
 */
function rejectionsSection(wf: LoadedWorkflow, rejections: RejectionRecord[]) {
  // A row is settled once a delivery got through after it. The distinction is
  // the difference between "your webhook is broken" and "your webhook was
  // broken this morning", and only one of those is worth a red box.
  const settled = (r: RejectionRecord) => r.resolved_at !== null && r.resolved_at >= r.last_at;
  const live = rejections.filter((r) => !settled(r));
  const resolvedAt = Math.max(0, ...rejections.map((r) => r.resolved_at ?? 0));

  const total = live.length
    ? live.reduce((n, r) => n + r.count, 0)
    : rejections.reduce((n, r) => n + r.count, 0);
  const newest = Math.max(...(live.length ? live : rejections).map((r) => r.last_at));

  return html`
    <h2>Rejected deliveries</h2>
    ${live.length
      ? html`<div class="flash">
          <b>${total} ${total === 1 ? "call is" : "calls are"} being turned away</b> before a
          run starts, most recently ${relative(newest)}. These never appear in the run
          history — there was no run — so this is the only place they show.
        </div>`
      : html`<p class="muted" style="margin:0 0 10px">
          ${total} ${total === 1 ? "call was" : "calls were"} turned away before a run
          started, the last of them ${relative(newest)}. A delivery has got through since
          (${relative(resolvedAt)}), so this is history — kept until you clear it.
        </p>`}
    <div class="card"><table><tbody>
      ${rejections.map(
        (r) => html`<tr>
          <td>
            <span class="tag ${settled(r) ? "" : "failed"}">${r.reason}</span>
            ${settled(r) ? html`<span class="tag">resolved</span>` : ""}
            ${r.detail ? html`<div class="desc mono">${r.detail}</div>` : ""}
          </td>
          <td class="mono">
            ${r.count}&times;
            <span class="muted">
              first ${relative(r.first_at)}, last ${relative(r.last_at)}
            </span>
          </td>
        </tr>`,
      )}
    </tbody></table></div>
    <div class="bar">
      <form method="post" action="/workflows/${wf.name}/rejections/clear">
        <button class="btn" type="submit">Clear counters</button>
      </form>
    </div>
  `;
}

/**
 * Deliveries the workflow itself declined to run. Sits below the rejections
 * section and reads deliberately differently: nothing here is a fault, so
 * there is no red box and nothing to clear. It answers one question — the run
 * list is shorter than the provider's delivery log, and here is the gap.
 */
function ignoredSection(ignored: IgnoredRecord[], total: number) {
  const newest = Math.max(...ignored.map((r) => r.last_at));
  const oldest = Math.min(...ignored.map((r) => r.first_at));

  return html`
    <h2>Ignored deliveries</h2>
    <p class="muted" style="margin:0 0 10px">
      ${total} ${total === 1 ? "delivery" : "deliveries"} arrived, passed every check, and
      had nothing behind ${total === 1 ? "it" : "them"} — the last ${relative(newest)}, the
      first ${relative(oldest)}. No run was started, and the payloads were not kept: this
      count is the whole record.
    </p>
    <div class="card"><table><tbody>
      ${ignored.map(
        (r) => html`<tr>
          <td><span class="tag">${r.reason}</span></td>
          <td class="mono">
            ${r.count}&times;
            <span class="muted">
              first ${relative(r.first_at)}, last ${relative(r.last_at)}
            </span>
          </td>
        </tr>`,
      )}
    </tbody></table></div>
  `;
}

/* -------------------------------------------------------------------- run */

export function runPage(
  run: RunRecord,
  logs: LogRecord[],
  steps: StepRecord[],
  calls: CallRecord[],
  children: RunRecord[] = [],
  /** The workflow's graph with this run's steps laid over it; null if the workflow is gone. */
  flow: { wf: LoadedWorkflow; flow: Flow; trace: RunTrace } | null = null,
) {
  const crumb = html`<span class="crumb">
    <a href="/workflows/${run.workflow}">${run.workflow}</a> /
    <b class="mono">${run.id.slice(0, 8)}</b>
  </span>`;

  return layout(
    {
      title: `Run ${run.id.slice(0, 8)}`,
      tab: "executions",
      refresh: run.status === "running" ? 5 : null,
      crumb,
    },
    html`
      <div class="card"><table class="kv"><tbody>
        <tr><td>Workflow</td><td><a href="/workflows/${run.workflow}">${run.workflow}</a></td></tr>
        <tr><td>Status</td><td>${statusPill(run.status)}</td></tr>
        <tr><td>Trigger</td><td class="mono">${run.trigger}</td></tr>
        <tr><td>Attempts</td><td class="mono">${run.attempts}</td></tr>
        <tr><td>Started</td><td class="mono">${fmt(run.started_at)} <span class="muted">· ${relative(run.started_at)}</span></td></tr>
        <tr><td>Duration</td><td class="mono">${dur(run.duration_ms)}</td></tr>
        <tr><td>Run ID</td><td class="mono muted">${run.id}</td></tr>
      </tbody></table></div>

      ${run.resumed_from
        ? html`<p class="muted" style="margin:10px 0 0">
            Resumed from <a href="/runs/${run.resumed_from}">${run.resumed_from.slice(0, 8)}</a> —
            steps that already succeeded were reused.</p>`
        : ""}

      ${run.replayed_from
        ? html`<p class="muted" style="margin:10px 0 0">
            Replay of <a href="/runs/${run.replayed_from}">${run.replayed_from.slice(0, 8)}</a> —
            same input, every step re-run from scratch.</p>`
        : ""}

      ${run.parent_run
        ? html`<p class="muted" style="margin:10px 0 0">
            Started by <a href="/runs/${run.parent_run}">${run.parent_run.slice(0, 8)}</a>
            through <span class="mono">ctx.run()</span>.</p>`
        : ""}

      ${children.length
        ? html`<h2>Workflows it ran</h2>
            <div class="card"><table><tbody>
              ${children.map(
                (c) => html`<tr>
                  <td>${statusPill(c.status)}</td>
                  <td><a href="/runs/${c.id}">${c.workflow}</a></td>
                  <td class="mono muted">${dur(c.duration_ms)}</td>
                  <td class="mono muted">${c.id.slice(0, 8)}</td>
                </tr>`,
              )}
            </tbody></table></div>`
        : ""}

      ${run.status === "failed" || run.input
        ? html`<div class="bar">
            ${run.status === "failed"
              ? html`<form method="post" action="/runs/${run.id}/resume">
                  <button class="btn" type="submit">Resume from last good step</button>
                </form>`
              : ""}
            ${run.input
              ? html`<form method="post" action="/runs/${run.id}/replay">
                  <button class="btn" type="submit">Replay with this input</button>
                </form>`
              : ""}
            <span class="muted" style="font-size:12.5px">
              ${run.status === "failed"
                ? "Both re-run the workflow on this run's input. Resume reuses every step " +
                  "that already succeeded; replay redoes all of them."
                : "Replay starts a fresh run with the same input — no steps reused."}
            </span>
          </div>`
        : ""}

      ${run.input
        ? html`<h2>Input</h2><div class="card"><pre class="blob" style="border:none">${pretty(run.input)}</pre></div>`
        : ""}

      ${run.error ? html`<h2>Error</h2><div class="err">${run.error}</div>` : ""}
      ${run.result && run.result !== "null"
        ? html`<h2>Result</h2><div class="card"><pre class="blob" style="border:none">${pretty(run.result)}</pre></div>`
        : ""}

      ${flow ? flowSection(flow.wf, flow.flow, [], flow.trace, run.status) : ""}

      ${steps.length
        ? html`<h2>Steps</h2>
            <div class="card">
              ${steps.map(
                (st) => html`
                  <details class="item">
                    <summary>
                      <span class="${st.status === "ok" ? "success" : "failed"}">${st.status === "ok" ? "✓" : "✗"}</span>
                      <b style="flex:1">${st.name}</b>
                      ${st.run_id !== run.id ? html`<span class="tag">Reused</span>` : ""}
                      ${st.truncated ? html`<span class="tag">Truncated</span>` : ""}
                      <span class="mono muted">${dur(st.duration_ms)}</span>
                    </summary>
                    <div class="payload">
                      ${st.input ? html`<div><h4>Input</h4><pre>${pretty(st.input)}</pre></div>` : ""}
                      ${st.output ? html`<div><h4>Output</h4><pre>${pretty(st.output)}</pre></div>` : ""}
                      ${st.error ? html`<div><h4>Error</h4><pre>${st.error}</pre></div>` : ""}
                      ${!st.input && !st.output && !st.error
                        ? html`<span class="muted">Nothing captured</span>`
                        : ""}
                    </div>
                  </details>
                `,
              )}
            </div>`
        : ""}

      ${calls.length
        ? html`<h2>HTTP calls</h2>
            <div class="card">
              ${calls.map(
                (call) => html`
                  <details class="item">
                    <summary>
                      <span class="mono ${call.status && call.status < 400 ? "success" : "failed"}"
                        >${call.status ?? "ERR"}</span>
                      <span class="mono url">${call.method} ${call.url}</span>
                      <span class="mono muted">${dur(call.duration_ms)}</span>
                    </summary>
                    <div class="payload">
                      ${call.request ? html`<div><h4>Request</h4><pre>${pretty(call.request)}</pre></div>` : ""}
                      ${call.response ? html`<div><h4>Response</h4><pre>${pretty(call.response)}</pre></div>` : ""}
                    </div>
                  </details>
                `,
              )}
            </div>`
        : ""}

      <h2>Logs</h2>
      <div class="card logs">
        ${logs.length === 0
          ? html`<div class="empty">No log lines</div>`
          : logs.map(
              (l) => html`
                <div class="logline">
                  <span class="muted">${clock12(l.ts, true, true)}</span>
                  <span class="${l.level === "error" ? "failed" : l.level === "warn" ? "skipped" : "muted"}">${l.level}</span>
                  <span>${l.msg}${l.data ? html`<pre>${pretty(l.data)}</pre>` : ""}</span>
                </div>
              `,
            )}
      </div>
    `,
  );
}

/* ----------------------------------------------------------- credentials */

/*
 * The one tab that writes. Everything here is gated on `writable`, which the
 * server sets from DASHBOARD_WRITE — with it off the page still renders, still
 * groups by folder, and still shows what is connected and what is not; it just
 * has no buttons. That is the read-only dashboard this project started with,
 * kept as a deployment choice rather than deleted.
 *
 * The rule about values is narrower than "nothing comes back". A field the
 * provider declared `secret: false` — a hostname, a port, a from-address — is
 * configuration and is rendered into the edit form, because an edit form you
 * cannot see is not an edit form. A field that is a credential is never sent
 * to the browser at all, in any view, at any time. See providers.ts.
 */

export interface CredentialFieldView {
  name: string;
  label: string;
  secret: boolean;
  optional: boolean;
  /** Whether a value is stored — the only thing said about a secret field. */
  set: boolean;
  /** Populated for non-secret fields only. */
  value?: string;
  placeholder?: string;
  help?: string;
}

export interface CredentialView {
  provider: string;
  id: string;
  folder: string | null;
  /** The provider's label, or null when the platform is gone from this build. */
  platform: string | null;
  primary: boolean;
  /** Environment variables this credential supplies, when it is primary. */
  envNames: string[];
  fields: CredentialFieldView[];
  missing: string[];
  testedAt: number | null;
  testOk: boolean | null;
  testDetail: string | null;
  /** Workflow files that declared it with defineCredential(). */
  requiredBy: string[];
}

/** Declared by a workflow, with nothing stored for it yet. */
export interface WantedCredentialView {
  provider: string;
  id: string;
  /** Whether the platform is one this build knows how to connect. */
  known: boolean;
  requiredBy: string[];
}

export interface SecretView {
  key: string;
  folder: string | null;
  updatedAt: number;
}

export interface ProviderView {
  id: string;
  label: string;
  blurb: string;
  docs?: string;
  fields: CredentialFieldView[];
  /**
   * The environment variables a primary credential of this platform supplies.
   * Empty when the platform has no built-in client, which is what hides the
   * "use this for the built-in client" checkbox rather than offering one that
   * would do nothing.
   */
  envNamesForPrimary: string[];
}

/* Sliders, not a key: the whole claim this tab makes is that what is in it is
   configuration you are allowed to read, and the icon should not argue with
   the page. */
const ICON_VAR = raw(
  `<svg class="ricon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M1.9 4.6h2.6M7.7 4.6h6.4M1.9 11.4h6.4M11.3 11.4h2.8"/><circle cx="6.1" cy="4.6" r="1.6"/><circle cx="9.7" cy="11.4" r="1.6"/></svg>`,
);

const ICON_KEY = raw(
  `<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M10.5 1a4.5 4.5 0 1 0-4.28 5.86L2 11.09V15h3.9l.6-.6v-1.5h1.5l.9-.9v-1.5h1.5l1.1-1.1A4.5 4.5 0 0 0 10.5 1Zm1.25 3.25a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5Z"/></svg>`,
);

/** "connected" / "not connected" / "never tested" as one pill. */
function connectionPill(c: CredentialView) {
  if (c.platform === null) return html`<span class="pill skipped">unknown platform</span>`;
  if (c.missing.length > 0) return html`<span class="pill failed">incomplete</span>`;
  if (c.testOk === null) return html`<span class="pill skipped">untested</span>`;
  return c.testOk
    ? html`<span class="pill success">connected</span>`
    : html`<span class="pill failed">failing</span>`;
}

function credentialDot(c: CredentialView): string {
  if (c.platform === null || c.missing.length > 0) return "failed";
  if (c.testOk === null) return "";
  return c.testOk ? "success" : "failed";
}

function credentialRow(c: CredentialView, writable: boolean) {
  const ref = `${c.provider}/${c.id}`;
  const search = `${c.provider} ${c.id} ${c.platform ?? ""} ${c.folder ?? ""}`.toLowerCase();
  return html`
    <div class="row cr" data-search="${search}">
      <div style="min-width:0">
        <div class="name">
          <span class="dot ${credentialDot(c)}"></span>
          <b>${c.id}</b>
          <span class="tag">${c.platform ?? c.provider}</span>
          ${c.primary
            ? html`<span class="tag" title="Supplies ${c.envNames.join(", ") || "no env vars"} for the built-in client">Primary</span>`
            : ""}
        </div>
        ${c.missing.length > 0
          ? html`<div class="detail failed">Not set: ${c.missing.join(", ")}</div>`
          : c.testDetail
            ? html`<div class="detail ${c.testOk ? "" : "failed"}" title="${c.testDetail}">${c.testDetail}</div>`
            : html`<div class="detail">Never tested</div>`}
        ${c.requiredBy.length > 0
          ? html`<div class="detail">Used by ${c.requiredBy.join(", ")}</div>`
          : ""}
      </div>
      <div class="hide-sm keep-sm">${connectionPill(c)}</div>
      <div class="mono muted trunc hide-sm" title="${c.testedAt ? fmt(c.testedAt) : "never tested"}">
        ${c.testedAt ? relative(c.testedAt) : "—"}
      </div>
      <div class="actions">
        ${writable
          ? html`
              <form method="post" action="/credentials/${ref}/test">
                <button class="btn" type="submit">Test</button>
              </form>
              <a class="btn" href="/credentials/${ref}">Edit</a>
              <form method="post" action="/credentials/${ref}/delete"
                    data-confirm="Delete ${c.id} and every value it holds? This cannot be undone.">
                <button class="btn danger" type="submit">Delete</button>
              </form>
            `
          : html`<span class="muted mono" style="font-size:11.5px">read-only</span>`}
      </div>
    </div>
  `;
}

function secretRow(secret: SecretView, writable: boolean) {
  return html`
    <div class="row sc" data-search="${secret.key.toLowerCase()}">
      <div class="name" style="min-width:0">
        ${ICON_KEY}<b class="mono trunc">${secret.key}</b>
      </div>
      <div class="mono muted trunc hide-sm keep-sm" title="${fmt(secret.updatedAt)}">
        ${relative(secret.updatedAt)}
      </div>
      <div class="actions">
        ${writable
          ? html`
              <a class="btn" href="/secrets/${secret.key}">Edit</a>
              <form method="post" action="/secrets/${secret.key}/delete"
                    data-confirm="Delete ${secret.key}? If the environment also sets it, that value becomes live again.">
                <button class="btn danger" type="submit">Delete</button>
              </form>
            `
          : html`<span class="muted mono" style="font-size:11.5px">read-only</span>`}
      </div>
    </div>
  `;
}

export function credentialsPage(args: {
  credentials: CredentialView[];
  secrets: SecretView[];
  wanted: WantedCredentialView[];
  writable: boolean;
  encryptionReady: boolean;
  failedInWindow: number;
  workflowCount: number;
  error?: string | null;
}) {
  const { credentials, secrets, wanted, writable, encryptionReady } = args;

  // Credentials and loose secrets share one folder tree: they are the same
  // kind of thing to whoever is looking for one.
  const folders = new Map<string, { creds: CredentialView[]; secrets: SecretView[] }>();
  const bucket = (name: string | null) => {
    const key = name ?? "";
    let group = folders.get(key);
    if (!group) folders.set(key, (group = { creds: [], secrets: [] }));
    return group;
  };
  for (const c of credentials) bucket(c.folder).creds.push(c);
  for (const s of secrets) bucket(s.folder).secrets.push(s);
  const groups = [...folders].sort(([a], [b]) => a.localeCompare(b));

  const connected = credentials.filter((c) => c.testOk === true).length;
  const broken = credentials.filter(
    (c) => c.platform === null || c.missing.length > 0 || c.testOk === false,
  ).length;

  return layout(
    {
      title: "Credentials",
      tab: "credentials",
      // Deliberately not refreshed: this page has forms in it, and the
      // background swap that keeps the other tabs current would throw away
      // whatever was half-typed into one.
      refresh: null,
      badges: {
        workflows: args.workflowCount,
        failed: args.failedInWindow,
        unconnected: wanted.length + broken,
      },
    },
    html`
      ${args.error ? html`<div class="flash">${args.error}</div>` : ""}

      ${!encryptionReady
        ? html`<div class="flash">
            <b>Nothing can be stored yet.</b> Set
            <code class="mono">SECRETS_ENCRYPTION_KEY</code> to a 32-byte key —
            <code class="mono">openssl rand -base64 32</code> — and restart. Until then every
            credential comes from the environment.
          </div>`
        : ""}

      ${isDemo()
        ? html`<div class="note">
            <b>Public demo.</b> These credentials are made up and rebuilt from
            <code class="mono">demo/seed.ts</code> every boot. The workflows really use them, but
            Slack, Telegram and Discord are answered by a sandbox, so nothing is sent — press Test
            to see what a real check looks like.
          </div>`
        : !writable
        ? html`<div class="note">
            <b>Read-only.</b> Set <code class="mono">DASHBOARD_WRITE=1</code> to add and edit
            credentials here. Without it the write surface is
            <code class="mono">bun run secret</code> and the API, which is how this dashboard
            behaved before the tab existed.
          </div>`
        : ""}

      <div class="stats">
        <div class="stat"><b>${credentials.length}</b><span>credentials</span></div>
        <div class="stat"><b class="${connected ? "success" : ""}">${connected}</b><span>connected</span></div>
        <div class="stat"><b class="${broken ? "failed" : ""}">${broken}</b><span>need attention</span></div>
        <div class="stat"><b>${secrets.length}</b><span>loose secrets</span></div>
      </div>

      ${wanted.length > 0
        ? html`
            <h2>Declared by a workflow, not connected</h2>
            <div class="card">
              ${wanted.map(
                (w) => html`
                  <div class="row cr">
                    <div style="min-width:0">
                      <div class="name">
                        <span class="dot failed"></span>
                        <b>${w.id}</b><span class="tag">${w.provider}</span>
                      </div>
                      <div class="detail">Needed by ${w.requiredBy.join(", ")}</div>
                    </div>
                    <div class="hide-sm keep-sm">
                      ${w.known
                        ? html`<span class="pill failed">missing</span>`
                        : html`<span class="pill skipped">unknown platform</span>`}
                    </div>
                    <div class="hide-sm"></div>
                    <div class="actions">
                      ${writable && w.known
                        ? html`<a class="btn primary" href="/credentials/new/${w.provider}?id=${w.id}">Connect</a>`
                        : ""}
                    </div>
                  </div>
                `,
              )}
            </div>
            <div class="note" style="margin-top:10px">
              These workflows are loaded but will not run until their credentials are filled in.
              A missing credential does not stop the server, on purpose — this page is where you
              fix it, and a server that refused to boot could not serve it.
            </div>
          `
        : ""}

      <div class="toolbar" style="margin-top:22px">
        <input type="search" id="filter" placeholder="Filter credentials and secrets…"
               autocomplete="off" spellcheck="false">
        ${writable
          ? html`<a class="btn primary" href="/credentials/new">Add credential</a>
                 <a class="btn" href="/secrets/new">Add secret</a>`
          : ""}
      </div>

      ${credentials.length === 0 && secrets.length === 0
        ? html`<div class="card"><div class="empty">
            <b>Nothing stored yet</b>
            ${writable
              ? raw("A credential is one platform's fields kept together and testable. A secret is a single value.")
              : raw("Add one with <code class='mono'>bun run secret -- set KEY</code>.")}
          </div></div>`
        : groups.map(
            ([folder, group]) => html`
              <details class="folder" data-group="cred:${folder || "/"}" open>
                <summary>
                  ${folder ? ICON_FOLDER : ICON_HOME}
                  <span class="fname">${folder ? html`<b>${folder}</b>` : html`<i>(no folder)</i>`}</span>
                  <span class="grow"></span>
                  <span class="tag" data-count>${group.creds.length + group.secrets.length}</span>
                </summary>
                ${group.creds.length > 0
                  ? html`<div class="row cr head">
                      <div>Credential</div>
                      <div class="hide-sm">Status</div>
                      <div class="hide-sm">Tested</div>
                      <div></div>
                    </div>
                    ${group.creds.map((c) => credentialRow(c, writable))}`
                  : ""}
                ${group.secrets.length > 0
                  ? html`<div class="row sc head">
                      <div>Secret</div>
                      <div class="hide-sm">Updated</div>
                      <div></div>
                    </div>
                    ${group.secrets.map((secret) => secretRow(secret, writable))}`
                  : ""}
              </details>
            `,
          )}

      <div class="card" id="no-matches" hidden><div class="empty">
        <b>Nothing matches that filter</b>
        Clear the box above to see everything again.
      </div></div>
    `,
  );
}

/** Step one of adding a credential: which platform. */
export function providerPickerPage(providers: ProviderView[]) {
  return layout(
    {
      title: "Add credential",
      tab: "credentials",
      crumb: html`<span class="crumb"><a href="/credentials">Credentials</a> / <b>Add</b></span>`,
    },
    html`
      <h2>Pick a platform</h2>
      <div class="tiles">
        ${providers.map(
          (p) => html`
            <a href="/credentials/new/${p.id}">
              <b>${p.label}</b><span>${p.blurb}</span>
            </a>
          `,
        )}
      </div>
      <div class="note" style="margin-top:16px">
        Not here? A platform is a few lines in <code class="mono">src/core/providers.ts</code> —
        its fields and one cheap call that proves the values work. It is code rather than a form
        on this page on purpose: a test request the server runs, configured from a browser and
        stored in the database, is the shape this project left n8n to avoid.
      </div>
    `,
  );
}

/** Create or edit one credential. */
export function credentialFormPage(args: {
  provider: ProviderView;
  /** Absent when creating. */
  existing?: CredentialView;
  suggestedId?: string;
  folders: string[];
  error?: string | null;
  /**
   * Non-secret values from a submission that failed validation, so one bad
   * field does not make you retype the other four. Secret fields are never
   * echoed back — a rejected password is retyped, which is the correct cost.
   */
  submitted?: Record<string, string>;
}) {
  const { provider, existing, error } = args;
  const editing = existing !== undefined;
  const title = editing ? `${existing.id}` : `New ${provider.label} credential`;

  return layout(
    {
      title,
      tab: "credentials",
      crumb: html`<span class="crumb"><a href="/credentials">Credentials</a> / <b>${title}</b></span>`,
    },
    html`
      ${error ? html`<div class="flash">${error}</div>` : ""}

      <h2>${provider.label}</h2>
      <div class="note">
        ${provider.blurb}
        ${provider.docs
          ? html` <a href="${provider.docs}" rel="noreferrer noopener" target="_blank">Where to get one →</a>`
          : ""}
      </div>

      <form class="card" method="post" action="/credentials">
        <input type="hidden" name="provider" value="${provider.id}">
        <div class="form">
          <div class="field">
            <label for="id">Name <span class="req">— lowercase letters, digits and dashes</span></label>
            ${editing
              ? html`<input class="mono" type="text" id="id" name="id" value="${existing.id}" readonly>
                     <div class="help">A credential cannot be renamed — workflows refer to it by this name.</div>`
              : html`<input class="mono" type="text" id="id" name="id" required
                            value="${args.submitted?.["@id"] ?? args.suggestedId ?? ""}" placeholder="main"
                            pattern="[a-z0-9][a-z0-9-]*">
                     <div class="help">
                       A workflow reaches it with
                       <code class="mono">defineCredential("${provider.id}", "&lt;name&gt;")</code>.
                     </div>`}
          </div>

          <div class="field">
            <label for="folder">Folder <span class="req">— optional, for grouping only</span></label>
            <input type="text" id="folder" name="folder" list="folders"
                   value="${args.submitted?.["@folder"] ?? existing?.folder ?? ""}" placeholder="the-mantra">
            <datalist id="folders">
              ${args.folders.map((f) => html`<option value="${f}"></option>`)}
            </datalist>
          </div>

          ${provider.fields.map((f) => {
            const stored = existing?.fields.find((x) => x.name === f.name);
            const filled = stored?.set ?? false;
            return html`
              <div class="field">
                <label for="f_${f.name}">
                  ${f.label}
                  ${f.optional ? html`<span class="req">— optional</span>` : ""}
                </label>
                ${f.secret
                  ? html`<input type="password" id="f_${f.name}" name="f_${f.name}"
                                autocomplete="new-password" spellcheck="false"
                                placeholder="${filled ? "•••••••• stored — leave blank to keep" : (f.placeholder ?? "")}"
                                ${!f.optional && !filled ? raw("required") : ""}>`
                  : html`<input type="text" id="f_${f.name}" name="f_${f.name}"
                                spellcheck="false" value="${args.submitted?.[f.name] ?? stored?.value ?? ""}"
                                placeholder="${f.placeholder ?? ""}"
                                ${!f.optional ? raw("required") : ""}>`}
                ${f.help ? html`<div class="help">${f.help}</div>` : ""}
              </div>
            `;
          })}

          ${provider.envNamesForPrimary.length > 0
            ? html`
                <label class="check">
                  <input type="checkbox" name="primary" value="1"
                         ${existing?.primary ? raw("checked") : ""}>
                  <span>
                    <b>Use this for the built-in client</b>
                    Fills ${provider.envNamesForPrimary.join(", ")}, so
                    <code class="mono">ctx</code> uses it without the workflow naming a
                    credential. Only one ${provider.label} credential can do this at a time.
                  </span>
                </label>
              `
            : ""}

          <div class="bar">
            <button class="btn primary" type="submit">
              ${editing ? "Save and test" : "Connect and test"}
            </button>
            <a class="btn" href="/credentials">Cancel</a>
            <span class="muted" style="font-size:12px">
              Saving runs the connection test straight away.
            </span>
          </div>
        </div>
      </form>
    `,
  );
}

/** Create or edit one loose secret — a single value with no platform. */
export function secretFormPage(args: {
  /** Absent when creating. */
  existingKey?: string;
  folder?: string | null;
  folders: string[];
  error?: string | null;
}) {
  const editing = args.existingKey !== undefined;
  return layout(
    {
      title: editing ? args.existingKey! : "New secret",
      tab: "credentials",
      crumb: html`<span class="crumb"><a href="/credentials">Credentials</a> /
        <b>${editing ? args.existingKey! : "New secret"}</b></span>`,
    },
    html`
      ${args.error ? html`<div class="flash">${args.error}</div>` : ""}
      <div class="note">
        A single value under one name, the same thing
        <code class="mono">bun run secret -- set</code> writes. Workflows read it with
        <code class="mono">defineSecrets</code>, and integrations that read the environment
        for themselves see it too. Use a credential instead when a platform wants several
        values that only make sense together.
      </div>

      <form class="card" method="post" action="/secrets">
        <div class="form">
          <div class="field">
            <label for="key">Name <span class="req">— uppercase letters, digits and underscores</span></label>
            <input class="mono" type="text" id="key" name="key" required
                   value="${args.existingKey ?? ""}" placeholder="SOME_API_KEY"
                   pattern="[A-Z][A-Z0-9_]*" ${editing ? raw("readonly") : ""}>
          </div>
          <div class="field">
            <label for="value">Value</label>
            <input type="password" id="value" name="value"
                   autocomplete="new-password" spellcheck="false"
                   ${editing ? "" : raw("required")}
                   placeholder="${editing ? "•••••••• stored — leave blank to keep" : ""}">
            <div class="help">
              ${editing
                ? "Leave it blank to move the folder without retyping the value."
                : "Never displayed again once saved, here or over the API."}
            </div>
          </div>
          <div class="field">
            <label for="sfolder">Folder <span class="req">— optional</span></label>
            <input type="text" id="sfolder" name="folder" list="folders" value="${args.folder ?? ""}">
            <datalist id="folders">
              ${args.folders.map((f) => html`<option value="${f}"></option>`)}
            </datalist>
          </div>
          <div class="bar">
            <button class="btn primary" type="submit">Save</button>
            <a class="btn" href="/credentials">Cancel</a>
          </div>
        </div>
      </form>
    `,
  );
}

export interface McpTokenView {
  id: string;
  name: string;
  scope: "read" | "full";
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
  lastClient: string | null;
  calls: number;
  /** Data tables this token may reach on /mcp/tables, or null for all of them. */
  tables: string[] | null;
  /**
   * What it is for: "agent" for one of the project's agents (an older
   * "assistant" row reads as that too), otherwise what its grants bring —
   * "connections", or "ops"/"tables" on a row from before grants.
   */
  audience: McpAudience;
  /** The agent, for an agent's token. `loaded` is false when no such agent is loaded now. */
  agent: { name: string; label: string; description: string; loaded: boolean } | null;
  /** What it can use, one described line per grant. */
  grants: string[];
  /** Whether a grant brings the data tables — `tables` is then that grant's list. */
  hasTables: boolean;
  /** The same grants as the form holds them, to fill in the edit form. */
  grantValues: GrantValue[];
}

/** One grant as a form holds it: the box's value and the connector's limits. */
export interface GrantValue {
  ref: string;
  /** A list field's names, or — for the tables field — the tables, null for all. */
  limits: Record<string, unknown>;
}

/** Something a token can be given, as the form offers it. */
export interface ConnectionChoice {
  /** `ops`, or `telegram_user:me` for a platform's credential — the box's value. */
  ref: string;
  /** The connector's name. */
  label: string;
  /** One line under it. */
  blurb: string;
  /** The credential's name, for a platform's; null for the runner's own. */
  id: string | null;
  /** Connected — every required field set. Always true for the runner's own. */
  ready: boolean;
  fields: { name: string; label: string; kind?: "list" | "tables"; placeholder?: string; help: string }[];
  /** The tools a grant on it brings, for the form's help line. */
  tools: string[];
}

/**
 * The name a client gives this token's server — `automator-magnicas` — so
 * two tokens added to one client do not collide on "automator".
 */
function clientName(tokenName: string): string {
  const slug = tokenName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug ? `automator-${slug}` : "automator";
}

/** How each audience reads on the MCP tab: its tag, its endpoint, a client name. */
const AUDIENCE_UI: Record<McpAudience, { tag: string; path: string; client: string }> = {
  ops: { tag: "ops", path: "/mcp", client: "automator" },
  tables: { tag: "tables", path: "/mcp/tables", client: "automator-tables" },
  assistant: { tag: "agent", path: "/mcp/assistant", client: "automator-assistant" },
  // The path is the agent's own, /mcp/<name>; see sharedPath.
  agent: { tag: "agent", path: "/mcp", client: "automator" },
  connections: { tag: "connections", path: "/mcp", client: "automator" },
};

/** The shared path a token also works at: its kind's, or an agent's /mcp/<name>. */
const sharedPath = (t: Pick<McpTokenView, "audience" | "agent">) =>
  t.agent ? `/mcp/${t.agent.name}` : AUDIENCE_UI[t.audience].path;

/** A loaded agent, as the create form offers it. */
export interface AgentChoice {
  name: string;
  label: string;
  description: string;
  tools: number;
}

/** A loaded data table, as the token forms offer it. */
export interface TablePickView {
  name: string;
  folder: string | null;
  description: string | null;
}

/** What a half-filled token form held, so a refusal does not empty it. */
export interface McpTokenDraft {
  name: string;
  audience: McpAudience;
  /** The agent picked, for an agent's token. */
  agent?: string | null;
  scope: "read" | "full";
  /** Null for "all tables". */
  tables: string[] | null;
  /** The boxes as they were ticked, with their limits. */
  grants?: GrantValue[];
}

/** The first sentence of a description, for a card with two lines of room. */
const firstSentence = (text: string | null | undefined) => {
  // A write tool's description opens with its warning to the model, which
  // says nothing on a card that already carries a "changes" tag.
  const body = (text ?? "").trim().replace(/^SIDE EFFECTS[.:]?\s*/i, "");
  if (!body) return "";
  const m = /^(.+?[.!?])(\s|$)/.exec(body);
  return m ? m[1] : body;
};

/**
 * "All tables" or "only these", with a box per loaded table, grouped by its
 * folder. Shared by the create form and the token page so the two cannot
 * offer different choices. `chosen` null is all; a name in it that is not
 * loaded any more is simply not offered, and saving drops it.
 */
function tablePicker(tables: TablePickView[], chosen: string[] | null, idPrefix: string) {
  const picking = chosen !== null;
  const ticked = new Set(chosen ?? []);
  const groups = new Map<string, TablePickView[]>();
  for (const t of tables) {
    const key = t.folder ?? "";
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  if (tables.length === 0) {
    return html`<div class="help">
      No data tables are loaded, so there is nothing to pick. A token for all tables picks
      up the first one as soon as it is added to <code class="mono">tables/</code>.
    </div>
    <input type="hidden" name="tables_mode" value="all">`;
  }
  return html`<div class="tablepick">
    <div class="opts">
      <label class="opt">
        <input type="radio" id="${idPrefix}-all" name="tables_mode" value="all" ${picking ? "" : raw("checked")}>
        <span><b>All tables</b>
          Every table — ${tables.length} now — and any added later.
        </span>
      </label>
      <label class="opt">
        <input type="radio" id="${idPrefix}-pick" name="tables_mode" value="pick" ${picking ? raw("checked") : ""}>
        <span><b>Only the ones I tick</b>
          It never sees the others, not in a result and not in its tool list. A table added
          later stays hidden until you tick it here.
        </span>
      </label>
    </div>
    <div class="picks">
      ${[...groups].map(
        ([folder, list]) => html`<div>
          ${groups.size > 1 || folder ? html`<div class="grp">${folder ? `${folder}/` : "top level"}</div>` : ""}
          <div class="grid">
            ${list.map(
              (t) => html`<label class="tbox">
                <input type="checkbox" name="tables" value="${t.name}" ${ticked.has(t.name) ? raw("checked") : ""}>
                <span><b>${t.name}</b>${t.description
                  ? html`<small>${firstSentence(t.description)}</small>`
                  : ""}</span>
              </label>`,
            )}
          </div>
        </div>`,
      )}
    </div>
  </div>`;
}

/**
 * The MCP tab — the tokens an AI agent connects with, and the closest thing
 * this page can honestly give you to "is it connected".
 *
 * There is no connection to report. MCP over HTTP is request and response: a
 * client opens nothing and holds nothing, so a green dot would be a lie about
 * a socket that does not exist. What the table shows instead is the true
 * statement underneath the question — this token, used by this client, this
 * recently, this many times. A token that has never been used says so, which
 * is the answer you actually want after pasting one into a config file.
 *
 * A new token's plaintext is rendered exactly once, on the GET the create
 * form redirects to, which takes it out of a one-time in-memory hand-off
 * (`handoffs` in app.ts). It is never in a query string or the database.
 */
export function mcpTokensPage(args: {
  tokens: McpTokenView[];
  writable: boolean;
  /** Set only on the response that just minted one. Shown once, then gone. */
  created?: { name: string; token: string; audience: McpAudience; id: string } | null;
  /** True when DASHBOARD_USER/PASS are set — minting is refused without them. */
  authenticated: boolean;
  /** Loaded data tables, offered as the optional scope on a new token. */
  dataTables: TablePickView[];
  /** What the form held when it was refused, so it comes back filled in. */
  draft?: McpTokenDraft | null;
  /** Credentials whose platform has MCP tools, offered to a connections token. */
  connections: ConnectionChoice[];
  /** The project's loaded agents — the other thing a token can be for. */
  agents: AgentChoice[];
  envToken: boolean;
  publicUrl: string | null;
  failedInWindow: number;
  workflowCount: number;
  unconnected: number;
  error?: string | null;
}) {
  const { tokens, writable, created, authenticated, envToken } = args;
  const draft = args.draft ?? null;
  // The draft's agent, if it named one that is still loaded; otherwise the
  // first choice, a client of the runner.
  const draftAgent = draft?.agent && args.agents.some((a) => a.name === draft.agent) ? draft.agent : null;
  const audienceChecked = (value: string) =>
    (draftAgent ? `agent:${draftAgent}` : "connections") === value ? raw("checked") : "";
  const base = args.publicUrl ?? "https://your-runner";
  const canMint = writable && authenticated;

  const used = tokens.filter((t) => t.lastUsedAt !== null).length;
  const calls = tokens.reduce((sum, t) => sum + t.calls, 0);
  // Same rule as the Variables tab: folded away, unless the form is the thing
  // you came for — an error to correct, or no token to connect with at all.
  const formOpen = Boolean(args.error) || Boolean(draft) || tokens.length === 0;

  return layout(
    {
      title: "MCP",
      tab: "mcp",
      // No background refresh: there is a form on this page, and a swap would
      // discard a half-typed name — or worse, a token still being copied.
      refresh: null,
      badges: {
        workflows: args.workflowCount,
        failed: args.failedInWindow,
        unconnected: args.unconnected || null,
        agents: used || null,
      },
    },
    html`
      ${args.error ? html`<div class="flash">${args.error}</div>` : ""}

      ${demoMcpTokens(base)}

      ${created
        ? html`<div class="flash quiet">
            <b>Copy this now — it is not stored and cannot be shown again.</b>
            <div class="mono" style="margin:9px 0;word-break:break-all;font-size:13px">
              ${created.token}
            </div>
            Its URL is <code class="mono">${base}/mcp/${created.id}</code> — its own, so it
            never clashes with another token's connector. Connect Claude Code with:
            <div class="mono" style="margin-top:7px;word-break:break-all;font-size:11.5px">
              claude mcp add --transport http
              ${clientName(created.name)}
              ${base}/mcp/${created.id} --header
              "Authorization: Bearer ${created.token}"
            </div>
            <div style="margin-top:7px">
              Or in claude.ai, <b>Add custom connector</b> with that URL and a request header
              <code class="mono">Authorization</code> set to <code class="mono">Bearer</code>, a
              space, and the token.
            </div>
          </div>`
        : ""}

      <div class="stats">
        <div class="stat"><b>${tokens.length}</b><span>tokens</span></div>
        <div class="stat"><b class="${used ? "success" : ""}">${used}</b><span>have been used</span></div>
        <div class="stat">
          <b class="${tokens.length - used ? "skipped" : ""}">${tokens.length - used}</b>
          <span>never used</span>
        </div>
        <div class="stat"><b>${calls}</b><span>calls</span></div>
      </div>

      <details class="note" ${tokens.length === 0 ? raw("open") : ""}>
        <summary>
          <span>
            <b>Nothing here is "connected".</b> MCP over HTTP is a request and a reply, so
            <b>Last used</b> is the honest version of that question.
          </span>
        </summary>
        <div class="body">
          <p>
            Tokens an AI client authenticates with. Each has its own URL,
            <code class="mono">${base}/mcp/&lt;id&gt;</code>, and gets exactly the tools of
            what it is for. A token for <b>the runner and your accounts</b> gets the boxes you
            tick — operations, data tables, a Telegram account limited to some folders — and
            nothing else. A token for an <b>agent</b> — one a project defines in its own folder —
            gets that agent's own tools, and only those.
            Separate tool lists on purpose: a tool costs context on every turn of every
            conversation whether or not anything calls it, so an incident chat should not be
            carrying ledger tools.
          </p>
          <p>
            One token per place you connect from, so losing a laptop is one deletion rather
            than a rotation. A token that has never been used has never worked; check the
            header your client is sending.
          </p>
          <p>
            Only the digest of a token is stored, so a copy of the database is not a set of
            working keys, and a lost token is replaced rather than recovered.
            ${envToken
              ? html` <code class="mono">MCP_TOKEN</code> is also set in the environment. It
                  always has full scope and is not listed here — it is the way back in if
                  every token below is deleted.`
              : ""}
          </p>
        </div>
      </details>

      ${canMint
        ? html`
            <div class="adderbox">
              <input class="reveal" type="checkbox" id="addtok" ${formOpen ? raw("checked") : ""}>

              <div class="toolbar">
                <input type="search" id="filter" placeholder="Filter tokens…"
                       autocomplete="off" spellcheck="false">
                <label class="btn primary" for="addtok">Create token</label>
              </div>

              <form class="card adder" method="post" action="/mcp-tokens" data-once>
                <div class="form">
                  <div class="field">
                    <label for="tname">Name <span class="req">— where this one lives</span></label>
                    <input type="text" id="tname" name="name" required maxlength="40"
                           placeholder="laptop" value="${draft?.name ?? ""}">
                  </div>
                  <div class="field">
                    <label>What is this token for?</label>
                    <div class="opts">
                      <label class="opt">
                        <input type="radio" id="aud-connections" name="audience" value="connections" ${audienceChecked("connections")}>
                        <span><b>The runner and your accounts</b>
                          Whichever of the ones below you tick — operations, data tables, a
                          Telegram account. It gets only their tools.
                        </span>
                      </label>
                      ${args.agents.map(
                        (a) => html`<label class="opt">
                          <input type="radio" class="aud-agent" id="aud-agent-${a.name}" name="audience"
                                 value="agent:${a.name}" ${audienceChecked(`agent:${a.name}`)}>
                          <span><b>${a.label}</b> <span class="tag">agent</span>
                            ${a.description} Its own ${a.tools} tools, nothing from the boxes below.
                          </span>
                        </label>`,
                      )}
                    </div>
                  </div>

                  <div class="field">
                    <label for="tscope">Access</label>
                    <select id="tscope" name="scope">
                      <option value="read">Read only — look at everything, change nothing</option>
                      <option value="full" ${draft?.scope === "full" ? raw("selected") : ""}>Full — can also change things</option>
                    </select>
                    <div class="help">
                      For every box you tick. Full is what lets a token <b>add and edit rows</b>,
                      and trigger and replay workflows — replaying a run re-sends whatever it
                      sent. A read token is not even shown the tools that change things.
                    </div>
                  </div>
                  <div class="field connscope">
                    <label>What it can use</label>
                    ${connectionPicker(args.connections, draft?.grants ?? [], args.dataTables, "new")}
                  </div>
                  <div class="bar">
                    <button class="btn primary" type="submit">Create</button>
                    <label class="btn" for="addtok">Cancel</label>
                  </div>
                </div>
              </form>
            </div>
          `
        : html`
            <div class="note">
              ${!authenticated
                ? html`Set <code class="mono">DASHBOARD_USER</code> and
                    <code class="mono">DASHBOARD_PASS</code> before minting a token. This
                    dashboard is currently unauthenticated, and a form that hands out
                    credentials for an endpoint that can run production workflows is not
                    something to leave open to whoever finds the port.`
                : html`The dashboard is read-only. Set
                    <code class="mono">DASHBOARD_WRITE=1</code> to create tokens here.`}
            </div>
            ${tokens.length > 0
              ? html`<div class="toolbar">
                  <input type="search" id="filter" placeholder="Filter tokens…"
                         autocomplete="off" spellcheck="false">
                </div>`
              : ""}
          `}

      ${tokens.length === 0
        ? html`<div class="card"><div class="empty">
            <b>No tokens yet</b>
            Nothing can reach the MCP endpoint${envToken ? " except MCP_TOKEN" : ""}.
          </div></div>`
        : html`
            <div class="card">
              <div class="row mr head">
                <div>Name</div>
                <div class="scope">Access</div>
                <div class="hide-sm">Starts with</div>
                <div class="lused">Last used</div>
                <div class="hide-sm calls">Calls</div>
                <div></div>
              </div>
              ${tokens.map(
                (t) => html`
                  <div class="row mr"
                       data-search="${`${t.name} ${t.audience} ${t.scope} ${t.prefix} ${t.lastClient ?? ""}`.toLowerCase()}">
                    <div class="name">
                      <span class="dot ${t.lastUsedAt === null ? "" : "success"}"
                            title="${t.lastUsedAt === null ? "never used" : "has been used"}"></span>
                      <a class="trunc" href="/mcp-tokens/${t.id}" title="See what this token reaches"><b>${t.name}</b></a>
                      <span class="tag" title="Also works at ${sharedPath(t)}"
                        >${t.agent ? `agent · ${t.agent.name}` : AUDIENCE_UI[t.audience].tag}</span>
                    </div>
                    <div class="scope">
                      <span class="pill ${t.scope === "full" ? "skipped" : "muted"}">
                        ${t.scope === "full" ? "full" : "read only"}
                      </span>
                      ${t.grants.map(
                        (g) => html`<div class="detail mono trunc" title="${g}">${g}</div>`,
                      )}
                    </div>
                    <div class="mono muted trunc hide-sm">${t.prefix}…</div>
                    <div class="muted trunc lused"
                         title="${t.lastUsedAt === null ? "never used" : fmt(t.lastUsedAt)}">
                      ${t.lastUsedAt === null
                        ? html`<span class="muted">never used</span>`
                        : html`${relative(t.lastUsedAt)}${t.lastClient
                            ? html` · ${t.lastClient}`
                            : ""}`}
                    </div>
                    <div class="muted hide-sm calls">${t.calls}</div>
                    <div class="actions">
                      ${writable
                        ? html`<form method="post" action="/mcp-tokens/${t.id}/delete"
                                     data-confirm="Delete ${t.name}? Anything using it stops working immediately.">
                            <button class="btn danger" type="submit">Delete</button>
                          </form>`
                        : html`<span class="muted mono" style="font-size:11.5px">read-only</span>`}
                    </div>
                  </div>
                `,
              )}
            </div>

            <div class="card" id="no-matches" hidden><div class="empty">
              <b>Nothing matches that filter</b>
              Clear the box above to see everything again.
            </div></div>
          `}
    `,
  );
}

/**
 * The connection boxes on a token form: one per credential that has a
 * connector, each with its limit inputs, filled from `current` when editing.
 * Shared by the create form and a token's own page so they cannot drift.
 */
function connectionPicker(
  choices: ConnectionChoice[],
  current: GrantValue[],
  tables: TablePickView[],
  idPrefix: string,
) {
  const held = new Map(current.map((g) => [g.ref, g.limits]));
  const listValue = (v: unknown) => (Array.isArray(v) ? v.map(String).join(", ") : "");
  return html`
    ${choices.map((k) => {
      const limits = held.get(k.ref);
      return html`
        <div class="conn">
          <label class="opt" style="border:0;padding:0;background:none">
            <input class="pick" type="checkbox" name="grant" value="${k.ref}"
                   ${limits ? raw("checked") : ""} ${k.ready || limits ? "" : raw("disabled")}>
            <span><b>${k.id ? `${k.label} · ${k.id}` : k.label}</b>
              ${k.ready
                ? html`${k.blurb} <code class="mono">${k.tools.length > 6
                    ? `${k.tools.slice(0, 5).join(" ")} +${k.tools.length - 5} more`
                    : k.tools.join(" ")}</code>`
                : html`Not connected — finish it on the Credentials tab first.`}
            </span>
          </label>
          ${k.fields.length
            ? html`<div class="limits">
                ${k.fields.map((f) =>
                  f.kind === "tables"
                    ? html`<div class="field">
                        <label>${f.label}</label>
                        ${tablePicker(
                          tables,
                          Array.isArray(limits?.[f.name]) ? (limits![f.name] as unknown[]).map(String) : null,
                          `${idPrefix}-tables`,
                        )}
                        <div class="help">${f.help}</div>
                      </div>`
                    : html`<div class="field">
                        <label for="lim-${k.ref}-${f.name}">${f.label}</label>
                        <input type="text" id="lim-${k.ref}-${f.name}"
                               name="limit:${k.ref}:${f.name}"
                               value="${listValue(limits?.[f.name])}"
                               placeholder="${f.placeholder ?? ""}"
                               autocomplete="off" spellcheck="false">
                        <div class="help">${f.help}</div>
                      </div>`,
                )}
              </div>`
            : ""}
        </div>
      `;
    })}
    <div class="help">
      Tick as many as this token needs — each brings its tools, and every tool is a cost on
      every turn of a chat, so a token for one job should tick one box. Limits are checked by
      the server on every call. A platform shows up here once its credential is on the
      Credentials tab.
    </div>
  `;
}

/** What each audience is, in a sentence, for the token page. */
const AUDIENCE_ABOUT: Record<McpAudience, { title: string; about: string }> = {
  ops: {
    title: "Operations",
    about:
      "Workflows, runs, failures and triggers. It reaches no data table and no chat — " +
      "those are other endpoints, and this token is refused by both.",
  },
  tables: {
    title: "Data tables",
    about:
      "Reading and writing rows in the data tables below. It is refused by the operations " +
      "and agent endpoints, so it cannot trigger a workflow or read a chat.",
  },
  // An agent's own label and description are shown instead; these are the
  // fallback for a row whose agent cannot be named.
  assistant: { title: "An agent", about: "One of the project's agents, with its own tools." },
  agent: { title: "An agent", about: "One of the project's agents, with its own tools." },
  connections: {
    title: "The runner and your accounts",
    about:
      "The tools of whatever it was given below — operations, data tables, a platform " +
      "account — limited to what each one names, and nothing else.",
  },
};

/**
 * One MCP token: what it reaches, what it can do there, how to connect it,
 * and the one form that changes it.
 *
 * Everything here is read from the token's row and from the endpoint's own
 * tool list, never restated — so "can it see the income table" is answered
 * by the same rule `/mcp/tables` applies, not by a description of it. The
 * plaintext is not here and cannot be: only its digest is stored.
 */
export function mcpTokenPage(args: {
  token: McpTokenView;
  /** Every loaded data table — what "all" means today, and what can be ticked. */
  dataTables: TablePickView[];
  /** The endpoint's tools, read-only and write alike. */
  tools: { name: string; description: string; write: boolean }[];
  /** Credentials a connections token can be given, for its edit form. */
  connections: ConnectionChoice[];
  writable: boolean;
  authenticated: boolean;
  publicUrl: string | null;
  saved: boolean;
  error?: string | null;
  failedInWindow: number;
  workflowCount: number;
  unconnected: number;
  agents: number;
}) {
  const t = args.token;
  const about = t.agent
    ? { title: t.agent.label, about: t.agent.loaded ? t.agent.description : `${t.agent.name}: ${t.agent.description}` }
    : AUDIENCE_ABOUT[t.audience];
  const base = args.publicUrl ?? "https://your-runner";
  // The token's own URL. The shared path still works, but this one is what a
  // client should be given: unique per token, so claude.ai can hold one
  // connector per token.
  const endpoint = `${base}/mcp/${t.id}`;
  const canEdit = args.writable && args.authenticated;

  const loaded = new Map(args.dataTables.map((d) => [d.name, d]));
  const reach = t.tables === null ? args.dataTables : t.tables.flatMap((n) => loaded.get(n) ?? []);
  const missing = t.tables === null ? [] : t.tables.filter((n) => !loaded.has(n));

  const visible = t.scope === "full" ? args.tools : args.tools.filter((x) => !x.write);
  const hidden = t.scope === "full" ? [] : args.tools.filter((x) => x.write);

  return layout(
    {
      title: t.name,
      tab: "mcp",
      refresh: null,
      crumb: html`<span class="crumb"><a href="/mcp-tokens">MCP</a> / <b>${t.name}</b></span>`,
      badges: {
        workflows: args.workflowCount,
        failed: args.failedInWindow,
        unconnected: args.unconnected || null,
        agents: args.agents || null,
      },
    },
    html`
      ${args.error ? html`<div class="flash">${args.error}</div>` : ""}
      ${args.saved
        ? html`<div class="flash quiet">
            <b>Saved.</b> The client using this token gets the new access on its next call —
            nothing to paste again. Reconnect it if it still lists the old tools.
          </div>`
        : ""}

      <div class="stats">
        <div class="stat"><b>${about.title}</b><span>at /mcp/${t.id}</span></div>
        <div class="stat">
          <b class="${t.scope === "full" ? "skipped" : ""}">${t.scope === "full" ? "Full" : "Read only"}</b>
          <span>${t.scope === "full" ? "can change things" : "changes nothing"}</span>
        </div>
        ${t.hasTables
          ? html`<div class="stat">
              <b>${t.tables === null ? "All" : reach.length}</b>
              <span>${t.tables === null ? `tables (${args.dataTables.length} now)` : reach.length === 1 ? "table" : "tables"}</span>
            </div>`
          : html`<div class="stat"><b>${visible.length}</b><span>tools</span></div>`}
        <div class="stat" title="${t.lastUsedAt === null ? "never used" : fmt(t.lastUsedAt)}">
          <b class="${t.lastUsedAt === null ? "skipped" : "success"}">${t.lastUsedAt === null ? "Never" : relative(t.lastUsedAt)}</b>
          <span>last used · ${t.calls} ${t.calls === 1 ? "call" : "calls"}</span>
        </div>
      </div>

      ${t.lastUsedAt === null
        ? html`<div class="note">
            <b>Never used.</b> Nothing has called the endpoint with this token yet. If a client
            is set up with it, check it points at <code class="mono">/mcp/${t.id}</code> — a token
            sent to another token's URL is refused there — and that it sends the
            <code class="mono">Authorization: Bearer</code> header.
          </div>`
        : ""}

      <h2>Token</h2>
      <div class="card"><table class="kv"><tbody>
        <tr><td>For</td><td><b>${about.title}</b> <span class="muted">— ${about.about}</span></td></tr>
        <tr><td>URL</td><td class="mono" style="word-break:break-all">${endpoint}
          <div class="muted" style="font-family:var(--sans);font-size:12px">This token's own address. The shared
            <span class="mono">${sharedPath(t)}</span> still works for clients set up before it.</div></td></tr>
        <tr><td>Access</td><td>${t.scope === "full"
          ? html`<span class="pill skipped">full</span>
              <span class="muted">every tool, including the ones that change things</span>`
          : html`<span class="pill muted">read only</span>
              <span class="muted">the tools that change things are not even listed to it</span>`}</td></tr>
        ${t.hasTables
          ? html`<tr><td>Tables</td><td>${t.tables === null
              ? html`<b>All of them</b> <span class="muted">— including any added later</span>`
              : html`<span class="mono">${t.tables.join(", ")}</span>
                  <span class="muted">— only these; others stay hidden</span>`}</td></tr>`
          : ""}
        ${t.agent
          ? html`<tr><td>Agent</td><td>${t.agent.loaded
                ? html`<a class="mono" href="/agents/${t.agent.name}">${t.agent.name}</a>`
                : html`<span class="mono">${t.agent.name}</span>`}
              <span class="muted">— an agent's token gets its tools and nothing beside them</span></td></tr>`
          : ""}
        ${!t.agent
          ? html`<tr><td>Uses</td><td>${t.grants.length
              ? t.grants.map((g) => html`<div class="mono">${g}</div>`)
              : html`<span class="muted">none readable — this token reaches nothing</span>`}</td></tr>`
          : ""}
        <tr><td>Starts with</td><td class="mono">${t.prefix}… <span class="muted">— the rest is not stored</span></td></tr>
        <tr><td>Created</td><td class="mono">${fmt(t.createdAt)}</td></tr>
        <tr><td>Last used</td><td class="mono">${t.lastUsedAt === null
          ? html`<span class="muted">never</span>`
          : html`${fmt(t.lastUsedAt)} <span class="muted">(${relative(t.lastUsedAt)})</span>`}</td></tr>
        <tr><td>Client</td><td class="mono">${t.lastClient ?? html`<span class="muted">not known yet — named on its first handshake</span>`}</td></tr>
        <tr><td>Calls</td><td class="mono">${t.calls}</td></tr>
        <tr><td>Id</td><td class="mono muted">${t.id}</td></tr>
      </tbody></table></div>

      ${t.hasTables
        ? html`
            <h2>Tables it can reach</h2>
            ${missing.length
              ? html`<div class="flash">
                  This token names ${missing.length === 1 ? "a table" : "tables"} that ${missing.length === 1 ? "is" : "are"}
                  not loaded: <b class="mono">${missing.join(", ")}</b>. It reaches nothing there.
                  Saving the form below drops ${missing.length === 1 ? "it" : "them"}.
                </div>`
              : ""}
            <div class="card">
              ${reach.length
                ? html`<div class="tablelinks">
                    ${reach.map(
                      (d) => html`<a href="/tables/${d.name}">
                        <b>${d.name}</b>${d.folder ? html` <span class="muted mono" style="font-size:11px">${d.folder}/</span>` : ""}
                        ${d.description ? html`<small>${firstSentence(d.description)}</small>` : ""}
                      </a>`,
                    )}
                  </div>`
                : html`<div class="empty"><b>No tables</b>
                    ${t.tables === null
                      ? "None are loaded yet. It will reach the first one added."
                      : "None of the tables it names is loaded, so it reaches nothing."}
                  </div>`}
            </div>
          `
        : ""}

      <h2>What it can do</h2>
      <p class="muted" style="margin:0 0 8px;font-size:12.5px">
        The tools a client sees with this token, from the endpoint's own list.
        ${hidden.length
          ? html`${hidden.length} more that change things — <span class="mono">${hidden.map((x) => x.name).join(", ")}</span> —
              need <b>Full</b> access.`
          : ""}
      </p>
      <div class="card">
        <div class="toollist">
          ${visible.map(
            (x) => html`<div class="t" title="${x.description}">
              <b>${x.name}</b>${x.write ? html`<span class="tag" title="Changes something">changes</span>` : ""}
              <small>${firstSentence(x.description)}</small>
            </div>`,
          )}
        </div>
      </div>

      <h2>Connect a client</h2>
      <div class="card" style="padding:12px 14px">
        <div class="mono" style="word-break:break-all;font-size:12px">
          claude mcp add --transport http ${clientName(t.name)} ${endpoint} --header
          "Authorization: Bearer &lt;your token&gt;"
        </div>
        <div class="muted" style="font-size:12px;margin-top:8px">
          In claude.ai: <b>Add custom connector</b>, this URL, and a request header
          <span class="mono">Authorization</span> = <span class="mono">Bearer &lt;your token&gt;</span>.
          Each token has its own URL, so each can be its own connector.
        </div>
        <div class="muted" style="font-size:12px;margin-top:8px">
          Put the token in place of <span class="mono">&lt;your token&gt;</span>. It was shown once,
          when it was created, and is not stored — if it is lost, create a new one and delete
          this.
        </div>
      </div>

      ${canEdit
        ? html`
            <h2>Change name or access</h2>
            <form class="card" method="post" action="/mcp-tokens/${t.id}" style="padding:14px">
              <div class="form">
                <div class="field">
                  <label for="ename">Name</label>
                  <input type="text" id="ename" name="name" required maxlength="40" value="${t.name}">
                  <div class="help">
                    Only the label changes — same token, same URL. Rows it wrote before keep the
                    old name as who wrote them.
                  </div>
                </div>
                <div class="field">
                  <label for="escope">Access</label>
                  <select id="escope" name="scope">
                    <option value="read">Read only — look at everything, change nothing</option>
                    <option value="full" ${t.scope === "full" ? raw("selected") : ""}>Full — can also change things</option>
                  </select>
                </div>
                ${!t.agent
                  ? html`<div class="field">
                      <label>What it can use</label>
                      ${connectionPicker(args.connections, t.grantValues, args.dataTables, "edit")}
                    </div>`
                  : ""}
                <div class="field">
                  <div class="help">
                    The same token keeps working — nothing to paste again. What it is for
                    (${about.title.toLowerCase()}) cannot change; that is a new token.
                  </div>
                </div>
                <div class="bar">
                  <button class="btn primary" type="submit">Save</button>
                  <a class="btn" href="/mcp-tokens">Back</a>
                </div>
              </div>
            </form>
          `
        : html`<div class="note">
            ${args.authenticated
              ? html`The dashboard is read-only. Set <code class="mono">DASHBOARD_WRITE=1</code> to change this token here.`
              : html`Set <code class="mono">DASHBOARD_USER</code> and <code class="mono">DASHBOARD_PASS</code> to change this token here.`}
          </div>`}

      ${args.writable
        ? html`<h2>Delete</h2>
            <div class="card" style="padding:12px 14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap">
              <span class="muted" style="flex:1 1 240px;font-size:12.5px">
                Anything using this token is refused from its next call. There is no undo — a
                replacement is a new token.
              </span>
              <form method="post" action="/mcp-tokens/${t.id}/delete"
                    data-confirm="Delete ${t.name}? Anything using it stops working immediately.">
                <button class="btn danger" type="submit">Delete token</button>
              </form>
            </div>`
        : ""}
    `,
  );
}

/* -------------------------------------------------------------- agents */

/** One agent as the Agents tab shows it. */
export interface AgentView {
  name: string;
  label: string;
  description: string;
  /** Its file, relative to workflows/. */
  file: string;
  instructions: string;
  tools: { name: string; description: string; write: boolean }[];
  profiles: { name: string; tools: string[] }[];
  /** Stored tokens for it. */
  tokens: { id: string; name: string; scope: "read" | "full"; lastUsedAt: number | null; calls: number }[];
  /** In-process connections minted since boot — a workflow driving it. */
  local: { label: string; profile: string | null; tools: number }[];
}

interface ShellCounts {
  failedInWindow: number;
  workflowCount: number;
  unconnected: number;
  agents: number;
}

const agentBadges = (c: ShellCounts, agentCount: number) => ({
  workflows: c.workflowCount,
  failed: c.failedInWindow,
  unconnected: c.unconnected || null,
  agents: c.agents || null,
  agentCount: agentCount || null,
});

/**
 * The Agents tab — the AI agents this project defines, one per
 * `defineAgent` file under workflows/.
 *
 * Read-only about what an agent *is*, like every page about code here: its
 * tools, profiles and instructions are in its file. What the page adds is
 * where it is reachable and by what — the tokens minted for it, and the
 * connections a workflow made for it in this process.
 */
export function agentsPage(args: ShellCounts & { list: AgentView[]; publicUrl: string | null }) {
  const base = args.publicUrl ?? "https://your-runner";
  return layout(
    { title: "Agents", tab: "agents", refresh: null, badges: agentBadges(args, args.list.length) },
    html`
      <details class="note" ${args.list.length === 0 ? raw("open") : ""}>
        <summary>
          <span>
            <b>An agent is the project's, not the runner's.</b> Its tools and instructions are a
            file under <code class="mono">workflows/</code>; what drives it is whatever connects.
          </span>
        </summary>
        <div class="body">
          <p>
            Operations, data tables and a Telegram account are things the runner offers, and a
            token is given some of them on the MCP tab. An agent is built on top of things like
            those: a set of tools with its own rules — what it may write, to whom, and what it
            can never do — declared with <code class="mono">defineAgent</code> beside the
            workflows and tables of its project.
          </p>
          <p>
            The runner serves each agent over MCP at <code class="mono">${base}/mcp/&lt;agent&gt;</code>
            and at the own URL of every token minted for it, and lets a workflow call its tools
            in-process. The loop that decides what to call is never here: a person's Claude, a CLI
            a workflow starts, or a workflow's own code.
          </p>
        </div>
      </details>

      ${args.list.length === 0
        ? html`<div class="card"><div class="empty">
            <b>No agents</b>
            A file under <code class="mono">workflows/</code> whose default export is
            <code class="mono">defineAgent({ name, label, description, instructions, tools })</code>
            shows up here and on the MCP tab's token form.
          </div></div>`
        : html`<div class="card"><div class="tablelinks agentlist">
            ${args.list.map((a) => {
              const writes = a.tools.filter((t) => t.write).length;
              const used = a.tokens.filter((t) => t.lastUsedAt !== null).length;
              return html`<a href="/agents/${a.name}">
                <b>${a.label}</b> <span class="tag">${a.name}</span>
                <small>${firstSentence(a.description)}</small>
                <small class="mono">${a.tools.length} tools (${writes} change things) ·
                  ${a.tokens.length} ${a.tokens.length === 1 ? "token" : "tokens"}${used ? `, ${used} used` : ""}
                  · ${a.file}</small>
              </a>`;
            })}
          </div></div>`}
    `,
  );
}

/** One agent: what it can do, where it is reachable, and what reaches it. */
export function agentPage(args: ShellCounts & { agent: AgentView; agentCount: number; publicUrl: string | null; canMint: boolean }) {
  const a = args.agent;
  const base = args.publicUrl ?? "https://your-runner";
  const writes = a.tools.filter((t) => t.write);
  return layout(
    {
      title: a.label,
      tab: "agents",
      refresh: null,
      crumb: html`<span class="crumb"><a href="/agents">Agents</a> / <b>${a.label}</b></span>`,
      badges: agentBadges(args, args.agentCount),
    },
    html`
      <div class="stats">
        <div class="stat"><b>${a.tools.length}</b><span>tools</span></div>
        <div class="stat"><b class="${writes.length ? "skipped" : ""}">${writes.length}</b><span>change things — full tokens only</span></div>
        <div class="stat"><b>${a.tokens.length}</b><span>${a.tokens.length === 1 ? "token" : "tokens"}</span></div>
        <div class="stat"><b>${a.local.length}</b><span>in-process since boot</span></div>
      </div>

      <h2>Agent</h2>
      <div class="card"><table class="kv"><tbody>
        <tr><td>Name</td><td><b>${a.label}</b> <span class="muted mono">— ${a.name}</span></td></tr>
        <tr><td>What</td><td>${a.description}</td></tr>
        <tr><td>File</td><td class="mono">workflows/${a.file}</td></tr>
        <tr><td>URL</td><td class="mono" style="word-break:break-all">${base}/mcp/${a.name}
          <div class="muted" style="font-family:var(--sans);font-size:12px">The agent's shared path. A token minted
            for it also has its own, <span class="mono">/mcp/&lt;id&gt;</span> — give a client that one.</div></td></tr>
      </tbody></table></div>

      <h2>Reached by</h2>
      <div class="card">
        ${a.tokens.length === 0 && a.local.length === 0
          ? html`<div class="empty"><b>Nothing yet</b>No token is minted for it, and no workflow has connected to it since boot.</div>`
          : html`<table class="kv"><tbody>
              ${a.tokens.map(
                (t) => html`<tr><td><a href="/mcp-tokens/${t.id}">${t.name}</a></td><td>
                  <span class="pill ${t.scope === "full" ? "skipped" : "muted"}">${t.scope === "full" ? "full" : "read only"}</span>
                  <span class="muted">${t.lastUsedAt === null ? "never used" : html`used ${relative(t.lastUsedAt)} · ${t.calls} calls`}</span>
                </td></tr>`,
              )}
              ${a.local.map(
                (l) => html`<tr><td>${l.label}</td><td>
                  <span class="pill muted">in-process</span>
                  <span class="muted">${l.profile ? html`profile <span class="mono">${l.profile}</span>, ` : ""}${l.tools} tools ·
                    a token this process minted for a client it started; never stored</span>
                </td></tr>`,
              )}
            </tbody></table>`}
      </div>
      ${args.canMint
        ? html`<p style="margin:8px 0 0"><a class="btn" href="/mcp-tokens?agent=${a.name}">Create a token for ${a.label}</a></p>`
        : ""}

      ${a.profiles.length
        ? html`<h2>Profiles</h2>
            <p class="muted" style="margin:0 0 8px;font-size:12.5px">
              Named subsets of its tools, for one of the things that drive it — declared in its file, and
              enforced by the server on an in-process connection's tool list and calls.
            </p>
            <div class="card"><table class="kv"><tbody>
              ${a.profiles.map(
                (p) => html`<tr><td class="mono">${p.name}</td><td>${p.tools.length} tools
                  <span class="muted">— without <span class="mono">${a.tools
                    .map((t) => t.name)
                    .filter((n) => !p.tools.includes(n))
                    .join(", ") || "nothing"}</span></span></td></tr>`,
              )}
            </tbody></table></div>`
        : ""}

      <h2>Tools</h2>
      <div class="card">
        <div class="toollist">
          ${a.tools.map(
            (x) => html`<div class="t" title="${x.description}">
              <b>${x.name}</b>${x.write ? html`<span class="tag" title="Changes something">changes</span>` : ""}
              <small>${firstSentence(x.description)}</small>
            </div>`,
          )}
        </div>
      </div>

      <h2>Instructions</h2>
      <details class="note">
        <summary><span>Sent to every client on its handshake — ${a.instructions.length} characters.</span></summary>
        <div class="body"><p style="white-space:pre-wrap">${a.instructions}</p></div>
      </details>
    `,
  );
}

export interface VariableView {
  key: string;
  value: string;
  note: string | null;
  updatedAt: number;
}

/**
 * The Variables tab — configuration that is deliberately not a credential.
 *
 * The one page here that renders stored values in full, and that is the point
 * rather than an oversight: a board id you cannot read back is not
 * configuration, and the whole reason this store exists is that putting one in
 * Secrets would scrub it out of every run page. What keeps that honest is at
 * the door, in src/core/variables.ts — a name or a value that looks like a
 * credential is refused before it can ever be rendered here.
 */
export function variablesPage(args: {
  variables: VariableView[];
  writable: boolean;
  failedInWindow: number;
  workflowCount: number;
  unconnected: number;
  error?: string | null;
  /** Pre-fills the form when editing, so the value does not have to be retyped. */
  editing?: VariableView | null;
}) {
  const { variables, writable, editing } = args;

  const undocumented = variables.filter((v) => !v.note).length;
  const newest = variables.reduce((max, v) => Math.max(max, v.updatedAt), 0);

  // The form starts folded away so the table is the first thing on the page,
  // and unfolds itself for the three cases where it is what you came for:
  // an edit, a refusal to re-type after, and a store with nothing in it yet.
  const formOpen = Boolean(editing) || Boolean(args.error) || variables.length === 0;

  return layout(
    {
      title: "Variables",
      tab: "variables",
      // Not refreshed, for the same reason the Credentials tab is not: this
      // page has a form on it, and a background swap would discard whatever
      // was half-typed.
      refresh: null,
      badges: {
        workflows: args.workflowCount,
        failed: args.failedInWindow,
        unconnected: args.unconnected || null,
      },
    },
    html`
      ${args.error ? html`<div class="flash">${args.error}</div>` : ""}

      ${isDemo()
        ? html`<div class="note">
            <b>Public demo.</b> Rebuilt from <code class="mono">demo/seed.ts</code> every boot.
            Workflows read these through <code class="mono">process.env</code>; on a real runner,
            changing one takes effect on the next run, without a deploy.
          </div>`
        : !writable
        ? html`<div class="note">
            <b>Read-only.</b> Set <code class="mono">DASHBOARD_WRITE=1</code> to change
            variables here, or use <code class="mono">bun run variable</code>.
          </div>`
        : ""}

      <div class="stats">
        <div class="stat"><b>${variables.length}</b><span>variables</span></div>
        <div class="stat">
          <b class="${undocumented ? "skipped" : ""}">${undocumented}</b><span>without a note</span>
        </div>
        <div class="stat" title="${newest ? fmt(newest) : "nothing stored yet"}">
          <b>${newest ? relative(newest) : "—"}</b><span>last change</span>
        </div>
      </div>

      <details class="note" ${variables.length === 0 ? raw("open") : ""}>
        <summary>
          <span>
            <b>Not a credential.</b> Everything here is stored in plaintext and is
            <b>never scrubbed</b> from logs or run pages.
          </span>
        </summary>
        <div class="body">
          <p>
            Board ids, chat ids, sheet ids, phone numbers, thresholds — mirrored into the
            environment and read with a plain <code class="mono">process.env.NAME</code>. A
            value set here overrides the same name in <code class="mono">.env</code>, so
            changing one is a save rather than a redeploy.
          </p>
          <p>
            Being readable is the point: a board id you cannot read back is not
            configuration. It is also why names like <code class="mono">*_TOKEN</code> and
            values that look like keys are refused — those belong in
            <a href="/credentials">Credentials</a>.
          </p>
        </div>
      </details>

      <div class="adderbox">
        ${writable
          ? html`<input class="reveal" type="checkbox" id="addvar"
                        ${formOpen ? raw("checked") : ""}>`
          : ""}

        <div class="toolbar">
          <input type="search" id="filter" placeholder="Filter variables…"
                 autocomplete="off" spellcheck="false">
          ${writable
            ? html`<label class="btn primary" for="addvar">Add variable</label>`
            : ""}
        </div>

        ${writable
          ? html`
              <form class="card adder" method="post" action="/variables">
                <div class="form">
                  <div class="field">
                    <label for="vkey">Name <span class="req">— uppercase letters, digits and underscores</span></label>
                    <input class="mono" type="text" id="vkey" name="key" required
                           value="${editing?.key ?? ""}" placeholder="STUDENTQR_BOARD_BADGES"
                           pattern="[A-Z][A-Z0-9_]*" ${editing ? raw("readonly") : ""}>
                  </div>
                  <div class="field">
                    <label for="vvalue">Value</label>
                    <input class="mono" type="text" id="vvalue" name="value" required
                           spellcheck="false" value="${editing?.value ?? ""}"
                           placeholder="1844357900">
                  </div>
                  <div class="field">
                    <label for="vnote">Note <span class="req">— optional</span></label>
                    <input type="text" id="vnote" name="note" value="${editing?.note ?? ""}"
                           placeholder="7. JACKIE - PRINTING (BADGES)">
                    <div class="help">What this is for, so the next person does not have to guess.</div>
                  </div>
                  <div class="bar">
                    <button class="btn primary" type="submit">${editing ? "Save" : "Add"}</button>
                    ${editing
                      ? html`<a class="btn" href="/variables">Cancel</a>`
                      : html`<label class="btn" for="addvar">Cancel</label>`}
                  </div>
                </div>
              </form>
            `
          : ""}
      </div>

      ${variables.length === 0
        ? html`<div class="card"><div class="empty">
            <b>No variables yet</b>
            Everything is coming from the environment.
          </div></div>`
        : html`
            <div class="card">
              <div class="row vr head">
                <div>Name</div>
                <div>Value</div>
                <div class="hide-sm keep-sm vnote">Note</div>
                <div class="hide-sm">Updated</div>
                <div></div>
              </div>
              ${variables.map(
                (v) => html`
                  <div class="row vr"
                       data-search="${`${v.key} ${v.value} ${v.note ?? ""}`.toLowerCase()}">
                    <div class="name">${ICON_VAR}<b class="mono trunc">${v.key}</b></div>
                    <div class="mono trunc" title="${v.value}">${v.value}</div>
                    <div class="muted trunc hide-sm keep-sm vnote" title="${v.note ?? ""}">${v.note ?? ""}</div>
                    <div class="muted trunc hide-sm" title="${fmt(v.updatedAt)}">
                      ${relative(v.updatedAt)}
                    </div>
                    <div class="actions">
                      ${writable
                        ? html`
                            <a class="btn" href="/variables?edit=${encodeURIComponent(v.key)}">Edit</a>
                            <form method="post" action="/variables/${encodeURIComponent(v.key)}/delete"
                                  data-confirm="Delete ${v.key}? The environment value, if there is one, comes back.">
                              <button class="btn danger" type="submit">Delete</button>
                            </form>
                          `
                        : html`<span class="muted mono" style="font-size:11.5px">read-only</span>`}
                    </div>
                  </div>
                `,
              )}
            </div>
          `}

      <div class="card" id="no-matches" hidden><div class="empty">
        <b>Nothing matches that filter</b>
        Clear the box above to see everything again.
      </div></div>
    `,
  );
}

/* ----------------------------------------------------------- data tables */

/**
 * The Tables tab.
 *
 * Two pages, and the split between them is the same one the rest of this file
 * makes: a list you scan, and a page you work on. What is deliberately absent
 * from both is any control that changes a table's *shape* — no add-column, no
 * rename, no create-table. A table is a file under `tables/`, and the tab
 * would be a lie about where its structure comes from if it offered otherwise.
 * See src/core/tables.ts.
 */

export interface TableSummary {
  table: LoadedTable;
  rows: number;
  /** Rows flagged for a second look, when the table has such a column. */
  review: number | null;
  /** When the newest live row was written, or null for an empty table. */
  newest: number | null;
}

const ICON_TABLE = raw(
  `<svg class="ricon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="2" y="2.75" width="12" height="10.5" rx="1.5"/><path d="M2 6.25h12M6.5 6.25v7"/></svg>`,
);

/**
 * The human label for a column.
 *
 * A definition's own `label` wins; otherwise the column name is turned into
 * sentence case. That fallback is the point of this function — half the
 * columns on a table carry a label and half do not, and rendering the rest as
 * raw `needs_review` put two casings in one form, which is the kind of thing
 * that reads as unfinished rather than as deliberate.
 *
 * It follows the rule at the top of this file: text the dashboard *writes* is
 * sentence case, text the system *stores* is verbatim. A column name is
 * stored, so it still appears verbatim — in the field's help line and the
 * header's tooltip, where the name an agent or a query needs is exactly what
 * you want.
 */
function columnLabel(name: string, col: ColumnDef): string {
  if (col.label) return col.label;
  const words = name.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * A stored value as text for a cell.
 *
 * Money is the only one that is not the value itself: cents are what the
 * column holds and a decimal is what a person reads, so the conversion lives
 * here and at the form boundary, and nowhere in between. Everything that
 * calculates — the aggregates, the MCP tools — works in cents throughout.
 */
function cellText(col: ColumnDef, value: unknown): string {
  if (value === null || value === undefined) return "—";
  switch (col.kind) {
    case "money":
      return (Number(value) / 100).toFixed(2);
    case "bool":
      return value ? "yes" : "no";
    case "datetime":
      return fmt(Number(value));
    case "json":
      return JSON.stringify(value);
    default:
      return String(value);
  }
}

export function tablesPage(args: {
  tables: TableSummary[];
  failedInWindow: number;
  workflowCount: number;
  unconnected: number;
}) {
  const { tables } = args;
  const totalRows = tables.reduce((n, t) => n + t.rows, 0);
  const needsReview = tables.reduce((n, t) => n + (t.review ?? 0), 0);

  return layout(
    {
      title: "Tables",
      tab: "tables",
      refresh: null,
      badges: {
        workflows: args.workflowCount,
        failed: args.failedInWindow,
        unconnected: args.unconnected || null,
        tables: tables.length || null,
      },
    },
    html`
      <div class="stats">
        <div class="stat"><b>${tables.length}</b><span>tables</span></div>
        <div class="stat"><b>${totalRows}</b><span>rows</span></div>
        <div class="stat">
          <b class="${needsReview ? "skipped" : ""}">${needsReview}</b><span>need review</span>
        </div>
      </div>

      <details class="note" ${tables.length === 0 ? raw("open") : ""}>
        <summary>
          <span><b>Structure is code, data is data.</b> Rows are edited here; columns are not.</span>
        </summary>
        <div class="body">
          <p>
            A table is a file under <code class="mono">tables/</code> that default-exports
            <code class="mono">defineTable()</code>, discovered at boot the same way workflows
            are. Adding a table, a column, or a category is a commit — which is what makes it
            reviewable and revertable, and what keeps this tab from becoming the schema editor
            we left n8n to avoid. A change there needs a restart, not just a deploy.
          </p>
          <p>
            Everything stored here is <b>rendered as given and never scrubbed</b> — on this tab
            and over MCP. It is for data, not credentials: those belong in
            <a href="/credentials">Credentials</a>.
          </p>
        </div>
      </details>

      ${tables.length === 0
        ? html`<div class="card"><div class="empty">
            <b>No tables yet</b>
            Add a file under <code class="mono">tables/</code> and restart.
          </div></div>`
        : groupByFolder(tables.map((t) => ({ ...t, folder: t.table.folder }))).map(
            ([folder, group]) => html`
              <details class="folder" open>
                <summary>
                  ${folder ? ICON_FOLDER : ICON_HOME}
                  <span class="fname">${folder ? html`tables/<b>${folder}</b>/` : html`tables/<i>(top level)</i>`}</span>
                  <span class="grow"></span>
                  <span class="tag">${group.length}</span>
                </summary>
                <div class="tiles">
                  ${group.map(
                    (t) => html`
                      <a href="/tables/${t.table.name}">
                        <b>${ICON_TABLE} ${t.table.name}</b>
                        <div class="counts">
                          <span><b>${t.rows}</b> row${t.rows === 1 ? "" : "s"}</span>
                          ${t.review
                            ? html`<span class="skipped"><b>${t.review}</b> to review</span>`
                            : ""}
                          ${t.newest ? html`<span>${relative(t.newest)}</span>` : ""}
                        </div>
                        ${t.table.description
                          ? html`<span class="clamp">${t.table.description}</span>`
                          : ""}
                      </a>
                    `,
                  )}
                </div>
              </details>
            `,
          )}
    `,
  );
}

/**
 * Epoch milliseconds as the `YYYY-MM-DDTHH:mm` a datetime-local input takes,
 * in the server's own zone.
 *
 * Local and not UTC because the way back in is `Date.parse` on a wall-clock
 * string, which reads it as local time. Filled from `toISOString()`, as this
 * once was, an edit form on a server in Kuala Lumpur showed a 14:00 row as
 * 06:00, and saving it unchanged moved the row eight hours earlier.
 */
function localInput(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** "Today 2:05 PM" / "Yesterday 9:30 AM" / "12 Nov 2:05 PM", in the server's zone. */
function localWhen(ms: number): string {
  const d = new Date(ms);
  const time = clock12(ms);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(new Date()) - day(d)) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  return `${d.getDate()} ${d.toLocaleString("en-GB", { month: "short" })} ${time}`;
}

/**
 * One column's input control, pre-filled from `current` when editing.
 *
 * `plain` is the share-link page's version: no column name under the field
 * (that is for whoever writes queries, and this reader is not them), enum
 * values read as words, and an empty date or time starting at *now* — the
 * moment being logged is almost always the one the form was opened in.
 */
function fieldFor(
  name: string,
  col: ColumnDef,
  current: unknown,
  opts: { plain?: boolean; viewer?: string } = {},
) {
  const id = `f_${name}`;
  const label = columnLabel(name, col);
  const required = !col.nullable && col.default === undefined;
  const fresh = current === undefined;
  let value = current ?? (col.default !== undefined && fresh ? col.default : null);
  // Only a required time starts at now: an optional one ("woke up", "given
  // on") being empty is the information.
  if (opts.plain && fresh && value == null && required) {
    if (col.kind === "datetime") value = Date.now();
    if (col.kind === "date") value = localInput(Date.now()).slice(0, 10);
  }
  const shown = (v: string) => (opts.plain ? spoken(v, col) : v);

  const control = (() => {
    if (col.from) {
      // A `oneOf` column: today's rows of the source table, plus the value
      // being edited when its row has since gone, so opening an old entry
      // does not quietly change it to the first option.
      const options = choicesFor(col);
      if (value != null && !options.includes(String(value))) options.unshift(String(value));
      let picked = value == null ? null : String(value);
      if (picked == null && fresh && col.linkDefault && opts.viewer) {
        const who = opts.viewer.trim().toLowerCase();
        picked = options.find((o) => o.toLowerCase() === who) ?? null;
      }
      if (options.length === 0) {
        return html`<select id="${id}" name="${name}" ${required ? raw("required") : ""}>
          <option value="">Add one under ${col.from.table.replace(/_/g, " ")} first</option>
        </select>`;
      }
      return html`<select id="${id}" name="${name}" ${required ? raw("required") : ""}>
        ${col.nullable ? html`<option value="">—</option>` : ""}
        ${options.map((v) => html`<option value="${v}" ${picked === v ? raw("selected") : ""}>${v}</option>`)}
      </select>`;
    }
    switch (col.kind) {
      case "enum":
        return html`<select id="${id}" name="${name}" ${required ? raw("required") : ""}>
          ${col.nullable ? html`<option value="">—</option>` : ""}
          ${(col.values ?? []).map(
            (v) => html`<option value="${v}" ${value === v ? raw("selected") : ""}>${shown(v)}</option>`,
          )}
        </select>`;
      case "bool":
        return html`<label class="check">
          <input type="checkbox" id="${id}" name="${name}" value="1" ${value ? raw("checked") : ""}>
          <span>${col.help ?? "Yes"}</span>
        </label>`;
      case "date":
        return html`<input type="date" id="${id}" name="${name}"
                           value="${value == null ? "" : String(value)}"
                           ${required ? raw("required") : ""}>`;
      case "datetime":
        return html`<input type="datetime-local" id="${id}" name="${name}"
                           value="${value == null ? "" : localInput(Number(value))}"
                           ${opts.plain && fresh && required ? raw("data-now") : ""}
                           ${required ? raw("required") : ""}>`;
      case "money":
        // Typed as a decimal and stored as cents. The form is the one boundary
        // that converts, because it is the one boundary with a human on the
        // other side; every API path takes cents and refuses a decimal, which
        // is what stops a 100x error going in silently.
        return html`<input type="number" step="0.01" id="${id}" name="${name}"
                           value="${value == null ? "" : (Number(value) / 100).toFixed(2)}"
                           ${required ? raw("required") : ""}>`;
      case "int":
      case "real":
        return html`<input type="number" ${col.kind === "int" ? raw('step="1"') : raw('step="any"')}
                           ${opts.plain ? raw('inputmode="decimal"') : ""}
                           id="${id}" name="${name}" value="${value == null ? "" : String(value)}"
                           ${required ? raw("required") : ""}>`;
      case "json":
        return html`<textarea id="${id}" name="${name}"
                              placeholder="{}">${value == null ? "" : JSON.stringify(value, null, 2)}</textarea>`;
      default:
        return html`<input type="text" id="${id}" name="${name}"
                           value="${value == null ? "" : String(value)}"
                           ${required ? raw("required") : ""}>`;
    }
  })();

  if (opts.plain) {
    // A checkbox already carries its help as its own text.
    const help = col.kind === "bool" ? null : col.help;
    return html`<div class="field">
      <label for="${id}">${label}
        ${col.nullable && col.kind !== "bool" ? html`<span class="req">— optional</span>` : ""}
      </label>
      ${control}
      ${help ? html`<div class="help">${help}</div>` : ""}
    </div>`;
  }

  return html`<div class="field">
    <label for="${id}">${label}
      ${required ? "" : html`<span class="req">— optional</span>`}
    </label>
    ${control}
    <div class="help">
      <code class="mono">${name}</code>${col.help ? html` — ${col.help}` : ""}
    </div>
  </div>`;
}

export function tablePage(args: {
  table: LoadedTable;
  rows: Row[];
  total: number;
  review: number | null;
  newest: number | null;
  query: string;
  showDeleted: boolean;
  editing?: Row | null;
  error?: string | null;
  failedInWindow: number;
  workflowCount: number;
  unconnected: number;
  tableCount: number;
}) {
  const { table: def, rows, editing } = args;
  const columns = Object.entries(def.columns);
  const formOpen = Boolean(editing) || Boolean(args.error);

  const link = (params: { q?: string; deleted?: string; edit?: string } = {}) => {
    const q = new URLSearchParams();
    const search = params.q ?? args.query;
    const deleted = params.deleted ?? (args.showDeleted ? "1" : "");
    if (search) q.set("q", search);
    if (deleted === "1") q.set("deleted", "1");
    if (params.edit) q.set("edit", params.edit);
    const s = q.toString();
    return `/tables/${def.name}${s ? `?${s}` : ""}`;
  };

  return layout(
    {
      title: def.name,
      tab: "tables",
      refresh: null,
      crumb: html`<span class="crumb"><a href="/tables">Tables</a> ／ <b>${def.name}</b></span>`,
      badges: {
        workflows: args.workflowCount,
        failed: args.failedInWindow,
        unconnected: args.unconnected || null,
        tables: args.tableCount || null,
      },
    },
    html`
      ${args.error ? html`<div class="flash">${args.error}</div>` : ""}

      <div class="stats">
        <div class="stat"><b>${args.total}</b><span>${args.showDeleted ? "rows with deleted" : "rows"}</span></div>
        <div class="stat"><b>${columns.length}</b><span>columns</span></div>
        ${args.review === null
          ? ""
          : html`<div class="stat">
              <b class="${args.review ? "skipped" : ""}">${args.review}</b><span>need review</span>
            </div>`}
        <div class="stat" title="${args.newest ? fmt(args.newest) : "nothing stored yet"}">
          <b>${args.newest ? relative(args.newest) : "—"}</b><span>last change</span>
        </div>
      </div>

      <details class="note">
        <summary>
          <span>
            <b>What this table is for.</b>
            ${def.description
              ? html`${def.description.split(".")[0]}.`
              : html`Defined in <code class="mono">${def.file}</code>.`}
          </span>
        </summary>
        <div class="body">
          ${def.description ? html`<p>${def.description}</p>` : ""}
          <p>
            Defined in <code class="mono">tables/${def.file}</code>. Columns, defaults and the
            allowed values of every list come from that file — changing one is a commit and a
            restart. The rows below are yours to add, correct and delete.
          </p>
        </div>
      </details>

      <div class="adderbox">
        <input class="reveal" type="checkbox" id="addrow" ${formOpen ? raw("checked") : ""}>

        <div class="toolbar">
          <form method="get" action="/tables/${def.name}">
            <input type="search" name="q" value="${args.query}"
                   placeholder="Search ${def.name}…" autocomplete="off" spellcheck="false">
            ${args.showDeleted ? html`<input type="hidden" name="deleted" value="1">` : ""}
            <button class="btn" type="submit">Search</button>
          </form>
          <span class="grow"></span>
          <a class="btn quiet" href="${link({ deleted: args.showDeleted ? "" : "1" })}">
            ${args.showDeleted ? "Hide deleted" : "Show deleted"}
          </a>
          <label class="btn primary" for="addrow">Add row</label>
        </div>

        <form class="card adder" method="post"
              action="/tables/${def.name}${editing ? `/${editing.id}` : ""}">
          <div class="form cols">
            ${columns.map(([name, col]) => fieldFor(name, col, editing ? editing[name] : undefined))}
            <div class="bar">
              <button class="btn primary" type="submit">${editing ? "Save changes" : "Add row"}</button>
              ${editing
                ? html`<a class="btn" href="${link()}">Cancel</a>`
                : html`<label class="btn" for="addrow">Cancel</label>`}
              ${editing
                ? html`<span class="muted mono" style="font-size:11.5px">${editing.id}</span>`
                : ""}
            </div>
          </div>
        </form>
      </div>

      ${rows.length === 0
        ? html`<div class="card"><div class="empty">
            <b>${args.query ? "Nothing matches that search" : "No rows yet"}</b>
            ${args.query
              ? html`<a href="${link({ q: "" })}">Clear the search</a> to see everything.`
              : "Add one above, or let a workflow or an agent write it."}
          </div></div>`
        : html`
            <div class="card dt">
              <table>
                <thead><tr>
                  ${columns.map(
                    ([name, col]) => html`<th title="${col.help ? `${name} — ${col.help}` : name}">
                      ${columnLabel(name, col)}
                    </th>`,
                  )}
                  <th title="Which agent, workflow or person wrote this row">Written by</th>
                  <th>Updated</th>
                  <th></th>
                </tr></thead>
                <tbody>
                  ${rows.map(
                    (row) => html`
                      <tr class="${row.deleted_at ? "gone" : ""}">
                        ${columns.map(
                          ([name, col]) => html`<td
                            class="${col.kind === "money" || col.kind === "int" || col.kind === "real" ? "num" : ""}${
                              col.kind === "text" ? " wrap" : ""
                            }">${cellText(col, row[name])}</td>`,
                        )}
                        <td class="muted mono">${row.written_by ?? "—"}</td>
                        <td class="muted" title="${fmt(row.updated_at)}">${relative(row.updated_at)}</td>
                        <td class="acts">
                          ${row.deleted_at
                            ? html`<form method="post" action="/tables/${def.name}/${row.id}/restore">
                                <button class="btn" type="submit">Restore</button>
                              </form>`
                            : html`
                                <a class="btn" href="${link({ edit: String(row.id) })}">Edit</a>
                                <form method="post" action="/tables/${def.name}/${row.id}/delete"
                                      data-confirm="Delete this row? It stops being listed and can be restored.">
                                  <button class="btn danger" type="submit">Delete</button>
                                </form>
                              `}
                        </td>
                      </tr>
                    `,
                  )}
                </tbody>
              </table>
            </div>
          `}
    `,
  );
}

/* ----------------------------------------------------------------- views */

export interface ViewSummary {
  view: LoadedView;
  /** Live share links for it. Empty when it has none, or cannot have any. */
  links: number;
}

/** The Views tab: every view that loaded, grouped the way tables are. */
export function viewsPage(args: {
  views: ViewSummary[];
  failedInWindow: number;
  workflowCount: number;
  unconnected: number;
  tableCount: number;
}) {
  const { views } = args;
  const shared = views.filter((v) => v.links > 0).length;

  return layout(
    {
      title: "Views",
      tab: "views",
      refresh: null,
      badges: {
        workflows: args.workflowCount,
        failed: args.failedInWindow,
        unconnected: args.unconnected || null,
        tables: args.tableCount || null,
      },
    },
    html`
      <div class="stats">
        <div class="stat"><b>${views.length}</b><span>views</span></div>
        <div class="stat"><b>${shared}</b><span>shared publicly</span></div>
      </div>

      <details class="note" ${views.length === 0 ? raw("open") : ""}>
        <summary>
          <span><b>A view is a file, and it is read-only.</b> Pages are code; sharing one is a link you mint here.</span>
        </summary>
        <div class="body">
          <p>
            A view is a file under <code class="mono">views/</code> that default-exports
            <code class="mono">defineView()</code>, discovered the same way workflows and
            tables are — and, like a workflow, it reloads on a file change without a
            restart, because a view only ever reads.
          </p>
          <p>
            A view is private by default: these pages sit behind the dashboard's
            credentials like every other tab. A view whose file says
            <code class="mono">shareable: true</code> can also be given an unguessable
            link that opens it without them. The link is shown once, only its digest is
            stored, and it can be revoked from the view's own page. Setting the flag back
            to <code class="mono">false</code> in the repository kills every link that was
            ever minted for it, immediately.
          </p>
        </div>
      </details>

      ${views.length === 0
        ? html`<div class="card">
            <div class="empty">
              <b>No views yet</b>
              Add a file under <code class="mono">views/</code> that default-exports
              <code class="mono">defineView()</code>.
            </div>
          </div>`
        : html`<div class="vlist">
            ${views.map(
              ({ view, links }) => html`<a class="vcard" href="/views/${view.name}">
                <b>${view.title}</b>
                ${view.description ? html`<span>${view.description}</span>` : ""}
                <div class="meta">
                  <span class="mono muted">${view.file}</span>
                  ${links
                    ? html`<span class="tag">${links} link${links === 1 ? "" : "s"}</span>`
                    : view.shareable
                      ? html`<span class="tag">shareable</span>`
                      : ""}
                </div>
              </a>`,
            )}
          </div>`}
    `,
  );
}

/**
 * One view, on the dashboard.
 *
 * The panels are rendered by the caller and handed in already built, because
 * the route is the only thing that can run `load()` — and the only thing that
 * should decide what happens when it throws.
 */
export function viewPage(args: {
  view: LoadedView;
  panels: Panel[];
  controls: Record<string, string>;
  links: ViewLinkRecord[];
  /** Minting needs DASHBOARD_WRITE=1 and a dashboard password, like MCP tokens. */
  canShare: boolean;
  /** Set only on the response that just minted one. Shown once, then gone. */
  created?: { label: string; url: string } | null;
  error?: string | null;
  failedInWindow: number;
  workflowCount: number;
  unconnected: number;
  tableCount: number;
}) {
  const { view, links } = args;
  const crumb = html`<span class="crumb"><a href="/views">Views</a> / <b>${view.title}</b></span>`;

  // What the collapsed summary has to answer is "can somebody read this page
  // without signing in", and an expired link cannot — so it is not counted,
  // even though it is still listed inside with its expired pill until it is
  // revoked. Counting rows instead would print "1 live link" over a page that
  // nobody can reach, which is the wrong half of the truth to leave on a
  // drawer somebody has stopped opening.
  const live = links.filter((l) => !l.expires_at || l.expires_at > Date.now()).length;
  const summary = !view.shareable
    ? "not shareable"
    : live === 0
      ? links.length > 0
        ? "no live links — every one has expired"
        : "no links — this view is private"
      : live === 1
        ? "1 live link"
        : `${live} live links`;

  return layout(
    {
      title: view.title,
      tab: "views",
      // No background refresh while there is a form on the page: a swap would
      // discard a link still being copied. A view says how fresh it wants to
      // be and the share box is the one thing that overrules it.
      refresh: args.created ? null : (view.refresh ?? null),
      crumb,
      badges: {
        workflows: args.workflowCount,
        failed: args.failedInWindow,
        unconnected: args.unconnected || null,
        tables: args.tableCount || null,
      },
    },
    html`
      ${args.error ? html`<div class="flash">${args.error}</div>` : ""}
      ${args.created
        ? html`<div class="flash quiet">
            <b>Copy this now — it is not stored and cannot be shown again.</b>
            <div class="vtoken" style="margin-top:9px">${args.created.url}</div>
            Anyone with this URL can read this view without signing in. Revoke it below.
          </div>`
        : ""}

      <div class="vhead">
        <h1>${view.title}</h1>
        ${view.description ? html`<p>${view.description}</p>` : ""}
        ${renderControls(view, args.controls, `/views/${view.name}`)}
      </div>

      ${renderPanels(args.panels)}

      <details class="card vshared" ${args.created || args.error ? raw("open") : ""}>
        <summary>
          <b>Sharing</b>
          <span>${summary}</span>
          ${live > 0 ? html`<span class="n">${live}</span>` : ""}
        </summary>
        <div class="vshare">
          ${view.shareable && view.entry?.length
            ? html`<p class="vnote">
                <b>Links to this view can also write.</b> Whoever holds one can add, edit and
                delete rows in
                ${entryList(view).map(
                  (e, i) => html`${i ? ", " : ""}<a href="/tables/${e.table}"><code class="mono">${e.table}</code></a>`,
                )}
                — stamped with the link's label, and restorable here. The list is
                <code class="mono">entry</code> in <code class="mono">views/${view.file}</code>.
              </p>`
            : ""}
          ${view.shareable
            ? args.canShare
              ? html`<form method="post" action="/views/${view.name}/links" class="bar" style="margin:0">
                  <input
                    class="why"
                    type="text"
                    name="label"
                    placeholder="What is this link for?"
                    maxlength="60"
                    required
                  />
                  <select name="expires">
                    <option value="">Never expires</option>
                    <option value="7">Expires in 7 days</option>
                    <option value="30">Expires in 30 days</option>
                    <option value="90">Expires in 90 days</option>
                  </select>
                  <button class="btn primary" type="submit">Create link</button>
                </form>`
              : html`<p class="vnote">
                  This view can be shared, but minting a link needs
                  <code class="mono">DASHBOARD_WRITE=1</code> together with
                  <code class="mono">DASHBOARD_USER</code> and
                  <code class="mono">DASHBOARD_PASS</code> — this form emits a credential,
                  so it is held to the same bar as an MCP token.
                </p>`
            : html`<p class="vnote">
                This view cannot be shared. Its file does not say
                <code class="mono">shareable: true</code>, and no link can be minted for it
                until it does — that decision lives in the repository, not here.
              </p>`}
        </div>

        ${links.length > 0
          ? html`<div class="vscroll">
              <table class="vtable">
                <thead>
                  <tr>
                    <th>Label</th>
                    <th>Link</th>
                    <th>Created</th>
                    <th>Expires</th>
                    <th class="r">Opens</th>
                    <th>Last opened</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${links.map(
                    (l) => html`<tr>
                      <td>${l.label}</td>
                      <td class="m">${l.prefix}…</td>
                      <td class="m">${fmt(l.created_at)}</td>
                      <td class="m">
                        ${l.expires_at
                          ? l.expires_at < Date.now()
                            ? html`<span class="pill failed">expired</span>`
                            : fmt(l.expires_at)
                          : "—"}
                      </td>
                      <td class="r m">${l.opens}</td>
                      <td class="m">${fmt(l.last_used_at)}</td>
                      <td>
                        <form
                          method="post"
                          action="/views/${view.name}/links/${l.id}/delete"
                          data-confirm="Revoke this link? Anyone holding it stops being able to open the view."
                        >
                          <button class="btn danger" type="submit">Revoke</button>
                        </form>
                      </td>
                    </tr>`,
                  )}
                </tbody>
              </table>
            </div>`
          : ""}
      </details>
    `,
  );
}

/** What a share-link page needs to carry entry forms — see `entry` on `ViewDef`. */
export interface PublicEntry {
  /** The link's label, which is also who the rows it writes are stamped with. */
  label: string;
  tables: { table: LoadedTable; label: string; recent: Row[] }[];
  /** The table whose tab is open. Always one of `tables`. */
  active: string;
  /** A row of the active table being edited, or null for a new one. */
  editing: Row | null;
  error: string | null;
}

/**
 * An enum value as a person reads it on the share-link page: the column's
 * `valueLabels` entry if it has one, else `dutch_baby` → "Dutch Baby".
 */
function spoken(value: string, col?: ColumnDef): string {
  return col?.valueLabels?.[value] ?? value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** A unit written at the end of a column label — "Amount (ml)" → "ml". */
function labelUnit(name: string, col: ColumnDef): string | null {
  return /\(([^)]+)\)\s*$/.exec(columnLabel(name, col))?.[1] ?? null;
}

/** "Today" / "Yesterday" / "12 Nov" for a `YYYY-MM-DD` column. */
function dateWhen(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return localWhen(new Date(y, m - 1, d).getTime()).replace(/ \d{1,2}:\d\d [AP]M$/, "");
}

/**
 * One logged row as a single readable line, for the "latest" list under a
 * share-link form: every filled-in column in the file's order, a ticked box
 * as its own label, and a unit taken from the column's label.
 */
function entryParts(table: LoadedTable, row: Row): string[] {
  const parts: string[] = [];
  for (const [name, col] of Object.entries(table.columns)) {
    const v = row[name];
    if (v === null || v === undefined || v === "") continue;
    const unit = labelUnit(name, col);
    switch (col.kind) {
      case "bool":
        if (v) parts.push(columnLabel(name, col).replace(/\s*\([^)]*\)\s*$/, ""));
        break;
      case "datetime":
        parts.push(localWhen(Number(v)));
        break;
      case "date":
        parts.push(dateWhen(String(v)));
        break;
      case "money":
        parts.push(`${unit ?? ""} ${(Number(v) / 100).toFixed(2)}`.trim());
        break;
      case "int":
      case "real":
        parts.push(unit ? `${v} ${unit}` : String(v));
        break;
      case "enum":
        parts.push(spoken(String(v), col));
        break;
      case "json":
        break;
      default: {
        const text = String(v);
        parts.push(text.length > 60 ? `${text.slice(0, 59)}…` : text);
      }
    }
  }
  return parts;
}

/** Who wrote a row, as the person reading the list would say it. */
const writer = (row: Row) => (row.written_by ?? "").replace(/^link:/, "") || "—";

function renderEntry(entry: PublicEntry, path: string) {
  const current = entry.tables.find((t) => t.table.name === entry.active)!;
  const { table, editing } = { table: current.table, editing: entry.editing };
  const tab = (name: string) => `${path}?t=${encodeURIComponent(name)}`;

  return html`<section class="entry">
    <nav class="etabs">
      ${entry.tables.map(
        (t) => html`<a href="${tab(t.table.name)}" class="${t.table.name === entry.active ? "on" : ""}"
                      ${t.table.name === entry.active ? raw('aria-current="page"') : ""}>${t.label}</a>`,
      )}
    </nav>

    ${entry.error ? html`<div class="flash">${entry.error}</div>` : ""}

    <form class="card eform" method="post" data-once
          action="${path}/rows/${table.name}${editing ? `/${editing.id}` : ""}">
      ${editing
        ? html`<div class="eedit">Editing the entry from ${entryParts(table, editing)[0] ?? "earlier"}</div>`
        : ""}
      <div class="form cols">
        ${Object.entries(table.columns).map(([name, col]) =>
          fieldFor(name, col, editing ? editing[name] : undefined, { plain: true, viewer: entry.label }),
        )}
        <div class="bar">
          <button class="btn primary" type="submit">${editing ? "Save changes" : `Add ${current.label.toLowerCase()}`}</button>
          ${editing ? html`<a class="btn" href="${tab(table.name)}">Cancel</a>` : ""}
        </div>
      </div>
    </form>

    <div class="card erecent">
      <h3>Latest ${current.label.toLowerCase()}</h3>
      ${current.recent.length === 0
        ? html`<p class="eempty">Nothing logged yet.</p>`
        : html`<ul>
            ${current.recent.map((row) => {
              const [first, ...rest] = entryParts(table, row);
              return html`<li class="${editing?.id === row.id ? "on" : ""}">
                <div class="eline">
                  <b>${first ?? "—"}</b>${rest.length ? html` · ${rest.join(" · ")}` : ""}
                  <span class="eby">${writer(row)}</span>
                </div>
                <div class="eacts">
                  <a class="btn" href="${tab(table.name)}&edit=${encodeURIComponent(String(row.id))}">Edit</a>
                  <form method="post" action="${path}/rows/${table.name}/${row.id}/delete"
                        data-confirm="Delete this entry?">
                    <button class="btn danger" type="submit">Delete</button>
                  </form>
                </div>
              </li>`;
            })}
          </ul>`}
    </div>
  </section>`;
}

const ENTRY_CSS = `
.entry{margin:0 0 22px}
.etabs{display:flex;gap:6px;overflow-x:auto;padding-bottom:2px;margin-bottom:12px;scrollbar-width:none}
.etabs::-webkit-scrollbar{display:none}
.etabs a{flex:none;padding:8px 14px;border-radius:999px;border:1px solid var(--border);
background:var(--panel);color:var(--fg);font-size:13.5px;text-decoration:none}
.etabs a.on{background:var(--accent);border-color:var(--accent);color:#fff}
.eform{margin-bottom:12px}
.eform .form{padding:14px}
.eform .bar{margin-top:2px}
.eform .btn.primary{padding:10px 18px;font-size:14px}
.eedit{padding:12px 14px 0;font-size:12.5px;color:var(--muted)}
.entry input,.entry select,.entry textarea{font-size:16px}
.entry .field textarea{font-family:var(--sans)}
.erecent{padding:12px 14px}
.erecent h3{margin:0 0 8px;font-size:13px;font-weight:600}
.erecent ul{list-style:none;margin:0;padding:0}
.erecent li{display:flex;gap:10px;align-items:center;justify-content:space-between;
padding:9px 0;border-top:1px solid var(--border);font-size:13px}
.erecent li:first-child{border-top:0}
.erecent li.on .eline{color:var(--accent)}
.eline{min-width:0;line-height:1.45}
.eby{display:block;color:var(--faint);font-size:11.5px}
.eacts{display:flex;gap:6px;flex:none}
.eacts form{display:contents}
.eempty{margin:0;color:var(--muted);font-size:12.5px}
`;

/*
 * The share-link page's only script, and only when it carries a form: ask
 * before a delete, send a form once (a double tap on "Add" was two feeds),
 * and move a "now" time forward when the page comes back from the background
 * untouched — a phone keeps a tab open for hours, and a feed logged at 03:10
 * from a page opened at 23:40 should not need its time corrected by hand.
 */
const ENTRY_JS = `(function () {
  var touched = false;
  document.addEventListener("submit", function (e) {
    var f = e.target, ask = f.dataset && f.dataset.confirm;
    if (ask && !confirm(ask)) { e.preventDefault(); return; }
    if (f.hasAttribute("data-once")) {
      if (f.dataset.sent) e.preventDefault(); else f.dataset.sent = "1";
    }
  });
  document.addEventListener("input", function (e) {
    if (e.target && e.target.form && e.target.form.hasAttribute("data-once")) touched = true;
  });
  function now() {
    var d = new Date(), p = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
      "T" + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function refresh() {
    if (touched) return;
    document.querySelectorAll("input[data-now]").forEach(function (i) { i.value = now(); });
  }
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") refresh();
  });
  // Back to this page from the browser's cache: the form it shows was never
  // sent from here, so it may be sent again.
  window.addEventListener("pageshow", function (e) {
    if (!e.persisted) return;
    document.querySelectorAll("form[data-once]").forEach(function (f) { delete f.dataset.sent; });
    refresh();
  });
})();`;

/**
 * A view's own app over a share link (`app` on `ViewDef`): the dashboard's
 * colours and type, an empty `#app`, and the view's script, which builds the
 * page from `GET <base>/data` and writes through `<base>/api/rows/…`.
 *
 * `window.VIEW` carries the link's base path and label. It is JSON put inside
 * a script element, so `<` is escaped — a label is typed by whoever minted the
 * link and must not be able to close the element.
 */
export function viewAppPage(args: { view: LoadedView; script: string; base: string; label: string }) {
  const config = JSON.stringify({ base: args.base, label: args.label, title: args.view.title }).replace(
    /</g,
    "\\u003c",
  );
  return html`<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<meta name="robots" content="noindex,nofollow">
<title>${args.view.title}</title>
<style>${raw(THEME_CSS)}</style>
</head><body><div id="app"></div>
<script>window.VIEW = ${raw(config)};</script>
<script type="module">${raw(args.script)}</script></body></html>`;
}

/**
 * A view served over a share link.
 *
 * Its own document, not the dashboard's with the chrome hidden. Nothing here
 * links anywhere — no tabs, no breadcrumb, no workflow names, no hint that
 * there is a dashboard behind it — because the person holding this link was
 * given one page and not an account.
 *
 * When the view names `entry` tables, the page also carries a form for each
 * — tabs across the top, the form, and the five newest rows of that table
 * with Edit and Delete. It sits above the panels, because on a phone logging
 * is what the page is opened for.
 */
export function publicViewPage(args: {
  view: LoadedView;
  panels: Panel[];
  controls: Record<string, string>;
  path: string;
  entry?: PublicEntry | null;
}) {
  const { view, entry } = args;
  return html`<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light">
<meta name="robots" content="noindex,nofollow">
<title>${view.title}</title>
<style>${raw(CSS)}${raw(VIEW_CSS)}${entry ? raw(ENTRY_CSS) : ""}</style>
</head><body><div class="pubwrap">
  <div class="vhead">
    <h1>${view.title}</h1>
    ${view.description ? html`<p>${view.description}</p>` : ""}
    ${renderControls(view, args.controls, args.path)}
  </div>
  ${entry ? renderEntry(entry, args.path) : ""}
  ${renderPanels(args.panels)}
  <div class="pubfoot">
    ${entry
      ? html`Logging as <b>${entry.label}</b> · updated ${localWhen(Date.now()).toLowerCase()}`
      : html`Generated ${fmt(Date.now())} · read-only`}
  </div>
</div>${entry ? html`<script>${raw(ENTRY_JS)}</script>` : ""}</body></html>`;
}
