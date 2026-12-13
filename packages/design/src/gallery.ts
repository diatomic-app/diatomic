/**
 * The preview page: every component in every variant and state, with accessibility findings
 * pinned to the cells they belong to.
 */

import type { Finding } from "./a11y.js";
import { escapeHtml, instancesOf, renderInstance } from "./render.js";
import type { NormalizedSpec } from "./spec.js";
import type { Workspace } from "./workspace.js";

const STATE_LABEL: Record<string, string> = {
  default: "Default",
  hover: "Hover",
  focus: "Focus",
  active: "Pressed",
  disabled: "Disabled",
  error: "Error",
};

export function renderGallery(ws: Workspace, options: { live?: boolean } = {}): string {
  const t = ws.tokens;
  const c = t.color;
  const total = ws.components.reduce(
    (n, comp) => n + comp.findings.filter((f) => f.severity === "error").length,
    0,
  );
  const swatches = Object.entries(c)
    .map(
      ([role, hex]) =>
        `<div class="sw"><span style="background:${hex}"></span><code>${role}</code><code>${hex}</code></div>`,
    )
    .join("");
  const nav = ws.components
    .map((comp) => {
      const n = comp.findings.filter((f) => f.severity === "error").length;
      const name = comp.spec?.name ?? comp.file;
      const anchor = comp.spec?.slug ?? comp.file;
      return `<a href="#${escapeHtml(anchor)}">${escapeHtml(name)}${n ? ` <b class="count">${n}</b>` : comp.error ? ' <b class="count">!</b>' : ""}</a>`;
    })
    .join("");

  const sections = ws.components
    .map((comp) => {
      if (!comp.spec) {
        return `<section id="${escapeHtml(comp.file)}"><h2>${escapeHtml(comp.file)}</h2><p class="err">${escapeHtml(comp.error ?? "")}</p></section>`;
      }
      const spec = comp.spec;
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
                    `<a class="pin ${f.severity}" href="#f-${spec.slug}-${pinIndex.get(f)}" title="${escapeHtml(f.message)}">${pinIndex.get(f)}</a>`,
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
                `<li id="f-${spec.slug}-${pinIndex.get(f)}" class="${f.severity}"><code>${escapeHtml(f.instance)}</code> ${escapeHtml(f.message)}</li>`,
            )
            .join("")}</ol>`
        : '<p class="ok">✓ No accessibility problems found.</p>';
      return `<section id="${spec.slug}"><h2>${escapeHtml(spec.name)} <small>${spec.kind} · <code>diatomic/components/${escapeHtml(comp.file)}</code>${spec.source ? ` · from <code>${escapeHtml(spec.source.file)}</code>` : ""}</small></h2>${sourceProps(spec)}<div class="scroll"><table><thead><tr><th></th>${head}</tr></thead><tbody>${rows}</tbody></table></div>${list}</section>`;
    })
    .join("");

  const empty =
    ws.components.length === 0
      ? `<p>No components yet. Ask the agent to make one, or add a JSON spec to <code>${escapeHtml(ws.root)}/components/</code>.</p>`
      : "";
  const live = options.live
    ? `<script>(()=>{let s;const go=()=>{s=new EventSource("/events");s.onmessage=async()=>{const y=scrollY;const r=await fetch(location.pathname);const h=await r.text();const d=new DOMParser().parseFromString(h,"text/html");document.body.replaceWith(d.body);scrollTo(0,y)};s.onerror=()=>{s.close();setTimeout(go,1000)}};go()})()</script>`
    : "";

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Diatomic preview</title><style>
*{box-sizing:border-box}body{margin:0;font-family:${t.theme.fontFamily};color:${c.onSurface};background:#f4f5f7}
header{position:sticky;top:0;z-index:2;background:#fff;border-bottom:1px solid #e3e5e8;padding:12px 24px;display:flex;gap:16px;align-items:center;flex-wrap:wrap}
header h1{font-size:16px;margin:0}header nav{display:flex;gap:12px;flex-wrap:wrap;font-size:14px}header a{color:#3538cd}
.count{display:inline-block;min-width:18px;padding:0 5px;border-radius:9px;background:${c.danger};color:${c.onDanger};font-size:11px;text-align:center}
main{padding:24px;display:grid;gap:24px;max-width:1400px}
section{background:#fff;border:1px solid #e3e5e8;border-radius:12px;padding:20px}
h2{font-size:18px;margin:0 0 12px}h2 small{font-weight:400;color:#555b66;font-size:13px}
.scroll{overflow-x:auto}table{border-collapse:separate;border-spacing:8px}
th{font-size:12px;font-weight:600;color:#555b66;text-align:left;white-space:nowrap}
td{background:${c.surface};border:1px dashed #d7dae0;border-radius:8px;padding:16px;vertical-align:middle}
td.bad{border:2px solid ${c.danger}}.cell{position:relative;display:inline-block}
.pin{position:absolute;top:-14px;right:-14px;width:20px;height:20px;border-radius:50%;font:700 11px/20px system-ui;text-align:center;text-decoration:none;color:#fff;background:${c.danger};box-shadow:0 0 0 2px #fff}
.pin.warning{background:#b54708}
.findings{font-size:14px;margin:12px 0 0;padding-left:20px}.findings li{margin:4px 0}.findings .warning{color:#7a3e00}
.ok{color:#067647;font-size:14px;margin:12px 0 0}.err{color:${c.danger}}
.dt-input::placeholder{color:var(--ph)}
.tokens{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:8px}
.sw{display:grid;grid-template-columns:24px 1fr auto;gap:8px;align-items:center;font-size:12px}.sw span{width:24px;height:24px;border-radius:6px;border:1px solid #0002}
details summary{cursor:pointer;font-weight:600}
.src{font-size:13px;color:#555b66;margin:-6px 0 12px}
</style></head><body><header><h1>Diatomic</h1><span>${total ? `<b class="count">${total}</b> accessibility problems` : "✓ No accessibility problems"}</span><nav>${nav}</nav><nav style="margin-left:auto"><a href="/export/tokens.json">tokens.json</a><a href="/export/tokens.css">tokens.css</a><a href="/export/components.css">components.css</a></nav></header>
<main>${ws.themeError ? `<p class="err">${escapeHtml(ws.themeError)}</p>` : ""}<section><details><summary>Theme: seed ${escapeHtml(t.theme.seed)}, ${t.theme.spacingBase}px grid, ${t.theme.typeBase}px type at ${t.theme.typeRatio}</summary><div class="tokens" style="margin-top:12px">${swatches}</div></details></section>${empty}${sections}</main>${live}</body></html>`;
}

/** The variant props as written in the project, for imported components. */
function sourceProps(spec: NormalizedSpec): string {
  const props = spec.source?.props;
  if (!props || Object.keys(props).length === 0) return "";
  const items = Object.entries(props)
    .map(
      ([p, values]) =>
        `<code>${escapeHtml(p)}</code>: ${values.map((v) => escapeHtml(v)).join(", ")}`,
    )
    .join(" · ");
  return `<p class="src">In the project: ${items}</p>`;
}
