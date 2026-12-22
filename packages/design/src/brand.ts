/**
 * Brand guidelines: study an existing guideline document, infer guidelines from a project's own
 * tokens and components, fill thin areas with labeled recommendations, and save them in both
 * human-readable (`diatomic/brand.md`) and machine-readable (`diatomic/brand.json`) forms.
 */

import { execFile } from "node:child_process";
import { lookup } from "node:dns/promises";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { promisify } from "node:util";
import type { Finding } from "./a11y.js";
import { type ProjectScan, scanProject } from "./infer.js";
import { contrastRatio, parseHex } from "./rules/index.js";
import type { NormalizedSpec } from "./spec.js";
import { resolveTheme, type Theme, type Tokens, tokensFor } from "./theme.js";
import { WCAG_AA } from "./thresholds.js";

const execFileAsync = promisify(execFile);

export const BRAND_CATEGORIES = [
  "color",
  "typography",
  "spacing",
  "radius",
  "motion",
  "imagery",
  "voice",
  "logo",
  "accessibility",
] as const;

export type BrandCategory = (typeof BRAND_CATEGORIES)[number];

export const BRAND_SOURCES = ["document", "inferred", "recommended"] as const;
export type BrandRuleSource = (typeof BRAND_SOURCES)[number];

export interface BrandExample {
  label: string;
  description: string;
  /** Optional structured preview hint rendered live on the Brand page. */
  preview?: {
    kind: "button" | "swatch" | "type" | "radius" | "spacing" | "motion" | "copy";
    value?: string;
    bg?: string;
    fg?: string;
    radius?: number;
    size?: number;
    duration?: number;
    text?: string;
  };
}

export interface BrandRule {
  id: string;
  category: BrandCategory;
  title: string;
  rule: string;
  /** The reason behind the rule, so people and agents know when and why to apply it. */
  intent: string;
  source: BrandRuleSource;
  citation?: string;
  tokens?: Record<string, string | number>;
  do: BrandExample;
  dont: BrandExample;
}

export interface BrandSourceRef {
  kind: BrandRuleSource;
  label: string;
  location?: string;
}

export interface BrandGuidelines {
  version: 1;
  name: string;
  summary: string;
  updatedAt: string;
  sources: BrandSourceRef[];
  rules: BrandRule[];
}

export interface BrandStudyInput {
  /** Raw text or Markdown of a guideline document. */
  text?: string;
  /** Local file path (Markdown, text, HTML, JSON, or PDF). */
  file?: string;
  /** Public URL to fetch and interpret. */
  url?: string;
  /** Optional brand or project name override. */
  name?: string;
}

export interface BrandStudyResult {
  guidelines: BrandGuidelines;
  suggestedTheme: Partial<Theme>;
  extractedColors: { hex: string; context: string }[];
  extractedFonts: string[];
  gaps: BrandCategory[];
}

export const BRAND_JSON_FILE = "brand.json";
export const BRAND_MD_FILE = "brand.md";

function slugId(input: string, fallback: string): string {
  const s = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return s || fallback;
}

function asString(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v.trim() : fallback;
}

function normalizeExample(input: unknown, fallbackLabel: string): BrandExample {
  if (typeof input === "string") {
    return { label: fallbackLabel, description: input.trim() };
  }
  const raw = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const label = asString(raw.label, fallbackLabel);
  const description = asString(raw.description);
  const out: BrandExample = { label, description };
  if (raw.preview && typeof raw.preview === "object" && !Array.isArray(raw.preview)) {
    const p = raw.preview as Record<string, unknown>;
    const validKinds = ["button", "swatch", "type", "radius", "spacing", "motion", "copy"];
    if (typeof p.kind === "string" && validKinds.includes(p.kind)) {
      out.preview = {
        kind: p.kind as NonNullable<BrandExample["preview"]>["kind"],
        ...(typeof p.value === "string" ? { value: p.value } : {}),
        ...(typeof p.bg === "string" ? { bg: p.bg } : {}),
        ...(typeof p.fg === "string" ? { fg: p.fg } : {}),
        ...(typeof p.radius === "number" && Number.isFinite(p.radius) ? { radius: p.radius } : {}),
        ...(typeof p.size === "number" && Number.isFinite(p.size) ? { size: p.size } : {}),
        ...(typeof p.duration === "number" && Number.isFinite(p.duration)
          ? { duration: p.duration }
          : {}),
        ...(typeof p.text === "string" ? { text: p.text } : {}),
      };
    }
  }
  return out;
}

/** Validate and normalize a brand guidelines payload from disk or an MCP tool call. */
export function normalizeBrand(input: unknown): BrandGuidelines {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("Brand guidelines must be an object");
  }
  const raw = input as Record<string, unknown>;
  const name = asString(raw.name, "Project Brand");
  const summary = asString(
    raw.summary,
    "Plain-language brand guidelines with live examples and clear sources.",
  );
  const updatedAt = asString(raw.updatedAt, new Date().toISOString());
  const rawSources = Array.isArray(raw.sources) ? raw.sources : [];
  const sources: BrandSourceRef[] = [];
  for (const s of rawSources) {
    if (!s || typeof s !== "object") continue;
    const rec = s as Record<string, unknown>;
    const kind = BRAND_SOURCES.includes(rec.kind as BrandRuleSource)
      ? (rec.kind as BrandRuleSource)
      : "inferred";
    const label = asString(rec.label);
    if (!label) continue;
    const location = asString(rec.location);
    sources.push({ kind, label, ...(location ? { location } : {}) });
  }

  const rawRules = Array.isArray(raw.rules) ? raw.rules : [];
  const seen = new Set<string>();
  const rules: BrandRule[] = [];
  for (let i = 0; i < rawRules.length; i++) {
    const r = rawRules[i];
    if (!r || typeof r !== "object") continue;
    const rec = r as Record<string, unknown>;
    const category = BRAND_CATEGORIES.includes(rec.category as BrandCategory)
      ? (rec.category as BrandCategory)
      : "color";
    const title = asString(rec.title);
    const rule = asString(rec.rule);
    if (!title || !rule) continue;
    let id = slugId(asString(rec.id, `${category}-${title}`), `rule-${i + 1}`);
    while (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    const intent = asString(rec.intent, "Keeps the interface consistent and easy to scan.");
    const source = BRAND_SOURCES.includes(rec.source as BrandRuleSource)
      ? (rec.source as BrandRuleSource)
      : "recommended";
    const citation = asString(rec.citation);
    const tokens: Record<string, string | number> = {};
    if (rec.tokens && typeof rec.tokens === "object" && !Array.isArray(rec.tokens)) {
      for (const [k, v] of Object.entries(rec.tokens as Record<string, unknown>)) {
        if (typeof v === "string" || (typeof v === "number" && Number.isFinite(v))) tokens[k] = v;
      }
    }
    rules.push({
      id,
      category,
      title,
      rule,
      intent,
      source,
      ...(citation ? { citation } : {}),
      ...(Object.keys(tokens).length ? { tokens } : {}),
      do: normalizeExample(rec.do, "Do"),
      dont: normalizeExample(rec.dont, "Don't"),
    });
  }

  return { version: 1, name, summary, updatedAt, sources, rules };
}

/** Load diatomic/brand.json if present. Throws if the file exists but is invalid JSON. */
export async function loadBrand(root: string): Promise<BrandGuidelines | undefined> {
  const path = join(root, BRAND_JSON_FILE);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} isn't valid JSON (${(error as Error).message}). Fix or delete it.`);
  }
  return normalizeBrand(parsed);
}

async function writeAtomic(path: string, body: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await writeFile(tmp, body, "utf8");
  await rename(tmp, path);
}

/** Save brand guidelines to both diatomic/brand.json and diatomic/brand.md. */
export async function saveBrand(
  root: string,
  input: unknown,
): Promise<{ brand: BrandGuidelines; jsonPath: string; mdPath: string }> {
  const brand = normalizeBrand(input);
  await mkdir(root, { recursive: true });
  const jsonPath = join(root, BRAND_JSON_FILE);
  const mdPath = join(root, BRAND_MD_FILE);
  await writeAtomic(jsonPath, `${JSON.stringify(brand, null, 2)}\n`);
  await writeAtomic(mdPath, renderBrandMarkdown(brand));
  return { brand, jsonPath, mdPath };
}

/**
 * Put changed rules into saved guidelines, matched by id: a rule's given fields replace its own,
 * a new id adds a rule, and everything else stays.
 */
export function mergeBrand(brand: BrandGuidelines, input: unknown): unknown {
  const change = (typeof input === "object" && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  const rules: Record<string, unknown>[] = brand.rules.map((r) => ({ ...r }));
  for (const rule of Array.isArray(change.rules) ? change.rules : []) {
    if (typeof rule !== "object" || rule === null) continue;
    const at = rules.findIndex((r) => r.id === rule.id);
    if (at === -1) rules.push(rule);
    else rules[at] = { ...rules[at], ...rule };
  }
  return { ...brand, ...change, rules, updatedAt: new Date().toISOString() };
}

/** What to follow, in a line per rule, without the examples and reasons behind them. */
export function describeBrand(brand: BrandGuidelines, categories?: readonly string[]): string {
  const rules = brand.rules.filter((r) => !categories?.length || categories.includes(r.category));
  const lines = [`${brand.name}: ${brand.summary}`];
  for (const r of rules) {
    const tokens = Object.entries(r.tokens ?? {}).map(([k, v]) => `${k}: ${v}`);
    lines.push(
      `${r.id} (${r.category}, ${r.source}): ${r.rule}${tokens.length ? ` [${tokens.join(", ")}]` : ""}`,
    );
  }
  return lines.join("\n");
}

const CATEGORY_LABEL: Record<BrandCategory, string> = {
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

const SOURCE_BADGE: Record<BrandRuleSource, string> = {
  document: "From document",
  inferred: "Inferred from designs",
  recommended: "Recommended",
};

/** Render a concise, scannable Markdown guideline document for people and agents. */
export function renderBrandMarkdown(brand: BrandGuidelines): string {
  const lines: string[] = [`# ${brand.name} — Brand Guidelines`, "", brand.summary, ""];
  if (brand.sources.length) {
    lines.push("## Sources", "");
    for (const s of brand.sources) {
      lines.push(
        `- **${SOURCE_BADGE[s.kind]}**: ${s.label}${s.location ? ` (\`${s.location}\`)` : ""}`,
      );
    }
    lines.push("");
  }
  const byCategory = new Map<BrandCategory, BrandRule[]>();
  for (const r of brand.rules) {
    byCategory.set(r.category, [...(byCategory.get(r.category) ?? []), r]);
  }
  for (const cat of BRAND_CATEGORIES) {
    const list = byCategory.get(cat);
    if (!list?.length) continue;
    lines.push(`## ${CATEGORY_LABEL[cat]}`, "");
    for (const r of list) {
      lines.push(`### ${r.title} · \`${SOURCE_BADGE[r.source]}\``);
      lines.push("");
      lines.push(r.rule);
      lines.push("");
      lines.push(`- **Why:** ${r.intent}`);
      if (r.citation) lines.push(`- **Source:** ${r.citation}`);
      if (r.tokens && Object.keys(r.tokens).length) {
        const pairs = Object.entries(r.tokens)
          .map(([k, v]) => `\`${k}: ${v}\``)
          .join(", ");
        lines.push(`- **Tokens:** ${pairs}`);
      }
      lines.push(`- **Do:** ${r.do.description || r.do.label}`);
      lines.push(`- **Don't:** ${r.dont.description || r.dont.label}`);
      lines.push("");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

// ---------------------------------------------------------------------------------------------
// Inferring brand guidelines from an existing project's designs and tokens

function describeCornerStyle(radius: number): { style: string; intent: string; badRadius: number } {
  if (radius <= 2) {
    return {
      style: "sharp, editorial",
      intent: "Crisp corners convey precision and structure without visual softness.",
      badRadius: 16,
    };
  }
  if (radius <= 10) {
    return {
      style: "balanced, approachable",
      intent: "Moderate rounding softens controls while keeping layouts structured and scannable.",
      badRadius: 24,
    };
  }
  return {
    style: "soft, friendly",
    intent: "Generous rounding gives components a warm, approachable feel.",
    badRadius: 0,
  };
}

function describeMotionStyle(duration: number): {
  style: string;
  intent: string;
  badDuration: number;
} {
  if (duration <= 150) {
    return {
      style: "snappy and responsive",
      intent: "Short transitions give immediate feedback without slowing frequent tasks.",
      badDuration: 600,
    };
  }
  if (duration <= 260) {
    return {
      style: "smooth and measured",
      intent: "Mid-length transitions help the eye track state changes without feeling sluggish.",
      badDuration: 700,
    };
  }
  return {
    style: "deliberate and calm",
    intent: "Unhurried motion emphasizes polish for high-attention transitions.",
    badDuration: 900,
  };
}

/**
 * Derive plain-language brand guidelines from a project's existing tokens, components, and theme.
 * Fills thin areas with clearly labeled `"recommended"` rules.
 */
export async function inferBrand(
  projectRoot: string,
  options: { theme?: Partial<Theme>; name?: string; scan?: ProjectScan } = {},
): Promise<BrandGuidelines> {
  const scan = options.scan ?? (await scanProject(projectRoot));
  const mergedTheme = resolveTheme({ ...scan.theme, ...(options.theme ?? {}) });
  const tokens = tokensFor(mergedTheme);
  const name = options.name ?? (basename(projectRoot) || "Project");
  const primaryFont =
    mergedTheme.fontFamily
      .split(",")[0]
      ?.trim()
      .replace(/^["']|["']$/g, "") || "system-ui";
  const corner = describeCornerStyle(mergedTheme.radius);
  const motion = describeMotionStyle(mergedTheme.motionDuration);

  const colorTokens = scan.tokens.filter(
    (t) => t.kind === "color" && typeof t.resolved === "string",
  );
  const primaryContrast = contrastRatio(tokens.color.onPrimary, tokens.color.primary);
  const textContrast = contrastRatio(tokens.color.onSurface, tokens.color.surface);

  const rules: BrandRule[] = [
    {
      id: "color-primary-action",
      category: "color",
      title: "Reserve brand colour for primary actions",
      rule: `Use ${mergedTheme.seed} as the primary brand accent for high-priority actions and active states, paired with ${tokens.color.onPrimary} text (${primaryContrast.toFixed(1)}:1 contrast).`,
      intent:
        "When only the main action carries the brand colour, users spot what to click first without competing focal points.",
      source: scan.themeSources.seed ? "inferred" : "recommended",
      citation: scan.themeSources.seed ?? "Diatomic theme seed",
      tokens: {
        seed: mergedTheme.seed,
        onPrimary: tokens.color.onPrimary,
        surface: tokens.color.surface,
      },
      do: {
        label: "Single primary CTA",
        description: `Use ${mergedTheme.seed} for the primary action and neutral surfaces for secondary controls.`,
        preview: {
          kind: "button",
          bg: tokens.color.primary,
          fg: tokens.color.onPrimary,
          radius: mergedTheme.radius,
          text: "Save changes",
        },
      },
      dont: {
        label: "Competing brand fills",
        description:
          "Avoid filling every button, badge, and banner with the brand colour or pairing it with low-contrast text.",
        preview: {
          kind: "button",
          bg: tokens.color.primary,
          fg: tokens.color.border,
          radius: mergedTheme.radius,
          text: "Low contrast",
        },
      },
    },
    {
      id: "typography-scale",
      category: "typography",
      title: `Set body copy in ${primaryFont} at ${mergedTheme.typeBase}px`,
      rule: `Use ${primaryFont} with a ${mergedTheme.typeBase}px base size and a ${mergedTheme.typeRatio}× type scale for headings and labels.`,
      intent:
        "A consistent base size and modular ratio create predictable visual hierarchy without ad-hoc pixel sizes.",
      source:
        scan.themeSources.fontFamily || scan.themeSources.typeBase ? "inferred" : "recommended",
      citation: scan.themeSources.fontFamily ?? scan.themeSources.typeBase ?? "Diatomic type scale",
      tokens: {
        fontFamily: primaryFont,
        typeBase: mergedTheme.typeBase,
        typeRatio: mergedTheme.typeRatio,
      },
      do: {
        label: "Clear scale hierarchy",
        description: `Keep body text at ${mergedTheme.typeBase}px and step headings up by ${mergedTheme.typeRatio}×.`,
        preview: {
          kind: "type",
          value: mergedTheme.fontFamily,
          size: mergedTheme.typeBase,
          text: "Clear hierarchy",
        },
      },
      dont: {
        label: "Arbitrary font sizes",
        description:
          "Don't mix unrelated font families or invent one-off sizes like 13.5px and 19px across sibling screens.",
        preview: {
          kind: "type",
          value: "Georgia, serif",
          size: Math.max(11, mergedTheme.typeBase - 4),
          text: "Mismatched & tiny",
        },
      },
    },
    {
      id: "radius-consistency",
      category: "radius",
      title: `Keep corners ${corner.style} (${mergedTheme.radius}px)`,
      rule: `Use a ${mergedTheme.radius}px base corner radius for interactive controls and scale containers proportionally.`,
      intent: corner.intent,
      source: scan.themeSources.radius ? "inferred" : "recommended",
      citation: scan.themeSources.radius ?? "Diatomic theme radius",
      tokens: { radius: mergedTheme.radius },
      do: {
        label: `${mergedTheme.radius}px controls`,
        description: `Apply ${mergedTheme.radius}px radius consistently across buttons, inputs, and cards.`,
        preview: {
          kind: "radius",
          radius: mergedTheme.radius,
          text: `${mergedTheme.radius}px radius`,
        },
      },
      dont: {
        label: "Mixed corner styles",
        description: `Avoid mixing ${mergedTheme.radius}px inputs with ${corner.badRadius}px buttons in the same view.`,
        preview: {
          kind: "radius",
          radius: corner.badRadius,
          text: `${corner.badRadius}px mismatch`,
        },
      },
    },
    {
      id: "spacing-grid",
      category: "spacing",
      title: `Space layouts on a ${mergedTheme.spacingBase}px grid`,
      rule: `Use multiples of ${mergedTheme.spacingBase}px (${mergedTheme.spacingBase}, ${mergedTheme.spacingBase * 2}, ${mergedTheme.spacingBase * 4}, ${mergedTheme.spacingBase * 6}px) for padding and gaps.`,
      intent:
        "Stepping all gaps on one base unit aligns edges across cards, forms, and toolbars automatically.",
      source: scan.themeSources.spacingBase ? "inferred" : "recommended",
      citation: scan.themeSources.spacingBase ?? "Diatomic spacing scale",
      tokens: { spacingBase: mergedTheme.spacingBase },
      do: {
        label: "Grid multiples",
        description: `Use ${mergedTheme.spacingBase * 2}px between related controls and ${mergedTheme.spacingBase * 4}px between sections.`,
        preview: {
          kind: "spacing",
          size: mergedTheme.spacingBase,
          text: `${mergedTheme.spacingBase}px base grid`,
        },
      },
      dont: {
        label: "Off-grid spacing",
        description: "Avoid arbitrary margins like 11px or 17px that break alignment.",
        preview: {
          kind: "spacing",
          size: mergedTheme.spacingBase + 3,
          text: "Uneven gaps",
        },
      },
    },
    {
      id: "motion-rhythm",
      category: "motion",
      title: `Keep transitions ${motion.style} (${mergedTheme.motionDuration}ms)`,
      rule: `Default interactive transitions to ${mergedTheme.motionDuration}ms with ${mergedTheme.motionEasing}, and disable non-essential motion under prefers-reduced-motion.`,
      intent: motion.intent,
      source: "recommended",
      citation: "WCAG 2.2 · prefers-reduced-motion",
      tokens: {
        motionDuration: mergedTheme.motionDuration,
        motionEasing: mergedTheme.motionEasing,
      },
      do: {
        label: `${mergedTheme.motionDuration}ms feedback`,
        description: `Animate hover and focus smoothly at ${mergedTheme.motionDuration}ms and respect reduced-motion.`,
        preview: {
          kind: "motion",
          duration: mergedTheme.motionDuration,
          text: `${mergedTheme.motionDuration}ms ease`,
        },
      },
      dont: {
        label: "Sluggish transitions",
        description: `Avoid slow ${motion.badDuration}ms+ transitions on everyday buttons and inputs.`,
        preview: {
          kind: "motion",
          duration: motion.badDuration,
          text: `${motion.badDuration}ms lag`,
        },
      },
    },
    {
      id: "accessibility-contrast",
      category: "accessibility",
      title: "Meet WCAG 2.2 AA contrast on every surface",
      rule: `Keep body text at least ${WCAG_AA.textContrast}:1 (currently ${textContrast.toFixed(1)}:1 on surface), large text and UI borders at least ${WCAG_AA.uiContrast}:1, and interactive targets at least ${WCAG_AA.targetSize}×${WCAG_AA.targetSize}px.`,
      intent:
        "Strong contrast and clear focus rings keep controls legible in bright light and usable for everyone.",
      source: "recommended",
      citation: "WCAG 2.2 AA",
      tokens: {
        textContrast: WCAG_AA.textContrast,
        uiContrast: WCAG_AA.uiContrast,
        targetSize: WCAG_AA.targetSize,
      },
      do: {
        label: "Accessible contrast",
        description: `Pair ${tokens.color.onSurface} text on ${tokens.color.surface} with a visible focus ring.`,
        preview: {
          kind: "swatch",
          bg: tokens.color.surface,
          fg: tokens.color.onSurface,
          text: `${textContrast.toFixed(1)}:1 AA`,
        },
      },
      dont: {
        label: "Low-contrast muted text",
        description: "Don't place light grey labels on white surfaces below 4.5:1.",
        preview: {
          kind: "swatch",
          bg: "#ffffff",
          fg: "#b8b8c2",
          text: "1.9:1 Fail",
        },
      },
    },
    {
      id: "voice-direct",
      category: "voice",
      title: "Write direct, action-first interface copy",
      rule: "Use short verb-first labels for buttons and plain sentences for helper and error text.",
      intent: "Clear microcopy reduces hesitation and tells users what happens before they click.",
      source: "recommended",
      citation: "Plain-language UI practice",
      do: {
        label: "Specific action",
        description:
          'Label buttons with the action: "Save changes", "Invite member", "Delete project".',
        preview: { kind: "copy", text: "Save changes" },
      },
      dont: {
        label: "Vague labels",
        description: 'Avoid ambiguous labels like "OK", "Submit", or "Yes" without context.',
        preview: { kind: "copy", text: "OK / Submit" },
      },
    },
  ];

  const sources: BrandSourceRef[] = [
    ...(scan.tokens.length || scan.components.length
      ? [
          {
            kind: "inferred" as const,
            label: `${scan.tokens.length} design tokens & ${scan.components.length} components`,
            location: colorTokens[0]?.file ?? projectRoot,
          },
        ]
      : []),
    {
      kind: "recommended" as const,
      label: "WCAG 2.2 AA & UI design best practices",
    },
  ];

  return {
    version: 1,
    name,
    summary: `${name} uses ${mergedTheme.seed} as its primary accent, ${primaryFont} at ${mergedTheme.typeBase}px, and ${corner.style} ${mergedTheme.radius}px corners on a ${mergedTheme.spacingBase}px grid.`,
    updatedAt: new Date().toISOString(),
    sources,
    rules,
  };
}

// ---------------------------------------------------------------------------------------------
// Studying existing brand guideline documents (Markdown, text, HTML, JSON, PDF, or URL)

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractHtmlBrandHints(html: string): string {
  const hints: string[] = [];
  const title = /<title[^>]*>([^<]+)<\/title>/i.exec(html)?.[1]?.trim();
  if (title) hints.push(`# ${title}`);
  const themeColor =
    /<meta[^>]+name=["']theme-color["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1] ??
    /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']theme-color["']/i.exec(html)?.[1];
  if (themeColor) hints.push(`Primary brand color: ${themeColor}`);
  const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1] ?? "");
  for (const css of styles) {
    for (const m of css.matchAll(
      /--[a-z0-9-]*(?:primary|brand|accent|blue|red|color)[a-z0-9-]*\s*:\s*([^;}{]+);/gi,
    )) {
      if (/#[0-9a-f]{3,6}\b/i.test(m[1] ?? "")) hints.push(m[0].trim());
    }
    for (const m of css.matchAll(/font-family\s*:\s*([^;}{]+);/gi)) {
      const fam = (m[1] ?? "").trim();
      if (fam && !/^inherit$/i.test(fam)) hints.push(`font-family: ${fam}`);
    }
  }
  return hints.slice(0, 40).join("\n");
}

function unescapePdfString(s: string): string {
  return s
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, " ")
    .replace(/\\t/g, " ")
    .replace(/\\([()\\])/g, "$1");
}

function extractPdfOperators(streamText: string): string[] {
  const out: string[] = [];
  for (const m of streamText.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g)) {
    const t = unescapePdfString(m[1] ?? "").trim();
    if (t) out.push(t);
  }
  for (const m of streamText.matchAll(/\[((?:[^[\]]|\([^)]*\))*)\]\s*TJ/g)) {
    const parts: string[] = [];
    for (const p of (m[1] ?? "").matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)) {
      parts.push(unescapePdfString(p[1] ?? ""));
    }
    const joined = parts.join("").trim();
    if (joined) out.push(joined);
  }
  return out;
}

/** Extract readable text from a PDF using `pdftotext` when installed, or pure-Node FlateDecode stream parsing. */
async function extractPdfText(filePath: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("pdftotext", [filePath, "-"], {
      maxBuffer: 4 * 1024 * 1024,
    });
    if (stdout.trim()) return stdout;
  } catch {
    // Fall back to pure-Node PDF stream extraction.
  }
  const { inflateSync } = await import("node:zlib");
  const buf = await readFile(filePath);
  const latin = buf.toString("latin1");
  const chunks: string[] = [...extractPdfOperators(latin)];
  // Decompress FlateDecode streams (standard in modern PDFs).
  let idx = 0;
  while (idx < latin.length) {
    const s = latin.indexOf("stream", idx);
    if (s < 0) break;
    let start = s + 6;
    if (latin[start] === "\r" && latin[start + 1] === "\n") start += 2;
    else if (latin[start] === "\n" || latin[start] === "\r") start += 1;
    const end = latin.indexOf("endstream", start);
    if (end < 0) break;
    idx = end + 9;
    try {
      const inflated = inflateSync(buf.subarray(start, end)).toString("latin1");
      chunks.push(...extractPdfOperators(inflated));
    } catch {
      // Not a zlib stream (e.g. JPEG/DCTDecode image stream); skip.
    }
  }
  return chunks.join("\n").trim();
}

const FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;

/** True when an IPv4 or IPv6 address is loopback, private, link-local, or otherwise non-public. */
export function isPrivateIp(address: string): boolean {
  const lower = address
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (lower.startsWith("::ffff:")) {
    return isPrivateIp(lower.slice(7));
  }
  const version = isIP(lower);
  if (version === 4) {
    const parts = lower.split(".").map(Number);
    const [a = 0, b = 0] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 172.16.0.0/12
    if (a === 192 && b === 168) return true; // RFC1918 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark 198.18.0.0/15
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }
  if (version === 6) {
    if (lower === "::" || lower === "::1") return true;
    if (/^f[cd][0-9a-f]{2}:/.test(lower)) return true; // Unique-local fc00::/7
    if (/^fe[89ab][0-9a-f]:/.test(lower)) return true; // Link-local fe80::/10
    if (lower.startsWith("ff")) return true; // Multicast ff00::/8
    return false;
  }
  return true;
}

/** Validate that a URL is public http(s) and does not resolve to loopback, private, or metadata IPs. */
export async function assertSafePublicUrl(
  rawUrl: string,
  resolveHost: (host: string) => Promise<Array<{ address: string }>> = (host) =>
    lookup(host, { all: true }),
): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("URL must start with http:// or https://");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URL must not contain embedded credentials");
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new Error(`Refusing to fetch private or local host: ${parsed.hostname}`);
  }
  if (isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error(`Refusing to fetch private or non-public IP: ${parsed.hostname}`);
    }
    return parsed;
  }
  const records = await resolveHost(host);
  if (!records.length || records.some((r) => isPrivateIp(r.address))) {
    throw new Error(`Refusing to fetch host resolving to a private IP: ${parsed.hostname}`);
  }
  return parsed;
}

async function fetchPublicUrl(rawUrl: string): Promise<{ res: Response; finalUrl: URL }> {
  let current = await assertSafePublicUrl(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(current.toString(), {
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) throw new Error(`Redirect response missing Location header for ${current}`);
      if (hop === MAX_REDIRECTS) throw new Error("Too many redirects while fetching brand URL");
      current = await assertSafePublicUrl(new URL(location, current).toString());
      continue;
    }
    return { res, finalUrl: current };
  }
  throw new Error("Too many redirects while fetching brand URL");
}

async function readResponseBytesLimited(res: Response, maxBytes: number): Promise<Buffer> {
  const contentLength = Number(res.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error(`Response exceeds maximum allowed size (${maxBytes} bytes)`);
  }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Response exceeds maximum allowed size (${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

async function readSourceText(input: BrandStudyInput): Promise<{ text: string; location: string }> {
  if (input.text?.trim()) {
    return { text: input.text.trim(), location: "inline document" };
  }
  if (input.file) {
    const ext = extname(input.file).toLowerCase();
    if (ext === ".pdf") {
      const text = await extractPdfText(input.file);
      if (!text) {
        throw new Error(
          `Couldn't extract text from ${input.file}. If it's a scanned PDF, export it as text or Markdown first.`,
        );
      }
      return { text, location: input.file };
    }
    const raw = await readFile(input.file, "utf8");
    const text =
      ext === ".html" || ext === ".htm"
        ? `${extractHtmlBrandHints(raw)}\n\n${stripHtml(raw)}`.trim()
        : raw;
    return { text, location: input.file };
  }
  if (input.url) {
    const { res, finalUrl } = await fetchPublicUrl(input.url);
    if (!res.ok) throw new Error(`Failed to fetch ${input.url}: HTTP ${res.status}`);
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    const isPdf =
      contentType.includes("application/pdf") || finalUrl.pathname.toLowerCase().endsWith(".pdf");
    if (isPdf) {
      const buf = await readResponseBytesLimited(res, MAX_PDF_BYTES);
      const dir = await mkdtemp(join(tmpdir(), "diatomic-brand-"));
      const tmp = join(dir, "source.pdf");
      try {
        await writeFile(tmp, buf, { mode: 0o600 });
        const text = await extractPdfText(tmp);
        if (!text) {
          throw new Error(
            `Couldn't extract text from PDF at ${input.url}. If it's a scanned image PDF without embedded text, OCR or export it to text/Markdown first.`,
          );
        }
        return { text, location: input.url };
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    }
    const raw = (await readResponseBytesLimited(res, MAX_TEXT_BYTES)).toString("utf8");
    const text =
      contentType.includes("html") || /<html\b/i.test(raw)
        ? `${extractHtmlBrandHints(raw)}\n\n${stripHtml(raw)}`.trim()
        : raw;
    return { text, location: input.url };
  }
  throw new Error("Pass text, file, or url to study brand guidelines.");
}

function extractHexColors(text: string): { hex: string; context: string }[] {
  const seen = new Set<string>();
  const out: { hex: string; context: string }[] = [];
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    for (const m of line.matchAll(/#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g)) {
      const raw = `#${m[1]}`;
      const rgb = parseHex(raw);
      if (!rgb) continue;
      const hex = `#${[rgb.r, rgb.g, rgb.b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
      if (seen.has(hex)) continue;
      seen.add(hex);
      out.push({ hex, context: line.trim().slice(0, 120) });
    }
  }
  return out;
}

function extractFonts(text: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /(?:font(?:-family)?|typeface|typography)\s*(?:is|:|—|-)?\s*["'`]?([A-Z][A-Za-z0-9 ]{1,30})["'`]?/g,
    /\b(Inter|Geist|Roboto|Plus Jakarta Sans|DM Sans|Manrope|Poppins|Lato|Open Sans|Montserrat|Source Sans|IBM Plex Sans|SF Pro|Helvetica Neue|Arial|Work Sans|Space Grotesk|Playfair Display|Merriweather|JetBrains Mono|Fira Code|Geist Mono)\b/g,
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const name = (m[1] ?? "").trim();
      if (name && !/^(The|Use|Our|For|And|With|Size|Weight|Scale|Style|System)$/i.test(name)) {
        found.add(name);
      }
    }
  }
  return [...found];
}

function extractNumber(text: string, re: RegExp, min: number, max: number): number | undefined {
  const m = re.exec(text);
  if (!m?.[1]) return undefined;
  const n = Number.parseFloat(m[1]);
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  return n;
}

function extractDoDont(text: string): { dos: string[]; donts: string[] } {
  const dos: string[] = [];
  const donts: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/^[\s\-*•]+/, "").trim();
    if (!line || line.length < 6) continue;
    const doMatch = /^(?:do|always|prefer)\s*[:—-]\s*(.+)$/i.exec(line);
    if (doMatch?.[1]) {
      dos.push(doMatch[1].trim());
      continue;
    }
    const dontMatch = /^(?:don't|do not|never|avoid)\s*[:—-]?\s*(.+)$/i.exec(line);
    if (dontMatch?.[1]) {
      donts.push(dontMatch[1].trim());
    }
  }
  return { dos, donts };
}

/**
 * Study an existing brand guideline document (Markdown, text, HTML, PDF, or URL) and turn it
 * into structured rules with citations, suggested theme values, and labeled gap recommendations.
 */
export async function studyBrandSource(input: BrandStudyInput): Promise<BrandStudyResult> {
  const { text, location } = await readSourceText(input);
  const extractedColors = extractHexColors(text);
  const extractedFonts = extractFonts(text);
  const { dos, donts } = extractDoDont(text);

  const radius = extractNumber(
    text,
    /(?:border[- ]?radius|corner[- ]?radius|radius)\D{0,20}(\d+(?:\.\d+)?)\s*px/i,
    0,
    32,
  );
  const spacingBase = extractNumber(
    text,
    /(?:spacing(?:\s+base|\s+unit|\s+grid)?|grid\s+unit)\D{0,20}(\d+(?:\.\d+)?)\s*px/i,
    2,
    16,
  );
  const typeBase = extractNumber(
    text,
    /(?:body(?:\s+text|\s+size)?|base\s+font(?:\s+size)?)\D{0,20}(\d+(?:\.\d+)?)\s*px/i,
    12,
    24,
  );
  const motionDuration = extractNumber(
    text,
    /(?:motion|transition|animation)(?:\s+duration)?\D{0,20}(\d+)\s*ms/i,
    0,
    1000,
  );

  // Pick a chromatic primary color if available, else the first hex color found.
  const primaryColor =
    extractedColors.find((c) => /primary|brand|accent/i.test(c.context)) ?? extractedColors[0];
  const suggestedTheme: Partial<Theme> = {};
  if (primaryColor) suggestedTheme.seed = primaryColor.hex;
  if (extractedFonts[0]) {
    suggestedTheme.fontFamily = `"${extractedFonts[0]}", ui-sans-serif, system-ui, sans-serif`;
  }
  if (radius !== undefined) suggestedTheme.radius = Math.round(radius);
  if (spacingBase !== undefined) suggestedTheme.spacingBase = Math.round(spacingBase);
  if (typeBase !== undefined) suggestedTheme.typeBase = Math.round(typeBase);
  if (motionDuration !== undefined) suggestedTheme.motionDuration = Math.round(motionDuration);

  const resolved = resolveTheme(suggestedTheme);
  const tokens = tokensFor(resolved);
  const headingMatch = /^#\s+(.+)$/m.exec(text);
  const name =
    input.name?.trim() ||
    headingMatch?.[1]?.replace(/(?:\s*[-—]\s*|\s+)brand guidelines?$/i, "").trim() ||
    (input.file ? basename(input.file, extname(input.file)) : "Brand");

  const rules: BrandRule[] = [];
  const covered = new Set<BrandCategory>();

  if (primaryColor) {
    covered.add("color");
    const ratio = contrastRatio(tokens.color.onPrimary, tokens.color.primary);
    rules.push({
      id: "color-brand-primary",
      category: "color",
      title: `Use ${primaryColor.hex} as the primary brand colour`,
      rule: `Apply ${primaryColor.hex} for primary actions and brand emphasis.${
        extractedColors.length > 1
          ? ` Supporting palette colors found: ${extractedColors
              .slice(1, 5)
              .map((c) => c.hex)
              .join(", ")}.`
          : ""
      }`,
      intent: "Preserves brand recognition and keeps visual hierarchy clear across screens.",
      source: "document",
      citation: `${location} ("${primaryColor.context}")`,
      tokens: { seed: primaryColor.hex, onPrimary: tokens.color.onPrimary },
      do: {
        label: "Primary brand fill",
        description:
          dos.find((d) => /colou?r|accent|primary|brand/i.test(d)) ??
          `Pair ${primaryColor.hex} with ${tokens.color.onPrimary} (${ratio.toFixed(1)}:1 contrast).`,
        preview: {
          kind: "button",
          bg: tokens.color.primary,
          fg: tokens.color.onPrimary,
          radius: resolved.radius,
          text: "Primary action",
        },
      },
      dont: {
        label: "Off-brand or low contrast",
        description:
          donts.find((d) => /colou?r|accent|primary|brand/i.test(d)) ??
          "Don't substitute unapproved accent hues or pair the brand colour with low-contrast text.",
        preview: {
          kind: "button",
          bg: tokens.color.primary,
          fg: tokens.color.border,
          radius: resolved.radius,
          text: "Low contrast",
        },
      },
    });
  }

  if (extractedFonts[0] || typeBase !== undefined) {
    covered.add("typography");
    const fontName = extractedFonts[0] ?? "system-ui";
    rules.push({
      id: "typography-primary-font",
      category: "typography",
      title: `Set UI typography in ${fontName}`,
      rule: `Use ${fontName}${extractedFonts[1] ? ` (with ${extractedFonts[1]} as secondary)` : ""} at a ${resolved.typeBase}px base size.`,
      intent: "Consistent typefaces make headings, labels, and body copy immediately recognizable.",
      source: "document",
      citation: location,
      tokens: { fontFamily: fontName, typeBase: resolved.typeBase },
      do: {
        label: `${fontName} hierarchy`,
        description:
          dos.find((d) => /font|type|heading|text/i.test(d)) ??
          `Use ${fontName} across UI controls and scale headings cleanly from ${resolved.typeBase}px.`,
        preview: {
          kind: "type",
          value: resolved.fontFamily,
          size: resolved.typeBase,
          text: fontName,
        },
      },
      dont: {
        label: "Unapproved typefaces",
        description:
          donts.find((d) => /font|type|heading|text/i.test(d)) ??
          "Don't introduce unrelated decorative fonts into product UI.",
        preview: {
          kind: "type",
          value: "Comic Sans MS, cursive",
          size: 12,
          text: "Off-brand font",
        },
      },
    });
  }

  if (radius !== undefined) {
    covered.add("radius");
    rules.push({
      id: "radius-corners",
      category: "radius",
      title: `Use ${resolved.radius}px corner radius`,
      rule: `Apply ${resolved.radius}px corner radius to interactive controls to maintain a cohesive silhouette.`,
      intent: "Uniform corner rounding ties buttons, inputs, and cards into one visual family.",
      source: "document",
      citation: location,
      tokens: { radius: resolved.radius },
      do: {
        label: `${resolved.radius}px corners`,
        description: `Keep buttons and inputs at ${resolved.radius}px.`,
        preview: { kind: "radius", radius: resolved.radius, text: `${resolved.radius}px` },
      },
      dont: {
        label: "Inconsistent rounding",
        description: "Avoid mixing pill buttons with sharp square inputs.",
        preview: {
          kind: "radius",
          radius: resolved.radius > 8 ? 0 : 24,
          text: `${resolved.radius > 8 ? 0 : 24}px`,
        },
      },
    });
  }

  if (spacingBase !== undefined) {
    covered.add("spacing");
    rules.push({
      id: "spacing-unit",
      category: "spacing",
      title: `Align spacing to a ${resolved.spacingBase}px unit`,
      rule: `Use multiples of ${resolved.spacingBase}px for component padding and layout gaps.`,
      intent: "A single spacing unit prevents subtle misalignment between adjacent elements.",
      source: "document",
      citation: location,
      tokens: { spacingBase: resolved.spacingBase },
      do: {
        label: `${resolved.spacingBase}px multiples`,
        description: `Step spacing in ${resolved.spacingBase}px increments.`,
        preview: {
          kind: "spacing",
          size: resolved.spacingBase,
          text: `${resolved.spacingBase}px grid`,
        },
      },
      dont: {
        label: "Arbitrary pixel gaps",
        description: "Avoid off-grid spacing values.",
        preview: { kind: "spacing", size: resolved.spacingBase + 3, text: "Off-grid" },
      },
    });
  }

  if (/\b(voice|tone|copy|writing|microcopy)\b/i.test(text)) {
    covered.add("voice");
    const voiceLine =
      text
        .split(/\r?\n/)
        .find((l) => /\b(voice|tone|copy|writing)\b/i.test(l) && l.trim().length > 16)
        ?.trim() ?? "Keep copy clear, direct, and human.";
    rules.push({
      id: "voice-tone",
      category: "voice",
      title: "Follow the brand voice and tone",
      rule: voiceLine,
      intent: "Consistent tone builds trust across buttons, empty states, and error messages.",
      source: "document",
      citation: location,
      do: {
        label: "On-brand copy",
        description:
          dos.find((d) => /voice|tone|copy|write|word/i.test(d)) ?? "Use clear, concise verbs.",
        preview: { kind: "copy", text: "Save changes" },
      },
      dont: {
        label: "Off-brand copy",
        description:
          donts.find((d) => /voice|tone|copy|write|word/i.test(d)) ??
          "Avoid jargon, robotic error codes, or vague button labels.",
        preview: { kind: "copy", text: "ERR_SUBMIT_FAIL" },
      },
    });
  }

  if (/\b(logo|wordmark|logomark|clear\s*space)\b/i.test(text)) {
    covered.add("logo");
    const logoLine =
      text
        .split(/\r?\n/)
        .find((l) => /\b(logo|wordmark|clear\s*space)\b/i.test(l) && l.trim().length > 16)
        ?.trim() ?? "Keep clear space around the logo and never distort or recolour it.";
    rules.push({
      id: "logo-usage",
      category: "logo",
      title: "Protect logo clear space and proportions",
      rule: logoLine,
      intent: "Clear space and unstretched proportions keep the mark legible at every size.",
      source: "document",
      citation: location,
      do: {
        label: "Unaltered mark",
        description:
          dos.find((d) => /logo|mark/i.test(d)) ?? "Maintain clear space and original proportions.",
        preview: { kind: "copy", text: `${name} · clear space` },
      },
      dont: {
        label: "Distorted mark",
        description:
          donts.find((d) => /logo|mark/i.test(d)) ?? "Never stretch, rotate, or recolour the logo.",
        preview: { kind: "copy", text: "Stretched / cramped" },
      },
    });
  }

  // Identify thin or missing core categories and add clearly labeled recommendations.
  const coreCategories: BrandCategory[] = [
    "color",
    "typography",
    "radius",
    "spacing",
    "motion",
    "accessibility",
    "voice",
  ];
  const gaps = coreCategories.filter((c) => !covered.has(c));

  if (gaps.includes("accessibility")) {
    rules.push({
      id: "recommended-accessibility-contrast",
      category: "accessibility",
      title: "Meet WCAG 2.2 AA contrast and target sizes",
      rule: `Maintain at least ${WCAG_AA.textContrast}:1 contrast for body text, ${WCAG_AA.uiContrast}:1 for UI boundaries and focus rings, and ${WCAG_AA.targetSize}×${WCAG_AA.targetSize}px minimum interactive targets.`,
      intent:
        "The source document didn't specify accessibility thresholds; WCAG 2.2 AA is the baseline standard.",
      source: "recommended",
      citation: "WCAG 2.2 AA",
      tokens: {
        textContrast: WCAG_AA.textContrast,
        uiContrast: WCAG_AA.uiContrast,
        targetSize: WCAG_AA.targetSize,
      },
      do: {
        label: "High-contrast text",
        description: `Keep text contrast ≥ ${WCAG_AA.textContrast}:1 on all surfaces.`,
        preview: {
          kind: "swatch",
          bg: tokens.color.surface,
          fg: tokens.color.onSurface,
          text: "AA Pass",
        },
      },
      dont: {
        label: "Faint low-contrast text",
        description: "Avoid light grey text on light backgrounds.",
        preview: { kind: "swatch", bg: "#ffffff", fg: "#b8b8c2", text: "AA Fail" },
      },
    });
  }
  if (gaps.includes("motion")) {
    rules.push({
      id: "recommended-motion",
      category: "motion",
      title: `Keep motion snappy (${resolved.motionDuration}ms) and respect reduced-motion`,
      rule: `Use ${resolved.motionDuration}ms transitions for interactive states and disable non-essential animation when prefers-reduced-motion is set.`,
      intent:
        "The source document didn't define motion; fast transitions keep UI responsive and comfortable.",
      source: "recommended",
      citation: "Recommended UI practice",
      tokens: { motionDuration: resolved.motionDuration, motionEasing: resolved.motionEasing },
      do: {
        label: `${resolved.motionDuration}ms transition`,
        description: "Use short transitions that confirm interaction without delay.",
        preview: {
          kind: "motion",
          duration: resolved.motionDuration,
          text: `${resolved.motionDuration}ms`,
        },
      },
      dont: {
        label: "Slow blocking motion",
        description: "Avoid 600ms+ transitions on common controls.",
        preview: { kind: "motion", duration: 700, text: "700ms" },
      },
    });
  }

  const guidelines: BrandGuidelines = {
    version: 1,
    name,
    summary: `Interpreted from ${location}${gaps.length ? `, with recommendations filling ${gaps.join(", ")}` : ""}.`,
    updatedAt: new Date().toISOString(),
    sources: [
      { kind: "document", label: basename(location) || location, location },
      ...(gaps.length
        ? [{ kind: "recommended" as const, label: "WCAG 2.2 AA & UI design best practices" }]
        : []),
    ],
    rules,
  };

  return {
    guidelines,
    suggestedTheme,
    extractedColors,
    extractedFonts,
    gaps,
  };
}

/**
 * Warn when a component spec conflicts with saved brand guidelines (e.g. motion duration exceeding
 * the brand guideline's ceiling, or an empty label when brand voice requires action-first copy).
 */
export function checkBrandCompliance(
  spec: NormalizedSpec,
  tokens: Tokens,
  brand?: BrandGuidelines,
): Finding[] {
  if (!brand?.rules.length) return [];
  const findings: Finding[] = [];
  const motionRule = brand.rules.find(
    (r) => r.category === "motion" && typeof r.tokens?.motionDuration === "number",
  );
  if (motionRule && spec.motion?.duration !== undefined) {
    const maxRecommended = Number(motionRule.tokens?.motionDuration) * 2;
    if (maxRecommended > 0 && spec.motion.duration > maxRecommended) {
      findings.push({
        component: spec.slug,
        instance: "*",
        rule: "brand-guideline",
        severity: "warning",
        message: `Motion duration (${spec.motion.duration}ms) exceeds brand guideline "${motionRule.title}" (${motionRule.tokens?.motionDuration}ms).`,
        actual: spec.motion.duration,
        required: Number(motionRule.tokens?.motionDuration),
      });
    }
  }
  const colorRule = brand.rules.find(
    (r) => r.category === "color" && typeof r.tokens?.seed === "string",
  );
  if (colorRule && typeof colorRule.tokens?.seed === "string") {
    const expected = colorRule.tokens.seed.toLowerCase();
    const actual = tokens.theme.seed.toLowerCase();
    if (expected !== actual) {
      findings.push({
        component: spec.slug,
        instance: "*",
        rule: "brand-guideline",
        severity: "warning",
        message: `Theme brand colour (${actual}) differs from brand guideline "${colorRule.title}" (${expected}).`,
      });
    }
  }
  return findings;
}
