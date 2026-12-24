/**
 * The Brand page inside the Diatomic preview: houses the overall brand design controls
 * (colour, typography, shape, spacing, motion — moved out of the default right sidemenu)
 * alongside live, scannable Brand Guidelines with Do / Don't examples (ALL-153).
 */

import type { BrandExample, BrandRule, BrandRuleSource } from "./brand.js";
import type { LiveBuild } from "./live/build.js";
import { escapeHtml } from "./render.js";
import { EASINGS, type Tokens } from "./theme.js";
import type { Workspace } from "./workspace.js";

const SOURCE_LABEL: Record<BrandRuleSource, string> = {
  document: "From document",
  inferred: "Inferred",
  recommended: "Recommended",
};

const CATEGORY_LABEL: Record<string, string> = {
  color: "Colour",
  typography: "Typography",
  spacing: "Spacing",
  radius: "Shape & Radius",
  motion: "Motion",
  imagery: "Imagery",
  voice: "Voice & Copy",
  logo: "Logo",
  accessibility: "Accessibility",
};

function renderExamplePreview(ex: BrandExample, tokens: Tokens, isDo: boolean): string {
  const p = ex.preview;
  if (!p) {
    return `<div class="bp-spec-copy">${escapeHtml(ex.label)}</div>`;
  }
  const c = tokens.color;
  switch (p.kind) {
    case "button": {
      const bg = p.bg ?? (isDo ? c.primary : c.border);
      const fg = p.fg ?? (isDo ? c.onPrimary : c.onSurfaceMuted);
      const r = p.radius ?? tokens.radius;
      return `<span class="bp-spec-btn" style="background:${escapeHtml(bg)};color:${escapeHtml(fg)};border-radius:${r}px">${escapeHtml(p.text ?? ex.label)}</span>`;
    }
    case "swatch": {
      const bg = p.bg ?? c.surface;
      const fg = p.fg ?? c.onSurface;
      return `<div class="bp-spec-swatch" style="background:${escapeHtml(bg)};color:${escapeHtml(fg)}">${escapeHtml(p.text ?? ex.label)}</div>`;
    }
    case "type": {
      const family = p.value ?? tokens.theme.fontFamily;
      const size = p.size ?? tokens.theme.typeBase;
      return `<div class="bp-spec-type" style="font-family:${escapeHtml(family)};font-size:${size}px">${escapeHtml(p.text ?? ex.label)}</div>`;
    }
    case "radius": {
      const r = p.radius ?? tokens.radius;
      return `<div class="bp-spec-radius" style="border-radius:${r}px">${escapeHtml(p.text ?? `${r}px`)}</div>`;
    }
    case "spacing": {
      const u = Math.max(2, Math.min(24, p.size ?? tokens.theme.spacingBase));
      return `<div class="bp-spec-space" style="gap:${u * 2}px"><span></span><span></span><span></span></div>`;
    }
    case "motion": {
      const ms = p.duration ?? tokens.theme.motionDuration;
      return `<div class="bp-spec-motion" style="transition-duration:${ms}ms">${escapeHtml(p.text ?? `${ms}ms`)}</div>`;
    }
    default:
      return `<div class="bp-spec-copy">${escapeHtml(p.text ?? ex.label)}</div>`;
  }
}

function renderRuleCard(rule: BrandRule, tokens: Tokens): string {
  const catLabel = CATEGORY_LABEL[rule.category] ?? rule.category;
  const srcLabel = SOURCE_LABEL[rule.source] ?? rule.source;
  const tokenPills = rule.tokens
    ? `<div class="bp-tokens">${Object.entries(rule.tokens)
        .map(([k, v]) => `<code>${escapeHtml(k)}: ${escapeHtml(String(v))}</code>`)
        .join("")}</div>`
    : "";
  return `<article class="bp-rule" data-source="${escapeHtml(rule.source)}" data-category="${escapeHtml(rule.category)}">
    <div class="bp-rule-head">
      <div class="bp-rule-meta">
        <span class="bp-cat">${escapeHtml(catLabel)}</span>
        <span class="bp-src bp-src-${escapeHtml(rule.source)}">${escapeHtml(srcLabel)}</span>
      </div>
      <h3>${escapeHtml(rule.title)}</h3>
      <p class="bp-rule-text">${escapeHtml(rule.rule)}</p>
    </div>
    <div class="bp-why">
      <strong>Why:</strong> ${escapeHtml(rule.intent)}${rule.citation ? ` <span class="bp-cite">(${escapeHtml(rule.citation)})</span>` : ""}
    </div>
    ${tokenPills}
    <div class="bp-examples">
      <div class="bp-ex bp-ex-do">
        <div class="bp-ex-head"><span class="bp-ex-badge do">✓ Do</span><span class="bp-ex-label">${escapeHtml(rule.do.label)}</span></div>
        <div class="bp-ex-stage">${renderExamplePreview(rule.do, tokens, true)}</div>
        <p class="bp-ex-desc">${escapeHtml(rule.do.description)}</p>
      </div>
      <div class="bp-ex bp-ex-dont">
        <div class="bp-ex-head"><span class="bp-ex-badge dont">✕ Don't</span><span class="bp-ex-label">${escapeHtml(rule.dont.label)}</span></div>
        <div class="bp-ex-stage">${renderExamplePreview(rule.dont, tokens, false)}</div>
        <p class="bp-ex-desc">${escapeHtml(rule.dont.description)}</p>
      </div>
    </div>
  </article>`;
}

/** Render the full Brand & Guidelines page (overall brand design + live ALL-153 guidelines). */
export function renderBrandPage(
  ws: Workspace,
  options: { project?: LiveBuild; projectName?: string } = {},
): string {
  const t = ws.tokens;
  const theme = t.theme;
  const ownColors = options.project?.colors ?? [];
  const swatch = (label: string, hex: string, title: string) =>
    `<li class="bp-sw" title="${escapeHtml(title)}"><span style="background:${escapeHtml(hex)}"></span><code>${escapeHtml(label)}</code><small>${escapeHtml(hex)}</small></li>`;

  const swatchesHtml = ownColors.length
    ? ownColors
        .slice(0, 32)
        .map((c) =>
          swatch(c.name.replace(/^--(color-)?/, ""), c.hex, `${c.name}: ${c.value} (${c.file})`),
        )
        .join("")
    : Object.entries(t.color)
        .map(([role, hex]) =>
          swatch(role.replace(/([A-Z])/g, " $1").toLowerCase(), hex, `${role} ${hex}`),
        )
        .join("");

  const easingOptions = Object.entries(EASINGS)
    .map(
      ([name, val]) =>
        `<option value="${escapeHtml(val)}"${val === theme.motionEasing ? " selected" : ""}>${escapeHtml(name)}</option>`,
    )
    .join("");
  const knownEasing = Object.values(EASINGS).includes(
    theme.motionEasing as (typeof EASINGS)[keyof typeof EASINGS],
  );
  const extraEasing = !knownEasing
    ? `<option value="${escapeHtml(theme.motionEasing)}" selected>${escapeHtml(theme.motionEasing)}</option>`
    : "";

  const heading = ws.brand?.name ?? options.projectName ?? "Brand & Design System";
  const summary =
    ws.brand?.summary ??
    "Manage your brand's colour, typography, shape, spacing, and motion in one place — and generate clear, skimmable brand guidelines with live examples.";

  const guidelinesBody = ws.brand?.rules.length
    ? `<div class="bp-filters" role="group" aria-label="Filter guidelines by source">
        <button type="button" class="bp-filter" data-brand-filter="all" aria-pressed="true">All (${ws.brand.rules.length})</button>
        <button type="button" class="bp-filter" data-brand-filter="document" aria-pressed="false">From document (${ws.brand.rules.filter((r) => r.source === "document").length})</button>
        <button type="button" class="bp-filter" data-brand-filter="inferred" aria-pressed="false">Inferred (${ws.brand.rules.filter((r) => r.source === "inferred").length})</button>
        <button type="button" class="bp-filter" data-brand-filter="recommended" aria-pressed="false">Recommended (${ws.brand.rules.filter((r) => r.source === "recommended").length})</button>
      </div>
      <div class="bp-rules">${ws.brand.rules.map((r) => renderRuleCard(r, t)).join("")}</div>`
    : `<div class="bp-empty">
        <h3>No brand guidelines saved yet</h3>
        <p>Generate guidelines directly from this project's tokens and components, or paste an existing brand document or URL to interpret it into clear rules with live Do / Don't examples.</p>
        <div class="bp-empty-actions">
          <button type="button" class="dark-btn" data-action="brand-infer">Generate from project</button>
          <button type="button" class="btn" data-action="brand-study-toggle">Study existing guidelines</button>
        </div>
      </div>`;

  const typeSteps = [
    {
      label: "Heading 1",
      size: Math.round(theme.typeBase * theme.typeRatio ** 3),
      sample: "Clear brand hierarchy",
    },
    {
      label: "Heading 2",
      size: Math.round(theme.typeBase * theme.typeRatio ** 2),
      sample: "Consistent interface rhythm",
    },
    {
      label: "Heading 3",
      size: Math.round(theme.typeBase * theme.typeRatio),
      sample: "Section heading",
    },
    {
      label: "Body",
      size: theme.typeBase,
      sample: "Plain-language interface copy that stays legible on every surface.",
    },
  ];

  const spaceMultiples = [1, 2, 4, 6];

  return `<div class="bp-wrap">
    <header class="bp-hero">
      <div>
        <p class="bp-eyebrow">Brand &amp; Design System</p>
        <h1>${escapeHtml(heading)}</h1>
        <p class="bp-summary">${escapeHtml(summary)}</p>
      </div>
      <div class="bp-hero-actions">
        <button type="button" class="dark-btn" data-action="brand-infer">Generate from project</button>
        <button type="button" class="btn" data-action="brand-study-toggle">Study guidelines</button>
        ${ws.brand ? '<a class="btn" href="/export/brand.md" target="_blank" rel="noopener">Export brand.md</a>' : ""}
      </div>
    </header>

    <form class="bp-study" id="brand-study-panel" hidden>
      <h3>Study existing brand guidelines</h3>
      <p class="note">Paste Markdown or plain text from a brand doc, or provide a public brand guidelines URL. Diatomic extracts tokens and rules with citations and fills thin areas with labeled recommendations.</p>
      <div class="bp-study-grid">
        <label class="field"><span>URL</span><input type="text" name="url" placeholder="https://example.com/brand-guidelines"></label>
        <label class="field"><span>Brand name</span><input type="text" name="name" placeholder="${escapeHtml(options.projectName ?? "Optional name")}"></label>
      </div>
      <label class="bp-study-ta"><span>Or paste guideline text / Markdown</span><textarea name="text" rows="5" placeholder="# Brand Guidelines&#10;Primary color: #2563eb&#10;Typography: Inter, 16px body&#10;Radius: 8px&#10;Do: Keep button labels action-first&#10;Don't: Avoid vague labels like Submit"></textarea></label>
      <div class="bp-study-actions">
        <button type="button" class="btn" data-action="brand-study-toggle">Cancel</button>
        <button type="submit" class="dark-btn">Interpret &amp; save</button>
      </div>
    </form>

    <section class="bp-section" aria-label="Brand tokens and theme">
      <div class="bp-sec-head">
        <h2>Overall brand design</h2>
        <p class="note">Changes save to <code>diatomic/theme.json</code> and update every Diatomic component immediately.</p>
      </div>
      <div class="bp-cards">
        <div class="bp-card">
          <h3>Colour</h3>
          <label class="field"><span>Brand</span><span class="color"><input type="color" data-brand-k="seed" value="${escapeHtml(theme.seed)}" aria-label="Brand colour"><input type="text" data-brand-k="seed" value="${escapeHtml(theme.seed)}" aria-label="Brand hex"></span></label>
          <p class="bp-sublabel">${ownColors.length ? `Project colours (${ownColors.length})` : "Derived palette"}</p>
          <ul class="bp-swatches">${swatchesHtml}</ul>
        </div>

        <div class="bp-card">
          <h3>Typography</h3>
          <label class="field"><span>Font</span><input type="text" data-brand-k="fontFamily" value="${escapeHtml(theme.fontFamily)}"></label>
          <label class="field"><span>Body text</span><span class="slider"><input type="range" data-brand-k="typeBase" min="12" max="22" step="1" value="${theme.typeBase}"><input type="number" data-brand-k="typeBase" min="12" max="22" step="1" value="${theme.typeBase}" aria-label="Body text size in px"></span></label>
          <label class="field"><span>Type ratio</span><span class="slider"><input type="range" data-brand-k="typeRatio" min="1.05" max="1.6" step="0.005" value="${theme.typeRatio}"><input type="number" data-brand-k="typeRatio" min="1.05" max="1.6" step="0.005" value="${theme.typeRatio}" aria-label="Type scale ratio"></span></label>
          <div class="bp-type-preview" style="font-family:${escapeHtml(theme.fontFamily)}">
            ${typeSteps
              .map(
                (s) =>
                  `<div class="bp-type-row"><span class="bp-type-meta">${s.label} · ${s.size}px</span><span style="font-size:${Math.min(34, s.size)}px;line-height:1.25">${escapeHtml(s.sample)}</span></div>`,
              )
              .join("")}
          </div>
        </div>

        <div class="bp-card">
          <h3>Shape &amp; Spacing</h3>
          <label class="field"><span>Radius</span><span class="slider"><input type="range" data-brand-k="radius" min="0" max="24" step="1" value="${theme.radius}"><input type="number" data-brand-k="radius" min="0" max="24" step="1" value="${theme.radius}" aria-label="Radius in px"></span></label>
          <label class="field"><span>Grid</span><span class="slider"><input type="range" data-brand-k="spacingBase" min="2" max="12" step="1" value="${theme.spacingBase}"><input type="number" data-brand-k="spacingBase" min="2" max="12" step="1" value="${theme.spacingBase}" aria-label="Spacing grid in px"></span></label>
          <div class="bp-shape-demo">
            <span class="bp-radius-box" style="border-radius:${theme.radius}px;background:${escapeHtml(t.color.primary)};color:${escapeHtml(t.color.onPrimary)}">${theme.radius}px</span>
            <div class="bp-space-bars">
              ${spaceMultiples
                .map(
                  (m) =>
                    `<div class="bp-space-bar"><span style="width:${Math.round(theme.spacingBase * m * 2)}px"></span><code>${Number((theme.spacingBase * m).toFixed(1))}px</code></div>`,
                )
                .join("")}
            </div>
          </div>
        </div>

        <div class="bp-card">
          <h3>Motion</h3>
          <label class="field"><span>Duration</span><span class="slider"><input type="range" data-brand-k="motionDuration" min="0" max="600" step="10" value="${theme.motionDuration}"><input type="number" data-brand-k="motionDuration" min="0" max="600" step="10" value="${theme.motionDuration}" aria-label="Motion duration in ms"></span></label>
          <label class="field"><span>Easing</span><select data-brand-k="motionEasing">${easingOptions}${extraEasing}</select></label>
          <p class="note">Interactive controls use ${theme.motionDuration}ms transitions and respect <code>prefers-reduced-motion</code>.</p>
        </div>
      </div>
    </section>

    <section class="bp-section" aria-label="Brand guidelines">
      <div class="bp-sec-head">
        <h2>Brand guidelines</h2>
        <p class="note">Saved to <code>diatomic/brand.md</code> and <code>diatomic/brand.json</code> for both people and agents.</p>
      </div>
      ${guidelinesBody}
    </section>
  </div>`;
}

/** Brand page CSS, kept modular and using the gallery's existing CSS custom properties. */
export const BRAND_PAGE_CSS = `
body[data-view=brand] .side,body[data-view=brand] .canvas,body[data-view=brand] :is(.dock,.rail){display:none}
body[data-view=brand] .brand-page{display:block}
body[data-view=brand] [data-canvas-only]{display:none}
.brand-page{display:none;grid-column:1/-1;overflow:auto;background:var(--canvas);padding:36px 28px 72px;min-height:0}
.bp-wrap{max-width:1060px;margin:0 auto;display:flex;flex-direction:column;gap:36px}
.bp-hero{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:16px;padding-bottom:22px;border-bottom:1px solid var(--line)}
.bp-eyebrow{margin:0 0 6px;font-size:11px;font-weight:600;color:var(--accent-ink);letter-spacing:.05em;text-transform:uppercase}
.bp-hero h1{margin:0;font-size:26px;line-height:1.2;font-weight:600;letter-spacing:-.02em}
.bp-summary{margin:8px 0 0;color:var(--mute);max-width:640px;font-size:14px;line-height:1.55}
.bp-hero-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.bp-hero-actions a.btn{text-decoration:none;display:inline-flex;align-items:center}
.bp-section{display:flex;flex-direction:column;gap:18px}
.bp-sec-head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:8px}
.bp-sec-head h2{margin:0;font-size:16px;font-weight:600;letter-spacing:-.01em}
.bp-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}
@media (max-width:760px){.bp-cards{grid-template-columns:1fr}}
.bp-card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:22px 24px;display:flex;flex-direction:column;gap:14px;box-shadow:0 1px 2px #14141e08}
.bp-card h3{margin:0 0 2px;font-size:14px;font-weight:600;letter-spacing:-.01em}
.bp-card .field{display:grid;grid-template-columns:88px minmax(0,1fr);gap:12px;align-items:center;padding:0}
.bp-card .field>span{font-size:12.5px;font-weight:500;color:var(--mute)}
.bp-card .field input[type=text],.bp-card .field input[type=number],.bp-card .field select,.bp-study .field input[type=text]{height:32px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:var(--field);color:var(--ink);font-size:13px;transition:background-color var(--m-small) var(--ease),box-shadow var(--m-small) var(--ease)}
.bp-card .field input[type=number]{font-family:var(--mono);font-size:12.5px;font-variant-numeric:tabular-nums;text-align:right;padding:0 8px}
.bp-card .field input[type=text]:hover,.bp-card .field input[type=number]:hover,.bp-card .field select:hover,.bp-study .field input[type=text]:hover{background:var(--panel)}
.bp-card .field input[type=text]:focus,.bp-card .field input[type=number]:focus,.bp-card .field select:focus,.bp-study .field input[type=text]:focus,.bp-study-ta textarea:focus{outline:0;background:var(--panel);border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-tint)}
.bp-card .field select{appearance:none;-webkit-appearance:none;padding-right:28px;cursor:pointer;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none' stroke='%238a8994' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 4.5l3 3 3-3'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 9px center}
.bp-card .slider{display:grid;grid-template-columns:minmax(0,1fr) 68px;gap:10px;align-items:center}
.bp-card .slider input[type=range]{-webkit-appearance:none;appearance:none;width:100%;height:4px;border-radius:999px;background:var(--line);cursor:pointer;margin:0}
.bp-card .slider input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:15px;height:15px;border-radius:50%;background:var(--panel);border:2px solid var(--accent);box-shadow:0 1px 3px #14141e24;transition:transform var(--m-small) var(--ease),box-shadow var(--m-small) var(--ease)}
.bp-card .slider input[type=range]::-webkit-slider-thumb:hover{transform:scale(1.12);box-shadow:0 0 0 4px var(--accent-tint)}
.bp-card .slider input[type=range]::-moz-range-thumb{width:15px;height:15px;border-radius:50%;background:var(--panel);border:2px solid var(--accent);box-shadow:0 1px 3px #14141e24;transition:transform var(--m-small) var(--ease),box-shadow var(--m-small) var(--ease)}
.bp-card .slider input[type=range]::-moz-range-track{height:4px;border-radius:999px;background:var(--line)}
.bp-card .slider input[type=range]:focus-visible{outline:0}
.bp-card .slider input[type=range]:focus-visible::-webkit-slider-thumb{box-shadow:0 0 0 4px var(--accent-tint)}
.bp-card .color{display:grid;grid-template-columns:32px minmax(0,1fr);gap:8px;align-items:center}
.bp-card .color input[type=color]{-webkit-appearance:none;appearance:none;width:32px;height:32px;padding:2px;border:1px solid var(--line);border-radius:8px;background:var(--panel);cursor:pointer}
.bp-card .color input[type=color]::-webkit-color-swatch-wrapper{padding:0}
.bp-card .color input[type=color]::-webkit-color-swatch{border:0;border-radius:5px}
.bp-card .color input[type=text]{font-family:var(--mono);font-size:12.5px}
.bp-sublabel{margin:4px 0 0;font-size:12px;font-weight:500;color:var(--mute2)}
.bp-swatches{display:grid;grid-template-columns:repeat(auto-fill,minmax(76px,1fr));gap:10px}
.bp-sw{display:grid;gap:4px;font-size:11px;color:var(--mute);line-height:1.25}
.bp-sw span{height:36px;border-radius:8px;box-shadow:inset 0 0 0 1px #00000018}
.bp-sw code{font-family:inherit;font-weight:500;color:var(--ink2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bp-sw small{font:10.5px var(--mono);color:var(--mute2)}
.bp-type-preview{margin-top:4px;padding:14px 16px;border-radius:10px;background:var(--canvas);border:1px solid var(--line);display:flex;flex-direction:column;gap:12px}
.bp-type-row{display:flex;flex-direction:column;gap:2px}
.bp-type-meta{font:11px var(--mono);color:var(--mute2)}
.bp-shape-demo{display:flex;align-items:center;gap:18px;margin-top:4px;padding:14px 16px;border-radius:10px;background:var(--canvas);border:1px solid var(--line)}
.bp-radius-box{width:68px;height:46px;display:inline-flex;align-items:center;justify-content:center;font:500 12px var(--mono);flex:none}
.bp-space-bars{display:flex;flex-direction:column;gap:7px;flex:1;min-width:0}
.bp-space-bar{display:flex;align-items:center;gap:8px;font:11px var(--mono);color:var(--mute2)}
.bp-space-bar span{height:8px;border-radius:4px;background:var(--accent);max-width:100%}
.bp-study{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:22px 24px;display:flex;flex-direction:column;gap:14px;box-shadow:0 1px 2px #14141e08}
.bp-study[hidden]{display:none}
.bp-study h3{margin:0;font-size:15px;font-weight:600}
.bp-study-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px 16px}
.bp-study-ta{display:flex;flex-direction:column;gap:6px;font-size:12.5px;font-weight:500;color:var(--mute)}
.bp-study-ta textarea{font:13px/1.5 var(--mono);width:100%;border:1px solid var(--line);border-radius:8px;padding:10px 12px;background:var(--field);color:var(--ink);resize:vertical;transition:background-color var(--m-small) var(--ease),box-shadow var(--m-small) var(--ease)}
.bp-study-actions{display:flex;justify-content:flex-end;gap:8px}
.bp-filters{display:flex;flex-wrap:wrap;gap:6px}
.bp-filter{all:unset;box-sizing:border-box;padding:5px 11px;border-radius:999px;background:var(--panel);border:1px solid var(--line);font-size:12px;font-weight:500;color:var(--mute);cursor:pointer}
.bp-filter:hover{color:var(--ink);background:var(--hover)}
.bp-filter[aria-pressed=true]{background:var(--accent-tint);border-color:transparent;color:var(--accent-ink)}
.bp-rules{display:grid;grid-template-columns:1fr;gap:16px}
.bp-rule{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:18px 20px;display:flex;flex-direction:column;gap:12px}
.bp-rule[hidden]{display:none}
.bp-rule-meta{display:flex;align-items:center;gap:8px;margin-bottom:4px}
.bp-cat{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.03em;color:var(--mute2)}
.bp-src{font-size:11px;font-weight:500;padding:2px 8px;border-radius:999px}
.bp-src-document{background:#dcfce7;color:#15803d}
.bp-src-inferred{background:var(--accent-tint);color:var(--accent-ink)}
.bp-src-recommended{background:var(--warn-tint);color:var(--warn-ink)}
html[data-ui=dark] .bp-src-document{background:#15803d33;color:#86efac}
.bp-rule h3{margin:0;font-size:15px;font-weight:600}
.bp-rule-text{margin:4px 0 0;color:var(--ink2);font-size:13px;line-height:1.55}
.bp-why{font-size:12.5px;color:var(--mute);line-height:1.5;padding:10px 12px;border-radius:8px;background:var(--field)}
.bp-why strong{color:var(--ink2)}
.bp-cite{color:var(--mute2);font-family:var(--mono);font-size:11px}
.bp-tokens{display:flex;flex-wrap:wrap;gap:6px}
.bp-tokens code{font:11px var(--mono);padding:2px 7px;border-radius:6px;background:var(--field);color:var(--ink2)}
.bp-examples{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px}
.bp-ex{border:1px solid var(--line);border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:10px;background:var(--canvas)}
.bp-ex-head{display:flex;align-items:center;gap:8px;font-size:12px}
.bp-ex-badge{font-weight:600;padding:2px 7px;border-radius:999px;font-size:11px}
.bp-ex-badge.do{background:#dcfce7;color:#15803d}
.bp-ex-badge.dont{background:var(--warn-tint);color:var(--warn-ink)}
html[data-ui=dark] .bp-ex-badge.do{background:#15803d33;color:#86efac}
.bp-ex-label{font-weight:500;color:var(--ink)}
.bp-ex-stage{min-height:54px;display:flex;align-items:center;justify-content:center;padding:12px;border-radius:8px;background:var(--panel);border:1px dashed var(--line)}
.bp-ex-desc{margin:0;font-size:12px;color:var(--mute);line-height:1.45}
.bp-spec-btn{display:inline-flex;align-items:center;padding:7px 14px;font-weight:500;font-size:13px}
.bp-spec-swatch{padding:8px 14px;border-radius:6px;font-weight:500;font-size:13px;border:1px solid #00000014}
.bp-spec-type{font-weight:600;color:var(--ink)}
.bp-spec-radius{padding:8px 16px;border:1.5px solid var(--accent);background:var(--accent-tint);color:var(--accent-ink);font:500 12px var(--mono)}
.bp-spec-space{display:flex;align-items:center}
.bp-spec-space span{width:22px;height:22px;border-radius:5px;background:var(--accent-tint);border:1px solid var(--accent)}
.bp-spec-motion{padding:6px 14px;border-radius:7px;background:var(--field);font:500 12px var(--mono);color:var(--ink);transition-property:transform,background-color}
.bp-spec-motion:hover{transform:translateY(-2px);background:var(--accent-tint)}
.bp-spec-copy{padding:6px 12px;border-radius:7px;background:var(--field);font-size:13px;font-weight:500;color:var(--ink)}
.bp-empty{background:var(--panel);border:1px dashed var(--line);border-radius:12px;padding:28px 24px;text-align:center;display:flex;flex-direction:column;align-items:center;gap:10px}
.bp-empty h3{margin:0;font-size:15px}
.bp-empty p{margin:0;max-width:480px;color:var(--mute);line-height:1.5}
.bp-empty-actions{display:flex;gap:8px;margin-top:6px}
.brand-link-card{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-radius:10px;background:var(--field);border:1px solid var(--line)}
.brand-link-meta{display:flex;align-items:center;gap:8px;min-width:0}
.brand-link-meta span{font-size:12px;color:var(--ink2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
`;
