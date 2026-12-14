/**
 * Example data for the project's own components and pages: the props (and route, and slot
 * text) a frame renders them with, when they need data to show anything. Kept in the
 * workspace (diatomic/examples/), never in the project's source, so the agent can mock data
 * without touching the app.
 */

import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface ExampleRoute {
  /** The URL path, e.g. "/album/vancouver". */
  path?: string;
  /** Route params, e.g. { album: "vancouver" }. */
  params?: Record<string, string>;
  /** Query string values, e.g. { session_id: "cs_test" }. */
  query?: Record<string, string>;
}

export interface ComponentExample {
  /** Shown under the example, e.g. "Landscape photo". */
  name: string;
  /** Props to render the component with. Plain JSON. */
  props?: Record<string, unknown>;
  /** Text for the default slot or children. Default: the component's name. */
  children?: string;
  /** Where the router says the frame is. The first example's route applies to the frame. */
  route?: ExampleRoute;
}

export interface ExampleSet {
  /** The component's file, relative to the project, e.g. "src/components/Gallery.vue". */
  file: string;
  /** The export in that file, when it isn't the file's main one. */
  component?: string;
  examples: ComponentExample[];
}

export const EXAMPLES_DIR = "examples";
const MAX_EXAMPLES = 24;
const MAX_BYTES = 64 * 1024;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function strings(
  value: unknown,
  field: string,
  problems: string[],
): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || Object.values(value).some((v) => typeof v !== "string")) {
    problems.push(`${field} must be an object of strings`);
    return undefined;
  }
  return value as Record<string, string>;
}

/** Check an example set and drop what's empty. Throws listing every problem, for a model to fix. */
export function normalizeExamples(input: unknown): ExampleSet {
  const problems: string[] = [];
  if (!isRecord(input)) throw new Error("Examples must be an object with file and examples");
  const file = typeof input.file === "string" ? input.file.trim().replace(/^\.\//, "") : "";
  if (!file) problems.push("file is required: the component's file, relative to the project");
  else if (file.startsWith("/") || file.split(/[\\/]/).includes(".."))
    problems.push("file must be relative to the project, inside it");
  const component =
    typeof input.component === "string" && input.component.trim()
      ? input.component.trim()
      : undefined;
  const list = input.examples;
  if (!Array.isArray(list)) problems.push("examples must be a list (empty to remove them)");
  else if (list.length > MAX_EXAMPLES) problems.push(`at most ${MAX_EXAMPLES} examples`);
  const examples: ComponentExample[] = [];
  for (const [i, raw] of (Array.isArray(list) ? list : []).entries()) {
    if (!isRecord(raw)) {
      problems.push(`examples[${i}] must be an object`);
      continue;
    }
    const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 60) : "";
    if (!name) problems.push(`examples[${i}].name is required`);
    if (raw.props !== undefined && !isRecord(raw.props))
      problems.push(`examples[${i}].props must be an object`);
    if (raw.children !== undefined && typeof raw.children !== "string")
      problems.push(`examples[${i}].children must be text`);
    let route: ExampleRoute | undefined;
    if (raw.route !== undefined) {
      if (!isRecord(raw.route)) problems.push(`examples[${i}].route must be an object`);
      else {
        const path = raw.route.path;
        if (path !== undefined && (typeof path !== "string" || !path.startsWith("/")))
          problems.push(`examples[${i}].route.path must start with "/"`);
        const params = strings(raw.route.params, `examples[${i}].route.params`, problems);
        const query = strings(raw.route.query, `examples[${i}].route.query`, problems);
        route = {
          ...(typeof path === "string" ? { path } : {}),
          ...(params ? { params } : {}),
          ...(query ? { query } : {}),
        };
      }
    }
    examples.push({
      name,
      ...(isRecord(raw.props) ? { props: raw.props } : {}),
      ...(typeof raw.children === "string" ? { children: raw.children.slice(0, 500) } : {}),
      ...(route ? { route } : {}),
    });
  }
  const set: ExampleSet = { file, ...(component ? { component } : {}), examples };
  if (JSON.stringify(set).length > MAX_BYTES)
    problems.push(`examples are too large (over ${MAX_BYTES / 1024} KB): keep the mock data small`);
  if (problems.length > 0) throw new Error(`Invalid examples: ${problems.join("; ")}`);
  return set;
}

/** The file an example set is saved in: one per component. */
function fileName(set: Pick<ExampleSet, "file" | "component">): string {
  const base = `${set.file}${set.component ? `--${set.component}` : ""}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
  return `${base || "component"}.json`;
}

/** Save a component's examples; an empty list removes them. */
export async function saveExamples(
  root: string,
  input: unknown,
): Promise<{ path: string; set: ExampleSet; removed: boolean }> {
  const set = normalizeExamples(input);
  const dir = join(root, EXAMPLES_DIR);
  const path = join(dir, fileName(set));
  if (set.examples.length === 0) {
    await rm(path, { force: true });
    return { path, set, removed: true };
  }
  await mkdir(dir, { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(set, null, 2)}\n`, "utf8");
  await rename(tmp, path);
  return { path, set, removed: false };
}

/** Every saved example set. Files that don't parse are skipped. */
export async function loadExamples(root: string): Promise<ExampleSet[]> {
  const dir = join(root, EXAMPLES_DIR);
  const names = await readdir(dir).catch(() => [] as string[]);
  const out: ExampleSet[] = [];
  for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
    try {
      out.push(normalizeExamples(JSON.parse(await readFile(join(dir, name), "utf8"))));
    } catch {
      // A broken file: skipped, so one bad file doesn't hide every other example.
    }
  }
  return out;
}
