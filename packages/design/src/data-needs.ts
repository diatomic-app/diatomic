/**
 * Work out what data a component or page needs before the preview can show it: its props
 * (with their types), the route params and query values it reads, where it loads data from
 * (fetch, query hooks, loaders, data files), and how the app itself renders it (the props
 * other files pass). From that it drafts an example for `component_examples_save`, so the
 * agent starts from the app's real data shape instead of guessing.
 *
 * Static only: it reads source text and data files, and never runs project code.
 */

import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { pageOf } from "./context.js";
import { type ComponentExample, type ExampleRoute, loadExamples } from "./examples.js";
import { walk } from "./infer.js";
import { slugify } from "./spec.js";

export interface PropNeed {
  name: string;
  /** The type as written, e.g. "Photo[]", when the source has one. */
  type?: string;
  optional: boolean;
  /** Has a default value in the source. */
  hasDefault?: boolean;
}

export interface DataSource {
  kind: "fetch" | "query" | "loader" | "import" | "store";
  /** What the source says: a URL, a query key, a loader name, an import path. */
  detail: string;
  /** For data files: the start of the file's data, to copy a realistic shape from. */
  sample?: unknown;
  /** True when the preview can't reach it and it needs a mock. */
  needsMock: boolean;
}

export interface Usage {
  /** Where the app renders the component, "src/pages/home.tsx:12". */
  at: string;
  /** Attributes as written: literals become values, expressions stay as their source text. */
  props: Record<string, unknown>;
  /** For props passed from a data file the using file imports: where from, and a sample. */
  from?: Record<string, { import: string; sample?: unknown }>;
}

export interface DataNeeds {
  file: string;
  component: string;
  /** The page's route, when the file is a page. */
  route?: string;
  props: PropNeed[];
  params: string[];
  query: string[];
  sources: DataSource[];
  usages: Usage[];
  /** Examples already saved for this file. */
  saved: ComponentExample[];
  /** A first example to refine and save with component_examples_save. */
  draft: ComponentExample;
  /** All drafted examples (multiple when test specs provide distinct cases). */
  drafts: ComponentExample[];
  /** Where the primary mock data came from. */
  mockSource: "saved" | "test-spec" | "diatomic-spec" | "app-usage" | "inferred";
  /** True when the component is a modal/dialog/drawer/popover/overlay. */
  isOverlay?: boolean;
  /** What the draft couldn't fill in from the source. */
  missing: string[];
}

const MAX_FILES = 4000;
const SOURCE_EXT = /\.(tsx|jsx|ts|js|mjs|vue|svelte|astro|mdx)$/;
const MAX_SAMPLE_CHARS = 1200;

// ---------------------------------------------------------------------------------------------
// Small parsing helpers. Regex and brace matching, good enough for idiomatic component files.

/** The text between the bracket at `open` and its match, or undefined. */
export function balanced(text: string, open: number): string | undefined {
  const pairs: Record<string, string> = { "{": "}", "(": ")", "[": "]", "<": ">" };
  const start = text[open];
  const end = start ? pairs[start] : undefined;
  if (!start || !end) return undefined;
  let depth = 0;
  let quote: string | undefined;
  for (let i = open; i < text.length; i++) {
    const c = text[i] as string;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = undefined;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === start) depth++;
    else if (c === end && !(c === ">" && text[i - 1] === "=")) {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return undefined;
}

/** Split on a separator at the top level only (not inside brackets or strings). */
export function splitTop(text: string, separators = /[;,\n]/): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | undefined;
  let current = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quote) {
      current += c;
      if (c === "\\") current += text[++i] ?? "";
      else if (c === quote) quote = undefined;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    if ("{([<".includes(c)) depth++;
    if ("})]>".includes(c) && !(c === ">" && text[i - 1] === "=")) depth--;
    if (depth === 0 && separators.test(c)) {
      if (current.trim()) out.push(current.trim());
      current = "";
    } else current += c;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

const stripComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");

/** Members of a TS object type body: "title: string; photos?: Photo[]". */
function typeMembers(body: string): PropNeed[] {
  const out: PropNeed[] = [];
  for (const member of splitTop(stripComments(body))) {
    const m = /^(?:readonly\s+)?["']?([A-Za-z_$][\w$-]*)["']?(\?)?\s*:\s*([\s\S]+)$/.exec(member);
    if (m) out.push({ name: m[1] as string, optional: !!m[2], type: (m[3] as string).trim() });
  }
  return out;
}

/** Names in a destructuring pattern: "{ title, photos = [], ...rest }". */
function destructured(body: string): PropNeed[] {
  const out: PropNeed[] = [];
  for (const part of splitTop(stripComments(body), /,/)) {
    if (part.startsWith("...")) continue;
    const m = /^([A-Za-z_$][\w$]*)\s*(?::\s*[\w$]+\s*)?(=)?/.exec(part);
    if (m) out.push({ name: m[1] as string, optional: !!m[2], hasDefault: !!m[2] });
  }
  return out;
}

function vueRuntimeProps(body: string): PropNeed[] {
  const out: PropNeed[] = [];
  for (const part of splitTop(stripComments(body), /,/)) {
    const m = /^["']?([A-Za-z_$][\w$-]*)["']?\s*:\s*([\s\S]+)$/.exec(part);
    if (!m) continue;
    const value = (m[2] as string).trim();
    const type = /type\s*:\s*([A-Za-z]+)/.exec(value)?.[1] ?? /^([A-Z][A-Za-z]+)/.exec(value)?.[1];
    out.push({
      name: m[1] as string,
      ...(type ? { type: type.toLowerCase() } : {}),
      optional: !/required\s*:\s*true/.test(value),
      ...(/default\s*:/.test(value) ? { hasDefault: true } : {}),
    });
  }
  return out;
}

/** The body of `interface Name {…}` or `type Name = {…}`. */
function namedType(text: string, name: string): string | undefined {
  const re = new RegExp(
    `(?:interface\\s+${name}(?:<[^>]*>)?(?:\\s+extends\\s+[^{]+)?\\s*|type\\s+${name}(?:<[^>]*>)?\\s*=\\s*(?:[\\w.<>,\\s]+&\\s*)?)\\{`,
  );
  const m = re.exec(text);
  return m ? balanced(text, m.index + m[0].length - 1) : undefined;
}

function merge(into: PropNeed[], more: PropNeed[]): void {
  for (const p of more) {
    const found = into.find((q) => q.name === p.name);
    if (!found) into.push({ ...p });
    else {
      if (found.type === undefined && p.type !== undefined) found.type = p.type;
      if (p.hasDefault) {
        found.hasDefault = true;
        found.optional = true;
      }
    }
  }
}

/** The name the file's component goes by: a named export, the default export, or the file. */
export function componentName(text: string, file: string, wanted?: string): string {
  if (wanted) return wanted;
  const def =
    /export\s+default\s+(?:async\s+)?function\s+([A-Z][\w$]*)/.exec(text)?.[1] ??
    /export\s+default\s+([A-Z][\w$]*)\s*;?\s*$/m.exec(text)?.[1] ??
    /export\s+default\s+(?:memo|forwardRef)\(\s*([A-Z][\w$]*)/.exec(text)?.[1];
  if (def) return def;
  const base = basename(file, extname(file)).replace(/^\+/, "");
  return base
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0]?.toUpperCase() + w.slice(1))
    .join("");
}

/** The props a component takes, from its types, its destructuring or its defineProps. */
export function propsOf(text: string, name: string): PropNeed[] {
  const props: PropNeed[] = [];
  // Vue: defineProps<{…}>() or defineProps<Props>(), or defineProps({…}).
  const vueTyped = /defineProps\s*<\s*/.exec(text);
  if (vueTyped) {
    const at = vueTyped.index + vueTyped[0].length;
    if (text[at] === "{") merge(props, typeMembers(balanced(text, at) ?? ""));
    else {
      const ref = /^([A-Z][\w$]*)/.exec(text.slice(at))?.[1];
      if (ref) merge(props, typeMembers(namedType(text, ref) ?? ""));
    }
  }
  const vueRuntime = /defineProps\s*\(\s*\{/.exec(text);
  if (vueRuntime)
    merge(
      props,
      vueRuntimeProps(balanced(text, vueRuntime.index + vueRuntime[0].length - 1) ?? ""),
    );
  const vueOptions = /props\s*:\s*\{/.exec(text);
  if (
    !vueTyped &&
    !vueRuntime &&
    vueOptions &&
    /export\s+default\s*(defineComponent\()?\{/.test(text)
  )
    merge(
      props,
      vueRuntimeProps(balanced(text, vueOptions.index + vueOptions[0].length - 1) ?? ""),
    );
  const vueArray = /defineProps\s*\(\s*\[([^\]]*)\]/.exec(text);
  if (vueArray)
    for (const n of (vueArray[1] as string).match(/[\w$]+/g) ?? [])
      merge(props, [{ name: n, optional: true }]);
  // Svelte 5: let { a, b = 1 }: Props = $props(); Svelte 4: export let a;
  const runes = /let\s*\{([\s\S]*?)\}\s*(?::\s*([A-Z][\w$]*|\{[\s\S]*?\}))?\s*=\s*\$props\(\)/.exec(
    text,
  );
  if (runes) {
    const type = runes[2];
    if (type?.startsWith("{")) merge(props, typeMembers(type.slice(1, -1)));
    else if (type) merge(props, typeMembers(namedType(text, type) ?? ""));
    merge(props, destructured(runes[1] as string));
  }
  for (const m of text.matchAll(/export\s+let\s+([\w$]+)\s*(?::\s*([^=;\n]+))?(=)?/g))
    merge(props, [
      {
        name: m[1] as string,
        ...(m[2] ? { type: m[2].trim() } : {}),
        optional: !!m[3],
        ...(m[3] ? { hasDefault: true } : {}),
      },
    ]);
  // React, Solid, Preact: function Name({…}: Props) or const Name = ({…}: Props) =>.
  const fn = new RegExp(
    `(?:function\\s+${name}\\s*(?:<[^>]*>)?\\s*\\(|(?:const|let)\\s+${name}\\s*(?::[^=]+)?=\\s*(?:(?:React\\.)?(?:memo|forwardRef)\\s*(?:<[^>]*>)?\\(\\s*)?(?:async\\s*)?(?:function\\s*\\w*\\s*)?\\()`,
  ).exec(text);
  if (fn) {
    const params = balanced(text, fn.index + fn[0].length - 1) ?? "";
    const first = splitTop(params, /,/)[0] ?? "";
    let typeText: string | undefined;
    if (first.startsWith("{")) {
      const pattern = balanced(first, 0) ?? "";
      const after = first.slice(pattern.length + 2).trim();
      typeText = after.startsWith(":") ? after.slice(1).trim() : undefined;
      const own = destructured(pattern);
      if (typeText) applyType(props, text, typeText);
      merge(props, own);
    } else {
      const typed = /^[\w$]+\s*:\s*([\s\S]+)$/.exec(first);
      if (typed) applyType(props, text, (typed[1] as string).trim());
    }
  }
  // const Name: FC<Props> = …
  const fc = new RegExp(
    `${name}\\s*:\\s*(?:React\\.)?(?:FC|FunctionComponent|Component)<\\s*([A-Z][\\w$]*)`,
  ).exec(text);
  if (fc) merge(props, typeMembers(namedType(text, fc[1] as string) ?? ""));
  // Fall back to a "<Name>Props" type in the file.
  if (props.length === 0) {
    const body = namedType(text, `${name}Props`) ?? namedType(text, "Props");
    if (body) merge(props, typeMembers(body));
  }
  return props;
}

function applyType(props: PropNeed[], text: string, typeText: string): void {
  if (typeText.startsWith("{")) merge(props, typeMembers(typeText.slice(1, -1)));
  const refs = typeText.match(/[A-Z][\w$]*/g) ?? [];
  for (const ref of refs) {
    const body = namedType(text, ref);
    if (body) merge(props, typeMembers(body));
  }
}

/** Route params and query values the code reads. */
export function routeReads(text: string): { params: string[]; query: string[] } {
  const params = new Set<string>();
  const query = new Set<string>();
  const add = (set: Set<string>, list: string | undefined) => {
    for (const p of splitTop(list ?? "", /,/)) {
      const m = /^([A-Za-z_$][\w$]*)/.exec(p);
      if (m) set.add(m[1] as string);
    }
  };
  for (const m of text.matchAll(
    /\{([^{}]*)\}\s*=\s*(?:\w+\.)?(?:useParams|Route\.useParams|useLocalSearchParams)\s*\(/g,
  ))
    add(params, m[1]);
  for (const m of text.matchAll(
    /\b(?:params|\$page\.params|page\.params|route\.params|useParams\(\))\??\.([A-Za-z_$][\w$]*)/g,
  ))
    params.add(m[1] as string);
  for (const m of text.matchAll(/\bparams\[\s*["'](\w+)["']\s*\]/g)) params.add(m[1] as string);
  for (const m of text.matchAll(
    /\{([^{}]*)\}\s*=\s*(?:\w+\.)?(?:useSearch|Route\.useSearch)\s*\(/g,
  ))
    add(query, m[1]);
  for (const m of text.matchAll(/searchParams\??\.get\(\s*["'`](\w[\w-]*)["'`]/g))
    query.add(m[1] as string);
  for (const m of text.matchAll(
    /\b(?:route\.query|query|search|searchParams)\??\.([A-Za-z_$][\w$]*)\b(?!\s*\()/g,
  )) {
    const key = m[1] as string;
    if (
      !["get", "has", "set", "toString", "entries", "keys", "values", "forEach", "length"].includes(
        key,
      )
    )
      query.add(key);
  }
  // Things that look like params but are the router's own API.
  for (const own of ["then", "catch", "value"]) {
    params.delete(own);
    query.delete(own);
  }
  return { params: [...params], query: [...query] };
}

interface ImportRef {
  names: string;
  from: string;
}

function importsOf(text: string): ImportRef[] {
  return [...text.matchAll(/import\s+([\s\S]*?)\s+from\s+["']([^"']+)["']/g)].map((m) => ({
    names: (m[1] as string).trim(),
    from: m[2] as string,
  }));
}

const DATA_PATH = /(^|\/)(data|content|fixtures?|mocks?|seed|posts|db)(\/|\.|$)|\.(json|ya?ml)$/i;
const API_PATH =
  /(^|\/)(api|services?|queries|server|actions|lib\/(api|data|db|fetch\w*))(\/|\.|$)/i;

/** Where the component gets its data. */
export function dataSources(text: string): DataSource[] {
  const out: DataSource[] = [];
  const seen = new Set<string>();
  const push = (s: DataSource) => {
    const key = `${s.kind}:${s.detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(s);
  };
  for (const m of text.matchAll(
    /\b(?:fetch|axios(?:\.\w+)?|ky(?:\.\w+)?|\$fetch|useFetch|ofetch)\s*\(\s*([`'"])([^`'"]+)\1/g,
  ))
    push({ kind: "fetch", detail: m[2] as string, needsMock: true });
  for (const m of text.matchAll(/queryKey\s*:\s*(\[[^\]]*\])/g))
    push({
      kind: "query",
      detail: `queryKey ${(m[1] as string).replace(/\s+/g, " ")}`,
      needsMock: true,
    });
  for (const m of text.matchAll(
    /\buse(SWR|Query|SuspenseQuery|InfiniteQuery)\s*\(\s*([`'"])([^`'"]+)\2/g,
  ))
    push({ kind: "query", detail: `use${m[1]} ${m[3]}`, needsMock: true });
  for (const m of text.matchAll(
    /export\s+(?:async\s+)?(?:function|const)\s+(loader|clientLoader|load|getStaticProps|getServerSideProps|generateStaticParams)\b/g,
  ))
    push({ kind: "loader", detail: m[1] as string, needsMock: true });
  if (/createFileRoute\([^)]*\)\s*\(\s*\{[\s\S]*?\bloader\s*:/.test(text))
    push({ kind: "loader", detail: "route loader (Route.useLoaderData)", needsMock: true });
  if (/\buseLoaderData\b/.test(text))
    push({ kind: "loader", detail: "useLoaderData()", needsMock: true });
  if (/\bexport\s+default\s+async\s+function\b/.test(text))
    push({
      kind: "loader",
      detail: "async server component (awaits data while rendering)",
      needsMock: true,
    });
  for (const m of text.matchAll(
    /\b(use[A-Z]\w*Store|useSelector|useAtom(?:Value)?|useContext)\s*\(/g,
  ))
    push({ kind: "store", detail: `${m[1]}()`, needsMock: true });
  for (const ref of importsOf(text)) {
    if (/^(react|vue|svelte|solid-js|preact)(\/|$)/.test(ref.from)) continue;
    if (DATA_PATH.test(ref.from))
      push({ kind: "import", detail: `${ref.names} from "${ref.from}"`, needsMock: false });
    else if (API_PATH.test(ref.from))
      push({ kind: "import", detail: `${ref.names} from "${ref.from}"`, needsMock: true });
  }
  return out;
}

/** A short sample of a data file: the first item of its first list, or its start. */
async function sampleOf(root: string, fromFile: string, spec: string): Promise<unknown> {
  let base: string | undefined;
  if (spec.startsWith(".")) base = join(root, dirname(fromFile), spec);
  else if (/^[@~#]\//.test(spec)) base = join(root, "src", spec.slice(2));
  if (!base) return undefined;
  for (const candidate of [
    base,
    ...[".json", ".ts", ".js", ".mjs", "/index.ts", "/index.js"].map((e) => base + e),
  ]) {
    let text: string;
    try {
      text = await readFile(candidate, "utf8");
    } catch {
      continue;
    }
    if (candidate.endsWith(".json")) {
      try {
        const data = JSON.parse(text) as unknown;
        const first = Array.isArray(data)
          ? data.slice(0, 2)
          : typeof data === "object" && data
            ? Object.fromEntries(
                Object.entries(data)
                  .map(([k, v]) => [k, Array.isArray(v) ? v.slice(0, 2) : v])
                  .slice(0, 12),
              )
            : data;
        const json = JSON.stringify(first);
        return json.length > MAX_SAMPLE_CHARS ? `${json.slice(0, MAX_SAMPLE_CHARS)}…` : first;
      } catch {
        return undefined;
      }
    }
    const start = text.search(/export\s+(?:const|default|let)\b/);
    if (start < 0) return undefined;
    const excerpt = text.slice(start, start + MAX_SAMPLE_CHARS);
    return excerpt.length < text.length - start ? `${excerpt}…` : excerpt;
  }
  return undefined;
}

const isSpecFile = (rel: string): boolean =>
  /(?:^|\/)(?:__tests__|__mocks__|fixtures)\/|\.(?:spec|test)\.[jt]sx?$/i.test(rel);

const OVERLAY_NAME_RE =
  /(Modal|Dialog|Drawer|Sheet|Popover|Dropdown|Tooltip|Toast|Lightbox|Overlay|CommandDialog)$/i;
const OPEN_PROP_RE = /^(?:is|has|default)?(?:open|visible|show|shown|expanded|modelValue)$/i;
const BOOL_TRUE_RE = /^(?:is|has|default)?(?:open|visible|show|shown|expanded|active|modelValue)$/i;

/** Parse a JS/TS object or array literal into plain JSON, dropping non-JSON function values. */
export function parseRelaxedJson(raw: string): unknown {
  const cleaned = stripComments(raw).trim();
  if (!cleaned || (!cleaned.startsWith("{") && !cleaned.startsWith("["))) return undefined;
  // Drop common mock function properties like `onClose: vi.fn(),` or `onClick: () => {},`.
  const noFns = cleaned
    .replace(
      /(?:^|(?<=[{,\n]))\s*["']?[A-Za-z_$][\w$-]*["']?\s*:\s*(?:(?:vi|jest|sinon)\.fn\([^)]*\)|(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*(?:\{[^{}]*\}|[^,}\n]*)|function\s*[A-Za-z_$]*\([^)]*\)\s*\{[^{}]*\}|undefined)\s*,?/g,
      "",
    )
    .replace(/([{,]\s*)([A-Za-z_$][\w$-]*)\s*:/g, '$1"$2":')
    .replace(/'((?:\\.|[^'\\])*)'/g, (_m, inner: string) =>
      JSON.stringify(inner.replace(/\\'/g, "'")),
    )
    .replace(/,(\s*[}\]])/g, "$1");
  try {
    return JSON.parse(noFns);
  } catch {
    return undefined;
  }
}

/** Extract top-level literal fixture declarations (`const mockProps = { ... }`) from a file. */
export function localFixtures(text: string): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const re = /(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)(?:\s*:\s*[^=]+)?\s*=\s*([[{])/g;
  for (const m of text.matchAll(re)) {
    const name = m[1] as string;
    const openIdx = (m.index ?? 0) + m[0].length - 1;
    const inner = balanced(text, openIdx);
    if (inner === undefined) continue;
    const open = text[openIdx] as string;
    const close = open === "{" ? "}" : "]";
    let candidate = `${open}${inner}${close}`;
    // Substitute previously parsed local fixture identifiers (e.g. `user: mockUser`).
    if (out.size > 0) {
      candidate = candidate.replace(
        /(:\s*)([A-Za-z_$][\w$]*)(\s*(?:[,}\n]|$))/g,
        (full, pre: string, id: string, post: string) =>
          out.has(id) ? `${pre}${JSON.stringify(out.get(id))}${post}` : full,
      );
    }
    const parsed = parseRelaxedJson(candidate);
    if (parsed !== undefined) out.set(name, parsed);
  }
  return out;
}

/** Enclosing `it("...", ...)` or `test("...", ...)` title for a character offset, if any. */
function enclosingTestName(text: string, offset: number): string | undefined {
  const before = text.slice(0, offset);
  let best: string | undefined;
  for (const m of before.matchAll(/\b(?:it|test)(?:\.(?:only|skip))?\s*\(\s*(['"`])([^'"`]+)\1/g)) {
    best = (m[2] as string).trim();
  }
  return best ? best.slice(0, 60) : undefined;
}

interface MatchedDiatomicSpec {
  name: string;
  label: string;
  description?: string;
  placeholder?: string;
  variants?: { intent?: string[]; size?: string[] };
}

/** Find a matching Diatomic workspace spec (diatomic/components/*.json) without loading the whole workspace. */
async function loadMatchingSpec(
  workspace: string,
  rel: string,
  name: string,
): Promise<MatchedDiatomicSpec | undefined> {
  const dir = join(workspace, "components");
  const files = await readdir(dir).catch(() => [] as string[]);
  const targetSlug = slugify(name);
  let bySlug: MatchedDiatomicSpec | undefined;
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    try {
      const raw = JSON.parse(await readFile(join(dir, file), "utf8")) as Record<string, unknown>;
      if (typeof raw.name !== "string" || typeof raw.label !== "string") continue;
      const source = raw.source as { file?: string; component?: string } | undefined;
      const candidate: MatchedDiatomicSpec = {
        name: raw.name,
        label: raw.label,
        ...(typeof raw.description === "string" ? { description: raw.description } : {}),
        ...(typeof raw.placeholder === "string" ? { placeholder: raw.placeholder } : {}),
        ...(raw.variants && typeof raw.variants === "object"
          ? { variants: raw.variants as { intent?: string[]; size?: string[] } }
          : {}),
      };
      if (source?.file === rel || source?.component === name) return candidate;
      if (!bySlug && slugify(raw.name) === targetSlug) bySlug = candidate;
    } catch {
      // Skip malformed spec files.
    }
  }
  return bySlug;
}

/** A literal attribute value, or the expression's source text. */
function attrValue(raw: string, fixtures?: Map<string, unknown>): unknown {
  const v = raw.trim();
  if (/^".*"$|^'.*'$/s.test(v)) return v.slice(1, -1);
  if (/^\{[\s\S]*\}$/.test(v)) {
    const inner = v.slice(1, -1).trim();
    if (/^(["'`])[^"'`$]*\1$/.test(inner)) return inner.slice(1, -1);
    if (/^-?\d+(\.\d+)?$/.test(inner)) return Number(inner);
    if (inner === "true" || inner === "false") return inner === "true";
    if (fixtures && /^[A-Za-z_$][\w$]*$/.test(inner) && fixtures.has(inner)) {
      return fixtures.get(inner);
    }
    if (/^[[{]/.test(inner)) {
      const parsed = parseRelaxedJson(inner);
      if (parsed !== undefined) return parsed;
    }
    return { expression: inner.slice(0, 160) };
  }
  return v;
}

/** The attributes of each `<Name …>` in a file. */
export function usagesIn(
  text: string,
  name: string,
  fixtures?: Map<string, unknown>,
): Array<{ line: number; index: number; props: Record<string, unknown> }> {
  const out: Array<{ line: number; index: number; props: Record<string, unknown> }> = [];
  const re = new RegExp(`<${name}(?=[\\s/>])`, "g");
  for (const m of text.matchAll(re)) {
    const start = (m.index ?? 0) + m[0].length;
    // Read to the tag's end, skipping over {…} expressions and strings.
    let i = start;
    let depth = 0;
    let quote: string | undefined;
    for (; i < text.length; i++) {
      const c = text[i] as string;
      if (quote) {
        if (c === quote) quote = undefined;
        continue;
      }
      if (depth > 0 && (c === '"' || c === "'" || c === "`")) quote = c;
      else if (depth === 0 && (c === '"' || c === "'")) quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (depth === 0 && c === ">") break;
    }
    const attrs = text.slice(start, i).replace(/\/\s*$/, "");
    const props: Record<string, unknown> = {};
    // Resolve JSX spreads like `{...defaultProps}` when fixture values are known.
    const attrRe =
      /(\{\s*\.\.\.\s*([A-Za-z_$][\w$]*)\s*\}|[:@]?[A-Za-z_$][\w$:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|\{))?)/g;
    let a: RegExpExecArray | null;
    // biome-ignore lint/suspicious/noAssignInExpressions: a plain scanner loop
    while ((a = attrRe.exec(attrs))) {
      const token = a[1] as string;
      if (token.startsWith("{...")) {
        const spreadName = a[2] as string;
        const spreadVal = fixtures?.get(spreadName);
        if (spreadVal && typeof spreadVal === "object" && !Array.isArray(spreadVal)) {
          Object.assign(props, spreadVal as Record<string, unknown>);
        }
        continue;
      }
      const eq = token.indexOf("=");
      let key = (eq >= 0 ? token.slice(0, eq) : token).trim();
      let raw = eq >= 0 ? token.slice(eq + 1).trim() : undefined;
      if (raw === "{") {
        const braceIdx = a.index + token.lastIndexOf("{");
        const body = balanced(attrs, braceIdx) ?? "";
        raw = `{${body}}`;
        attrRe.lastIndex = braceIdx + body.length + 2;
      }
      if (key.startsWith("@") || key.startsWith("on:") || /^on[A-Z]/.test(key) || key === "key")
        continue;
      if (key.startsWith(":")) {
        key = key.slice(1);
        raw = raw ? `{${raw.slice(1, -1)}}` : raw;
      }
      props[key] = raw === undefined ? true : attrValue(raw, fixtures);
    }
    out.push({
      line: text.slice(0, m.index).split("\n").length,
      index: m.index ?? 0,
      props,
    });
  }
  return out;
}

const isExpression = (v: unknown): v is { expression: string } =>
  typeof v === "object" && v !== null && "expression" in v;

/** Resolve a relative or alias import path to an existing source file. */
async function resolveSourceFile(
  root: string,
  fromFile: string,
  spec: string,
): Promise<string | undefined> {
  let base: string | undefined;
  if (spec.startsWith(".")) base = join(root, dirname(fromFile), spec);
  else if (/^[@~#]\//.test(spec)) base = join(root, "src", spec.slice(2));
  if (!base) return undefined;
  for (const candidate of [
    base,
    ...[".ts", ".tsx", ".d.ts", ".js", ".mjs", ".json", "/index.ts", "/index.tsx", "/index.js"].map(
      (e) => base + e,
    ),
  ]) {
    try {
      await readFile(candidate, "utf8");
      return candidate;
    } catch {
      // Try next extension.
    }
  }
  return undefined;
}

/** Find a named interface/type definition in the file or in its relative/alias imports. */
async function resolveImportedTypes(
  root: string,
  rel: string,
  text: string,
  typeNames: Iterable<string>,
): Promise<Map<string, PropNeed[]>> {
  const found = new Map<string, PropNeed[]>();
  const wanted = new Set([...typeNames].filter((n) => /^[A-Z][\w$]*$/.test(n)));
  if (!wanted.size) return found;
  for (const name of wanted) {
    const local = namedType(text, name);
    if (local) {
      found.set(name, typeMembers(local));
      wanted.delete(name);
    }
  }
  if (!wanted.size) return found;
  for (const ref of importsOf(text)) {
    if (!wanted.size) break;
    if (/^(react|vue|svelte|solid-js|preact)(\/|$)/.test(ref.from)) continue;
    const hitNames = [...wanted].filter((n) => new RegExp(`\\b${n}\\b`).test(ref.names));
    if (!hitNames.length) continue;
    const file = await resolveSourceFile(root, rel, ref.from);
    if (!file || file.endsWith(".json")) continue;
    const content = await readFile(file, "utf8").catch(() => "");
    if (!content) continue;
    for (const name of hitNames) {
      const body = namedType(content, name);
      if (body) {
        found.set(name, typeMembers(body));
        wanted.delete(name);
      }
    }
  }
  return found;
}

/** A plain placeholder for a prop, from its type and name. */
function placeholder(
  p: PropNeed,
  sample?: unknown,
  knownTypes?: Map<string, PropNeed[]>,
  depth = 0,
): unknown {
  if (depth > 2) return undefined;
  const t = (p.type ?? "").replace(/\s+/g, " ").trim();
  if (/^(string|"[^"]*"( \| "[^"]*")*)$/.test(t)) {
    const literal = /^"([^"]*)"/.exec(t)?.[1];
    if (literal !== undefined) return literal;
    if (/url|src|href|image|avatar/i.test(p.name))
      return "https://picsum.photos/seed/diatomic/800/600";
    if (/email/i.test(p.name)) return "alex@example.com";
    if (/^(title|heading)$/i.test(p.name)) return "Confirm action";
    if (/^(description|subtitle|message|body)$/i.test(p.name))
      return "Review the details below before continuing.";
    if (/^(name|author|username)$/i.test(p.name)) return "Alex Rivera";
    if (/^status$/i.test(p.name)) return "active";
    if (/^(price|amount)$/i.test(p.name)) return "$49";
    if (/date|at$/i.test(p.name)) return "2026-01-15";
    return `Sample ${p.name}`;
  }
  if (/^number$/.test(t)) {
    if (/^(price|amount)$/i.test(p.name)) return 49;
    if (/^(count|total)$/i.test(p.name)) return 12;
    if (/^(progress|percent|percentage)$/i.test(p.name)) return 65;
    return 3;
  }
  if (/^boolean$/.test(t)) return BOOL_TRUE_RE.test(p.name);
  if (/\[\]$|^Array</.test(t) && Array.isArray(sample)) return sample;
  const itemType = /^([\w$]+)\[\]$/.exec(t)?.[1] ?? /^Array<([\w$]+)>$/.exec(t)?.[1];
  if (itemType && knownTypes?.has(itemType)) {
    const item = objectPlaceholder(knownTypes.get(itemType) ?? [], knownTypes, depth + 1);
    return item ? [item] : undefined;
  }
  if (knownTypes?.has(t)) {
    return objectPlaceholder(knownTypes.get(t) ?? [], knownTypes, depth + 1);
  }
  if (t.startsWith("{") && t.endsWith("}")) {
    return objectPlaceholder(typeMembers(t.slice(1, -1)), knownTypes, depth + 1);
  }
  return undefined;
}

function objectPlaceholder(
  members: PropNeed[],
  knownTypes?: Map<string, PropNeed[]>,
  depth = 0,
): Record<string, unknown> | undefined {
  if (!members.length) return undefined;
  const out: Record<string, unknown> = {};
  for (const m of members) {
    const val = placeholder(m, undefined, knownTypes, depth);
    if (val !== undefined) out[m.name] = val;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Everything the preview needs to render a component or page with realistic data. */
export async function inferDataNeeds(
  projectRoot: string,
  file: string,
  options: { component?: string; workspace?: string } = {},
): Promise<DataNeeds> {
  const rel = file.replace(/^\.\//, "").split(sep).join("/");
  if (rel.startsWith("/") || rel.split("/").includes(".."))
    throw new Error("file must be relative to the project, inside it");
  let text: string;
  try {
    text = await readFile(join(projectRoot, rel), "utf8");
  } catch {
    throw new Error(`Can't read ${rel}. Pass the component's file, relative to the project.`);
  }
  const name = componentName(text, rel, options.component);
  const props = propsOf(text, name);
  const referencedTypes = props.flatMap((p) => (p.type ?? "").match(/[A-Z][\w$]*/g) ?? []);
  const knownTypes = await resolveImportedTypes(projectRoot, rel, text, referencedTypes);
  const reads = routeReads(text);
  const page = pageOf(rel);
  for (const m of page?.route.matchAll(/\[(?:\.\.\.)?(\w+)\]/g) ?? []) {
    if (!reads.params.includes(m[1] as string)) reads.params.push(m[1] as string);
  }
  const sources = dataSources(text);
  for (const s of sources)
    if (s.kind === "import" && !s.needsMock) {
      const spec = /from "([^"]+)"$/.exec(s.detail)?.[1];
      const sample = spec ? await sampleOf(projectRoot, rel, spec) : undefined;
      if (sample !== undefined) s.sample = sample;
    }

  // How the app and its tests/specs render it. Matching sibling/stem spec files come first,
  // then other test/spec files, then general app usages.
  const stem = basename(rel, extname(rel)).toLowerCase();
  const priorityOf = (r: string): number => {
    if (isSpecFile(r)) {
      const b = basename(r)
        .toLowerCase()
        .replace(/\.(?:spec|test)\.[^.]+$/, "")
        .replace(/\.[^.]+$/, "");
      return b === stem ? 0 : 1;
    }
    return 2;
  };
  const usages: Usage[] = [];
  const specUsages: Usage[] = [];
  const specExamples: ComponentExample[] = [];
  const seenSpecNames = new Set<string>();
  const files = (await walk(projectRoot, MAX_FILES))
    .map((abs) => ({ abs, r: relative(projectRoot, abs).split(sep).join("/") }))
    .filter(({ r }) => r !== rel && SOURCE_EXT.test(r))
    .sort((a, b) => priorityOf(a.r) - priorityOf(b.r) || a.r.localeCompare(b.r));

  for (const { abs, r } of files) {
    if (usages.length >= 8 && specUsages.length >= 8) break;
    const spec = isSpecFile(r);
    if (spec && specUsages.length >= 8) continue;
    if (!spec && usages.length >= 8) continue;
    let other: string;
    try {
      other = await readFile(abs, "utf8");
    } catch {
      continue;
    }
    if (!other.includes(`<${name}`)) continue;
    const imports = importsOf(other);
    const fixtures = spec ? localFixtures(other) : undefined;
    for (const u of usagesIn(other, name, fixtures)) {
      const from: NonNullable<Usage["from"]> = {};
      for (const [key, v] of Object.entries(u.props)) {
        // {tasks} or {data.items}: follow the identifier to the file it's imported from.
        const id = isExpression(v)
          ? /^([A-Za-z_$][\w$]*)(?:\.[\w$.]+)?$/.exec(v.expression)?.[1]
          : undefined;
        const ref = id
          ? imports.find((i) => new RegExp(`(^|[{\\s,])${id}([\\s,}]|$)`).test(i.names))
          : undefined;
        if (!ref || /^(react|vue|svelte|solid-js|preact)(\/|$)/.test(ref.from)) continue;
        const sample = await sampleOf(projectRoot, r, ref.from);
        from[key] = { import: ref.from, ...(sample !== undefined ? { sample } : {}) };
      }
      const entry: Usage = {
        at: `${r}:${u.line}`,
        props: u.props,
        ...(Object.keys(from).length ? { from } : {}),
      };
      if (spec) {
        if (specUsages.length < 8) specUsages.push(entry);
        const concrete: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(u.props)) {
          if (!isExpression(v)) concrete[k] = v;
        }
        if (specExamples.length < 6 && Object.keys(concrete).length > 0) {
          const exName =
            enclosingTestName(other, u.index) ?? `Spec case ${specExamples.length + 1}`;
          const key = `${exName}:${JSON.stringify(concrete)}`;
          if (!seenSpecNames.has(key)) {
            seenSpecNames.add(key);
            specExamples.push({ name: exName, props: concrete });
          }
        }
      } else if (usages.length < 8) {
        usages.push(entry);
      }
    }
  }

  const allUsages = [...specUsages, ...usages].slice(0, 8);
  const diatomicSpec = options.workspace
    ? await loadMatchingSpec(options.workspace, rel, name)
    : undefined;

  const saved =
    (options.workspace ? await loadExamples(options.workspace) : []).find(
      (s) => s.file === rel && (s.component ?? undefined) === (options.component ?? undefined),
    )?.examples ?? [];

  // Pull concrete values from a matching Diatomic spec by prop name.
  const specPropValue = (propName: string): unknown => {
    if (!diatomicSpec) return undefined;
    if (/^(label|title|heading)$/i.test(propName)) return diatomicSpec.label;
    if (/^(description|body|helperText|subtitle)$/i.test(propName) && diatomicSpec.description)
      return diatomicSpec.description;
    if (/^placeholder$/i.test(propName) && diatomicSpec.placeholder)
      return diatomicSpec.placeholder;
    if (/^(variant|intent)$/i.test(propName) && diatomicSpec.variants?.intent?.[0])
      return diatomicSpec.variants.intent[0];
    if (/^size$/i.test(propName) && diatomicSpec.variants?.size?.[0])
      return diatomicSpec.variants.size[0];
    return undefined;
  };

  // Draft priority: test/spec usages & fixtures -> Diatomic spec -> app usages & data files -> smart placeholders.
  const dataSample = sources.find((s) => s.sample !== undefined)?.sample;
  const draftProps: Record<string, unknown> = {};
  const missing: string[] = [];
  let usedTestSpec = false;
  let usedDiatomicSpec = false;
  let usedAppUsage = false;

  for (const p of props) {
    if (p.name === "children" || p.name === "class" || p.name === "className") continue;
    const specLiteral = specUsages
      .map((u) => u.props[p.name])
      .find((v) => v !== undefined && !isExpression(v));
    const fromDiatomic = specPropValue(p.name);
    const appLiteral = usages
      .map((u) => u.props[p.name])
      .find((v) => v !== undefined && !isExpression(v));
    // A JSON data file the app or test passes in is real data: use it as is.
    const imported = allUsages
      .map((u) => u.from?.[p.name]?.sample)
      .find((v) => v !== undefined && typeof v !== "string");
    const inferred = placeholder(p, dataSample, knownTypes);

    let value: unknown;
    if (specLiteral !== undefined) {
      value = specLiteral;
      usedTestSpec = true;
    } else if (fromDiatomic !== undefined) {
      value = fromDiatomic;
      usedDiatomicSpec = true;
    } else if (appLiteral !== undefined) {
      value = appLiteral;
      usedAppUsage = true;
    } else if (imported !== undefined) {
      value = imported;
      usedAppUsage = true;
    } else {
      value = inferred;
    }

    if (value !== undefined) draftProps[p.name] = value;
    else if (!p.optional) {
      const passed = allUsages.map((u) => u.props[p.name]).find(isExpression);
      const origin = allUsages.map((u) => u.from?.[p.name]).find(Boolean);
      missing.push(
        `prop ${p.name}${p.type ? ` (${p.type})` : ""}${passed ? `: the app passes {${passed.expression}}` : ""}${origin ? ` from "${origin.import}"` : ""}${typeof origin?.sample === "string" ? `, which starts:\n  ${origin.sample.replace(/\n/g, "\n  ")}` : ""}`,
      );
    }
  }

  const openProp = props.find((p) => OPEN_PROP_RE.test(p.name))?.name;
  const isOverlay = OVERLAY_NAME_RE.test(name) || Boolean(openProp);
  if (isOverlay && !page) {
    const key = openProp ?? "open";
    if (draftProps[key] === undefined || draftProps[key] === false) draftProps[key] = true;
  }

  const route: ExampleRoute = {};
  if (page) {
    let path = page.route;
    const params: Record<string, string> = {};
    for (const p of reads.params) {
      const value = `example-${p}`;
      params[p] = value;
      path = path.replace(new RegExp(`\\[(?:\\.\\.\\.)?${p}\\]`), value);
    }
    route.path = path;
    if (Object.keys(params).length) route.params = params;
  } else if (reads.params.length) {
    route.params = Object.fromEntries(reads.params.map((p) => [p, `example-${p}`]));
  }
  if (reads.query.length)
    route.query = Object.fromEntries(reads.query.map((q) => [q, `example-${q}`]));
  if (reads.params.length)
    missing.push(
      `route params ${reads.params.join(", ")}: use real ids or slugs from the app's data`,
    );
  for (const s of sources.filter((x) => x.needsMock))
    missing.push(
      `${s.kind} ${s.detail}: the preview makes no network calls, so pass the data as props or mock it in diatomic/preview.tsx`,
    );

  const defaultChildren = props.some((p) => p.name === "children")
    ? (diatomicSpec?.label ?? name)
    : undefined;
  const primaryDraft: ComponentExample = {
    name: page ? `${page.route} with sample data` : isOverlay ? "Open" : "Sample data",
    ...(Object.keys(draftProps).length ? { props: draftProps } : {}),
    ...(defaultChildren !== undefined ? { children: defaultChildren } : {}),
    ...(Object.keys(route).length ? { route } : {}),
  };

  const drafts: ComponentExample[] =
    specExamples.length > 0 && !page
      ? specExamples.map((ex) => ({
          ...ex,
          props: {
            ...draftProps,
            ...(ex.props ?? {}),
            ...(isOverlay ? { [openProp ?? "open"]: true } : {}),
          },
          ...(defaultChildren !== undefined ? { children: ex.children ?? defaultChildren } : {}),
        }))
      : [primaryDraft];

  const mockSource: DataNeeds["mockSource"] = saved.length
    ? "saved"
    : usedTestSpec || specExamples.length > 0
      ? "test-spec"
      : usedDiatomicSpec
        ? "diatomic-spec"
        : usedAppUsage
          ? "app-usage"
          : "inferred";

  return {
    file: rel,
    component: name,
    ...(page ? { route: page.route } : {}),
    props,
    params: reads.params,
    query: reads.query,
    sources,
    usages: allUsages,
    saved,
    draft: drafts[0] as ComponentExample,
    drafts,
    mockSource,
    ...(isOverlay ? { isOverlay: true } : {}),
    missing,
  };
}

/** A readable summary of what a component needs, for a model. */
export function describeDataNeeds(needs: DataNeeds): string {
  const lines = [`${needs.component} (${needs.file})${needs.route ? `, page ${needs.route}` : ""}`];
  lines.push(
    needs.props.length
      ? `Props: ${needs.props.map((p) => `${p.name}${p.optional ? "?" : ""}${p.type ? `: ${p.type.replace(/\s+/g, " ")}` : ""}`).join("; ")}`
      : "Props: none found",
  );
  if (needs.params.length) lines.push(`Route params: ${needs.params.join(", ")}`);
  if (needs.query.length) lines.push(`Query values: ${needs.query.join(", ")}`);
  if (needs.sources.length) {
    lines.push("Data:");
    for (const s of needs.sources)
      lines.push(
        `- ${s.kind}: ${s.detail}${s.needsMock ? " (needs a mock)" : ""}${s.sample !== undefined ? `\n  sample: ${typeof s.sample === "string" ? s.sample : JSON.stringify(s.sample)}` : ""}`,
      );
  }
  if (needs.usages.length) {
    lines.push("How the app renders it:");
    for (const u of needs.usages)
      lines.push(
        `- ${u.at}: ${
          Object.entries(u.props)
            .map(([k, v]) => `${k}=${isExpression(v) ? `{${v.expression}}` : JSON.stringify(v)}`)
            .join(" ") || "(no props)"
        }${
          u.from
            ? ` (${Object.entries(u.from)
                .map(([k, f]) => `${k} from "${f.import}"`)
                .join(", ")})`
            : ""
        }`,
      );
  }
  if (needs.saved.length)
    lines.push(`Saved examples: ${needs.saved.map((e) => e.name).join(", ")}`);
  lines.push(`Draft source: ${needs.mockSource}${needs.isOverlay ? " (overlay/modal)" : ""}`);
  lines.push("", `Draft example: ${JSON.stringify(needs.draft)}`);
  if (needs.drafts.length > 1) {
    lines.push(`Additional spec-derived examples (${needs.drafts.length - 1}):`);
    for (const d of needs.drafts.slice(1)) lines.push(`- ${JSON.stringify(d)}`);
  }
  if (needs.missing.length) {
    lines.push("Still to fill in:");
    for (const m of needs.missing) lines.push(`- ${m}`);
  }
  lines.push(
    "",
    "Refine the draft with real values from the app's data (read the files above), then save it with component_examples_save.",
  );
  return lines.join("\n");
}
