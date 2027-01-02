import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  addComment,
  BRAND_CATEGORIES,
  BRAND_SOURCES,
  type BrandGuidelines,
  COMPONENT_SPEC_SCHEMA,
  changeSource,
  checkBrandCompliance,
  checkComponent,
  describeBrand,
  describeContext,
  describeDataNeeds,
  describeEdits,
  describeMocksReport,
  describeScan,
  flagPrototype,
  generateMocks,
  importProject,
  inferBrand,
  inferDataNeeds,
  loadBrand,
  loadRules,
  loadSelections,
  loadWorkspace,
  matchPrototype,
  mergeBrand,
  type SourceChange,
  saveBrand,
  saveComponent,
  saveExamples,
  saveTheme,
  scanContext,
  scanProject,
  slugify as specSlugify,
  studyBrandSource,
  THEME_SCHEMA,
  type Theme,
  type Thresholds,
  tokensFor,
  unflagPrototype,
  updateComment,
  WCAG_AA,
} from "@diatomic-app/design";
import type { AgentTool, ToolResult } from "../types.js";
import { text } from "./paths.js";
import { createSpecTools } from "./spec-tools.js";

export interface DesignToolOptions {
  /** Workspace folder (…/diatomic). Without it, only the stateless tools are offered. */
  workspace?: string;
  /** URL of a running preview, to link from results. */
  previewUrl?: () => string | undefined;
  /** The project the workspace belongs to, scanned by project_scan. Default: the workspace's parent. */
  projectRoot?: string;
  /** Called after a tool changes the workspace, e.g. to start the preview the first time. */
  onWorkspaceChange?: () => Promise<void> | void;
  /** Open and focus one or more component frames in the live preview canvas. */
  onFocus?: (target: {
    slug?: string;
    file?: string;
    component?: string;
  }) => Promise<string[] | undefined> | string[] | undefined;
}

function slugify(file: string, component?: string): string {
  const base = file.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const extra = component ? `--${component.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` : "";
  return (base + extra).replace(/(^-+|-+$)/g, "");
}

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
  idempotentHint: true,
};
const WRITES = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
  idempotentHint: true,
};

const SAVE = {
  type: "boolean" as const,
  description: "Save the guidelines, if the project has none yet",
};

function json(value: unknown, extra = ""): ToolResult {
  return { ...text(`${JSON.stringify(value)}${extra}`), details: value };
}

const previewLine = (options: DesignToolOptions, slug?: string) => {
  const url = options.previewUrl?.();
  return url ? `\n\nPreview: ${url}${slug ? `#${slug}` : ""}` : "";
};

/** Resolve the theme: the inline one if given, else the workspace's, else the default. */
async function themeFor(
  options: DesignToolOptions,
  inline?: Partial<Theme>,
): Promise<Partial<Theme>> {
  if (inline) return inline;
  if (options.workspace) return (await loadWorkspace(options.workspace)).theme;
  return {};
}

/** The workspace's rule-set thresholds (diatomic/rules/), or WCAG AA without a workspace. */
async function rulesFor(options: DesignToolOptions): Promise<Thresholds> {
  return options.workspace ? (await loadRules(options.workspace)).thresholds : WCAG_AA;
}

/** Look up a saved component by name or slug. */
async function savedSpec(options: DesignToolOptions, name: string) {
  if (!options.workspace) throw new Error("No workspace: pass the spec inline");
  const ws = await loadWorkspace(options.workspace);
  const key = name.toLowerCase();
  const found = ws.components.find(
    (c) => c.spec && (c.spec.slug === key || c.spec.name.toLowerCase() === key),
  );
  if (!found?.spec)
    throw new Error(
      `No saved component named ${name}. Saved: ${ws.components.map((c) => c.spec?.name ?? c.file).join(", ") || "none"}`,
    );
  return found.spec;
}

/**
 * Write exported files under diatomic/export/, or directly into a project directory when `outDir`
 * is given. Returns their paths, relative to the project.
 */
async function saveExport(
  root: string,
  project: string,
  files: Record<string, string>,
  outDir?: string,
) {
  let targetRoot = join(root, "export");
  if (outDir?.trim()) {
    const resolvedProject = resolve(project);
    const candidate = resolve(resolvedProject, outDir.trim());
    const rel = relative(resolvedProject, candidate);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      throw new Error(`outDir must be inside the project: ${outDir}`);
    }
    targetRoot = candidate;
  }
  const saved: string[] = [];
  for (const [file, body] of Object.entries(files)) {
    const path = join(targetRoot, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${body.trimEnd()}\n`);
    saved.push(relative(project, path));
  }
  return saved;
}

export function createComponentTools(options: DesignToolOptions = {}): AgentTool[] {
  const tools: AgentTool<never>[] = createSpecTools({
    theme: (inline) => themeFor(options, inline),
    rules: () => rulesFor(options),
    savedSpec: (name) => savedSpec(options, name),
    previewLine: (slug) => previewLine(options, slug),
    ...(options.workspace
      ? {
          savedSpecs: async () =>
            (await loadWorkspace(options.workspace as string)).components.flatMap((c) =>
              c.spec ? [c.spec] : [],
            ),
          saveExport: (files, outDir) =>
            saveExport(
              options.workspace as string,
              options.projectRoot ?? dirname(options.workspace as string),
              files,
              outDir,
            ),
        }
      : {}),
  }) as AgentTool<never>[];

  if (options.workspace) {
    const root = options.workspace;
    const project = options.projectRoot ?? dirname(root);
    // Saved here, guidelines don't pass through the model, which would type them all out again.
    const saveNew = async (guidelines: BrandGuidelines, extra = ""): Promise<ToolResult> => {
      if (await loadBrand(root))
        throw new Error(
          "The project already has brand guidelines, so these weren't saved. Read them with brand_get, and change them with brand_write and merge.",
        );
      const { brand } = await saveBrand(root, guidelines);
      await options.onWorkspaceChange?.();
      return {
        ...text(
          `Saved to diatomic/brand.json and brand.md.\n${describeBrand(brand)}${extra}${previewLine(options)}`,
        ),
        details: { rules: brand.rules.length },
      };
    };
    tools.push(
      {
        name: "project_scan",
        label: "Scan project",
        description:
          "Scan the project's source for its existing design system: design tokens (CSS variables, Tailwind @theme and config, SCSS variables, DTCG token files) and components (React, Vue, Svelte, Solid, Preact) with their variant props. Returns the frameworks, the theme it infers and the components' names and files. Pass search to get only the components you need, with their variants. Reads files only; changes nothing.",
        annotations: READ_ONLY,
        parameters: {
          type: "object",
          properties: {
            search: {
              type: "string",
              description: "Only components whose name or file contains this",
            },
          },
          additionalProperties: false,
        },
        async execute(_id, args: { search?: string }) {
          const scan = await scanProject(project);
          const wanted = args.search?.trim().toLowerCase();
          if (wanted)
            scan.components = scan.components.filter((c) =>
              `${c.name} ${c.file}`.toLowerCase().includes(wanted),
            );
          return {
            ...text(describeScan(scan, { components: true, props: Boolean(wanted) })),
            details: {
              theme: scan.theme,
              themeSources: scan.themeSources,
              components: scan.components,
            },
          };
        },
      } as AgentTool<never>,
      {
        name: "project_context",
        label: "Read project context",
        description:
          "List the project's pages (Next.js app/ and pages/ routes, or a routes/ folder) with their files, and its docs (README, docs/, design and contributing guides, MDX) with a title and the start of each. Call it before building UI in a project: read the pages closest to what you're building to reuse their components, layout and patterns, and read the docs that set rules. The live preview renders the pages too. Reads files only; changes nothing.",
        annotations: READ_ONLY,
        parameters: {
          type: "object",
          properties: {
            search: {
              type: "string",
              description: "Only pages and docs whose route, file or title contains this",
            },
          },
          additionalProperties: false,
        },
        async execute(_id, args: { search?: string }) {
          const context = await scanContext(project);
          return { ...text(describeContext(context, args.search)), details: context };
        },
      } as AgentTool<never>,
      {
        name: "project_import",
        label: "Import project tokens",
        description:
          "Scan the project and save its design tokens as the diatomic/ workspace theme, so components you design with component_save match the project. The project's own components aren't copied: the live preview renders them from source with the project's CSS. To change one of them, edit its source file.",
        annotations: WRITES,
        executionMode: "sequential",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          const result = await importProject(project, root);
          await options.onWorkspaceChange?.();
          const lines = [
            // project_scan lists the components: this is about the theme.
            describeScan(result.scan, { components: false }),
            "",
            `Saved the theme.${result.removed.length ? ` Removed stand-ins from an older import: ${result.removed.join(", ")}.` : ""}`,
          ];
          return {
            ...text(`${lines.join("\n")}${previewLine(options)}`),
            details: { theme: result.theme, removed: result.removed },
          };
        },
      } as AgentTool<never>,
      {
        name: "source_change",
        label: "Change source",
        description:
          'Make a change across the project\'s source files in one call, without reading or rewriting them: set a CSS variable ({token: "--radius", value: "0.75rem"}), or replace text everywhere it occurs ({find: "rounded-md", replace: "rounded-lg", files: "src/components/**/*.tsx"}). Use it for token, colour, spacing, radius and class changes, renames, and any edit that repeats. If one change doesn\'t fit, nothing is written. Returns the files and lines it changed.',
        annotations: { ...WRITES, idempotentHint: false },
        executionMode: "sequential",
        parameters: {
          type: "object",
          properties: {
            changes: {
              type: "array",
              description: "Changes, made in order",
              items: {
                type: "object",
                properties: {
                  token: { type: "string", description: "CSS variable to set" },
                  value: { type: "string", description: "The variable's new value" },
                  scope: {
                    type: "string",
                    description: "Rule the variable is in, if several set it, e.g. .dark",
                  },
                  find: { type: "string", description: "Exact text to replace, everywhere" },
                  replace: { type: "string", description: "Replacement text" },
                  regex: { type: "boolean", description: "find is a JavaScript regex; $1 works" },
                  files: {
                    type: "string",
                    description: "File, folder or glob. Default: all code and styles",
                  },
                },
                additionalProperties: false,
              },
            },
            dryRun: { type: "boolean", description: "Only report what would change" },
          },
          required: ["changes"],
          additionalProperties: false,
        },
        async execute(_id, args: { changes: SourceChange[]; dryRun?: boolean }) {
          const edits = await changeSource(project, args.changes, { dryRun: args.dryRun === true });
          return { ...text(describeEdits(edits, args.dryRun)), details: { edits } };
        },
      } as AgentTool<never>,
    );
    tools.push(
      {
        name: "component_list",
        label: "List components",
        description:
          "List the components saved in the project's diatomic/ workspace, with the theme and any accessibility findings.",
        annotations: READ_ONLY,
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          const ws = await loadWorkspace(root);
          const components = ws.components.map((c) => {
            const slug = c.spec?.slug ?? c.file.replace(/\.json$/, "");
            const proto = matchPrototype(
              {
                slug,
                ...(c.spec?.source?.file ? { file: c.spec.source.file } : {}),
                name: c.spec?.name ?? c.file,
              },
              ws.prototypes,
            );
            return {
              name: c.spec?.name,
              file: `diatomic/components/${c.file}`,
              kind: c.spec?.kind,
              ...(proto ? { prototype: true } : {}),
              ...(c.error ? { error: c.error } : {}),
              problems: c.findings.filter((f) => f.severity === "error").length,
            };
          });
          return json(
            {
              theme: ws.theme,
              ruleSets: ws.rules.sets.map((r) => r.name),
              thresholds: ws.rules.thresholds,
              components,
              ...(ws.prototypes.length ? { prototypes: ws.prototypes } : {}),
            },
            previewLine(options),
          );
        },
      } as AgentTool<never>,
      {
        name: "prototype_flag",
        label: "Flag prototype",
        description:
          "Flag or unflag a component as a prototype so it appears in the preview's Prototypes section, separate from production components. Pass a component name, slug, or relative source file path; set prototype: false to remove the flag once it's ready.",
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        executionMode: "sequential",
        parameters: {
          type: "object",
          properties: {
            component: {
              type: "string",
              description:
                "Component name, slug, or relative source file path (e.g. 'PricingCard', 'pricing-card', or 'src/components/PricingCard.tsx').",
            },
            prototype: {
              type: "boolean",
              description: "True to mark as a prototype (default), false to remove the flag.",
            },
            file: {
              type: "string",
              description: "Relative source file path, if `component` is a name or slug.",
            },
            note: {
              type: "string",
              description: "Optional short note describing what is being prototyped.",
            },
          },
          required: ["component"],
          additionalProperties: false,
        },
        async execute(
          _id,
          args: { component: string; prototype?: boolean; file?: string; note?: string },
        ) {
          const isProto = args.prototype !== false;
          const raw = args.component.trim();
          const looksLikeFile = /[\\/]|\.[a-z0-9]{1,5}$/i.test(raw);
          const file = args.file?.trim() || (looksLikeFile ? raw.replace(/\\/g, "/") : undefined);
          const baseName = file
            ? file
                .split("/")
                .pop()
                ?.replace(/\.[^.]+$/, "") || raw
            : raw;
          const slug = specSlugify(baseName);
          if (!isProto) {
            const { prototypes, removed } = await unflagPrototype(root, raw);
            const fallback =
              !removed && slug !== raw.toLowerCase()
                ? await unflagPrototype(root, slug)
                : { prototypes, removed };
            await options.onWorkspaceChange?.();
            return json(
              {
                prototype: false,
                component: raw,
                removed: fallback.removed,
                prototypes: fallback.prototypes,
              },
              previewLine(options, slug),
            );
          }
          const prototypes = await flagPrototype(root, {
            slug,
            ...(file ? { file } : {}),
            name: baseName,
            ...(args.note ? { note: args.note } : {}),
          });
          await options.onWorkspaceChange?.();
          return json(
            { prototype: true, slug, ...(file ? { file } : {}), prototypes },
            previewLine(options, slug),
          );
        },
      } as AgentTool<never>,
      {
        name: "component_save",
        label: "Save component",
        description:
          "Save a component spec to diatomic/components/<name>.json, replacing one with the same name. The live preview updates right away. Returns the accessibility findings: fix any errors and save again.",
        annotations: WRITES,
        executionMode: "sequential",
        parameters: {
          type: "object",
          properties: { spec: COMPONENT_SPEC_SCHEMA },
          required: ["spec"],
          additionalProperties: false,
        },
        async execute(_id, args: { spec: unknown }) {
          const { spec, path } = await saveComponent(root, args.spec);
          await options.onWorkspaceChange?.();
          const ws = await loadWorkspace(root);
          const tokens = tokensFor(ws.theme);
          const findings = [
            ...checkComponent(spec, tokens, ws.rules.thresholds),
            ...checkBrandCompliance(spec, tokens, ws.brand),
          ];
          return json(
            { saved: path, component: spec.slug, findings },
            previewLine(options, spec.slug),
          );
        },
      } as AgentTool<never>,
      {
        name: "component_data",
        label: "Work out a component's data",
        description:
          "Before saving examples for a component or page, find the data it needs from the app's source: its props and their types, the route params and query values it reads, where it loads data from (fetch, query hooks, loaders, stores, data files, with a sample of each data file), and the props the app passes where it renders it. Returns a draft example to refine with real values and save with component_examples_save. Use it for every page and every component that shows app data, instead of guessing props. Reads files only; changes nothing.",
        annotations: READ_ONLY,
        parameters: {
          type: "object",
          properties: {
            file: {
              type: "string",
              description:
                "Component or page file, relative to the project root (e.g. src/components/Gallery.tsx).",
            },
            component: {
              type: "string",
              description: "Named export, if the component isn't the file's default export.",
            },
          },
          required: ["file"],
          additionalProperties: false,
        },
        async execute(_id, args: { file: string; component?: string }) {
          const needs = await inferDataNeeds(project, args.file, {
            ...(args.component ? { component: args.component } : {}),
            workspace: root,
          });
          return { ...text(describeDataNeeds(needs)), details: needs };
        },
      } as AgentTool<never>,
      {
        name: "component_examples_save",
        label: "Save component examples",
        description:
          "Save mock props, children, and route for a component so the live preview can render it with real-looking data. Call component_data first to get the props, route and data shape from the app's source. Pass the component file (e.g. src/components/Card.vue), an optional named export, and a list of examples. Each example needs a name and optionally props (object), children (string), and route (path, params, query) for pages. An empty list removes saved examples. Saved to diatomic/examples/<component>.json and updates the preview.",
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        executionMode: "sequential",
        parameters: {
          type: "object",
          properties: {
            file: {
              type: "string",
              description:
                "Component file, relative to the project root (e.g. src/components/Card.vue).",
            },
            component: {
              type: "string",
              description: "Named export, if the component isn't the file's default export.",
            },
            examples: {
              type: "array",
              description:
                "Mock examples. Each needs a name and optionally props (object), children (string), and route (path, params, query) for pages.",
            },
          },
          required: ["file", "examples"],
          additionalProperties: false,
        },
        async execute(_id, args: { file: string; component?: string; examples: unknown[] }) {
          const { set, path, removed } = await saveExamples(root, {
            file: args.file,
            component: args.component,
            examples: args.examples,
          });
          await options.onWorkspaceChange?.();
          return json(
            { saved: path, removed, component: set.file, examples: set.examples.length },
            previewLine(options, slugify(set.file, set.component)),
          );
        },
      } as AgentTool<never>,
      {
        name: "component_examples_generate",
        label: "Generate component mocks",
        description:
          "Generate or correct mock examples in diatomic/examples/ for repos without Storybook. Pulls data from project test/spec files (*.spec.*, *.test.*) and Diatomic workspace specs (diatomic/components/*.json) first, then app usages and smart defaults (defaulting modal/dialog/drawer open props to true). Pass component to target/correct one component, overwrite: true to regenerate existing mocks, or dryRun: true to preview changes.",
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        executionMode: "sequential",
        parameters: {
          type: "object",
          properties: {
            component: {
              type: "string",
              description:
                "Optional component name, file, slug, or route to generate/correct. Omit to generate for all components needing mocks.",
            },
            overwrite: {
              type: "boolean",
              description: "Regenerate and overwrite existing saved examples. Default: false.",
            },
            dryRun: {
              type: "boolean",
              description: "Preview what would be generated without writing files. Default: false.",
            },
          },
          additionalProperties: false,
        },
        async execute(_id, args: { component?: string; overwrite?: boolean; dryRun?: boolean }) {
          const report = await generateMocks(project, root, {
            ...(args.component ? { component: args.component } : {}),
            ...(args.overwrite !== undefined ? { overwrite: args.overwrite } : {}),
            ...(args.dryRun !== undefined ? { dryRun: args.dryRun } : {}),
          });
          if (!args.dryRun && report.generated.length > 0) {
            await options.onWorkspaceChange?.();
          }
          return {
            ...text(describeMocksReport(report, Boolean(args.dryRun))),
            details: report,
          };
        },
      } as AgentTool<never>,
      {
        name: "component_focus",
        label: "Focus component on canvas",
        description:
          "Open a component or page frame in the live preview and move the canvas into focus on it. Use after creating a new component, making a change you want the user to see, or when asked to focus or show a component on the canvas. Pass its file (e.g. src/components/Card.tsx), component name, or slug.",
        annotations: READ_ONLY,
        parameters: {
          type: "object",
          properties: {
            file: {
              type: "string",
              description: "Component or page file, relative to the project root.",
            },
            component: {
              type: "string",
              description: "Component name (e.g. FlowChart or Primary button).",
            },
            slug: {
              type: "string",
              description: "Frame slug on the canvas, if known.",
            },
          },
          additionalProperties: false,
        },
        async execute(_id, args: { file?: string; component?: string; slug?: string }) {
          if (!args.file && !args.component && !args.slug) {
            throw new Error("Pass file, component, or slug to focus.");
          }
          const slugs = (await options.onFocus?.(args)) ?? [];
          if (slugs.length) {
            return json({ focused: slugs[0], slugs }, previewLine(options, slugs[0]));
          }
          const fallback =
            args.slug ??
            (args.component
              ? specSlugify(args.component)
              : args.file
                ? slugify(args.file)
                : undefined);
          return json({ focused: fallback ?? null, slugs }, previewLine(options, fallback));
        },
      } as AgentTool<never>,
      {
        name: "comments_list",
        label: "List comments",
        description:
          "List the comments people pinned to component frames in the preview, with replies. Open comments only unless includeResolved is true. Act on the feedback, then reply and resolve with comment_reply.",
        annotations: READ_ONLY,
        parameters: {
          type: "object",
          properties: {
            includeResolved: { type: "boolean", description: "Also list resolved comments" },
          },
          additionalProperties: false,
        },
        async execute(_id, args: { includeResolved?: boolean }) {
          const ws = await loadWorkspace(root);
          const comments = ws.comments
            .filter((c) => args.includeResolved || !c.resolved)
            .map((c) => ({
              id: c.id,
              component: c.slug,
              ...(c.target ? { on: c.target } : {}),
              text: c.text,
              author: c.author,
              resolved: c.resolved,
              replies: c.replies,
            }));
          return json({ comments }, previewLine(options));
        },
      } as AgentTool<never>,
      {
        name: "selection_get",
        label: "Get selected elements",
        description:
          "Read the components and subcomponents the user clicked/selected in the live preview, with their frame file, component name, DOM selector, variant, computed styles, and source location.",
        annotations: READ_ONLY,
        parameters: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        async execute() {
          const selections = await loadSelections(root);
          return json({ selections }, previewLine(options));
        },
      } as AgentTool<never>,
      {
        name: "comment_reply",
        label: "Reply to comment",
        description:
          "Reply to a comment in the preview, resolve or reopen it, or start a new comment on a component (pass component instead of id). Say briefly what you changed.",
        annotations: { ...WRITES, destructiveHint: false, idempotentHint: false },
        executionMode: "sequential",
        parameters: {
          type: "object",
          properties: {
            id: { type: "string", description: "The comment to reply to" },
            component: { type: "string", description: "A component slug, to start a new comment" },
            text: { type: "string", description: "Reply or comment text" },
            resolved: { type: "boolean", description: "Resolve (true) or reopen (false)" },
          },
          additionalProperties: false,
        },
        async execute(
          _id,
          args: { id?: string; component?: string; text?: string; resolved?: boolean },
        ) {
          let comment: Awaited<ReturnType<typeof updateComment>>;
          if (args.id) {
            comment = await updateComment(root, args.id, {
              author: "Diatomic",
              ...(args.text ? { reply: args.text } : {}),
              ...(args.resolved !== undefined ? { resolved: args.resolved } : {}),
            });
          } else if (args.component) {
            comment = await addComment(root, {
              slug: args.component,
              x: 16,
              y: 16,
              text: args.text,
              author: "Diatomic",
            });
          } else {
            throw new Error("Pass id to reply to a comment, or component to start one");
          }
          await options.onWorkspaceChange?.();
          return json({ comment }, previewLine(options, comment.slug));
        },
      } as AgentTool<never>,
      {
        name: "theme_set",
        label: "Set theme",
        description:
          "Change the workspace theme: brand seed color, spacing unit, type size and ratio, radius, font. Every component re-renders from it. Only the fields you pass change.",
        annotations: WRITES,
        executionMode: "sequential",
        parameters: THEME_SCHEMA,
        async execute(_id, args: Partial<Theme>) {
          const theme = await saveTheme(root, args);
          await options.onWorkspaceChange?.();
          return json({ theme }, previewLine(options));
        },
      } as AgentTool<never>,
      {
        name: "brand_get",
        label: "Read brand guidelines",
        description:
          "Read the project's saved brand guidelines, a line per rule. Call this before designing new components or pages so your work follows the brand's colours, typography, spacing, radius, motion, voice and accessibility rules.",
        annotations: READ_ONLY,
        parameters: {
          type: "object",
          properties: {
            categories: {
              type: "array",
              items: { type: "string", enum: BRAND_CATEGORIES },
              description: "Only these kinds of rule",
            },
            full: {
              type: "boolean",
              description: "Also the reasons, examples and sources, as JSON",
            },
          },
          additionalProperties: false,
        },
        async execute(_id, args: { categories?: string[]; full?: boolean }) {
          const brand = await loadBrand(root);
          if (!brand) {
            return json(
              {
                brand: null,
                hint: "No brand guidelines saved yet. Call brand_study (with an existing PDF, Markdown, HTML or URL) or brand_infer (from the project's current designs), with save: true.",
              },
              previewLine(options),
            );
          }
          if (!args.full)
            return {
              ...text(`${describeBrand(brand, args.categories)}${previewLine(options)}`),
              details: { brand },
            };
          const rules = brand.rules.filter(
            (r) => !args.categories?.length || args.categories.includes(r.category),
          );
          return json({ brand: { ...brand, rules } }, previewLine(options));
        },
      } as AgentTool<never>,
      {
        name: "brand_study",
        label: "Study brand guidelines",
        description:
          "Read and interpret an existing brand guideline document (local PDF, Markdown, HTML, text file, public URL, or pasted text). Extracts structured rules (colour, typography, radius, spacing, voice, logo) with citations, suggests theme tokens, identifies thin/missing areas, and labels gap-filling recommendations. With save: true it saves them and returns a line per rule: then change only what needs it with brand_write and merge.",
        annotations: { ...WRITES, destructiveHint: false, openWorldHint: true },
        parameters: {
          type: "object",
          properties: {
            file: {
              type: "string",
              description:
                "Path to a guideline file (PDF, Markdown, HTML, text), relative to the project root or absolute.",
            },
            url: {
              type: "string",
              description: "Public HTTP/HTTPS URL of a brand guidelines page.",
            },
            text: {
              type: "string",
              description: "Raw text or Markdown of a brand guideline document.",
            },
            name: {
              type: "string",
              description: "Optional brand or project name.",
            },
            save: SAVE,
          },
          additionalProperties: false,
        },
        async execute(
          _id,
          args: { file?: string; url?: string; text?: string; name?: string; save?: boolean },
        ) {
          const file = args.file
            ? isAbsolute(args.file)
              ? args.file
              : join(project, args.file)
            : undefined;
          const result = await studyBrandSource({
            ...(file ? { file } : {}),
            ...(args.url ? { url: args.url } : {}),
            ...(args.text ? { text: args.text } : {}),
            ...(args.name ? { name: args.name } : {}),
          });
          if (args.save) {
            const { guidelines, ...rest } = result;
            return saveNew(guidelines, `\n${JSON.stringify(rest)}`);
          }
          return json(result, previewLine(options));
        },
      } as AgentTool<never>,
      {
        name: "brand_infer",
        label: "Infer brand guidelines",
        description:
          "Infer plain-language brand guidelines from the project's existing tokens, components, and theme. Every rule includes the intent behind it, a live Do/Don't example, and its source (inferred vs recommended). With save: true it saves them and returns a line per rule: then change only what needs it with brand_write and merge.",
        annotations: { ...WRITES, destructiveHint: false },
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "Optional brand or project name." },
            save: SAVE,
          },
          additionalProperties: false,
        },
        async execute(_id, args: { name?: string; save?: boolean }) {
          const ws = await loadWorkspace(root);
          const guidelines = await inferBrand(project, {
            theme: ws.theme,
            ...(args.name ? { name: args.name } : {}),
          });
          if (args.save) return saveNew(guidelines);
          return json({ guidelines }, previewLine(options));
        },
      } as AgentTool<never>,
      {
        name: "brand_write",
        label: "Save brand guidelines",
        description:
          "Save structured brand guidelines to diatomic/brand.json and diatomic/brand.md, and optionally update diatomic/theme.json to match. Updates the Brand page in the live preview.",
        annotations: WRITES,
        executionMode: "sequential",
        parameters: {
          type: "object",
          properties: {
            guidelines: {
              type: "object",
              description: `BrandGuidelines object with name, summary, sources, and rules (categories: ${BRAND_CATEGORIES.join(", ")}; sources: ${BRAND_SOURCES.join(", ")}).`,
            },
            merge: {
              type: "boolean",
              description:
                "Keep the saved guidelines and change only what you pass: rules by id, with just the fields that change",
            },
            theme: {
              ...THEME_SCHEMA,
              description: "Optional theme updates to apply alongside the brand guidelines.",
            },
          },
          required: ["guidelines"],
          additionalProperties: false,
        },
        async execute(_id, args: { guidelines: unknown; merge?: boolean; theme?: Partial<Theme> }) {
          const old = args.merge ? await loadBrand(root) : undefined;
          if (args.merge && !old) throw new Error("No brand guidelines saved yet to merge into");
          const saved = await saveBrand(
            root,
            old ? mergeBrand(old, args.guidelines) : args.guidelines,
          );
          const theme = args.theme ? await saveTheme(root, args.theme) : undefined;
          await options.onWorkspaceChange?.();
          return json(
            {
              saved: { json: saved.jsonPath, markdown: saved.mdPath },
              rules: saved.brand.rules.length,
              ...(theme ? { theme } : {}),
            },
            previewLine(options),
          );
        },
      } as AgentTool<never>,
    );
  }
  return tools as unknown as AgentTool[];
}
