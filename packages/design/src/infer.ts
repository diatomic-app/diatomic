/**
 * Find an existing project's design system: design tokens (CSS variables, Tailwind v4
 * `@theme`, Tailwind config colors, SCSS variables, DTCG token files) and components (React,
 * Vue, Svelte) with their variant props. The tokens become a Diatomic theme; the components
 * are rendered from source by the live preview (see live/).
 *
 * The scan itself only reads source text; it never runs project code.
 */

import { readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, relative, sep } from "node:path";
import { ADAPTERS, COMPONENT_EXTENSIONS, type Framework, frameworkDetector } from "./frameworks.js";
import { parseHex, toHex } from "./rules/index.js";
import { DEFAULT_THEME, resolveTheme, type Theme } from "./theme.js";

export type TokenKind = "color" | "space" | "font-size" | "radius" | "font-family" | "other";

export interface FoundToken {
  name: string;
  /** The value as written. */
  value: string;
  kind: TokenKind;
  /** Hex for colors, px for dimensions. */
  resolved?: string | number;
  file: string;
}

export interface FoundComponent {
  name: string;
  file: string;
  framework: Framework;
  /** Variant props as written in the source, e.g. { variant: ["default", "destructive"] }. */
  props: Record<string, string[]>;
}

export interface ProjectScan {
  root: string;
  filesScanned: number;
  tokens: FoundToken[];
  /** Theme fields inferred from the tokens, with the token each came from. */
  theme: Partial<Theme>;
  themeSources: Partial<Record<keyof Theme, string>>;
  components: FoundComponent[];
  /** The frameworks the project uses, from its package.json files and its component files. */
  frameworks: Framework[];
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".vercel",
  ".cache",
  "coverage",
  "vendor",
  "diatomic",
  "storybook-static",
]);
const STYLE_EXT = new Set([".css", ".scss", ".sass", ".less", ".pcss"]);
const MAX_FILE_BYTES = 512 * 1024;

const WALK_CONCURRENCY = 16;
const SCAN_CONCURRENCY = 32;
const SCAN_CACHE_LIMIT = 5_000;

interface CachedFileScan {
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
  size: number;
  tokens: FoundToken[];
  components: FoundComponent[];
  framework?: Framework;
}

const fileScanCache = new Map<string, CachedFileScan>();

/** Every file under root, skipping dependency, build and hidden folders. */
export async function walk(root: string, maxFiles: number): Promise<string[]> {
  const files: string[] = [];
  let level = [root];
  while (level.length > 0 && files.length < maxFiles) {
    const nextLevel: string[] = [];
    for (let i = 0; i < level.length && files.length < maxFiles; i += WALK_CONCURRENCY) {
      const batch = level.slice(i, i + WALK_CONCURRENCY);
      const listed = await Promise.all(
        batch.map(async (dir) => {
          try {
            const entries = await readdir(dir, { withFileTypes: true });
            entries.sort((a, b) => a.name.localeCompare(b.name));
            return { dir, entries };
          } catch {
            return undefined;
          }
        }),
      );
      for (const item of listed) {
        if (!item) continue;
        for (const entry of item.entries) {
          if (entry.name.startsWith(".") && entry.name !== ".storybook") continue;
          const path = join(item.dir, entry.name);
          if (entry.isDirectory()) {
            if (!SKIP_DIRS.has(entry.name)) nextLevel.push(path);
          } else if (entry.isFile()) {
            files.push(path);
            if (files.length >= maxFiles) break;
          }
        }
        if (files.length >= maxFiles) break;
      }
    }
    level = nextLevel;
  }
  return files;
}

// ---------------------------------------------------------------------------------------------
// Values

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const to255 = (n: number) => Math.round(clamp01(n) * 255);

function hslToHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return toHex({ r: to255(f(0)), g: to255(f(8)), b: to255(f(4)) });
}

function oklchToHex(L: number, C: number, H: number): string {
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const gamma = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
  const [r, g, bl] = lin.map((x) => to255(gamma(x))) as [number, number, number];
  return toHex({ r, g, b: bl });
}

const num = (s: string | undefined) => Number.parseFloat(s ?? "");
const pct = (s: string | undefined, scale = 1) =>
  s?.trim().endsWith("%") ? num(s) / 100 : num(s) / scale;

/** Parse a CSS color to hex: hex, rgb(), hsl(), oklch(), or a bare "H S% L%" triple. */
export function parseColor(raw: string): string | undefined {
  const value = raw.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(value);
  if (hex) {
    const digits = hex[1] as string;
    if (digits.length === 3 || digits.length === 6) {
      try {
        return toHex(parseHex(value));
      } catch {
        return undefined;
      }
    }
    if (digits.length === 4 || digits.length === 8) {
      const rgb = digits.length === 4 ? digits.slice(0, 3) : digits.slice(0, 6);
      return parseColor(`#${rgb}`);
    }
    return undefined;
  }
  const fn = /^(rgba?|hsla?|oklch)\(([^)]*)\)$/.exec(value);
  const parts = (fn ? (fn[2] as string) : value)
    .replace(/\/.*$/, "")
    .split(/[\s,]+/)
    .filter(Boolean);
  if (fn?.[1]?.startsWith("rgb") && parts.length >= 3) {
    const [r, g, b] = parts.map((p) => (p.endsWith("%") ? to255(num(p) / 100) : num(p)));
    if ([r, g, b].some((n) => Number.isNaN(n))) return undefined;
    const c = (n: number) => Math.round(Math.min(255, Math.max(0, n)));
    return toHex({ r: c(r as number), g: c(g as number), b: c(b as number) });
  }
  if (fn?.[1] === "oklch" && parts.length >= 3) {
    const L = pct(parts[0]);
    const C = parts[1]?.endsWith("%") ? (num(parts[1]) / 100) * 0.4 : num(parts[1]);
    const H = num(parts[2]);
    if ([L, C, H].some((n) => Number.isNaN(n))) return undefined;
    return oklchToHex(L, C, H);
  }
  // hsl() or a bare "222.2 47.4% 11.2%" (the shadcn/ui convention).
  if (
    (fn?.[1]?.startsWith("hsl") || (!fn && /^[\d.]+(deg)?\s+[\d.]+%\s+[\d.]+%$/.test(value))) &&
    parts.length >= 3
  ) {
    const h = num(parts[0]);
    const s = pct(parts[1], 100);
    const l = pct(parts[2], 100);
    if ([h, s, l].some((n) => Number.isNaN(n))) return undefined;
    return hslToHex(h, s, l);
  }
  return undefined;
}

/** Parse a CSS length to px: px, rem/em (16px root), or a bare number. */
export function parseLength(raw: string): number | undefined {
  const m = /^\s*(-?[\d.]+)\s*(px|rem|em)?\s*$/i.exec(raw);
  if (!m) return undefined;
  const n = Number.parseFloat(m[1] as string);
  if (Number.isNaN(n)) return undefined;
  return m[2] && m[2].toLowerCase() !== "px" ? n * 16 : n;
}

function classify(name: string, value: string): Pick<FoundToken, "kind" | "resolved"> {
  const n = name.toLowerCase();
  if (/font(-family)?$|font-(sans|serif|mono|body|heading|display|base)$|family/.test(n)) {
    return { kind: "font-family", resolved: value.trim() };
  }
  if (/radius|rounded/.test(n)) {
    const px = parseLength(value);
    if (px !== undefined) return { kind: "radius", resolved: px };
  }
  if (/font-?size|^text-|(^|-)fs-|type-|^size-text/.test(n)) {
    const px = parseLength(value);
    if (px !== undefined) return { kind: "font-size", resolved: px };
  }
  if (/spac|space|gap|gutter|^size-\d|^grid/.test(n)) {
    const px = parseLength(value);
    if (px !== undefined) return { kind: "space", resolved: px };
  }
  const color = parseColor(value);
  if (color) return { kind: "color", resolved: color };
  return { kind: "other" };
}

// ---------------------------------------------------------------------------------------------
// Tokens

function tokensFromCss(text: string, file: string): FoundToken[] {
  const out: FoundToken[] = [];
  const css = text.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of css.matchAll(/--([\w-]+)\s*:\s*([^;{}]+?)\s*(?:;|})/g)) {
    const name = m[1] as string;
    const value = m[2] as string;
    if (value.includes("var(")) continue;
    out.push({ name: `--${name}`, value, file, ...classify(name, value) });
  }
  for (const m of css.matchAll(/^\s*\$([\w-]+)\s*:\s*([^;]+?)\s*(?:!default)?\s*;/gm)) {
    const name = m[1] as string;
    const value = m[2] as string;
    if (value.includes("$")) continue;
    out.push({ name: `$${name}`, value, file, ...classify(name, value) });
  }
  return out;
}

/** Brand colors from a Tailwind v3 config: `primary: "#…"` or `primary: { DEFAULT|600|500: "#…" }`. */
function tokensFromTailwindConfig(text: string, file: string): FoundToken[] {
  const out: FoundToken[] = [];
  for (const m of text.matchAll(
    /["']?(primary|brand|accent|secondary|destructive|danger)["']?\s*:\s*(\{[^}]*\}|["'][^"']+["'])/g,
  )) {
    const name = m[1] as string;
    const body = m[2] as string;
    if (body.startsWith("{")) {
      for (const key of ["DEFAULT", "600", "500", "700"]) {
        const shade = new RegExp(`["']?${key}["']?\\s*:\\s*["']([^"']+)["']`).exec(body);
        const color = shade ? parseColor(shade[1] as string) : undefined;
        if (shade && color) {
          out.push({
            name: `${name}.${key}`,
            value: shade[1] as string,
            kind: "color",
            resolved: color,
            file,
          });
          break;
        }
      }
    } else {
      const value = body.slice(1, -1);
      const color = parseColor(value);
      if (color) out.push({ name, value, kind: "color", resolved: color, file });
    }
  }
  const font = /fontFamily\s*:\s*\{[^}]*?sans\s*:\s*\[\s*["']([^"']+)["']/.exec(text);
  if (font)
    out.push({
      name: "fontFamily.sans",
      value: font[1] as string,
      kind: "font-family",
      resolved: font[1] as string,
      file,
    });
  return out;
}

/** Tokens from a W3C DTCG file ({ "$value", "$type" } leaves). */
function tokensFromDtcg(json: unknown, file: string): FoundToken[] {
  const out: FoundToken[] = [];
  const visit = (node: unknown, path: string[], inherited?: string) => {
    if (typeof node !== "object" || node === null) return;
    const record = node as Record<string, unknown>;
    const type = typeof record.$type === "string" ? record.$type : inherited;
    if ("$value" in record) {
      const raw = record.$value;
      const name = path.join(".");
      let value: string | undefined;
      if (typeof raw === "string" || typeof raw === "number") value = String(raw);
      else if (raw && typeof raw === "object") {
        const v = raw as { hex?: string; value?: number; unit?: string };
        value = v.hex ?? (v.value !== undefined ? `${v.value}${v.unit ?? "px"}` : undefined);
      }
      if (value === undefined || value.startsWith("{")) return;
      const guess = classify(name.replace(/\./g, "-"), value);
      const kind: TokenKind =
        type === "color" ? "color" : type === "fontFamily" ? "font-family" : guess.kind;
      const resolved =
        kind === "color" ? parseColor(value) : kind === "font-family" ? value : guess.resolved;
      out.push({ name, value, kind, file, ...(resolved !== undefined ? { resolved } : {}) });
      return;
    }
    for (const [key, child] of Object.entries(record)) {
      if (!key.startsWith("$")) visit(child, [...path, key], type);
    }
  };
  visit(json, []);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Theme

const BRAND = ["primary", "brand", "accent"];
const NOT_BRAND =
  /foreground|fg|text|on-|hover|active|focus|light|dark|muted|subtle|border|ring|bg-|-bg|(^|-)(50|100|200|300|800|900|950)$/;

function inferTheme(tokens: FoundToken[]): Pick<ProjectScan, "theme" | "themeSources"> {
  const theme: Partial<Theme> = {};
  const sources: Partial<Record<keyof Theme, string>> = {};
  const bare = (t: FoundToken) =>
    t.name
      .replace(/^(--|\$)/, "")
      .replace(/\./g, "-")
      .toLowerCase();

  // Seed: the brand color. Prefer "primary", then "brand", then "accent"; skip foregrounds and
  // light or dark shades, and prefer a mid shade (600, 500) over the rest.
  const colors = tokens.filter((t) => t.kind === "color" && typeof t.resolved === "string");
  const shadeRank = (name: string) =>
    /(^|[-.])600$/.test(name)
      ? 0
      : /(^|[-.])(500|default)$/i.test(name)
        ? 1
        : /\d$/.test(name)
          ? 3
          : 2;
  for (const word of BRAND) {
    const candidates = colors
      .filter((t) => {
        const n = bare(t);
        return n.split(/[-.]/).includes(word) && !NOT_BRAND.test(n.replace(/-default$/, ""));
      })
      .sort((a, b) => shadeRank(bare(a)) - shadeRank(bare(b)) || bare(a).length - bare(b).length);
    const pick = candidates[0];
    if (pick) {
      try {
        resolveTheme({ seed: pick.resolved as string });
        theme.seed = pick.resolved as string;
        sources.seed = `${pick.name} in ${pick.file}`;
        break;
      } catch {
        // Not a usable color; try the next word.
      }
    }
  }

  // Spacing unit: Tailwind v4's --spacing, a "1" step, else the smallest step from 2 to 8px.
  const space = tokens.filter((t) => t.kind === "space" && typeof t.resolved === "number");
  const unit =
    space.find((t) => /^(spacing|space|spacing-unit|space-unit|grid)$/.test(bare(t))) ??
    space.find((t) => /(^|-)1$/.test(bare(t)) && (t.resolved as number) >= 2) ??
    [...space]
      .filter((t) => (t.resolved as number) >= 2 && (t.resolved as number) <= 8)
      .sort((a, b) => (a.resolved as number) - (b.resolved as number))[0];
  if (unit && (unit.resolved as number) > 0 && (unit.resolved as number) <= 16) {
    theme.spacingBase = unit.resolved as number;
    sources.spacingBase = `${unit.name} in ${unit.file}`;
  }

  // Type: body size from a base/md/body step, and the ratio from the next step up.
  const font = tokens.filter((t) => t.kind === "font-size" && typeof t.resolved === "number");
  const step = (re: RegExp) => font.find((t) => re.test(bare(t)));
  const base = step(/(^|-)(base|body|md|default|m)$/);
  if (base && (base.resolved as number) >= 10 && (base.resolved as number) <= 24) {
    theme.typeBase = base.resolved as number;
    sources.typeBase = `${base.name} in ${base.file}`;
    const up = step(/(^|-)(lg|large|l)$/);
    const ratio = up ? (up.resolved as number) / (base.resolved as number) : NaN;
    if (ratio > 1.04 && ratio < 1.7) {
      theme.typeRatio = Math.round(ratio * 1000) / 1000;
      sources.typeRatio = `${up?.name} ÷ ${base.name}`;
    }
  }

  // Radius: a default/md radius, else the middle one.
  const radii = tokens.filter((t) => t.kind === "radius" && typeof t.resolved === "number");
  const radius =
    radii.find((t) => /^(radius|rounded|border-radius|radius-(md|default|base))$/.test(bare(t))) ??
    [...radii].sort((a, b) => (a.resolved as number) - (b.resolved as number))[
      Math.floor(radii.length / 2)
    ];
  if (radius && (radius.resolved as number) >= 0 && (radius.resolved as number) <= 48) {
    theme.radius = radius.resolved as number;
    sources.radius = `${radius.name} in ${radius.file}`;
  }

  const family = tokens.find(
    (t) => t.kind === "font-family" && /sans|body|base|family|^font$/.test(bare(t)),
  );
  const stack =
    typeof family?.resolved === "string" ? family.resolved.replace(/;$/, "").trim() : "";
  if (family && stack && !stack.includes("var(") && !/[<>{};\\]/.test(stack)) {
    theme.fontFamily = stack.replace(/"/g, "'");
    sources.fontFamily = `${family.name} in ${family.file}`;
  }
  return { theme, themeSources: sources };
}

// ---------------------------------------------------------------------------------------------
// Components

/** The text of the balanced {…} that starts at text[open]. */
function balanced(text: string, open: number): string | undefined {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return undefined;
}

/** Top-level keys of an object literal body. */
function topKeys(body: string): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = [];
  let depth = 0;
  let i = 0;
  while (i < body.length) {
    const ch = body[i] as string;
    if (ch === "{" || ch === "[" || ch === "(") depth++;
    else if (ch === "}" || ch === "]" || ch === ")") depth--;
    else if (depth === 0) {
      const m = /^\s*(?:["']([^"']+)["']|([A-Za-z_$][\w$-]*))\s*:/.exec(body.slice(i));
      if (m && (i === 0 || /[\s,{]/.test(body[i - 1] as string) || /\s|,/.test(ch))) {
        const key = (m[1] ?? m[2]) as string;
        const start = i + m[0].length;
        let j = start;
        let d = 0;
        for (; j < body.length; j++) {
          const c = body[j];
          if (c === "{" || c === "[" || c === "(") d++;
          else if (c === "}" || c === "]" || c === ")") d--;
          else if (c === "," && d === 0) break;
          if (d < 0) break;
        }
        out.push({ key, value: body.slice(start, j).trim() });
        i = j + 1;
        continue;
      }
    }
    i++;
  }
  return out;
}

const VARIANT_PROP =
  /^(variant|variants|intent|color|colour|tone|appearance|kind|theme|severity|status|type|size|sizes)$/;

interface VariantGroup {
  /** The component the group belongs to, from `buttonVariants` or `interface ButtonProps`. */
  owner?: string;
  /** The variable holding a cva/tv definition, to match calls in a component's body. */
  variable?: string;
  props: Record<string, string[]>;
}

function addProps(props: Record<string, string[]>, prop: string, values: string[]): void {
  const clean = values.filter((v) => /^[\w-]+$/.test(v));
  if (clean.length === 0) return;
  props[prop] = [...new Set([...(props[prop] ?? []), ...clean])];
}

/** Variant groups in a file, each tied to the component it belongs to where the code says so. */
function variantGroups(text: string): VariantGroup[] {
  const groups: VariantGroup[] = [];

  // class-variance-authority, tailwind-variants and similar: variants: { variant: { a: …, b: … } }
  for (const m of text.matchAll(/\bvariants\s*:\s*\{/g)) {
    const body = balanced(text, (m.index ?? 0) + m[0].length - 1);
    if (!body) continue;
    const props: Record<string, string[]> = {};
    for (const { key, value } of topKeys(body)) {
      if (!value.startsWith("{")) continue;
      const inner = balanced(value, 0);
      if (inner !== undefined)
        addProps(
          props,
          key,
          topKeys(inner).map((k) => k.key),
        );
    }
    // The variable it's assigned to: const buttonVariants = cva(…, { variants: … })
    const before = text.slice(0, m.index);
    const decl = [...before.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g)].pop();
    const variable = decl?.[1];
    const owner = variable?.replace(/(Variants|Styles|Classes|Recipe)$/, "");
    groups.push({
      props,
      ...(variable ? { variable } : {}),
      ...(owner && owner !== variable ? { owner } : {}),
    });
  }

  // Vue's Options API and runtime props: variant: { validator: (v) => ["a", "b"].includes(v) }
  // and variant: { type: String as PropType<"a" | "b"> }.
  for (const m of text.matchAll(
    /\b([A-Za-z_]\w*)\s*:\s*\{[^{}]*?(?:validator\s*(?::\s*)?(?:\(\s*\w+\s*\)|\w+)\s*(?:=>|\)\s*\{\s*return)\s*\[([^\]]*)\]\s*\.includes|PropType<\s*((?:["'][\w-]+["']\s*\|?\s*)+)>)/g,
  )) {
    const prop = m[1] as string;
    if (!VARIANT_PROP.test(prop)) continue;
    const props: Record<string, string[]> = {};
    addProps(
      props,
      prop,
      [...((m[2] ?? m[3]) as string).matchAll(/["']([\w-]+)["']/g)].map((v) => v[1] as string),
    );
    groups.push({ props });
  }

  // TypeScript string unions: variant?: "primary" | "secondary", owned by the Props type around it.
  const propsBlocks: { owner: string; start: number; end: number }[] = [];
  for (const m of text.matchAll(/\b(?:interface|type)\s+([A-Z]\w*?)Props\b[^{]*\{/g)) {
    const open = (m.index ?? 0) + m[0].length - 1;
    const body = balanced(text, open);
    if (body !== undefined)
      propsBlocks.push({ owner: m[1] as string, start: open, end: open + body.length + 1 });
  }
  for (const m of text.matchAll(
    /\b([A-Za-z_]\w*)\??\s*:\s*((?:\|\s*)?["'][\w-]+["'](?:\s*\|\s*["'][\w-]+["'])+)/g,
  )) {
    const prop = m[1] as string;
    if (!VARIANT_PROP.test(prop)) continue;
    const at = m.index ?? 0;
    const block = propsBlocks.find((b) => at > b.start && at < b.end);
    const props: Record<string, string[]> = {};
    addProps(
      props,
      prop,
      [...(m[2] as string).matchAll(/["']([\w-]+)["']/g)].map((v) => v[1] as string),
    );
    groups.push({ props, ...(block ? { owner: block.owner } : {}) });
  }
  return groups;
}

/**
 * The variant props of each component in a file. A group goes to the component it names
 * (`buttonVariants` → Button) or whose body calls it; a group that names nobody goes to the
 * file's only component. So in a file with several components, one component's variants are
 * never given to the others.
 */
function variantPropsByComponent(
  text: string,
  names: string[],
): Map<string, Record<string, string[]>> {
  const groups = variantGroups(text);
  // Each component's own code: from its declaration to the next component's.
  const starts = names
    .map((name) => {
      const m = new RegExp(
        `\\b(?:function\\s+${name}\\b|(?:const|let|var|class)\\s+${name}\\b)`,
      ).exec(text);
      return { name, at: m ? m.index : -1 };
    })
    .sort((a, b) => a.at - b.at);
  const bodies = new Map<string, string>();
  starts.forEach((s, i) => {
    if (s.at < 0) return;
    const next = starts.slice(i + 1).find((n) => n.at > s.at);
    bodies.set(s.name, text.slice(s.at, next ? next.at : undefined));
  });

  const result = new Map<string, Record<string, string[]>>();
  for (const name of names) {
    const props: Record<string, string[]> = {};
    const lower = name.toLowerCase();
    const body = bodies.get(name) ?? "";
    for (const group of groups) {
      const mine =
        group.owner?.toLowerCase() === lower ||
        (group.variable !== undefined && new RegExp(`\\b${group.variable}\\s*\\(`).test(body)) ||
        (group.owner === undefined && names.length === 1);
      if (!mine) continue;
      for (const [prop, values] of Object.entries(group.props)) addProps(props, prop, values);
    }
    result.set(name, props);
  }
  return result;
}

function componentNames(text: string, file: string, framework: Framework) {
  // Single-file components: the file is the component.
  if (framework === "vue" || framework === "svelte") {
    const base = basename(file, extname(file));
    const pascal = base
      .split(/[-_.]/)
      .filter(Boolean)
      .map((p) => p[0]?.toUpperCase() + p.slice(1))
      .join("");
    return /^[A-Z]/.test(pascal) && base.toLowerCase() !== "index" ? [pascal] : [];
  }
  const names = new Set<string>();
  for (const m of text.matchAll(
    /export\s+(?:default\s+)?(?:const|function|let|class)\s+([A-Z][A-Za-z0-9]*)/g,
  )) {
    names.add(m[1] as string);
  }
  for (const m of text.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of (m[1] as string).split(",")) {
      const name = part
        .trim()
        .split(/\s+as\s+/)
        .pop()
        ?.trim();
      if (name && /^[A-Z][A-Za-z0-9]*$/.test(name)) names.add(name);
    }
  }
  return [...names].filter((n) => !/(Props|Context|Provider|Variants|Styles|Type)$/.test(n));
}

// ---------------------------------------------------------------------------------------------
// Scan

export interface ScanOptions {
  /** Stop after this many files. Default: 20,000. */
  maxFiles?: number;
}

/** Scan a project folder for design tokens and components. Reads files; never runs code. */
export async function scanProject(root: string, options: ScanOptions = {}): Promise<ProjectScan> {
  const files = await walk(root, options.maxFiles ?? 20_000);
  const detector = frameworkDetector(root);
  const results: (
    | { tokens: FoundToken[]; components: FoundComponent[]; framework?: Framework }
    | undefined
  )[] = new Array(files.length);

  for (let i = 0; i < files.length; i += SCAN_CONCURRENCY) {
    const end = Math.min(files.length, i + SCAN_CONCURRENCY);
    const batch: Promise<void>[] = [];
    for (let idx = i; idx < end; idx++) {
      const path = files[idx] as string;
      batch.push(
        (async () => {
          const ext = extname(path).toLowerCase();
          const name = basename(path).toLowerCase();
          const rel = relative(root, path).split(sep).join("/");
          const isTailwind = /^tailwind\.config\.(js|cjs|mjs|ts|cts|mts)$/.test(name);
          const isTokens =
            ext === ".json" &&
            (/\.tokens\.json$|^tokens\.json$|^design-tokens\.json$/.test(name) ||
              /(^|\/)tokens\//.test(rel));
          const isComponent =
            COMPONENT_EXTENSIONS.has(ext) && !/\.(test|spec|stories|story)\.[jt]sx?$/.test(name);
          if (!STYLE_EXT.has(ext) && !isTailwind && !isTokens && !isComponent) return;

          let info: import("node:fs").Stats;
          try {
            info = await stat(path);
          } catch {
            return;
          }
          if (info.size > MAX_FILE_BYTES) return;

          const cached = fileScanCache.get(path);
          if (
            cached &&
            cached.mtimeMs === info.mtimeMs &&
            cached.ctimeMs === info.ctimeMs &&
            cached.ino === info.ino &&
            cached.size === info.size
          ) {
            results[idx] = {
              tokens: cached.tokens,
              components: cached.components,
              ...(cached.framework ? { framework: cached.framework } : {}),
            };
            return;
          }

          const text = await readFile(path, "utf8").catch(() => undefined);
          if (text === undefined) return;

          const fileTokens: FoundToken[] = [];
          const fileComponents: FoundComponent[] = [];
          let framework: Framework | undefined;

          if (STYLE_EXT.has(ext)) fileTokens.push(...tokensFromCss(text, rel));
          else if (isTailwind) fileTokens.push(...tokensFromTailwindConfig(text, rel));
          else if (isTokens) {
            try {
              fileTokens.push(...tokensFromDtcg(JSON.parse(text), rel));
            } catch {
              // Not JSON we can read.
            }
          } else if (isComponent) {
            framework = await detector.forFile(path);
            if (framework) {
              if (framework === "vue" || framework === "svelte") {
                fileTokens.push(
                  ...tokensFromCss(text.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? "", rel),
                );
              }
              const names = componentNames(text, path, framework);
              if (names.length > 0) {
                const propsOf = variantPropsByComponent(text, names);
                for (const component of names) {
                  fileComponents.push({
                    name: component,
                    file: rel,
                    framework,
                    props: propsOf.get(component) ?? {},
                  });
                }
              }
            }
          }

          if (fileScanCache.size >= SCAN_CACHE_LIMIT) fileScanCache.clear();
          fileScanCache.set(path, {
            mtimeMs: info.mtimeMs,
            ctimeMs: info.ctimeMs,
            ino: info.ino,
            size: info.size,
            tokens: fileTokens,
            components: fileComponents,
            ...(framework ? { framework } : {}),
          });
          results[idx] = {
            tokens: fileTokens,
            components: fileComponents,
            ...(framework ? { framework } : {}),
          };
        })(),
      );
    }
    await Promise.all(batch);
  }

  const tokens: FoundToken[] = [];
  const components: FoundComponent[] = [];
  const seen = new Set<string>();
  let scanned = 0;
  for (const r of results) {
    if (!r) continue;
    scanned++;
    if (r.tokens.length) tokens.push(...r.tokens);
    for (const c of r.components) {
      const key = c.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      components.push(c);
    }
  }

  const used = new Set<Framework>([...detector.found(), ...components.map((c) => c.framework)]);
  const frameworks = (Object.keys(ADAPTERS) as Framework[]).filter((f) => used.has(f));
  return { root, filesScanned: scanned, tokens, ...inferTheme(tokens), components, frameworks };
}

/**
 * A short, readable summary of a scan, for terminals and tool results. The components come as
 * names by folder, or with `props` one per line with their files and variants.
 */
export function describeScan(
  scan: ProjectScan,
  list: { components: boolean; props?: boolean } = { components: true },
): string {
  const lines: string[] = [];
  const kinds = new Map<string, number>();
  for (const t of scan.tokens) kinds.set(t.kind, (kinds.get(t.kind) ?? 0) + 1);
  lines.push(
    `Scanned ${scan.filesScanned} files: ${scan.tokens.length} tokens${
      kinds.size ? ` (${[...kinds].map(([k, n]) => `${n} ${k}`).join(", ")})` : ""
    }, ${scan.components.length} components.`,
  );
  const fields = Object.keys(scan.theme) as (keyof Theme)[];
  if (fields.length > 0) {
    lines.push("Theme:");
    for (const f of fields) lines.push(`  ${f}: ${scan.theme[f]}  (${scan.themeSources[f]})`);
  } else {
    lines.push(`Theme: nothing found, using defaults (seed ${DEFAULT_THEME.seed}).`);
  }
  if (scan.frameworks.length > 0)
    lines.push(`Frameworks: ${scan.frameworks.map((f) => ADAPTERS[f].label).join(", ")}.`);
  if (!list.components) return lines.join("\n");
  const react = scan.components.filter((c) => ADAPTERS[c.framework].live);
  const other = scan.components.filter((c) => !ADAPTERS[c.framework].live);
  if (react.length > 0) {
    lines.push("Components (the preview renders these from source):");
    const shown = react.slice(0, list.props ? 30 : 150);
    if (!list.props) {
      const folders = new Map<string, string[]>();
      for (const c of shown) {
        const cut = c.file.lastIndexOf("/") + 1;
        const folder = c.file.slice(0, cut) || "./";
        folders.set(folder, [...(folders.get(folder) ?? []), `${c.name} ${c.file.slice(cut)}`]);
      }
      for (const [folder, names] of folders) lines.push(`  ${folder}: ${names.join(", ")}`);
    }
    for (const c of list.props ? shown : []) {
      const props = Object.entries(c.props)
        .map(([p, v]) => `${p}: ${v.join("|")}`)
        .join("; ");
      lines.push(`  ${c.name} (${c.file})${props ? ` [${props}]` : ""}`);
    }
    if (react.length > shown.length) lines.push(`  and ${react.length - shown.length} more`);
  }
  if (other.length > 0) {
    lines.push(
      `${[...new Set(other.map((c) => ADAPTERS[c.framework].label))].join(" and ")} components (listed only; the preview doesn't render them yet): ${other
        .slice(0, 30)
        .map((c) => c.name)
        .join(", ")}${other.length > 30 ? `, and ${other.length - 30} more` : ""}`,
    );
  }
  return lines.join("\n");
}
