/**
 * The preview page, laid out like a design tool: a sidebar (Library, Components, Comments,
 * Layout) and a pannable, zoomable canvas with one frame per component. Each frame shows every
 * variant and state, with accessibility findings and comments pinned where they belong.
 */

import type { Finding } from "./a11y.js";
import { CANVAS_SCRIPT } from "./canvas-client.js";
import { escapeHtml, instancesOf, renderInstance } from "./render.js";
import type { NormalizedSpec } from "./spec.js";
import type { Comment, LoadedComponent, Workspace } from "./workspace.js";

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
          const pins = fs
            .map(
              (f) =>
                `<span class="pin ${f.severity}" title="${escapeHtml(f.message)}">${pinIndex.get(f)}</span>`,
            )
            .join("");
          return `<td class="${fs.some((f) => f.severity === "error") ? "bad" : ""}"><div class="cell">${renderInstance(spec, inst, t)}${pins}</div></td>`;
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
  const head = spec.states.map((s) => `<th scope="col">${STATE_LABEL[s] ?? s}</th>`).join("");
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
  return `<div class="frame" data-slug="${escapeHtml(slug)}" data-name="${escapeHtml(spec.name)}" data-kind="${spec.kind}"><div class="frame-title">${FRAME_ICON}<span>${escapeHtml(spec.name)}</span>${errorsOf(comp) ? `<b class="count">${errorsOf(comp)}</b>` : ""}</div><div class="frame-body">${source}<table><thead><tr><th></th>${head}</tr></thead><tbody>${rows}</tbody></table>${list}${commentPins}</div></div>`;
}

function library(ws: Workspace): string {
  const t = ws.tokens;
  const theme = t.theme;
  const colors = Object.entries(t.color)
    .map(
      ([role, hex]) =>
        `<li class="sw" title="${role} ${hex}"><span style="background:${hex}"></span><code>${role.replace(/([A-Z])/g, " $1").toLowerCase()}</code></li>`,
    )
    .join("");
  const space = t.space
    .filter((v) => v > 0)
    .map(
      (v) =>
        `<li class="sp"><span style="width:${Math.min(v, 160)}px"></span><code class="dim">${v}</code></li>`,
    )
    .join("");
  const type = Object.entries(t.font)
    .sort((a, b) => Number(b[0]) - Number(a[0]))
    .filter(([step]) => Number(step) >= -1 && Number(step) <= 4)
    .map(
      ([step, px]) =>
        `<li class="ty"><span style="font-size:${Math.min(px, 40)}px">Aa</span><code class="dim">${step === "0" ? "base" : step} · ${px}px</code></li>`,
    )
    .join("");
  return `<dl class="facts"><dt>Seed</dt><dd><span class="dot" style="background:${escapeHtml(theme.seed)}"></span>${escapeHtml(theme.seed)}</dd><dt>Grid</dt><dd>${theme.spacingBase}px</dd><dt>Type</dt><dd>${theme.typeBase}px × ${theme.typeRatio}</dd><dt>Radius</dt><dd>${theme.radius}px</dd><dt>Font</dt><dd title="${escapeHtml(theme.fontFamily)}">${escapeHtml(theme.fontFamily.split(",")[0]?.replace(/'/g, "") ?? "")}</dd></dl>
<h3>Color</h3><ul class="swatches">${colors}</ul><h3>Spacing</h3><ul class="spaces">${space}</ul><h3>Type</h3><ul class="types">${type}</ul>
<p class="links"><a href="/export/tokens.json">tokens.json</a> <a href="/export/tokens.css">tokens.css</a> <a href="/export/components.css">components.css</a></p>`;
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
        `<li><button data-select="${escapeHtml(slugOf(c))}" class="citem"><span class="who">Accessibility · ${escapeHtml(c.spec?.name ?? c.file)}</span><span class="what">${c.findings.length} ${c.findings.length === 1 ? "finding" : "findings"}: ${escapeHtml(c.findings[0]?.message ?? "")}</span></button></li>`,
    )
    .join("");
  return `<p class="hint">Press <kbd>C</kbd> or use the comment tool, then click a frame.</p><ul class="comments">${open.map(item).join("") || '<li class="dim empty">No open comments</li>'}</ul>${resolved.length ? `<details><summary>${resolved.length} resolved</summary><ul class="comments">${resolved.map(item).join("")}</ul></details>` : ""}${findings ? `<h3>Accessibility</h3><ul class="comments">${findings}</ul>` : ""}`;
}

function panel(id: string, title: string, count: string, body: string): string {
  return `<section class="panel" data-panel="${id}"><h2><button class="panel-toggle" aria-expanded="true">${title}${count ? ` <span class="dim">${count}</span>` : ""}</button></h2><div class="panel-body">${body}</div></section>`;
}

export function renderGallery(ws: Workspace, options: { live?: boolean } = {}): string {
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
  const side = [
    panel("library", "Library", "", library(ws)),
    panel(
      "components",
      "Components",
      String(ws.components.length),
      ws.components.length
        ? `<ul class="layers">${layers}</ul>`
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
      `<div class="seg" role="group" aria-label="Arrange frames"><button data-arrange="grid">Grid</button><button data-arrange="row">Row</button><button data-arrange="column">Column</button></div><p><button class="btn" data-action="reset">Reset positions</button> <button class="btn" data-action="zoom-fit">Fit all</button></p><p class="hint">Drag a frame by its name to move it; positions save to <code>diatomic/layout.json</code>. Scroll to pan, ${"⌘"}/Ctrl + scroll to zoom, <kbd>Space</kbd> + drag to pan, <kbd>⇧1</kbd> fit all, <kbd>⇧2</kbd> zoom to selection, <kbd>⇧0</kbd> 100%.</p>`,
    ),
  ].join("");
  const frames = ws.components
    .map((comp) =>
      frame(
        comp,
        ws,
        ws.comments.filter((x) => x.slug === slugOf(comp)),
      ),
    )
    .join("");
  const status = `${total ? `<b class="count">${total}</b> accessibility ${total === 1 ? "problem" : "problems"}` : "✓ No accessibility problems"}${ws.themeError ? ` · <span class="err">${escapeHtml(ws.themeError)}</span>` : ""}`;
  // Layout and comments as data for the script. resolveTheme keeps fontFamily free of markup, so
  // it goes into the CSS as is. "<" is escaped so the JSON can't close its tag.
  const data = JSON.stringify({ layout: ws.layout, comments: ws.comments }).replace(
    /</g,
    "\\u003c",
  );

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Diatomic</title><style>
*{box-sizing:border-box}html,body{height:100%}
body{margin:0;display:grid;grid-template-rows:44px 1fr;grid-template-columns:272px 1fr;font:13px/1.4 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1e1f22;background:#fff;overflow:hidden}
.bar{grid-column:1/3;display:flex;align-items:center;gap:12px;padding:0 12px;border-bottom:1px solid #e6e6e9;background:#fff;z-index:3}
.bar h1{font-size:13px;margin:0;font-weight:700}.bar .sep{flex:1}.bar .dim{color:#6b6e76}
.tool,.btn{font:inherit;border:1px solid transparent;background:none;border-radius:6px;padding:4px 8px;cursor:pointer;color:inherit}
.tool:hover,.btn:hover{background:#f1f1f3}.btn{border-color:#dcdde1}
.tool[aria-pressed=true]{background:#0d99ff;color:#fff}
#zoom-level{min-width:48px;text-align:center}
.side{overflow:auto;border-right:1px solid #e6e6e9;background:#fff}
.panel{border-bottom:1px solid #eeeef0}.panel h2{margin:0;font-size:12px}
.panel-toggle{all:unset;box-sizing:border-box;display:flex;gap:6px;width:100%;padding:10px 14px;font-weight:650;cursor:pointer}
.panel-toggle::before{content:"▾";color:#8a8d94;width:10px}.panel.closed .panel-toggle::before{content:"▸"}
.panel.closed .panel-body{display:none}.panel-body{padding:0 14px 12px}
.panel h3{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#6b6e76;margin:12px 0 6px}
ul{list-style:none;margin:0;padding:0}.dim{color:#6b6e76}
.facts{display:grid;grid-template-columns:56px 1fr;gap:4px 8px;margin:0}.facts dt{color:#6b6e76}.facts dd{margin:0;display:flex;gap:6px;align-items:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dot{width:12px;height:12px;border-radius:3px;border:1px solid #0002;flex:none}
.swatches{display:grid;grid-template-columns:repeat(3,1fr);gap:8px 6px}.sw{display:grid;gap:3px;font-size:10px;color:#6b6e76;line-height:1.15}.sw span{height:28px;border-radius:5px;border:1px solid #0002}.sw code{font-family:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.spaces{display:grid;gap:4px}.sp{display:flex;gap:8px;align-items:center}.sp span{height:8px;background:#0d99ff55;border-radius:2px}
.types{display:grid;gap:2px}.ty{display:flex;gap:8px;align-items:baseline}.ty span{font-family:${t.theme.fontFamily};line-height:1.1}
.links{display:flex;gap:10px;margin:12px 0 0}.links a{color:#0b6fd6}
.layers button,.citem{all:unset;box-sizing:border-box;display:flex;gap:8px;align-items:center;width:100%;padding:6px 8px;border-radius:6px;cursor:pointer}
.layers button:hover,.citem:hover{background:#f1f1f3}.layers button[aria-current=true]{background:#e5f4ff;color:#0b6fd6}
.layers span:nth-of-type(1){flex:1}
.citem{display:grid;gap:2px}.citem .who{font-size:11px;color:#6b6e76}.citem.resolved .what{text-decoration:line-through;color:#8a8d94}
.hint{color:#6b6e76;font-size:12px;margin:6px 0}.empty{padding:6px 8px}
kbd{font:11px ui-monospace,monospace;border:1px solid #dcdde1;border-bottom-width:2px;border-radius:4px;padding:0 4px}
.seg{display:inline-flex;border:1px solid #dcdde1;border-radius:6px;overflow:hidden;margin:4px 0 8px}.seg button{font:inherit;border:0;background:none;padding:4px 10px;cursor:pointer}.seg button[aria-pressed=true]{background:#1e1f22;color:#fff}
.count{display:inline-block;min-width:18px;padding:0 5px;border-radius:9px;background:${c.danger};color:${c.onDanger};font-size:11px;text-align:center;font-weight:700}
.err{color:${c.danger}}
.canvas{position:relative;overflow:hidden;background-color:#f0f0f2;background-image:radial-gradient(#c9cad0 1px,transparent 1px);touch-action:none;cursor:default}
.canvas.grab{cursor:grab}.canvas.panning{cursor:grabbing}.canvas.commenting .frame-body{cursor:crosshair}
.world{position:absolute;left:0;top:0;transform-origin:0 0}
.frame{position:absolute;font-family:${t.theme.fontFamily}}
.frame-title{position:absolute;bottom:100%;left:0;transform:scale(var(--inv,1));transform-origin:0 100%;display:flex;gap:6px;align-items:center;padding:0 0 6px;font:12px/1.2 ui-sans-serif,system-ui,sans-serif;color:#6b6e76;white-space:nowrap;cursor:move;user-select:none}
.frame.selected .frame-title{color:#0d99ff}
.frame-body{position:relative;min-width:320px;background:${c.surface};border-radius:2px;box-shadow:0 0 0 1px #0000000f,0 1px 3px #0000001a;padding:20px}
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
.pop{position:absolute;z-index:4;width:280px;background:#fff;border-radius:10px;box-shadow:0 4px 24px #0003,0 0 0 1px #0000000f;padding:10px;font-size:13px}
.pop[hidden]{display:none}.pop textarea{width:100%;min-height:64px;font:inherit;border:1px solid #dcdde1;border-radius:6px;padding:6px;resize:vertical}
.pop .row{display:flex;gap:6px;justify-content:flex-end;margin-top:8px}.pop .msg{margin:0 0 8px}.pop .msg b{font-size:11px;color:#6b6e76;display:block}
.primary{background:#0d99ff;color:#fff;border-color:#0d99ff}.primary:hover{background:#0b87e0}
</style></head><body data-live="${options.live ? "true" : "false"}">
<header class="bar"><h1>Diatomic</h1><span id="status" class="dim">${status}</span><span class="sep"></span><span id="selection" class="dim"></span>
<button class="tool" data-action="comment" aria-pressed="false" title="Comment (C)">💬 Comment</button>
<button class="tool" data-action="zoom-out" title="Zoom out (-)">−</button><button class="tool" id="zoom-level" data-action="zoom-100" title="Zoom to 100% (⇧0)">100%</button><button class="tool" data-action="zoom-in" title="Zoom in (+)">+</button><button class="tool" data-action="zoom-fit" title="Fit all (⇧1)">Fit</button></header>
<aside class="side" id="side">${side}</aside>
<main class="canvas" id="canvas" aria-label="Canvas"><div class="world" id="world">${frames}</div>
<div class="pop" id="composer" hidden><textarea aria-label="Comment" placeholder="Add a comment"></textarea><div class="row"><button class="btn" data-action="cancel-comment">Cancel</button><button class="btn primary" data-action="post-comment">Comment</button></div></div>
<div class="pop" id="thread" hidden></div></main>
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
