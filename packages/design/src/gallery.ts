/**
 * The preview page, laid out like a design tool: a sidebar (Library, Components, Comments,
 * Layout) and a pannable, zoomable canvas with one frame per component. Each frame shows every
 * variant and state, with accessibility findings and comments pinned where they belong.
 */

import type { Finding } from "./a11y.js";
import { CANVAS_SCRIPT } from "./canvas-client.js";
import { exportComponentCss } from "./export.js";
import type { LiveBuild, LiveComponent } from "./live/build.js";
import { escapeHtml, instancesOf, renderInstance } from "./render.js";
import { KIND_RULES, type NormalizedSpec } from "./spec.js";
import { EASINGS } from "./theme.js";
import type { Comment, LoadedComponent, Workspace } from "./workspace.js";

/** Switches page frames between window sizes; the sizes are frame-core's DEVICES. */
const MODE_TOGGLE = `<div class="seg" role="group" aria-label="Frames in light or dark mode"><button data-mode="light" aria-pressed="true" title="Show frames in light mode">Light</button><button data-mode="dark" aria-pressed="false" title="Show frames in dark mode">Dark</button></div>`;
const DEVICE_TOGGLE = `<div class="seg" role="group" aria-label="Page size"><button data-device="desktop" aria-pressed="true" title="Desktop, 1280 × 800">Desktop</button><button data-device="tablet" aria-pressed="false" title="Tablet, 768 × 1024">Tablet</button><button data-device="mobile" aria-pressed="false" title="Mobile, 390 × 844">Mobile</button></div>`;

const STATE_LABEL: Record<string, string> = {
  default: "Default",
  hover: "Hover",
  focus: "Focus",
  active: "Pressed",
  disabled: "Disabled",
  error: "Error",
};

const errorsOf = (comp: LoadedComponent) =>
  comp.findings.filter((f) => f.severity === "error").length;

const FRAME_ICON =
  '<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M3 0.5v11M9 0.5v11M0.5 3h11M0.5 9h11"/></svg>';

function slugOf(comp: LoadedComponent): string {
  return comp.spec?.slug ?? comp.file.replace(/\.json$/, "").replace(/[^a-z0-9-]/gi, "-");
}

function frame(comp: LoadedComponent, ws: Workspace, comments: Comment[]): string {
  const slug = slugOf(comp);
  const open = comments.filter((c) => !c.resolved);
  const commentPins = open
    .map(
      (c, i) =>
        `<button class="cpin" data-comment="${escapeHtml(c.id)}" style="left:${c.x}px;top:${c.y}px" title="${escapeHtml(c.text)}" aria-label="Comment ${i + 1}: ${escapeHtml(c.text)}">${i + 1}</button>`,
    )
    .join("");
  if (!comp.spec) {
    return `<div class="frame broken" data-slug="${escapeHtml(slug)}" data-name="${escapeHtml(comp.file)}" data-kind="invalid"><div class="frame-title">${FRAME_ICON}<span>${escapeHtml(comp.file)}</span></div><div class="frame-body"><p class="err">${escapeHtml(comp.error ?? "")}</p>${commentPins}</div></div>`;
  }
  const spec = comp.spec;
  const t = ws.tokens;
  const byInstance = new Map<string, Finding[]>();
  for (const f of comp.findings)
    byInstance.set(f.instance, [...(byInstance.get(f.instance) ?? []), f]);
  const pinIndex = new Map<Finding, number>();
  comp.findings.forEach((f, i) => {
    pinIndex.set(f, i + 1);
  });
  const instances = instancesOf(spec, t);
  const expanded = ws.layout.expanded.includes(slug);
  const pinsFor = (fs: Finding[]) =>
    fs
      .map(
        (f) =>
          `<span class="pin ${f.severity}" title="${escapeHtml(`${f.instance}: ${f.message}`)}">${pinIndex.get(f)}</span>`,
      )
      .join("");
  let table: string;
  if (expanded) {
    // Every state, forced, side by side: for refining a component.
    const rows = spec.variants.intent
      .flatMap((intent) => spec.variants.size.map((size) => ({ intent, size })))
      .map(({ intent, size }) => {
        const cells = spec.states
          .map((state) => {
            const inst = instances.find(
              (i) => i.intent === intent && i.size === size && i.state === state,
            );
            if (!inst) return "<td></td>";
            const fs = byInstance.get(inst.id) ?? [];
            return `<td class="${fs.some((f) => f.severity === "error") ? "bad" : ""}"><div class="cell">${renderInstance(spec, inst, t)}${pinsFor(fs)}</div></td>`;
          })
          .join("");
        const rowLabel = [
          spec.variants.intent.length > 1 ? intent : "",
          spec.variants.size.length > 1 ? size : "",
        ]
          .filter(Boolean)
          .join(" · ");
        return `<tr><th scope="row">${escapeHtml(rowLabel || spec.kind)}</th>${cells}</tr>`;
      })
      .join("");
    const head = spec.states.map((st) => `<th scope="col">${STATE_LABEL[st] ?? st}</th>`).join("");
    table = `<table><thead><tr><th></th>${head}</tr></thead><tbody>${rows}</tbody></table>`;
  } else {
    // Live components, one per variant: hover, focus and click them for real. Pins gather the
    // findings from every state of that variant.
    const sizes = spec.variants.size;
    const rows = spec.variants.intent
      .map((intent) => {
        const cells = sizes
          .map((size) => {
            const inst = instances.find(
              (i) => i.intent === intent && i.size === size && i.state === "default",
            );
            if (!inst) return "<td></td>";
            const fs = comp.findings.filter((f) => f.instance.startsWith(`${intent}/${size}/`));
            return `<td class="live${fs.some((f) => f.severity === "error") ? " bad" : ""}"><div class="cell">${renderInstance(spec, inst, t, { live: true })}${pinsFor(fs)}</div></td>`;
          })
          .join("");
        const label = spec.variants.intent.length > 1 ? intent : spec.kind;
        return `<tr><th scope="row">${escapeHtml(label)}</th>${cells}</tr>`;
      })
      .join("");
    const head =
      sizes.length > 1
        ? `<thead><tr><th></th>${sizes.map((z) => `<th scope="col">${z}</th>`).join("")}</tr></thead>`
        : "";
    table = `<table class="live">${head}<tbody>${rows}</tbody></table>`;
  }
  const list = comp.findings.length
    ? `<ol class="findings">${comp.findings
        .map(
          (f) =>
            `<li class="${f.severity}"><code>${escapeHtml(f.instance)}</code> ${escapeHtml(f.message)}</li>`,
        )
        .join("")}</ol>`
    : '<p class="ok">✓ No accessibility problems</p>';
  const source = spec.source
    ? `<p class="src">From <code>${escapeHtml(spec.source.file)}</code>${sourceProps(spec)}</p>`
    : "";
  return `<div class="frame" data-slug="${escapeHtml(slug)}" data-name="${escapeHtml(spec.name)}" data-kind="${spec.kind}" data-expanded="${expanded}"><div class="frame-title">${FRAME_ICON}<span>${escapeHtml(spec.name)}</span>${expanded ? '<span class="tag">All states</span>' : ""}${errorsOf(comp) ? `<b class="count">${errorsOf(comp)}</b>` : ""}<button class="kebab" data-action="frame-menu" aria-label="Frame options" title="Options">⋯</button></div><div class="frame-body">${source}${table}${list}${commentPins}</div></div>`;
}

/**
 * A frame for one of the project's own components: the real component, rendered from source in a
 * sandboxed frame with the project's CSS. Its findings arrive from the frame once it renders.
 */
function liveFrame(
  c: LiveComponent,
  build: LiveBuild,
  comments: Comment[],
  frames: { origin?: string; error?: string },
  inShell = false,
): string {
  const shell = inShell && Boolean(c.shell);
  const pins = comments
    .filter((x) => !x.resolved)
    .map(
      (x, i) =>
        `<button class="cpin" data-comment="${escapeHtml(x.id)}" style="left:${x.x}px;top:${x.y}px" title="${escapeHtml(x.text)}" aria-label="Comment ${i + 1}: ${escapeHtml(x.text)}">${i + 1}</button>`,
    )
    .join("");
  const error =
    c.error ?? (frames.origin ? undefined : (frames.error ?? "The live preview isn't running."));
  // The frame's own origin (another port) keeps it apart from this page and its write API.
  const body = error
    ? `<pre class="err">${escapeHtml(error)}</pre>`
    : `<iframe class="live-frame" sandbox="allow-scripts allow-same-origin" loading="lazy" title="${escapeHtml(c.name)}" data-src="${escapeHtml(`${frames.origin}/__diatomic/frame/${c.slug}?v=${build.version}${shell ? "&shell=1" : ""}`)}"></iframe><ol class="findings" data-live-findings></ol>`;
  return `<div class="frame app" data-slug="${escapeHtml(c.slug)}" data-name="${escapeHtml(c.name)}" data-kind="${c.route ? "page" : c.stories ? "stories" : "component"}" data-file="${escapeHtml(c.file)}"${c.shell ? ` data-shell="${escapeHtml(c.shell)}"` : ""}><div class="frame-title">${FRAME_ICON}<span>${escapeHtml(c.name)}</span>${shell ? '<span class="tag">In layout</span>' : ""}<b class="count" data-live-count hidden></b><button class="kebab" data-action="frame-menu" aria-label="Frame options" title="Options">⋯</button></div><div class="frame-body">${body}${pins}</div></div>`;
}

/**
 * The Library: the project's own colors when it has a design system, else the theme's. Font
 * and spacing scales aren't shown: the agent takes them from the theme, so they're rarely what
 * a person needs to look at while building with it.
 */
function library(ws: Workspace, project?: LiveBuild): string {
  const theme = ws.tokens.theme;
  const own = project?.colors ?? [];
  const swatch = (label: string, hex: string, title: string) =>
    `<li class="sw" title="${escapeHtml(title)}"><span style="background:${escapeHtml(hex)}"></span><code>${escapeHtml(label)}</code></li>`;
  const colors = own.length
    ? own
        .slice(0, 48)
        .map((c) =>
          swatch(c.name.replace(/^--(color-)?/, ""), c.hex, `${c.name}: ${c.value} (${c.file})`),
        )
        .join("")
    : Object.entries(ws.tokens.color)
        .map(([role, hex]) =>
          swatch(role.replace(/([A-Z])/g, " $1").toLowerCase(), hex, `${role} ${hex}`),
        )
        .join("");
  const source = own.length
    ? `<p class="hint">From ${escapeHtml([...new Set(own.map((c) => c.file))].slice(0, 3).join(", "))}</p>`
    : "";
  return `<dl class="facts"><dt>Brand</dt><dd><span class="dot" style="background:${escapeHtml(theme.seed)}"></span>${escapeHtml(theme.seed)}</dd><dt>Radius</dt><dd>${theme.radius}px</dd></dl>
<h3>${own.length ? "Your colors" : "Colors"}</h3>${source}<ul class="swatches">${colors}</ul>`;
}

function commentsPanel(ws: Workspace): string {
  const names = new Map(ws.components.map((c) => [slugOf(c), c.spec?.name ?? c.file]));
  const open = ws.comments.filter((c) => !c.resolved);
  const resolved = ws.comments.filter((c) => c.resolved);
  const item = (c: Comment) =>
    `<li><button data-comment="${escapeHtml(c.id)}" class="citem${c.resolved ? " resolved" : ""}"><span class="who">${escapeHtml(c.author)} · ${escapeHtml(names.get(c.slug) ?? c.slug)}</span><span class="what">${escapeHtml(c.text)}</span>${c.replies?.length ? `<span class="dim">${c.replies.length} ${c.replies.length === 1 ? "reply" : "replies"}</span>` : ""}</button></li>`;
  const findings = ws.components
    .filter((c) => c.findings.length > 0)
    .map(
      (c) =>
        `<li><button data-select="${escapeHtml(slugOf(c))}" class="citem row" title="${escapeHtml(c.findings[0]?.message ?? "")}"><span class="what">${escapeHtml(c.spec?.name ?? c.file)}</span><span class="count">${c.findings.length}</span></button></li>`,
    )
    .join("");
  const none = !open.length && !resolved.length;
  return `${none ? '<p class="dim empty">No comments yet.</p>' : `<ul class="comments">${open.map(item).join("")}</ul>`}${resolved.length ? `<details class="sub"><summary>${resolved.length} resolved</summary><ul class="comments">${resolved.map(item).join("")}</ul></details>` : ""}${findings ? `<h3>Accessibility</h3><ul class="comments">${findings}</ul>` : ""}`;
}

function panel(id: string, title: string, count: string, body: string): string {
  return `<section class="panel" data-panel="${id}"><h2><button class="panel-toggle" aria-expanded="true">${title}${count ? ` <span class="dim">${count}</span>` : ""}</button></h2><div class="panel-body">${body}</div></section>`;
}

export function renderGallery(
  ws: Workspace,
  options: {
    live?: boolean;
    project?: LiveBuild;
    /** Where the project's frames are served. */
    frameOrigin?: string;
    /** Why the frames can't run, when they can't. */
    frameError?: string;
    projectName?: string;
    branch?: string;
    /** The project's frames, most recently changed first; the first is shown by default. */
    recent?: string[];
    /** Keeps which frames are open apart per project. */
    projectKey?: string;
  } = {},
): string {
  const project = options.project?.components ?? [];
  const t = ws.tokens;
  const c = t.color;
  const total = ws.components.reduce((n, comp) => n + errorsOf(comp), 0);
  const openComments = ws.comments.filter((x) => !x.resolved);
  const layers = ws.components
    .map((comp) => {
      const n = errorsOf(comp);
      return `<li><button data-select="${escapeHtml(slugOf(comp))}">${FRAME_ICON}<span>${escapeHtml(comp.spec?.name ?? comp.file)}</span><span class="dim">${comp.spec?.kind ?? "invalid"}</span>${n ? `<b class="count">${n}</b>` : comp.error ? '<b class="count">!</b>' : ""}</button></li>`;
    })
    .join("");
  const appLayer = (comp: LiveComponent) =>
    `<li><button data-select="${escapeHtml(comp.slug)}" title="${escapeHtml(comp.file)}">${FRAME_ICON}<span>${escapeHtml(comp.name)}</span><span class="dim">${comp.route ? "page" : comp.stories ? "stories" : "app"}</span>${comp.error ? '<b class="count">!</b>' : ""}</button></li>`;
  const pageLayers = project
    .filter((c) => c.route)
    .map(appLayer)
    .join("");
  const appLayers = project
    .filter((c) => !c.route)
    .map(appLayer)
    .join("");
  const count = ws.components.length + project.length;
  const side = [
    panel("library", "Library", "", library(ws, options.project)),
    panel(
      "components",
      "Components",
      String(count),
      count
        ? `${pageLayers ? `<h3>Pages</h3><ul class="layers">${pageLayers}</ul>` : ""}${appLayers ? `<h3>From your project</h3><ul class="layers">${appLayers}</ul>` : ""}${layers ? `${appLayers ? "<h3>Designed in Diatomic</h3>" : ""}<ul class="layers">${layers}</ul>` : ""}`
        : `<p class="hint">No components yet. Ask the agent to make one, or add a JSON spec to <code>${escapeHtml(ws.root)}/components/</code>.</p>`,
    ),
    panel(
      "comments",
      "Comments",
      openComments.length ? String(openComments.length) : "",
      commentsPanel(ws),
    ),
    panel(
      "layout",
      "Layout",
      "",
      `<div class="row"><div class="seg" role="group" aria-label="Arrange frames"><button data-arrange="grid">Grid</button><button data-arrange="row">Row</button><button data-arrange="column">Column</button></div><button class="tool icon" data-action="reset" title="Reset positions" aria-label="Reset positions">↺</button></div><div class="row spread"><span id="open-count" class="dim"></span><button class="link" id="open-toggle" data-action="show-all">Show all</button></div><details class="sub"><summary>Shortcuts</summary><dl class="keys"><dt>Move a frame</dt><dd>Drag its name</dd><dt>Pan</dt><dd>Scroll, or <kbd>Space</kbd> + drag</dd><dt>Zoom</dt><dd>${"⌘"}/Ctrl + scroll</dd><dt>Fit all</dt><dd><kbd>⇧1</kbd></dd><dt>Zoom to selection</dt><dd><kbd>⇧2</kbd></dd><dt>100%</dt><dd><kbd>⇧0</kbd></dd><dt>Comment</dt><dd><kbd>C</kbd></dd></dl></details>`,
    ),
  ].join("");
  const appFrames = options.project
    ? project
        .map((comp) =>
          liveFrame(
            comp,
            options.project as LiveBuild,
            ws.comments.filter((x) => x.slug === comp.slug),
            {
              ...(options.frameOrigin ? { origin: options.frameOrigin } : {}),
              ...(options.frameError ? { error: options.frameError } : {}),
            },
            !ws.layout.alone.includes(comp.slug),
          ),
        )
        .join("")
    : "";
  const frames = ws.components
    .map((comp) =>
      frame(
        comp,
        ws,
        ws.comments.filter((x) => x.slug === slugOf(comp)),
      ),
    )
    .join("");
  // Class-based component CSS gives the live components real hover, focus and pressed states.
  const componentCss = ws.components
    .flatMap((comp) => (comp.spec ? [exportComponentCss(comp.spec, t)] : []))
    .join("\n");
  const status = `${total ? `<button type="button" class="problems" data-next-problem title="Show the next frame with problems"><b class="count">${total}</b> accessibility ${total === 1 ? "problem" : "problems"}</button>` : "✓ No accessibility problems"}${[...ws.fileErrors, ...(options.frameError ? [options.frameError] : [])].map((e) => ` · <span class="err">${escapeHtml(e)}</span>`).join("")}`;
  // Layout and comments as data for the script. resolveTheme keeps fontFamily free of markup, so
  // it goes into the CSS as is. "<" is escaped so the JSON can't close its tag.
  const specs = Object.fromEntries(
    ws.components.flatMap((comp) => (comp.spec ? [[comp.spec.slug, comp.spec]] : [])),
  );
  const data = JSON.stringify({
    project: options.projectKey ?? options.projectName ?? "",
    recent: options.recent ?? [],
    layout: ws.layout,
    comments: ws.comments,
    specs,
    theme: t.theme,
    contrast: {
      text: ws.rules.thresholds.textContrast,
      large: ws.rules.thresholds.largeTextContrast,
    },
    kinds: KIND_RULES,
    easings: EASINGS,
    app: Object.fromEntries(
      project.map((comp) => [
        comp.slug,
        {
          props: comp.props,
          parts: comp.parts,
          ...(comp.stories ? { stories: comp.stories } : {}),
        },
      ]),
    ),
  }).replace(/</g, "\\u003c");

  const title = options.projectName ? `Diatomic · ${escapeHtml(options.projectName)}` : "Diatomic";
  const projectBadge = options.projectName
    ? `<span class="proj-badge"><span class="proj-name">${escapeHtml(options.projectName)}</span>${options.branch ? `<span class="proj-branch">${escapeHtml(options.branch)}</span>` : ""}</span>`
    : "";

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><script>try{if(localStorage.getItem("dt-ui")==="dark")document.documentElement.dataset.ui="dark"}catch{}</script><style>
*{box-sizing:border-box}html,body{height:100%}
body{margin:0;display:grid;grid-template-rows:48px 1fr;grid-template-columns:264px 1fr 296px;font:13px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1e1f22;background:#fff;overflow:hidden}
.bar{grid-column:1/4;display:flex;align-items:center;gap:10px;padding:0 12px 0 16px;border-bottom:1px solid #e6e6e9;background:#fff;z-index:3}
.bar h1{font-size:14px;margin:0 6px 0 0;font-weight:700;letter-spacing:-.01em;display:flex;align-items:center;gap:8px}.logo{display:inline-flex;gap:3px}.logo i{width:7px;height:7px;border-radius:1.5px;background:#2bd67b}.logo i+i{background:#9b6bff}.bar .sep{flex:1}.bar .dim{color:#6b6e76}
.proj-badge{display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border-radius:6px;background:#f4f4f6;border:1px solid #e6e6e9;font-size:12px;max-width:280px}.proj-name{font-weight:600;color:#1e1f22;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.proj-branch{font:11px ui-monospace,monospace;color:#6b6e76;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.proj-branch::before{content:"⎇ ";opacity:.7}
.tool,.btn{font:inherit;border:1px solid transparent;background:none;border-radius:6px;padding:4px 8px;cursor:pointer;color:inherit}
.tool,.btn,.seg button,.layers button,.citem,.problems,.kebab,.menu button{transition:background-color .15s ease,color .15s ease}
@media (prefers-reduced-motion:reduce){.tool,.btn,.seg button,.layers button,.citem,.problems,.kebab,.menu button{transition:none}}
.tool:hover,.btn:hover{background:#f1f1f3}.btn{border-color:#dcdde1}
.tool[aria-pressed=true]{background:#e5f4ff;color:#0b6fd6}
.ui-theme{display:inline-flex;align-items:center;padding:6px}
#zoom-level{min-width:48px;text-align:center}
.side{overflow:auto;border-right:1px solid #e6e6e9;background:#fff}
.panel{border-bottom:1px solid #eeeef0}.panel h2{margin:0;font-size:12px}
.panel-toggle{all:unset;box-sizing:border-box;display:flex;gap:6px;align-items:center;width:100%;padding:12px 16px 10px;font-weight:600;font-size:12px;cursor:pointer}
.panel-toggle::before{content:"▾";color:#8a8d94;width:10px}.panel.closed .panel-toggle::before{content:"▸"}
.panel.closed .panel-body{display:none}.panel-body{padding:0 16px 16px}
.panel h3{font-size:11px;font-weight:600;color:#6b6e76;margin:16px 0 8px}.panel h3:first-child{margin-top:4px}
ul{list-style:none;margin:0;padding:0}.dim{color:#6b6e76}
.facts{display:grid;grid-template-columns:64px 1fr;gap:6px 8px;margin:0}.facts dt{color:#6b6e76}.facts dd{margin:0;display:flex;gap:6px;align-items:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dot{width:12px;height:12px;border-radius:3px;border:1px solid #0002;flex:none}
.swatches{display:grid;grid-template-columns:repeat(4,1fr);gap:10px 8px}.sw{display:grid;gap:4px;font-size:10.5px;color:#6b6e76;line-height:1.2}.sw span{height:32px;border-radius:6px;box-shadow:inset 0 0 0 1px #0000001a}.sw code{font-family:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.spaces{display:grid;gap:4px}.sp{display:flex;gap:8px;align-items:center}.sp span{height:8px;background:#0d99ff55;border-radius:2px}
.types{display:grid;gap:2px}.ty{display:flex;gap:8px;align-items:baseline}.ty span{font-family:${t.theme.fontFamily};line-height:1.1}
.links{display:flex;gap:10px;margin:12px 0 0}.links a{color:#0b6fd6}
.layers button,.citem{all:unset;box-sizing:border-box;display:flex;gap:8px;align-items:center;width:100%;min-height:30px;padding:5px 8px;border-radius:6px;cursor:pointer}.layers{margin:0 -8px}.layers .dim{font-size:11px}
.layers button:hover,.citem:hover{background:#f1f1f3}.layers button[aria-current=true]{background:#e5f4ff;color:#0b6fd6}
.layers span:nth-of-type(1){flex:1}
.citem{display:grid;gap:2px}.citem .who{font-size:11px;color:#6b6e76}.citem.resolved .what{text-decoration:line-through;color:#8a8d94}
.hint{color:#6b6e76;font-size:12px;line-height:1.5;margin:8px 0}.empty{padding:6px 8px}
kbd{font:11px ui-monospace,monospace;border:1px solid #dcdde1;border-bottom-width:2px;border-radius:4px;padding:0 4px}
.seg{display:inline-flex;border:1px solid #dcdde1;border-radius:6px;overflow:hidden;margin:4px 0 8px}.seg button{font:inherit;border:0;background:none;padding:4px 10px;cursor:pointer}.seg button[aria-pressed=true]{background:#e5f4ff;color:#0b6fd6;font-weight:600}
.count{display:inline-block;min-width:18px;padding:0 5px;border-radius:9px;background:${c.danger};color:${c.onDanger};font-size:11px;text-align:center;font-weight:700}
.err{color:${c.danger}}
.canvas{position:relative;overflow:hidden;background-color:#f0f0f2;background-image:radial-gradient(#c9cad0 1px,transparent 1px);touch-action:none;cursor:default}
.canvas.grab{cursor:grab}.canvas.panning{cursor:grabbing}.canvas.commenting .frame-body{cursor:crosshair}
.world{position:absolute;left:0;top:0;transform-origin:0 0}
.frame{position:absolute;font-family:${t.theme.fontFamily}}
.frame-title{position:absolute;bottom:100%;left:0;max-width:calc(100% / var(--inv,1));transform:scale(var(--inv,1));transform-origin:0 100%;display:flex;gap:6px;align-items:center;padding:0 0 8px;font:500 12px/1.2 ui-sans-serif,system-ui,sans-serif;color:#6b6e76;white-space:nowrap;cursor:move;user-select:none}.frame-title>span:first-of-type{overflow:hidden;text-overflow:ellipsis;min-width:4ch}.frame-title svg{flex:none}
.frame.selected .frame-title{color:#0d99ff}
.frame-body{position:relative;min-width:320px;background:${c.surface};border-radius:4px;box-shadow:0 0 0 1px #0000000f,0 2px 8px #00000012;padding:24px}
.frame.selected .frame-body{box-shadow:0 0 0 2px #0d99ff,0 1px 3px #0000001a}
.frame.broken .frame-body{min-width:320px}
.src{font:12px/1.4 ui-sans-serif,system-ui,sans-serif;color:#6b6e76;margin:0 0 12px;max-width:640px}.src code{color:#1e1f22}
table{border-collapse:separate;border-spacing:8px;margin:-8px}
th{font:600 11px ui-sans-serif,system-ui,sans-serif;color:#6b6e76;text-align:left;white-space:nowrap}
td{border:1px dashed #dcdde1;border-radius:6px;padding:14px;vertical-align:middle}
td.bad{border:2px solid ${c.danger}}.cell{position:relative;display:inline-block}
.pin{position:absolute;top:-13px;right:-13px;width:20px;height:20px;border-radius:50%;font:700 11px/20px system-ui;text-align:center;color:#fff;background:${c.danger};box-shadow:0 0 0 2px #fff}
.pin.warning{background:#b54708}
.findings{font:12px/1.5 ui-sans-serif,system-ui,sans-serif;margin:16px 0 0;padding-left:18px;list-style:decimal;max-width:640px}.findings .warning{color:#7a3e00}
.ok{font:12px ui-sans-serif,system-ui,sans-serif;color:#067647;margin:14px 0 0}
.cpin{position:absolute;transform:translate(-4px,-100%) scale(var(--inv,1));transform-origin:0 100%;min-width:24px;height:24px;padding:0 6px;border:0;border-radius:12px 12px 12px 2px;background:#ffc700;color:#1e1f22;font:700 11px/24px system-ui;cursor:pointer;box-shadow:0 1px 3px #0003}
.cpin.active{background:#0d99ff;color:#fff}
.dt-input::placeholder{color:var(--ph)}
.inspector{overflow:auto;border-left:1px solid #e6e6e9;background:#fff;padding:0 0 24px}
.inspector h2{font-size:13px;margin:0;padding:16px 16px 4px;display:flex;gap:6px;align-items:baseline}.inspector h2 .dim{font-weight:400;font-size:12px}
.inspector h3{font-size:11px;font-weight:600;color:#6b6e76;margin:12px 0 0;padding:14px 16px 8px;border-top:1px solid #eeeef0}
.field{display:grid;grid-template-columns:84px 1fr;gap:8px;align-items:center;padding:4px 16px}
.field>span{color:#6b6e76;font-size:12px}
.field input[type=text],.field input[type=number],.field select{font:inherit;width:100%;border:1px solid #e1e2e6;border-radius:5px;padding:4px 6px;background:#fff;min-width:0}
.field input:focus,.field select:focus{outline:2px solid #0d99ff;outline-offset:-1px;border-color:transparent}
.slider{display:grid;grid-template-columns:1fr 56px;gap:6px;align-items:center}.slider input[type=range]{width:100%;accent-color:#0d99ff}
.chips{display:flex;flex-wrap:wrap;gap:4px}.chips label{display:inline-flex}.chips input{position:absolute;opacity:0;pointer-events:none}
.chips span{padding:3px 8px;border:1px solid #e1e2e6;border-radius:12px;font-size:12px;cursor:pointer}.chips input:checked+span{background:#1e1f22;color:#fff;border-color:#1e1f22}.chips input:focus-visible+span{outline:2px solid #0d99ff}
.color{display:grid;grid-template-columns:28px 1fr;gap:6px}.color input[type=color]{width:28px;height:28px;padding:0;border:1px solid #e1e2e6;border-radius:5px;background:none}
.switch{display:flex;gap:8px;align-items:center;padding:6px 14px;font-size:12px;cursor:pointer}
.inspector .note{color:#6b6e76;font-size:12px;line-height:1.5;padding:4px 16px;margin:4px 0}.inspector .note code{font-size:11px;word-break:break-all}.inspector .findings{margin:4px 16px 0;padding-left:16px}
.more{border-top:1px solid #eeeef0;margin-top:12px}.more summary{cursor:pointer;padding:12px 16px 8px;font-size:11px;font-weight:600;color:#6b6e76}.inspector .bad{color:${c.danger}}
.pop{position:absolute;z-index:4;width:280px;background:#fff;border-radius:10px;box-shadow:0 4px 24px #0003,0 0 0 1px #0000000f;padding:10px;font-size:13px}
.pop[hidden]{display:none}.pop textarea{width:100%;min-height:64px;font:inherit;border:1px solid #dcdde1;border-radius:6px;padding:6px;resize:vertical}
.pop .row{display:flex;gap:6px;justify-content:flex-end;margin-top:8px}.pop .msg{margin:0 0 8px}.pop .msg b{font-size:11px;color:#6b6e76;display:block}
.primary{background:#0d99ff;color:#fff;border-color:#0d99ff}.primary:hover{background:#0b87e0}
.kebab{all:unset;order:2;cursor:pointer;padding:0 4px;border-radius:4px;color:#8a8d94;line-height:16px;opacity:0}.frame:hover .kebab,.frame.selected .kebab,.kebab:focus-visible{opacity:1}.kebab:hover{background:#0000000f;color:#1e1f22}
.tag{font-size:10px;padding:1px 5px;border-radius:4px;background:#e5f4ff;color:#0b6fd6}
table.live td{border-style:solid;border-color:transparent}table.live td.bad{border:2px solid ${c.danger}}
.menu{position:fixed;z-index:5;min-width:190px;background:#1e1f22;color:#fff;border-radius:8px;padding:4px;box-shadow:0 6px 24px #0005}.menu[hidden]{display:none}
#toast{position:fixed;z-index:6;left:50%;bottom:20px;transform:translateX(-50%);background:#b42318;color:#fff;padding:8px 14px;border-radius:8px;font-size:13px;box-shadow:0 6px 24px #0004}#toast[hidden]{display:none}
.count[hidden]{display:none}
.frame[hidden]{display:none}
.panel-body .row{display:flex;align-items:center;gap:6px;margin:0 0 8px}.panel-body .row.spread{justify-content:space-between;white-space:nowrap}p.empty{margin:0;padding:0 0 4px}.panel-body .row .seg{margin:0}
.tool.icon{width:28px;height:28px;padding:0;display:inline-flex;align-items:center;justify-content:center;font-size:15px}
.link{all:unset;cursor:pointer;color:#0b6fd6;font-size:12px;padding:2px 6px;border-radius:5px;transition:background-color .15s ease}.link:hover{background:#e5f4ff}
details.sub{margin:4px 0 0}details.sub summary{cursor:pointer;color:#6b6e76;font-size:12px;padding:2px 0;list-style-position:inside}
.keys{display:grid;grid-template-columns:1fr auto;gap:4px 8px;margin:8px 0 0;font-size:12px}.keys dt{color:#6b6e76}.keys dd{margin:0;text-align:right}
.citem.row{display:flex;justify-content:space-between;gap:8px}.citem.row .what{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
html[data-ui=dark] .link{color:#7cc6ff}html[data-ui=dark] .link:hover{background:#0d99ff2e}html[data-ui=dark] :is(details.sub summary,.keys dt){color:#a0a3ab}
html[data-ui=dark] .frame-body{color:#1e1f22}body[data-mode=dark] .frame.app .frame-body{color:#e6e6e9}iframe.live-frame{color-scheme:light}body[data-mode=dark] iframe.live-frame{color-scheme:dark}body[data-mode=dark] .frame.app .frame-body{background:#0b0b0d}
html[data-ui=dark] body{color:#e6e6e9;background:#1e1f22;color-scheme:dark}
html[data-ui=dark] :is(.bar,.side,.inspector){background:#26272b;border-color:#38393e}
html[data-ui=dark] :is(.panel,.inspector h3,.more){border-color:#34353a}
html[data-ui=dark] :is(.dim,.bar .dim,.panel h3,.facts dt,.hint,.sw,.field>span,.src,.frame-title,.inspector h3,.citem .who,th,.panel-toggle::before,.proj-branch,.inspector .note,.more summary){color:#a0a3ab}
html[data-ui=dark] .proj-badge{background:#303136;border-color:#3a3b40}html[data-ui=dark] :is(.proj-name,.src code){color:#e6e6e9}
html[data-ui=dark] :is(.tool:hover,.btn:hover,.layers button:hover,.citem:hover,.seg button:hover:not([aria-pressed=true])){background:#35363b}
html[data-ui=dark] :is(.btn,.seg,kbd,.field input[type=text],.field input[type=number],.field select,.pop textarea){border-color:#45464c}
html[data-ui=dark] .seg button{color:inherit}html[data-ui=dark] .seg button[aria-pressed=true]{background:#0d99ff2e;color:#7cc6ff}
html[data-ui=dark] .layers button[aria-current=true]{background:#0d99ff2e;color:#7cc6ff}
html[data-ui=dark] .canvas{background-color:#18191b;background-image:radial-gradient(#34353a 1px,transparent 1px)}
html[data-ui=dark] :is(.field input,.field select,.pop textarea){background:#1e1f22;color:inherit}
html[data-ui=dark] .pop{background:#2a2b2f;color:#e6e6e9}html[data-ui=dark] .pop .msg b{color:#a0a3ab}
html[data-ui=dark] .problems:hover{background:#ffffff14}html[data-ui=dark] .kebab:hover{background:#ffffff14;color:#e6e6e9}
html[data-ui=dark] .links a{color:#7cc6ff}html[data-ui=dark] .agent-pill{color:#c3a8ff}html[data-ui=dark] .sw span{box-shadow:inset 0 0 0 1px #ffffff1f}
html[data-ui=dark] .frame.selected .frame-title{color:#4db5ff}html[data-ui=dark] .tool[aria-pressed=true]{background:#0d99ff2e;color:#7cc6ff}
.seg button:hover:not([aria-pressed=true]){background:#f1f1f3}.bar .seg{margin:0 4px 0 0}
[data-select].closed span:first-of-type{opacity:.6}
.problems{all:unset;cursor:pointer;display:inline-flex;align-items:center;gap:6px;padding:2px 8px 2px 4px;border-radius:12px;color:inherit}
.problems:hover{background:rgba(0,0,0,.06)}
.problems:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.agent-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px 3px 8px;border-radius:999px;background:#9b6bff1f;color:#6d3fe0;font-weight:600;font-size:12px}.agent-pill[hidden]{display:none}
.agent-pill i{width:7px;height:7px;border-radius:50%;background:#9b6bff;animation:dt-pulse 1s ease-in-out infinite}
@keyframes dt-pulse{50%{opacity:.35;transform:scale(.8)}}
.frame.editing .frame-body{outline:2px solid #9b6bff;outline-offset:0;box-shadow:0 0 0 calc(6px * var(--inv,1)) #9b6bff2e;transition:box-shadow .2s}
.frame.editing .frame-title{color:#6d3fe0}.frame.editing .frame-title::after{order:1;content:attr(data-edit-label);margin-left:6px;padding:1px 6px;border-radius:999px;background:#9b6bff;color:#fff;font-size:10px;font-weight:600}
@media (prefers-reduced-motion:reduce){.agent-pill i{animation:none}}.frame.app .frame-body{padding:0;min-width:240px}.live-frame{display:block;border:0;width:320px;height:120px;background:transparent}
.frame[data-kind=page] .live-frame{width:1282px;height:800px}
.frame.app .findings:empty{display:none}.frame.app pre.err{margin:12px;white-space:pre-wrap;max-width:480px;font:12px/1.4 ui-monospace,monospace}
.menu button{all:unset;box-sizing:border-box;display:block;width:100%;padding:6px 10px;border-radius:5px;cursor:pointer;font-size:12px}.menu button:hover{background:#0d99ff}
</style><style>
:root{--dt-font-family:${t.theme.fontFamily};--dt-radius:${t.radius}px}
${componentCss}
</style></head><body data-live="${options.live ? "true" : "false"}">
<header class="bar"><h1><span class="logo" aria-hidden="true"><i></i><i></i></span>Diatomic</h1>${projectBadge}<span id="agent" class="agent-pill" role="status" hidden><i></i><span>Agent editing</span></span><span id="status" class="dim" data-spec-errors="${total}">${status}</span><span class="sep"></span><span id="selection" class="dim"></span>
${pageLayers || appLayers ? MODE_TOGGLE : ""}${pageLayers ? DEVICE_TOGGLE : ""}<button class="tool" data-action="comment" aria-pressed="false" title="Comment (C)">💬 Comment</button>
<button class="btn primary" data-action="export-menu" aria-haspopup="menu">Export ▾</button>
<button class="tool ui-theme" data-action="ui-theme" aria-pressed="false" aria-label="Dark interface" title="Dark interface"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 1.75a6.25 6.25 0 0 1 0 12.5z" fill="currentColor"/></svg></button><button class="tool" data-action="zoom-out" title="Zoom out (-)">−</button><button class="tool" id="zoom-level" data-action="zoom-100" title="Zoom to 100% (⇧0)">100%</button><button class="tool" data-action="zoom-in" title="Zoom in (+)">+</button><button class="tool" data-action="zoom-fit" title="Fit all (⇧1)">Fit</button></header>
<aside class="side" id="side">${side}</aside>
<main class="canvas" id="canvas" aria-label="Canvas"><div class="world" id="world">${appFrames}${frames}</div>
<div class="pop" id="composer" hidden><textarea aria-label="Comment" placeholder="Add a comment"></textarea><div class="row"><button class="btn" data-action="cancel-comment">Cancel</button><button class="btn primary" data-action="post-comment">Comment</button></div></div>
<div class="pop" id="thread" hidden></div>
<div class="menu" id="menu" role="menu" hidden></div></main>
<aside class="inspector" id="inspector" aria-label="Inspector"></aside>
<script type="application/json" id="layout-data">${data}</script>
<script>${CANVAS_SCRIPT}</script>
</body></html>`;
}

/** The variant props as written in the project, for imported components. */
function sourceProps(spec: NormalizedSpec): string {
  const props = spec.source?.props;
  if (!props || Object.keys(props).length === 0) return "";
  return ` · ${Object.entries(props)
    .map(
      ([p, values]) =>
        `<code>${escapeHtml(p)}</code>: ${values.map((v) => escapeHtml(v)).join(", ")}`,
    )
    .join(" · ")}`;
}
